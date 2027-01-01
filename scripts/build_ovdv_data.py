#!/usr/bin/env python3
"""
Build OVDV (Bloomberg Options IV Surface, VRP & Skew Scanner) dataset from WorkBuddy 5Y PIT tables:
  - shared/bbg_5y/options_iv_skew_5y.csv.gz  (30D 90/100/110 IV, P/C Vol Ratio, Call/Put OI)
  - shared/bbg_5y/prices_vol_mc_5y.csv.gz    (5Y weekly PX_LAST -> 4W Realized Vol RV4W & VRP)
  - ern/data/ern_index.json                  (optional upcoming earnings date next_d cross-link)

Outputs:
  - ovdv/data/ovdv_snapshot.json             (updated_at first key, cross-sectional scanner + sector stats)
  - ovdv/data/ovdv_hist_{US,HK}.json         (sharded 5Y IV/RV/Skew/Smile trajectories)
"""
import argparse
import bisect
import csv
import gzip
import json
import math
import os
from datetime import datetime, timezone, timedelta

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BJT = timezone(timedelta(hours=8))


def to_bbg_candidates(item):
    m = item["market"]
    c = str(item["code"]).strip()
    cands = []
    if m == "HK":
        try:
            num = str(int(c))
        except ValueError:
            num = c.lstrip("0") or c
        cands.append(f"{num} HK Equity")
        cands.append(f"{c} HK Equity")
    elif m == "US":
        cands.append(f"{c} US Equity")
        if "-" in c:
            cands.append(f"{c.replace('-', '/')} US Equity")
            cands.append(f"{c.replace('-', '.')} US Equity")
    return cands


def pfloat(s, lo=None, hi=None):
    if not s:
        return None
    try:
        v = float(s)
        if not math.isfinite(v):
            return None
        if lo is not None and v < lo:
            return None
        if hi is not None and v > hi:
            return None
        return v
    except ValueError:
        return None


def r2(v):
    return round(v, 2) if (v is not None and math.isfinite(v)) else None


def median_val(arr):
    vals = sorted(v for v in arr if v is not None and math.isfinite(v))
    if not vals:
        return None
    return vals[len(vals) // 2]


def pct_rank_in(arr, cur):
    vals = sorted(v for v in arr if v is not None and math.isfinite(v))
    if len(vals) < 4 or cur is None:
        return None
    return round((bisect.bisect_right(vals, cur) / len(vals)) * 100.0, 1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--wb-dir", default=os.path.join(os.path.dirname(REPO_ROOT), "wb_ref"))
    args = ap.parse_args()

    bbg_dir = os.path.join(args.wb_dir, "shared", "bbg_5y")
    uni_path = os.path.join(args.wb_dir, "shared", "universe.json")
    with open(uni_path, "r", encoding="utf-8") as f:
        uni = json.load(f)

    uni_items = []
    for mk in ("us", "hk"):
        uni_items.extend(uni.get(mk, []))

    needed = set()
    for it in uni_items:
        for cand in to_bbg_candidates(it):
            needed.add(cand)

    # Optional upcoming earnings date from ern/data/ern_index.json
    next_ern = {}
    ern_p = os.path.join(REPO_ROOT, "ern", "data", "ern_index.json")
    if os.path.exists(ern_p):
        try:
            ej = json.load(open(ern_p, "r", encoding="utf-8"))
            for x in ej.get("items", []):
                if x.get("next_d"):
                    next_ern[x["c"]] = x["next_d"]
        except Exception:
            pass

    # 1. Load weekly prices -> compute 13W (~90D) annualized Historical Vol (sqrt(52)*std of 13 weekly log returns)
    # Using 13W (df=12) instead of 4W (df=3) reduces sampling noise by ~2.5x and aligns with Bloomberg OVDV 90D HV.
    px_raw = {}
    with gzip.open(os.path.join(bbg_dir, "prices_vol_mc_5y.csv.gz"), "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        i_t, i_d, i_p = hdr.index("bbg_ticker"), hdr.index("date"), hdr.index("PX_LAST")
        i_v = hdr.index("PX_VOLUME") if "PX_VOLUME" in hdr else -1
        _last_px = {}
        for r in rd:
            t = r[i_t]
            if t not in needed:
                continue
            p = pfloat(r[i_p], lo=1.0)
            if p is not None:
                v_val = pfloat(r[i_v], lo=0.0) if (i_v >= 0 and len(r) > i_v) else None
                if t in _last_px and p == _last_px[t] and (v_val is None or v_val <= 0):
                    continue
                _last_px[t] = p
                px_raw.setdefault(t, []).append((r[i_d], p))

    rv_idx = {}  # ticker -> (dates, px_list, hv13w_list)
    for t, rows in px_raw.items():
        rows.sort(key=lambda x: x[0])
        ds = [x[0] for x in rows]
        ps = [x[1] for x in rows]
        lrs = [None]
        for i in range(1, len(ps)):
            if ps[i] > 0 and ps[i - 1] > 0:
                lr = math.log(ps[i] / ps[i - 1])
                lrs.append(lr if abs(lr) < 1.2 else None)
            else:
                lrs.append(None)
        rvs = []
        for i in range(len(ps)):
            win = [lrs[j] for j in range(max(1, i - 12), i + 1) if lrs[j] is not None]
            if len(win) >= 8:
                mu = sum(win) / len(win)
                var = sum((x - mu) ** 2 for x in win) / (len(win) - 1)
                rv = math.sqrt(var * 52.0) * 100.0
                rvs.append(round(min(rv, 300.0), 2))
            else:
                rvs.append(None)
        rv_idx[t] = (ds, ps, rvs)

    # 1b. Load real BBG Term Structure (60D/90D IV) & 25-Delta Put-Call Skew from options_term_25d_5y.csv.gz
    term_latest = {}  # ticker -> (date, iv60, iv90, p25, c25)
    term_path = os.path.join(bbg_dir, "options_term_25d_5y.csv.gz")
    if os.path.exists(term_path):
        with gzip.open(term_path, "rt", encoding="utf-8") as f:
            rd = csv.reader(f)
            hdr = next(rd)
            idx_t = {c: i for i, c in enumerate(hdr)}
            it_i, id_i = idx_t["bbg_ticker"], idx_t["date"]
            i_60 = idx_t.get("60DAY_IMPVOL_100.0%MNY_DF")
            i_90 = idx_t.get("3MTH_IMPVOL_100.0%MNY_DF")
            i_p25 = idx_t.get("1M_PUT_IMP_VOL_25DELTA_DFLT")
            i_c25 = idx_t.get("1M_CALL_IMP_VOL_25DELTA_DFLT")
            for r in rd:
                t = r[it_i]
                if t not in needed:
                    continue
                d = r[id_i]
                prev = term_latest.get(t)
                if prev is not None and d < prev[0]:
                    continue
                v60 = pfloat(r[i_60], 1.0, 400.0) if i_60 is not None else None
                v90 = pfloat(r[i_90], 1.0, 400.0) if i_90 is not None else None
                vp25 = pfloat(r[i_p25], 1.0, 500.0) if i_p25 is not None else None
                vc25 = pfloat(r[i_c25], 1.0, 500.0) if i_c25 is not None else None
                if any(x is not None for x in (v60, v90, vp25, vc25)):
                    if prev is None or d > prev[0]:
                        term_latest[t] = (d, v60, v90, vp25, vc25)
                    else:
                        term_latest[t] = (d, v60 or prev[1], v90 or prev[2], vp25 or prev[3], vc25 or prev[4])

    # 2. Load options_iv_skew_5y.csv.gz
    opt_raw = {}
    max_date = ""
    with gzip.open(os.path.join(bbg_dir, "options_iv_skew_5y.csv.gz"), "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        i_t, i_d = hdr.index("bbg_ticker"), hdr.index("date")
        i_100 = hdr.index("30DAY_IMPVOL_100.0%MNY_DF")
        i_90 = hdr.index("30DAY_IMPVOL_90.0%MNY_DF")
        i_110 = hdr.index("30DAY_IMPVOL_110.0%MNY_DF")
        i_pcr = hdr.index("PUT_CALL_VOLUME_RATIO_CUR_DAY")
        i_oic = hdr.index("OPEN_INT_TOTAL_CALL")
        i_oip = hdr.index("OPEN_INT_TOTAL_PUT")
        for r in rd:
            t = r[i_t]
            if t not in needed:
                continue
            d = r[i_d]
            if d > max_date:
                max_date = d
            v100 = pfloat(r[i_100], lo=1.0, hi=400.0)
            v90 = pfloat(r[i_90], lo=1.0, hi=500.0)
            v110 = pfloat(r[i_110], lo=1.0, hi=500.0)
            if v100 is None:
                continue
            pcr = pfloat(r[i_pcr], lo=0.0, hi=50.0)
            oic = pfloat(r[i_oic], lo=0.0)
            oip = pfloat(r[i_oip], lo=0.0)
            opt_raw.setdefault(t, []).append((d, v100, v90, v110, pcr, oic, oip))

    items = []
    hist_shards = {"US": {}, "HK": {}}

    for it in uni_items:
        code = str(it["code"]).strip()
        mkt = it["market"]
        matched_t = None
        for cand in to_bbg_candidates(it):
            if cand in opt_raw:
                matched_t = cand
                break
        if not matched_t:
            continue

        rows = sorted(opt_raw[matched_t], key=lambda x: x[0])
        if len(rows) < 8 or rows[-1][0] < "2026-06-01":
            continue

        rv_pack = rv_idx.get(matched_t)

        def lookup_px_rv(d):
            if not rv_pack:
                return None, None
            ds, ps, rvs = rv_pack
            pos = bisect.bisect_right(ds, d) - 1
            if pos < 0:
                return None, None
            return ps[pos], rvs[pos]

        enriched = []
        for d, v100, v90, v110, pcr, oic, oip in rows:
            px, rv4 = lookup_px_rv(d)
            skew = round(v90 - v110, 2) if (v90 is not None and v110 is not None) else None
            vrp = round(v100 - rv4, 2) if rv4 is not None else None
            pcr_oi = round(oip / oic, 2) if (oic and oic > 0 and oip is not None) else None
            if pcr_oi is not None and pcr_oi > 20.0:
                pcr_oi = 20.0
            enriched.append((d, r2(px), r2(v100), r2(v90), r2(v110), r2(rv4), skew, vrp, pcr_oi, oic, oip))

        last = enriched[-1]
        cur_iv = last[2]
        cur_iv90 = last[3]
        cur_iv110 = last[4]
        cur_rv = last[5]
        cur_skew = last[6]
        cur_vrp = last[7]
        cur_pcr_oi = last[8]
        oi_tot = int((last[9] or 0) + (last[10] or 0))

        all_iv = [x[2] for x in enriched if x[2] is not None]
        all_skew = [x[6] for x in enriched if x[6] is not None]
        iv_p5y = pct_rank_in(all_iv, cur_iv)
        skew_p5y = pct_rank_in(all_skew, cur_skew)

        # 1Y IV Rank (last 52 weekly rows)
        iv_1y = [x[2] for x in enriched[-52:] if x[2] is not None]
        ivr_1y = None
        if len(iv_1y) >= 8:
            lo1, hi1 = min(iv_1y), max(iv_1y)
            if hi1 - lo1 > 0.5:
                ivr_1y = round(max(0.0, min(100.0, (cur_iv - lo1) / (hi1 - lo1) * 100.0)), 1)

        # 1M IV change (~4 weeks ago)
        iv_1m_ago = enriched[-5][2] if len(enriched) >= 5 else enriched[0][2]
        iv_chg1m = round(cur_iv - iv_1m_ago, 2) if (cur_iv is not None and iv_1m_ago is not None) else None

        # 5Y median smile [iv90, iv100, iv110]
        med_smile = [
            r2(median_val([x[3] for x in enriched])),
            r2(median_val([x[2] for x in enriched])),
            r2(median_val([x[4] for x in enriched])),
        ]
        bfly = round(((cur_iv90 + cur_iv110) / 2.0) - cur_iv, 2) if (cur_iv90 and cur_iv110 and cur_iv) else None

        # Downsample history to month-end (~60 points) + latest point
        by_ym = {}
        for x in enriched:
            by_ym[x[0][:7]] = x
        hpts = [by_ym[k] for k in sorted(by_ym.keys())]
        if hpts[-1][0] != enriched[-1][0]:
            hpts.append(enriched[-1])

        # Term structure & 25-Delta skew from BBG options_term_25d_5y
        t_rec = term_latest.get(matched_t)
        iv60 = r2(t_rec[1]) if t_rec else None
        iv90 = r2(t_rec[2]) if t_rec else None
        ts_slope = round(iv90 - cur_iv, 2) if (iv90 is not None and cur_iv is not None) else None
        sk25 = round(t_rec[3] - t_rec[4], 2) if (t_rec and t_rec[3] is not None and t_rec[4] is not None) else None

        hist_shards[mkt][code] = {
            "d": [x[0] for x in hpts],
            "px": [x[1] for x in hpts],
            "iv": [x[2] for x in hpts],
            "rv": [x[5] for x in hpts],
            "sk": [x[6] for x in hpts],
            "pcr": [x[8] for x in hpts],
            "smile": [cur_iv90, cur_iv, cur_iv110],
            "med_smile": med_smile,
            "term": [cur_iv, iv60, iv90],
        }

        # Sell-Vol attractiveness score: high VRP + high 5Y IV percentile
        sell_sc = None
        if cur_vrp is not None and iv_p5y is not None:
            sell_sc = round(0.55 * iv_p5y + 0.45 * max(0.0, min(100.0, (cur_vrp + 15.0) / 45.0 * 100.0)), 1)

        items.append({
            "c": code,
            "n": it.get("name", code),
            "m": mkt,
            "s": it.get("sector", ""),
            "px": last[1],
            "iv": cur_iv,
            "iv60": iv60,
            "iv90": iv90,
            "ts": ts_slope,
            "rv": cur_rv,
            "vrp": cur_vrp,
            "iv_p5y": iv_p5y,
            "ivr_1y": ivr_1y,
            "chg1m": iv_chg1m,
            "sk": cur_skew,
            "sk25": sk25,
            "sk_p5y": skew_p5y,
            "bfly": bfly,
            "pcr_oi": cur_pcr_oi,
            "oi": oi_tot,
            "sell_sc": sell_sc,
            "ern_d": next_ern.get(code),
            "asof": last[0],
        })

    items.sort(key=lambda x: -(x.get("sell_sc") or 0))

    # Sector summaries for ALL, US, HK
    sector_summary = {}
    for mk in ("ALL", "US", "HK"):
        sub = items if mk == "ALL" else [x for x in items if x["m"] == mk]
        smap = {}
        for x in sub:
            if x["s"]:
                smap.setdefault(x["s"], []).append(x)
        slist = []
        for sn, arr in smap.items():
            slist.append({
                "s": sn,
                "n": len(arr),
                "med_iv": r2(median_val([a["iv"] for a in arr])),
                "med_vrp": r2(median_val([a["vrp"] for a in arr])),
                "med_sk": r2(median_val([a["sk"] for a in arr])),
            })
        slist.sort(key=lambda x: -(x["med_iv"] or 0))
        sector_summary[mk] = slist

    out_dir = os.path.join(REPO_ROOT, "ovdv", "data")
    os.makedirs(out_dir, exist_ok=True)
    now_str = datetime.now(BJT).strftime("%Y-%m-%d %H:%M")

    snap = {
        "updated_at": now_str,
        "schema_version": "1.0.0",
        "asof": max_date,
        "count": len(items),
        "markets": {k: len(v) for k, v in hist_shards.items()},
        "sector_summary": sector_summary,
        "items": items,
    }
    with open(os.path.join(out_dir, "ovdv_snapshot.json"), "w", encoding="utf-8") as f:
        json.dump(snap, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    for mk, data in hist_shards.items():
        with open(os.path.join(out_dir, f"ovdv_hist_{mk}.json"), "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    # Daily incremental PIT archive of full options surface (IV30/60/90, TS, Skew25, Butterfly, PCR_OI)
    arch_path = os.path.join(out_dir, "ovdv_daily_archive.json")
    arch_fields = ["iv", "iv60", "iv90", "ts", "rv", "vrp", "sk", "sk25", "bfly", "pcr_oi", "oi"]
    by_date = {}
    if os.path.exists(arch_path):
        try:
            with open(arch_path, "r", encoding="utf-8") as af:
                prev = json.load(af)
            if isinstance(prev, dict) and isinstance(prev.get("by_date"), dict):
                by_date = prev["by_date"]
        except Exception:
            by_date = {}
    if max_date:
        day_map = {}
        for x in items:
            code = x.get("c")
            if code:
                day_map[code] = [x.get(k) for k in arch_fields]
        if day_map:
            by_date[max_date] = day_map
    # Keep up to 500 most recent trading dates (~2Y rolling daily surface archive)
    sorted_dates = sorted(by_date.keys())[-500:]
    by_date = {d: by_date[d] for d in sorted_dates}
    arch_obj = {
        "updated_at": now_str,
        "schema_version": "1.0.0",
        "n_dates": len(sorted_dates),
        "latest_date": sorted_dates[-1] if sorted_dates else max_date,
        "fields": arch_fields,
        "by_date": by_date,
    }
    with open(arch_path, "w", encoding="utf-8") as af:
        json.dump(arch_obj, af, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    print(f"OVDV built: {len(items)} optionable stocks (US={len(hist_shards['US'])}, HK={len(hist_shards['HK'])}), asof={max_date}")
    print("  Top 3 Sell-Vol:", [(x["c"], f"IV={x['iv']}%", f"RV={x['rv']}%", f"VRP={x['vrp']}", f"5Yp={x['iv_p5y']}%", f"Sk={x['sk']}") for x in items[:3]])
    for fn in ("ovdv_snapshot.json", "ovdv_hist_US.json", "ovdv_hist_HK.json", "ovdv_daily_archive.json"):
        print(f"  {fn}: {os.path.getsize(os.path.join(out_dir, fn))/1024:.1f} KB")


if __name__ == "__main__":
    main()
