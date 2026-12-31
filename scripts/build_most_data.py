#!/usr/bin/env python3
"""
Build MOST (Bloomberg Most Active, Relative Volume RVOL, Liquidity Concentration & Tape-Reading Scanner)
dataset from WorkBuddy's 5Y PIT price/volume/turnover table:
  - shared/bbg_5y/prices_vol_mc_5y.csv.gz

Outputs:
  - most/data/most_snapshot.json       (updated_at first key, cross-sectional tape + market concentration 5Y series)
  - most/data/most_hist_{US,HK,A}.json (sharded 5Y monthly/bi-weekly price, turnover & turnover-rate history)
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

DEFAULT_FX = {"USDCNY": 6.7017, "USDHKD": 7.8263}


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


def classify_vp(rvol, r1w):
    if rvol is None or r1w is None:
        return "正常"
    if rvol >= 1.5 and r1w >= 3.0:
        return "放量突破"
    if rvol >= 1.5 and r1w <= -3.0:
        return "放量下杀"
    if rvol >= 1.8 and abs(r1w) < 2.0:
        return "放量滞涨"
    if rvol <= 0.75 and r1w >= 3.0:
        return "缩量上涨"
    if rvol <= 0.60 and abs(r1w) < 2.0:
        return "地量企稳"
    return "正常"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--wb-dir", default=os.path.join(os.path.dirname(REPO_ROOT), "wb_ref"))
    args = ap.parse_args()

    bbg_dir = os.path.join(args.wb_dir, "shared", "bbg_5y")
    uni = json.load(open(os.path.join(args.wb_dir, "shared", "universe.json"), "r", encoding="utf-8"))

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
    for it in uni_items:
        for cand in to_bbg_candidates(it):
            needed.add(cand)

    # Load 5Y weekly prices, market cap (local M), turnover (local)
    raw_map = {}
    max_date = ""
    with gzip.open(os.path.join(bbg_dir, "prices_vol_mc_5y.csv.gz"), "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        i_t, i_d = hdr.index("bbg_ticker"), hdr.index("date")
        i_p, i_mc, i_to = hdr.index("PX_LAST"), hdr.index("CUR_MKT_CAP"), hdr.index("TURNOVER")
        for r in rd:
            t = r[i_t]
            if t not in needed:
                continue
            d = r[i_d]
            if d > max_date:
                max_date = d
            p = pfloat(r[i_p], lo=0.0001)
            to = pfloat(r[i_to], lo=0.0)
            mc = pfloat(r[i_mc], lo=0.01)
            if p is None:
                continue
            raw_map.setdefault(t, []).append((d, p, mc, to))

    for t in raw_map:
        raw_map[t].sort(key=lambda x: x[0])

    # Track market-wide weekly total turnover & Top-20 concentration over 5Y
    # mkt -> {date: list of turnover_usd_m}
    mkt_date_to = {"US": {}, "HK": {}, "A": {}}

    items = []
    hist_shards = {"US": {}, "HK": {}, "A": {}}

    for it in uni_items:
        code = str(it["code"]).strip()
        mkt = it["market"]
        if mkt not in mkt_date_to:
            continue
        matched_t = None
        for cand in to_bbg_candidates(it):
            if cand in raw_map:
                matched_t = cand
                break
        if not matched_t:
            continue
        rows = raw_map[matched_t]
        if len(rows) < 12 or rows[-1][0] < "2026-06-01":
            continue

        fx_div = 1.0 if mkt == "US" else (fx["USDHKD"] if mkt == "HK" else fx["USDCNY"])

        # Convert weekly turnover to USD Millions & compute weekly turnover rate (%)
        tos_usd = []
        tr_arr = []
        for d, p, mc, to in rows:
            to_m = (to / fx_div / 1e6) if (to is not None and to > 0) else None
            tos_usd.append(to_m)
            if to_m is not None:
                mkt_date_to[mkt].setdefault(d, []).append(to_m)
            if to is not None and mc is not None and mc > 0:
                # annualized turnover % = (weekly turnover / (mc * 1e6)) * 52 * 100
                tr = min(2000.0, (to / (mc * 1e6)) * 5200.0)
                tr_arr.append(round(tr, 1))
            else:
                tr_arr.append(None)

        cur_d, cur_px, cur_mc, _ = rows[-1]
        cur_to = tos_usd[-1]
        if cur_to is None or cur_to <= 0:
            continue

        # 1W and 4W returns
        r1w = round((rows[-1][1] / rows[-2][1] - 1.0) * 100.0, 2) if rows[-2][1] > 0 else None
        r1m = round((rows[-1][1] / rows[max(0, len(rows) - 5)][1] - 1.0) * 100.0, 2) if len(rows) >= 5 and rows[-5][1] > 0 else None

        # 52W average weekly turnover (excluding latest week for clean RVOL)
        win52 = [v for v in tos_usd[max(0, len(tos_usd) - 53):-1] if v is not None and v > 0]
        avg52 = (sum(win52) / len(win52)) if len(win52) >= 8 else None
        rvol = round(min(20.0, cur_to / avg52), 2) if (avg52 and avg52 > 0) else None

        win4 = [v for v in tos_usd[-4:] if v is not None and v > 0]
        avg4 = (sum(win4) / len(win4)) if win4 else None
        rvol4 = round(min(20.0, avg4 / avg52), 2) if (avg4 and avg52 and avg52 > 0) else None

        # 5Y turnover percentile
        all_to = sorted(v for v in tos_usd if v is not None and v > 0)
        to_p5y = round((bisect.bisect_right(all_to, cur_to) / len(all_to)) * 100.0, 1) if all_to else None

        # Amihud illiquidity: |r1w %| per $100M weekly turnover (lower = deeper liquidity)
        amihud = round(abs(r1w) / (cur_to / 100.0), 3) if (r1w is not None and cur_to > 0.1) else None
        if amihud is not None and amihud > 500:
            amihud = 500.0

        mc_usd_b = round(cur_mc / fx_div / 1000.0, 2) if cur_mc else None
        vp_tag = classify_vp(rvol, r1w)

        # Downsample history to month-end (~60 pts) + last 8 weekly points for recent tape detail
        by_ym = {}
        for idx_r in range(len(rows) - 8):
            d = rows[idx_r][0]
            by_ym[d[:7]] = (d, round(rows[idx_r][1], 2), r2(tos_usd[idx_r]), tr_arr[idx_r])
        hpts = [by_ym[k] for k in sorted(by_ym.keys())]
        for idx_r in range(max(0, len(rows) - 8), len(rows)):
            hpts.append((rows[idx_r][0], round(rows[idx_r][1], 2), r2(tos_usd[idx_r]), tr_arr[idx_r]))

        hist_shards[mkt][code] = {
            "d": [x[0] for x in hpts],
            "px": [x[1] for x in hpts],
            "to": [x[2] for x in hpts],
            "tr": [x[3] for x in hpts],
            "avg52": r2(avg52),
        }

        items.append({
            "c": code,
            "n": it.get("name", code),
            "m": mkt,
            "s": it.get("sector", ""),
            "px": round(cur_px, 2),
            "mc": mc_usd_b,
            "to": r2(cur_to),
            "adt": r2(cur_to / 5.0),
            "rvol": rvol,
            "rvol4": rvol4,
            "p5y": to_p5y,
            "tr": tr_arr[-1],
            "r1w": r1w,
            "r1m": r1m,
            "ami": amihud,
            "vp": vp_tag,
        })

    items.sort(key=lambda x: -(x["to"] or 0))

    # Build 5Y monthly liquidity concentration series per market (total $B + Top 20 share %)
    conc_series = {}
    for mk in ("US", "HK", "A"):
        dmap = mkt_date_to[mk]
        by_ym = {}
        for d in sorted(dmap.keys()):
            arr = sorted(dmap[d], reverse=True)
            tot_m = sum(arr)
            if tot_m <= 0 or len(arr) < 30:
                continue
            top20_pct = sum(arr[:20]) / tot_m * 100.0
            by_ym[d[:7]] = (d, round(tot_m / 1000.0, 1), round(top20_pct, 1))
        pts = [by_ym[k] for k in sorted(by_ym.keys())]
        conc_series[mk] = {
            "d": [p[0] for p in pts],
            "tot_b": [p[1] for p in pts],
            "top20": [p[2] for p in pts],
        }

    # Sector liquidity summary per market
    sector_summary = {}
    for mk in ("ALL", "US", "HK", "A"):
        sub = items if mk == "ALL" else [x for x in items if x["m"] == mk]
        smap = {}
        for x in sub:
            if x["s"]:
                smap.setdefault(x["s"], []).append(x)
        tot_all = sum(x["to"] or 0 for x in sub) or 1.0
        slist = []
        for sn, arr in smap.items():
            sto = sum(a["to"] or 0 for a in arr)
            rvs = sorted(a["rvol"] for a in arr if a["rvol"] is not None)
            slist.append({
                "s": sn,
                "n": len(arr),
                "to_b": round(sto / 1000.0, 2),
                "share": round(sto / tot_all * 100.0, 1),
                "med_rvol": rvs[len(rvs) // 2] if rvs else 1.0,
            })
        slist.sort(key=lambda x: -x["to_b"])
        sector_summary[mk] = slist

    out_dir = os.path.join(REPO_ROOT, "most", "data")
    os.makedirs(out_dir, exist_ok=True)
    now_str = datetime.now(BJT).strftime("%Y-%m-%d %H:%M")

    snap = {
        "updated_at": now_str,
        "schema_version": "1.0.0",
        "asof": max_date,
        "count": len(items),
        "markets": {k: len(v) for k, v in hist_shards.items()},
        "conc": conc_series,
        "sector_summary": sector_summary,
        "items": items,
    }
    with open(os.path.join(out_dir, "most_snapshot.json"), "w", encoding="utf-8") as f:
        json.dump(snap, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    for mk, data in hist_shards.items():
        with open(os.path.join(out_dir, f"most_hist_{mk}.json"), "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    print(f"MOST built: {len(items)} stocks (US={len(hist_shards['US'])}, HK={len(hist_shards['HK'])}, A={len(hist_shards['A'])}), asof={max_date}")
    print("  Top 3 Most Active:", [(x["c"], x["n"], f"${x['to']}M", f"RVOL={x['rvol']}x", x["vp"]) for x in items[:3]])
    for fn in ("most_snapshot.json", "most_hist_US.json", "most_hist_HK.json", "most_hist_A.json"):
        print(f"  {fn}: {os.path.getsize(os.path.join(out_dir, fn))/1024:.1f} KB")


if __name__ == "__main__":
    main()
