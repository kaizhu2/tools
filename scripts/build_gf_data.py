#!/usr/bin/env python3
"""
Build GF (Bloomberg Graph Fundamentals — 5Y Quarterly Fundamental & Valuation Overlay)
dataset from WorkBuddy's 5Y Bloomberg PIT tables:
  - shared/bbg_5y/prices_vol_mc_5y.csv.gz
  - shared/bbg_5y/fundamentals_5y.csv.gz
  - shared/bbg_5y/fundamentals_extra_5y.csv.gz

Outputs:
  - gf/data/gf_index.json        (updated_at first key, searchable directory + latest snapshot)
  - gf/data/gf_{A,HK,US}.json    (per-market sharded 5Y quarterly time series)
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
        return round(v, 2)
    except ValueError:
        return None


def date_to_qtr(d):
    # YYYY-MM-DD -> YYYY-Q#
    if len(d) < 7:
        return None
    y = d[:4]
    try:
        m = int(d[5:7])
    except ValueError:
        return None
    q = (m - 1) // 3 + 1
    return f"{y}-Q{q}"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--wb-dir", default=os.path.join(os.path.dirname(REPO_ROOT), "wb_ref"))
    args = ap.parse_args()

    bbg_dir = os.path.join(args.wb_dir, "shared", "bbg_5y")
    uni_path = os.path.join(args.wb_dir, "shared", "universe.json")
    with open(uni_path, "r", encoding="utf-8") as f:
        uni = json.load(f)

    uni_items = []
    for mk in ("a", "hk", "us"):
        uni_items.extend(uni.get(mk, []))

    needed = set()
    for it in uni_items:
        for cand in to_bbg_candidates(it):
            needed.add(cand)

    # 1. Quarter-end prices from prices_vol_mc_5y.csv.gz
    px_q = {}  # ticker -> {qtr: (date, px)}
    max_date = ""
    with gzip.open(os.path.join(bbg_dir, "prices_vol_mc_5y.csv.gz"), "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        it_i, id_i, ip_i = hdr.index("bbg_ticker"), hdr.index("date"), hdr.index("PX_LAST")
        for r in rd:
            t = r[it_i]
            if t not in needed:
                continue
            d = r[id_i]
            if d > max_date:
                max_date = d
            p = pfloat(r[ip_i], lo=0.0001)
            if p is None:
                continue
            q = date_to_qtr(d)
            if not q:
                continue
            qmap = px_q.setdefault(t, {})
            prev = qmap.get(q)
            if prev is None or d >= prev[0]:
                qmap[q] = (d, p)

    # 2. Fundamentals from fundamentals_5y.csv.gz (quarterly latest)
    # ticker -> {qtr: {metric: (date, val)}}
    fund_q = {}
    with gzip.open(os.path.join(bbg_dir, "fundamentals_5y.csv.gz"), "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        idx = {k: hdr.index(k) for k in hdr}
        it_i, id_i = idx["bbg_ticker"], idx["date"]
        for r in rd:
            t = r[it_i]
            if t not in needed:
                continue
            d = r[id_i]
            if d < "2021-10-01":
                continue
            q = date_to_qtr(d)
            if not q:
                continue
            qmap = fund_q.setdefault(t, {}).setdefault(q, {})

            def put(key, val):
                if val is None:
                    return
                prev = qmap.get(key)
                if prev is None or d >= prev[0]:
                    qmap[key] = (d, val)

            roe = pfloat(r[idx["RETURN_ON_EQUITY"]], -300, 300)
            if roe is None and "RETURN_COM_EQY" in idx:
                roe = pfloat(r[idx["RETURN_COM_EQY"]], -300, 300)
            roic = pfloat(r[idx["RETURN_ON_INVESTED_CAP"]], -300, 300)
            if roic is None and "RETURN_ON_INV_CAPITAL" in idx:
                roic = pfloat(r[idx["RETURN_ON_INV_CAPITAL"]], -300, 300)

            put("roe", roe)
            put("roic", roic)
            put("gm", pfloat(r[idx["GROSS_MARGIN"]], -200, 100))
            put("opm", pfloat(r[idx["OPER_MARGIN"]], -300, 100))
            put("rev_g", pfloat(r[idx["SALES_GROWTH"]], -200, 1000))
            put("ni_g", pfloat(r[idx["NET_INCOME_GROWTH"]], -300, 1000))
            put("lev", pfloat(r[idx["TOT_DEBT_TO_TOT_ASSET"]], 0, 150))
            put("pe", pfloat(r[idx["PE_RATIO"]], 0.01, 500))
            put("pb", pfloat(r[idx["PX_TO_BOOK_RATIO"]], 0.01, 200))
            put("ps", pfloat(r[idx["PX_TO_SALES_RATIO"]], 0.01, 200))

    # 3. Extra fundamentals from fundamentals_extra_5y.csv.gz
    with gzip.open(os.path.join(bbg_dir, "fundamentals_extra_5y.csv.gz"), "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        idx = {k: hdr.index(k) for k in hdr}
        it_i, id_i = idx["bbg_ticker"], idx["date"]
        for r in rd:
            t = r[it_i]
            if t not in needed:
                continue
            d = r[id_i]
            if d < "2021-10-01":
                continue
            q = date_to_qtr(d)
            if not q:
                continue
            qmap = fund_q.setdefault(t, {}).setdefault(q, {})

            def put_ex(key, val):
                if val is None:
                    return
                prev = qmap.get(key)
                if prev is None or d >= prev[0]:
                    qmap[key] = (d, val)

            if "EV_TO_T12M_EBITDA" in idx:
                put_ex("ev_eb", pfloat(r[idx["EV_TO_T12M_EBITDA"]], 0.01, 300))
            if "EQY_DVD_YLD_IND" in idx:
                put_ex("dy", pfloat(r[idx["EQY_DVD_YLD_IND"]], 0, 50))

    KEYS = ("roe", "roic", "gm", "opm", "rev_g", "ni_g", "lev", "pe", "pb", "ps", "ev_eb", "dy")
    shards = {"A": {}, "HK": {}, "US": {}}
    index_items = []

    for it in uni_items:
        code = str(it["code"]).strip()
        mkt = it["market"]
        if mkt not in shards:
            continue
        matched_t = None
        for cand in to_bbg_candidates(it):
            if cand in fund_q or cand in px_q:
                matched_t = cand
                break
        if not matched_t:
            continue

        fq = fund_q.get(matched_t, {})
        pq = px_q.get(matched_t, {})
        all_qtrs = sorted(set(fq.keys()) | set(pq.keys()))
        # Keep only quarters >= 2021-Q4
        all_qtrs = [q for q in all_qtrs if q >= "2021-Q4"]
        if len(all_qtrs) < 4:
            continue

        # Check at least 1 fundamental series has >= 2 points
        has_fund = False
        series = {k: [] for k in KEYS}
        px_arr = []
        d_arr = []
        for q in all_qtrs:
            p_entry = pq.get(q)
            px_arr.append(p_entry[1] if p_entry else None)
            d_arr.append(p_entry[0] if p_entry else q)
            qm = fq.get(q, {})
            for k in KEYS:
                v = qm[k][1] if k in qm else None
                series[k].append(v)

        for k in KEYS:
            if sum(1 for v in series[k] if v is not None) >= 2:
                has_fund = True
                break
        if not has_fund:
            continue

        # Extract latest non-null values for directory preview
        def last_val(arr):
            for v in reversed(arr):
                if v is not None:
                    return v
            return None

        rec = {"q": all_qtrs, "d": d_arr, "px": px_arr}
        for k in KEYS:
            # Only store key if it has at least 1 non-null value
            if any(v is not None for v in series[k]):
                rec[k] = series[k]

        shards[mkt][code] = rec
        index_items.append({
            "c": code,
            "n": it.get("name", code),
            "m": mkt,
            "s": it.get("sector", ""),
            "nq": len(all_qtrs),
            "px": last_val(px_arr),
            "roe": last_val(series["roe"]),
            "gm": last_val(series["gm"]),
            "rev_g": last_val(series["rev_g"]),
            "pe": last_val(series["pe"]),
            "pb": last_val(series["pb"]),
        })

    out_dir = os.path.join(REPO_ROOT, "gf", "data")
    os.makedirs(out_dir, exist_ok=True)
    now_str = datetime.now(BJT).strftime("%Y-%m-%d %H:%M")

    index_payload = {
        "updated_at": now_str,
        "asof": max_date,
        "count": len(index_items),
        "markets": {k: len(v) for k, v in shards.items()},
        "items": index_items,
    }
    with open(os.path.join(out_dir, "gf_index.json"), "w", encoding="utf-8") as f:
        json.dump(index_payload, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    for mk, data in shards.items():
        with open(os.path.join(out_dir, f"gf_{mk}.json"), "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    print(f"GF built: {len(index_items)} stocks (A={len(shards['A'])}, HK={len(shards['HK'])}, US={len(shards['US'])}), asof={max_date}")
    for fn in ("gf_index.json", "gf_A.json", "gf_HK.json", "gf_US.json"):
        sz = os.path.getsize(os.path.join(out_dir, fn)) / 1024
        print(f"  {fn}: {sz:.1f} KB")


if __name__ == "__main__":
    main()
