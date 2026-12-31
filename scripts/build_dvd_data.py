#!/usr/bin/env python3
"""
Build DVD (Bloomberg DVD — Shareholder Yield, Dividend Safety & Buyback Screener)
dataset from WorkBuddy's 5Y PIT tables:
  - shared/bbg_5y/fundamentals_5y.csv.gz       (DVD_SH_12M, EQY_SH_OUT, TOT_DEBT_TO_TOT_ASSET)
  - shared/bbg_5y/fundamentals_extra_5y.csv.gz (EQY_DVD_YLD_IND)
  - rv/data/rv_snapshot.json                   (verified TTM FCF Yield, Market Cap USD $B, DY, PE, ROE)

Outputs:
  - dvd/data/dvd_snapshot.json                 (updated_at first key, cross-sectional table + sector stats)
  - dvd/data/dvd_hist_{US,HK,A}.json           (sharded 5Y DPS, DY% & Share Count drilldown)
"""
import argparse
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


def r2(v):
    return round(v, 2) if (v is not None and math.isfinite(v)) else None


def date_to_qtr(d):
    if len(d) < 7:
        return None
    try:
        return f"{d[:4]}-Q{(int(d[5:7]) - 1) // 3 + 1}"
    except ValueError:
        return None


def median_val(arr):
    vals = sorted(v for v in arr if v is not None and math.isfinite(v))
    return vals[len(vals) // 2] if vals else None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--wb-dir", default=os.path.join(os.path.dirname(REPO_ROOT), "wb_ref"))
    args = ap.parse_args()

    bbg_dir = os.path.join(args.wb_dir, "shared", "bbg_5y")
    uni = json.load(open(os.path.join(args.wb_dir, "shared", "universe.json"), "r", encoding="utf-8"))
    uni_items = []
    for mk in ("a", "hk", "us"):
        uni_items.extend(uni.get(mk, []))

    needed = set()
    for it in uni_items:
        for cand in to_bbg_candidates(it):
            needed.add(cand)

    # Load verified rv_snapshot (for TTM FCF Yield, DY, MC, PE, ROE, Lev)
    rv_map = {}
    rv_p = os.path.join(REPO_ROOT, "rv", "data", "rv_snapshot.json")
    if os.path.exists(rv_p):
        rv_d = json.load(open(rv_p, "r", encoding="utf-8"))
        for x in rv_d.get("items", []):
            rv_map[x["c"]] = x

    # 1. Load DVD_SH_12M, EQY_SH_OUT, TOT_DEBT_TO_TOT_ASSET from fundamentals_5y.csv.gz
    qdata = {}
    max_date = ""
    with gzip.open(os.path.join(bbg_dir, "fundamentals_5y.csv.gz"), "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        idx = {c: i for i, c in enumerate(hdr)}
        i_t, i_d = idx["bbg_ticker"], idx["date"]
        i_dps = idx.get("DVD_SH_12M")
        i_sh = idx.get("EQY_SH_OUT")
        i_lev = idx.get("TOT_DEBT_TO_TOT_ASSET")
        for r in rd:
            t = r[i_t]
            if t not in needed:
                continue
            d = r[i_d]
            if d > max_date:
                max_date = d
            q = date_to_qtr(d)
            if not q:
                continue
            qm = qdata.setdefault(t, {}).setdefault(q, {})

            def put(k, v):
                if v is None:
                    return
                prev = qm.get(k)
                if prev is None or d >= prev[0]:
                    qm[k] = (d, v)

            if i_dps is not None:
                put("dps", pfloat(r[i_dps], lo=0.0, hi=500.0))
            if i_sh is not None:
                put("sh", pfloat(r[i_sh], lo=0.001))
            if i_lev is not None:
                put("lev", pfloat(r[i_lev], lo=0.0, hi=120.0))

    # 2. Load EQY_DVD_YLD_IND quarterly history from fundamentals_extra_5y.csv.gz
    dy_hist = {}
    with gzip.open(os.path.join(bbg_dir, "fundamentals_extra_5y.csv.gz"), "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        idx = {c: i for i, c in enumerate(hdr)}
        i_t, i_d = idx["bbg_ticker"], idx["date"]
        i_dy = idx.get("EQY_DVD_YLD_IND")
        if i_dy is not None:
            for r in rd:
                t = r[i_t]
                if t not in needed:
                    continue
                v = pfloat(r[i_dy], lo=0.0, hi=35.0)
                if v is None:
                    continue
                q = date_to_qtr(r[i_d])
                if not q:
                    continue
                qm = dy_hist.setdefault(t, {})
                prev = qm.get(q)
                if prev is None or r[i_d] >= prev[0]:
                    qm[q] = (r[i_d], v)

    items = []
    hist_shards = {"US": {}, "HK": {}, "A": {}}

    for it in uni_items:
        code = str(it["code"]).strip()
        mkt = it["market"]
        if mkt not in hist_shards:
            continue
        matched_t = None
        for cand in to_bbg_candidates(it):
            if cand in qdata or cand in dy_hist:
                matched_t = cand
                break
        if not matched_t:
            continue

        qm_all = qdata.get(matched_t, {})
        dy_all = dy_hist.get(matched_t, {})
        all_qtrs = sorted(q for q in (set(qm_all.keys()) | set(dy_all.keys())) if q >= "2021-Q1")
        if len(all_qtrs) < 4:
            continue

        dps_arr = [qm_all[q]["dps"][1] if (q in qm_all and "dps" in qm_all[q]) else None for q in all_qtrs]
        sh_arr = [qm_all[q]["sh"][1] if (q in qm_all and "sh" in qm_all[q]) else None for q in all_qtrs]
        dy_arr = [dy_all[q][1] if q in dy_all else None for q in all_qtrs]

        rv = rv_map.get(code, {})
        # Current DY (%)
        cur_dy = rv.get("dy")
        if cur_dy is None:
            for v in reversed(dy_arr):
                if v is not None:
                    cur_dy = v
                    break
        if cur_dy is None:
            cur_dy = 0.0
        cur_dy = max(0.0, min(30.0, float(cur_dy)))

        # Buyback yield (1Y & 5Y annualized)
        valid_sh = [(all_qtrs[i], sh_arr[i]) for i in range(len(all_qtrs)) if sh_arr[i] is not None and sh_arr[i] > 0]
        bb_1y = None
        bb_5y = None
        if len(valid_sh) >= 2:
            q_last, sh_last = valid_sh[-1]
            # 1Y ago (~4 quarters back)
            y_last = int(q_last[:4])
            qn_last = int(q_last[-1])
            target_q = f"{y_last - 1}-Q{qn_last}"
            prev_1y = None
            for qv, sv in valid_sh:
                if qv <= target_q:
                    prev_1y = (qv, sv)
            if prev_1y and prev_1y[1] > 0:
                val = -(sh_last / prev_1y[1] - 1.0) * 100.0
                if -50.0 <= val <= 30.0:
                    bb_1y = val

            q_first, sh_first = valid_sh[0]
            y_span = (int(q_last[:4]) - int(q_first[:4])) + (int(q_last[-1]) - int(q_first[-1])) / 4.0
            if y_span >= 1.5 and sh_first > 0:
                val5 = -((sh_last / sh_first) ** (1.0 / y_span) - 1.0) * 100.0
                if -40.0 <= val5 <= 25.0:
                    bb_5y = val5

        # Net Total Shareholder Yield = Dividend Yield + 1Y Net Buyback Yield
        tsy = cur_dy + (bb_1y if bb_1y is not None else 0.0)
        tsy = max(-25.0, min(30.0, tsy))

        # DPS 5Y CAGR & consecutive increase streak
        yr_dps = {}
        for q, v in zip(all_qtrs, dps_arr):
            if v is not None and v >= 0:
                yr_dps[q[:4]] = v
        pos_yrs = sorted(y for y, v in yr_dps.items() if v > 0)
        dps_cagr = None
        streak = 0
        if len(pos_yrs) >= 2:
            y0, y1 = pos_yrs[0], pos_yrs[-1]
            span = int(y1) - int(y0)
            if span >= 1 and yr_dps[y0] > 0:
                cagr = ((yr_dps[y1] / yr_dps[y0]) ** (1.0 / span) - 1.0) * 100.0
                if -50.0 <= cagr <= 120.0:
                    dps_cagr = cagr
            # Streak: consecutive years where DPS >= prior year * 0.999 (and > 0)
            all_y = sorted(yr_dps.keys())
            for i in range(len(all_y) - 1, 0, -1):
                if yr_dps[all_y[i]] > 0 and yr_dps[all_y[i]] >= yr_dps[all_y[i - 1]] * 0.999:
                    streak += 1
                else:
                    break

        cur_dps = None
        for v in reversed(dps_arr):
            if v is not None:
                cur_dps = v
                break

        fcf_y = rv.get("fcf_y")
        lev = rv.get("lev")
        if lev is None:
            for q in reversed(all_qtrs):
                if q in qm_all and "lev" in qm_all[q]:
                    lev = qm_all[q]["lev"][1]
                    break

        fcf_cov = (fcf_y / cur_dy) if (fcf_y is not None and cur_dy >= 0.25) else None
        if fcf_cov is not None:
            fcf_cov = max(-10.0, min(30.0, fcf_cov))
        fcf_gap = (fcf_y - tsy) if fcf_y is not None else None

        # Automatic classification / trap detection
        if cur_dy >= 3.5 and (
            (fcf_y is not None and fcf_y < cur_dy * 0.85)
            or (lev is not None and lev >= 55.0)
            or (dps_cagr is not None and dps_cagr < -5.0)
        ):
            tag = "红利陷阱预警"
        elif tsy >= 3.5 and fcf_y is not None and fcf_y >= cur_dy and (fcf_gap is None or fcf_gap >= -0.5):
            tag = "现金奶牛"
        elif cur_dy >= 2.0 and streak >= 4:
            tag = "股息贵族"
        elif bb_1y is not None and bb_1y >= 2.0 and (fcf_y is None or fcf_y >= 1.5):
            tag = "回购之王"
        elif cur_dy >= 2.0:
            tag = "稳健分红"
        else:
            tag = "成长/低派息"

        # Save history shard (quarterly)
        hist_shards[mkt][code] = {
            "q": all_qtrs,
            "dps": [r2(v) for v in dps_arr],
            "dy": [r2(v) for v in dy_arr],
            "sh": [r2(v) for v in sh_arr],
        }

        # Filter out totally empty records
        if cur_dy == 0 and bb_1y is None and cur_dps is None:
            continue

        items.append({
            "c": code,
            "n": it.get("name", code),
            "m": mkt,
            "s": it.get("sector", ""),
            "mc": rv.get("mc"),
            "dy": r2(cur_dy),
            "bb1": r2(bb_1y),
            "bb5": r2(bb_5y),
            "tsy": r2(tsy),
            "dps": r2(cur_dps),
            "cagr": r2(dps_cagr),
            "stk": streak,
            "fcf_y": r2(fcf_y),
            "cov": r2(fcf_cov),
            "gap": r2(fcf_gap),
            "lev": r2(lev),
            "roe": rv.get("roe"),
            "tag": tag,
        })

    items.sort(key=lambda x: -(x["tsy"] if x["tsy"] is not None else -99))

    # Sector summaries
    sector_summary = {}
    for mk in ("ALL", "US", "HK", "A"):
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
                "med_tsy": r2(median_val([a["tsy"] for a in arr])),
                "med_dy": r2(median_val([a["dy"] for a in arr])),
                "med_bb": r2(median_val([a["bb1"] for a in arr])),
            })
        slist.sort(key=lambda x: -(x["med_tsy"] or 0))
        sector_summary[mk] = slist

    out_dir = os.path.join(REPO_ROOT, "dvd", "data")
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
    with open(os.path.join(out_dir, "dvd_snapshot.json"), "w", encoding="utf-8") as f:
        json.dump(snap, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    for mk, data in hist_shards.items():
        with open(os.path.join(out_dir, f"dvd_hist_{mk}.json"), "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    print(f"DVD built: {len(items)} stocks (US={sum(1 for x in items if x['m']=='US')}, HK={sum(1 for x in items if x['m']=='HK')}, A={sum(1 for x in items if x['m']=='A')}), asof={max_date}")
    by_c = {x["c"]: x for x in items}
    for c in ("600519.SH", "00941", "00700", "AAPL", "XOM"):
        if c in by_c:
            x = by_c[c]
            print(f"  {c:10s}: DY={x['dy']}% + BB1Y={x['bb1']}% = TSY {x['tsy']}% | FCF_Y={x['fcf_y']}% | DPS_CAGR={x['cagr']}% ({x['stk']}y) | {x['tag']}")
    for fn in ("dvd_snapshot.json", "dvd_hist_US.json", "dvd_hist_HK.json", "dvd_hist_A.json"):
        print(f"  {fn}: {os.path.getsize(os.path.join(out_dir, fn))/1024:.1f} KB")


if __name__ == "__main__":
    main()
