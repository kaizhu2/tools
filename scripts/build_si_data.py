#!/usr/bin/env python3
"""
Build SI (Bloomberg Short Interest & Squeeze Radar) dataset from WorkBuddy 5Y PIT tables:
  - shared/bbg_5y/short_interest_5y.csv.gz  (US FINRA bi-weekly SI%, DTC, Short Shares)
  - shared/bbg_5y/sfc_hk_short_5y.csv.gz    (HK SFC weekly official short shares & HKD)
  - shared/bbg_5y/a_margin_5y.csv.gz        (A-share weekly RZYE/RQYE/RZYEZB margin & short)
  - shared/bbg_5y/prices_vol_mc_5y.csv.gz   (5Y weekly PX_LAST, CUR_MKT_CAP, TURNOVER)

Outputs:
  - si/data/si_snapshot.json       (updated_at first key, cross-sectional table + sector stats)
  - si/data/si_hist_{A,HK,US}.json (sharded 5Y time series for single-stock drilldown)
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

DEFAULT_FX = {"USDCNY": 6.657, "USDHKD": 7.842}


def to_bbg_candidates(item):
    m = item["market"]
    c = str(item["code"]).strip()
    cands = []
    if m == "A":
        raw = str(item.get("raw_code") or c.split(".")[0]).strip()
        cands.append(f"{raw} CH Equity")
    elif m == "HK":
        try:
            num = str(int(c))
        except ValueError:
            num = c.lstrip("0") or c
        cands.append(f"{num} HK Equity")
        cands.append(f"{c} HK Equity")
    else:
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


def pct_ranks(vals):
    """Return 0-100 percentile rank for each element (None -> 50.0 neutral)."""
    valid = sorted(v for v in vals if v is not None and math.isfinite(v))
    n = len(valid)
    if n < 2:
        return [50.0 for _ in vals]
    out = []
    for v in vals:
        if v is None or not math.isfinite(v):
            out.append(50.0)
        else:
            pos = bisect.bisect_right(valid, v)
            out.append(round((pos / n) * 100.0, 1))
    return out


def nearest_before(dates, vals, target_d):
    if not dates:
        return None
    idx = bisect.bisect_right(dates, target_d) - 1
    if idx < 0:
        return vals[0]
    return vals[idx]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--wb-dir", default=os.path.join(os.path.dirname(REPO_ROOT), "wb_ref"))
    args = ap.parse_args()

    bbg_dir = os.path.join(args.wb_dir, "shared", "bbg_5y")
    uni_path = os.path.join(args.wb_dir, "shared", "universe.json")
    with open(uni_path, "r", encoding="utf-8") as f:
        uni = json.load(f)

    # Read L1 FX if available
    fx = dict(DEFAULT_FX)
    gov_p = os.path.join(REPO_ROOT, "shared", "l1-governance.json")
    if os.path.exists(gov_p):
        try:
            g = json.load(open(gov_p, "r", encoding="utf-8"))
            if isinstance(g.get("fx"), dict):
                fx["USDCNY"] = float(g["fx"].get("USDCNY", fx["USDCNY"]))
                fx["USDHKD"] = float(g["fx"].get("USDHKD", fx["USDHKD"]))
        except Exception:
            pass

    uni_items = []
    for mk in ("a", "hk", "us"):
        uni_items.extend(uni.get(mk, []))

    needed = set()
    hk_code_set = set()
    a_code_set = set()
    for it in uni_items:
        for cand in to_bbg_candidates(it):
            needed.add(cand)
        if it["market"] == "HK":
            hk_code_set.add(str(it["code"]).strip())
        elif it["market"] == "A":
            a_code_set.add(str(it.get("raw_code") or str(it["code"]).split(".")[0]).strip())

    # 1. Load weekly price, market cap (millions local), and weekly turnover (local)
    px_map = {}  # bbg_ticker -> list of (date, px, mc_m, turnover)
    with gzip.open(os.path.join(bbg_dir, "prices_vol_mc_5y.csv.gz"), "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        i_t = hdr.index("bbg_ticker")
        i_d = hdr.index("date")
        i_p = hdr.index("PX_LAST")
        i_mc = hdr.index("CUR_MKT_CAP")
        i_to = hdr.index("TURNOVER")
        for r in rd:
            t = r[i_t]
            if t not in needed:
                continue
            p = pfloat(r[i_p], lo=0.0001)
            if p is None:
                continue
            mc = pfloat(r[i_mc], lo=0.01)
            to = pfloat(r[i_to], lo=0.0)
            px_map.setdefault(t, []).append((r[i_d], p, mc, to))

    for t in px_map:
        px_map[t].sort(key=lambda x: x[0])

    # Pre-build fast date lookup arrays per ticker
    px_idx = {}
    for t, rows in px_map.items():
        ds = [x[0] for x in rows]
        ps = [x[1] for x in rows]
        mcs = [x[2] for x in rows]
        tos = [x[3] for x in rows]
        # 4W average daily turnover (weekly turnover / 5 trading days)
        adt_series = []
        for i in range(len(rows)):
            win = [tos[j] for j in range(max(0, i - 3), i + 1) if tos[j] is not None and tos[j] > 0]
            adt_series.append((sum(win) / len(win) / 5.0) if win else None)
        px_idx[t] = (ds, ps, mcs, adt_series)

    # 2. Load US short_interest_5y.csv.gz
    us_si = {}  # bbg_ticker -> list of (date, si_pct, dtc, si_shares)
    asof_us = ""
    with gzip.open(os.path.join(bbg_dir, "short_interest_5y.csv.gz"), "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        i_t, i_d = hdr.index("bbg_ticker"), hdr.index("date")
        i_dtc = hdr.index("SHORT_INT_RATIO")
        i_pct = hdr.index("SI_PERCENT_EQUITY_FLOAT")
        i_sh = hdr.index("SHORT_INT")
        for r in rd:
            t = r[i_t]
            if t not in needed:
                continue
            d = r[i_d]
            if d > asof_us:
                asof_us = d
            pct = pfloat(r[i_pct], lo=0.0, hi=100.0)
            dtc = pfloat(r[i_dtc], lo=0.0, hi=80.0)
            sh = pfloat(r[i_sh], lo=0.0)
            if pct is None and sh is None:
                continue
            us_si.setdefault(t, []).append((d, pct, dtc, sh))
    for t in us_si:
        us_si[t].sort(key=lambda x: x[0])

    # 3. Load HK sfc_hk_short_5y.csv.gz
    hk_si = {}  # hk_code -> list of (date, sfc_sh, sfc_hkd)
    asof_hk = ""
    with gzip.open(os.path.join(bbg_dir, "sfc_hk_short_5y.csv.gz"), "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        i_c, i_d = hdr.index("hk_code"), hdr.index("date")
        i_sh = hdr.index("SFC_SHORT_SHARES")
        i_hkd = hdr.index("SFC_SHORT_HKD")
        for r in rd:
            c = r[i_c].strip()
            if c not in hk_code_set:
                continue
            d = r[i_d]
            if d > asof_hk:
                asof_hk = d
            sh = pfloat(r[i_sh], lo=0.0)
            hkd = pfloat(r[i_hkd], lo=0.0)
            if hkd is None:
                continue
            hk_si.setdefault(c, []).append((d, sh, hkd))
    for c in hk_si:
        hk_si[c].sort(key=lambda x: x[0])

    # 4. Load A-share a_margin_5y.csv.gz (if present)
    a_si = {}  # raw_code -> list of (date, rzye, rqye, rzyezb)
    asof_a = ""
    a_margin_p = os.path.join(bbg_dir, "a_margin_5y.csv.gz")
    if os.path.exists(a_margin_p):
        with gzip.open(a_margin_p, "rt", encoding="utf-8") as f:
            rd = csv.reader(f)
            hdr = next(rd)
            i_c, i_d = hdr.index("a_code"), hdr.index("date")
            i_rz = hdr.index("RZYE")
            i_rq = hdr.index("RQYE")
            i_rzp = hdr.index("RZYEZB")
            for r in rd:
                c = r[i_c].strip()
                if c not in a_code_set:
                    continue
                d = r[i_d]
                if d > asof_a:
                    asof_a = d
                rzye = pfloat(r[i_rz], lo=0.0)
                rqye = pfloat(r[i_rq], lo=0.0)
                rzp = pfloat(r[i_rzp], lo=0.0, hi=50.0)
                if rqye is None and rzye is None:
                    continue
                a_si.setdefault(c, []).append((d, rzye, rqye, rzp))
        for c in a_si:
            a_si[c].sort(key=lambda x: x[0])

    def build_hist_and_metrics(it):
        mkt = it["market"]
        code = str(it["code"]).strip()
        raw_c = str(it.get("raw_code") or code.split(".")[0]).strip()
        matched_t = None
        for cand in to_bbg_candidates(it):
            if cand in px_idx:
                matched_t = cand
                break
        if not matched_t:
            return None, None
        ds, ps, mcs, adts = px_idx[matched_t]
        if len(ds) < 4:
            return None, None

        latest_px = ps[-1]
        latest_mc = mcs[-1]
        # 1M (4w) and 3M (13w) returns
        r1m = round((ps[-1] / ps[max(0, len(ps) - 5)] - 1.0) * 100.0, 2) if len(ps) >= 5 and ps[-5] > 0 else None
        r3m = round((ps[-1] / ps[max(0, len(ps) - 14)] - 1.0) * 100.0, 2) if len(ps) >= 14 and ps[-14] > 0 else None

        # Market cap in USD billions
        if latest_mc is None:
            mc_usd_b = None
        elif mkt == "US":
            mc_usd_b = round(latest_mc / 1000.0, 2)
        elif mkt == "HK":
            mc_usd_b = round(latest_mc / fx["USDHKD"] / 1000.0, 2)
        else:
            mc_usd_b = round(latest_mc / fx["USDCNY"] / 1000.0, 2)

        # Build series of (date, px, si_pct, dtc, si_usd_m, rz_pct)
        pts = []
        if mkt == "US":
            raw = us_si.get(matched_t)
            if not raw or len(raw) < 4:
                return None, None
            # Sample bi-weekly/monthly (keep ~65 points max: take every 2nd if > 70, always include last)
            for d, pct, dtc, sh in raw:
                px = nearest_before(ds, ps, d)
                if pct is None:
                    continue
                si_usd_m = round((sh * px) / 1e6, 2) if (sh is not None and px is not None) else None
                pts.append((d, round(px, 2) if px else None, round(pct, 2), round(dtc, 2) if dtc is not None else None, si_usd_m, None))

        elif mkt == "HK":
            raw = hk_si.get(code)
            if not raw or len(raw) < 4:
                return None, None
            for d, sh, hkd in raw:
                px = nearest_before(ds, ps, d)
                mc = nearest_before(ds, mcs, d)
                adt = nearest_before(ds, adts, d)
                if mc is None or mc <= 0:
                    continue
                si_pct = (hkd / (mc * 1e6)) * 100.0
                if si_pct > 50.0:
                    continue
                dtc = (hkd / adt) if (adt is not None and adt > 1e5) else None
                if dtc is not None and dtc > 60.0:
                    dtc = 60.0
                si_usd_m = round(hkd / fx["USDHKD"] / 1e6, 2)
                pts.append((d, round(px, 2) if px else None, round(si_pct, 2), round(dtc, 2) if dtc is not None else None, si_usd_m, None))

        else:  # A-share
            raw = a_si.get(raw_c)
            if not raw or len(raw) < 4:
                return None, None
            for d, rzye, rqye, rzp in raw:
                px = nearest_before(ds, ps, d)
                mc = nearest_before(ds, mcs, d)
                adt = nearest_before(ds, adts, d)
                if mc is None or mc <= 0 or rqye is None:
                    continue
                si_pct = (rqye / (mc * 1e6)) * 100.0
                if si_pct > 25.0:
                    continue
                dtc = (rqye / adt) if (adt is not None and adt > 1e5) else None
                if dtc is not None and dtc > 60.0:
                    dtc = 60.0
                si_usd_m = round(rqye / fx["USDCNY"] / 1e6, 2)
                pts.append((d, round(px, 2) if px else None, round(si_pct, 3), round(dtc, 2) if dtc is not None else None, si_usd_m, round(rzp, 2) if rzp is not None else None))

        if len(pts) < 4:
            return None, None

        # Ensure latest observation is reasonably recent (>= 2026-06-01)
        if pts[-1][0] < "2026-06-01":
            return None, None

        latest = pts[-1]
        cur_si = latest[2]
        cur_dtc = latest[3]
        cur_usd_m = latest[4]
        cur_rz = latest[5]

        # 5Y percentile of cur_si
        all_si = sorted(p[2] for p in pts if p[2] is not None)
        si_pct_5y = round((bisect.bisect_right(all_si, cur_si) / len(all_si)) * 100.0, 1) if all_si else None

        # 1M (~30d) and 3M (~90d) SI change
        p_dates = [p[0] for p in pts]
        p_sis = [p[2] for p in pts]
        try:
            dt_last = datetime.strptime(latest[0], "%Y-%m-%d")
            d1m = (dt_last - timedelta(days=30)).strftime("%Y-%m-%d")
            d3m = (dt_last - timedelta(days=90)).strftime("%Y-%m-%d")
            si_1m_ago = nearest_before(p_dates, p_sis, d1m)
            si_3m_ago = nearest_before(p_dates, p_sis, d3m)
            si_chg_1m = round(cur_si - si_1m_ago, 3 if mkt == "A" else 2) if si_1m_ago is not None else None
            si_chg_3m = round(cur_si - si_3m_ago, 3 if mkt == "A" else 2) if si_3m_ago is not None else None
        except Exception:
            si_chg_1m = None
            si_chg_3m = None

        # Downsample history to month-end (~60 points max) for super fast browser load
        by_ym = {}
        for p in pts:
            by_ym[p[0][:7]] = p
        hist_pts = [by_ym[k] for k in sorted(by_ym.keys())]
        # Always ensure very latest point is included
        if hist_pts[-1][0] != pts[-1][0]:
            hist_pts.append(pts[-1])

        hist_obj = {
            "d": [p[0] for p in hist_pts],
            "px": [p[1] for p in hist_pts],
            "si": [p[2] for p in hist_pts],
            "dtc": [p[3] for p in hist_pts],
            "usd": [p[4] for p in hist_pts],
        }
        if mkt == "A":
            hist_obj["rz"] = [p[5] for p in hist_pts]

        item_obj = {
            "c": code,
            "n": it.get("name", code),
            "m": mkt,
            "s": it.get("sector", ""),
            "px": round(latest_px, 2),
            "mc": mc_usd_b,
            "si": cur_si,
            "si_5y": si_pct_5y,
            "chg1m": si_chg_1m,
            "chg3m": si_chg_3m,
            "dtc": cur_dtc,
            "usd": cur_usd_m,
            "r1m": r1m,
            "r3m": r3m,
            "asof": latest[0],
        }
        if mkt == "A":
            item_obj["rz"] = cur_rz
            # latest RZYE in USD M
            raw_a = a_si.get(raw_c)
            if raw_a and raw_a[-1][1] is not None:
                item_obj["rz_usd"] = round(raw_a[-1][1] / fx["USDCNY"] / 1e6, 2)
        return item_obj, hist_obj

    items = []
    hist_shards = {"US": {}, "HK": {}, "A": {}}
    for it in uni_items:
        item_obj, hist_obj = build_hist_and_metrics(it)
        if item_obj and hist_obj:
            items.append(item_obj)
            hist_shards[item_obj["m"]][item_obj["c"]] = hist_obj

    # Compute per-market cross-sectional Squeeze Score (0-100)
    # 40% SI% rank + 25% DTC rank + 20% 1M price momentum rank + 15% 5Y crowding percentile
    # Scaled by physical squeeze feasibility so negligible short interest (e.g. A-share DTC < 0.2d, SI < 0.1%)
    # cannot trigger misleading high squeeze alerts while stocks with SI >= 1.5% or DTC >= 2.5d remain unattenuated.
    for mkt in ("US", "HK", "A"):
        sub = [x for x in items if x["m"] == mkt]
        if not sub:
            continue
        r_si = pct_ranks([x["si"] for x in sub])
        r_dtc = pct_ranks([x["dtc"] for x in sub])
        r_mom = pct_ranks([x["r1m"] for x in sub])
        for x, rsi, rdtc, rmom in zip(sub, r_si, r_dtc, r_mom):
            r5y = x["si_5y"] if x["si_5y"] is not None else 50.0
            raw_sq = 0.40 * rsi + 0.25 * rdtc + 0.20 * rmom + 0.15 * r5y
            si_v = max(0.0, x["si"] or 0.0)
            dtc_v = max(0.0, x["dtc"] or 0.0)
            phys = min(1.0, max(si_v / 1.5, dtc_v / 2.5))
            scale = 0.10 + 0.90 * math.sqrt(phys)
            x["sq"] = round(raw_sq * scale, 1)

    items.sort(key=lambda x: -(x.get("sq") or 0))

    # Build sector summaries per market
    sector_summary = {}
    for mkt in ("US", "HK", "A"):
        sec_map = {}
        for x in items:
            if x["m"] != mkt or not x["s"]:
                continue
            sec_map.setdefault(x["s"], []).append(x)
        slist = []
        for sname, arr in sec_map.items():
            sis = sorted(a["si"] for a in arr if a["si"] is not None)
            dtcs = [a["dtc"] for a in arr if a["dtc"] is not None]
            tot_usd_b = sum(a["usd"] or 0.0 for a in arr) / 1000.0
            med_si = sis[len(sis) // 2] if sis else 0.0
            avg_dtc = (sum(dtcs) / len(dtcs)) if dtcs else 0.0
            slist.append({
                "s": sname,
                "n": len(arr),
                "med_si": round(med_si, 3 if mkt == "A" else 2),
                "avg_dtc": round(avg_dtc, 2),
                "tot_b": round(tot_usd_b, 2),
            })
        slist.sort(key=lambda x: -x["med_si"])
        sector_summary[mkt] = slist

    out_dir = os.path.join(REPO_ROOT, "si", "data")
    os.makedirs(out_dir, exist_ok=True)
    now_str = datetime.now(BJT).strftime("%Y-%m-%d %H:%M")

    snap = {
        "updated_at": now_str,
        "schema_version": "1.0.0",
        "asof": {"US": asof_us, "HK": asof_hk, "A": asof_a},
        "count": len(items),
        "markets": {k: len(v) for k, v in hist_shards.items()},
        "sector_summary": sector_summary,
        "items": items,
    }
    with open(os.path.join(out_dir, "si_snapshot.json"), "w", encoding="utf-8") as f:
        json.dump(snap, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    for mk, data in hist_shards.items():
        with open(os.path.join(out_dir, f"si_hist_{mk}.json"), "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    print(f"SI built: {len(items)} stocks (US={len(hist_shards['US'])}, HK={len(hist_shards['HK'])}, A={len(hist_shards['A'])})")
    print(f"  asof: US={asof_us}, HK={asof_hk}, A={asof_a}")
    for mkt in ("US", "HK", "A"):
        top3 = [x for x in items if x["m"] == mkt][:3]
        print(f"  Top 3 {mkt} Squeeze:", [(x["c"], x["n"], f"SI={x['si']}%", f"DTC={x['dtc']}d", f"1M={x['r1m']}%", f"SQ={x['sq']}") for x in top3])
    for fn in ("si_snapshot.json", "si_hist_US.json", "si_hist_HK.json", "si_hist_A.json"):
        print(f"  {fn}: {os.path.getsize(os.path.join(out_dir, fn))/1024:.1f} KB")


if __name__ == "__main__":
    main()
