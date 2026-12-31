#!/usr/bin/env python3
"""
Build EEO (Earnings Estimate Overview, FY26-28 Spaghetti Chart, Analyst Dispersion & ANR Recommendations)
dataset from WorkBuddy's 5Y Bloomberg consensus tables:
  - shared/bbg_5y/ntm_consensus_5y.csv.gz  (weekly NTM EPS, StdDev, NumEst, Sales, PE)
  - shared/bbg_5y/cy_consensus_bbg.csv.gz  (monthly FY26/FY27/FY28 EPS, Sales, PE)
  - shared/bbg_5y/consensus_tp_5y.csv.gz   (weekly Target Price, Analyst Rating, Buy/Sell Recs)
  - shared/bbg_5y/prices_vol_mc_5y.csv.gz  (weekly PX_LAST for Price vs EPS & Target Price Upside)

Outputs:
  - eeo/data/eeo_index.json                (updated_at first key, searchable stock directory)
  - eeo/data/eeo_{A,HK,US}.json            (per-market sharded monthly/bi-weekly consensus trajectories)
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


def pfloat(s):
    if not s:
        return None
    try:
        v = float(s)
        return v if math.isfinite(v) else None
    except ValueError:
        return None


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

    # 1. Load weekly prices -> sample to month-end (YYYY-MM) for clean 60-month trajectories
    px_m = {}
    with gzip.open(os.path.join(bbg_dir, "prices_vol_mc_5y.csv.gz"), "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        it_i, id_i, ip_i = hdr.index("bbg_ticker"), hdr.index("date"), hdr.index("PX_LAST")
        for r in rd:
            t = r[it_i]
            if t not in needed:
                continue
            p = pfloat(r[ip_i])
            if p is not None and p > 0:
                ym = r[id_i][:7]
                dmap = px_m.setdefault(t, {})
                prev = dmap.get(ym)
                if prev is None or r[id_i] >= prev[0]:
                    dmap[ym] = (r[id_i], p)

    # 2. Load NTM consensus -> month-end map
    ntm_m = {}
    with gzip.open(os.path.join(bbg_dir, "ntm_consensus_5y.csv.gz"), "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        it_i, id_i = hdr.index("bbg_ticker"), hdr.index("date")
        ie, isd, ine, isal, ipe = (
            hdr.index("BEST_EPS"), hdr.index("BEST_EPS_STDDEV"),
            hdr.index("BEST_EPS_NUMEST"), hdr.index("BEST_SALES"), hdr.index("BEST_PE_RATIO"),
        )
        for r in rd:
            t = r[it_i]
            if t not in needed:
                continue
            ym = r[id_i][:7]
            dmap = ntm_m.setdefault(t, {})
            prev = dmap.get(ym)
            if prev is None or r[id_i] >= prev[0]:
                dmap[ym] = (r[id_i], pfloat(r[ie]), pfloat(r[isd]), pfloat(r[ine]), pfloat(r[isal]), pfloat(r[ipe]))

    # 3. Load Target Price & Analyst Ratings -> month-end map
    tp_m = {}
    with gzip.open(os.path.join(bbg_dir, "consensus_tp_5y.csv.gz"), "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        it_i, id_i = hdr.index("bbg_ticker"), hdr.index("date")
        itp, irt, ibuy, isell = (
            hdr.index("BEST_TARGET_PRICE"), hdr.index("BEST_ANALYST_RATING"),
            hdr.index("TOT_BUY_REC"), hdr.index("TOT_SELL_REC"),
        )
        for r in rd:
            t = r[it_i]
            if t not in needed:
                continue
            ym = r[id_i][:7]
            dmap = tp_m.setdefault(t, {})
            prev = dmap.get(ym)
            if prev is None or r[id_i] >= prev[0]:
                dmap[ym] = (r[id_i], pfloat(r[itp]), pfloat(r[irt]), pfloat(r[ibuy]), pfloat(r[isell]))

    # 4. Load CY26/27/28 consensus -> month-end map
    cy_m = {}
    with gzip.open(os.path.join(bbg_dir, "cy_consensus_bbg.csv.gz"), "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        it_i, id_i = hdr.index("bbg_ticker"), hdr.index("date")
        cols_cy = [
            "BEST_EPS_2026", "BEST_EPS_2027", "BEST_EPS_2028",
            "BEST_SALES_2026", "BEST_SALES_2027", "BEST_SALES_2028",
            "BEST_PE_2026", "BEST_PE_2027", "BEST_PE_2028",
        ]
        cidxs = [hdr.index(c) for c in cols_cy]
        for r in rd:
            t = r[it_i]
            if t not in needed:
                continue
            ym = r[id_i][:7]
            vals = tuple(pfloat(r[ci]) if ci < len(r) else None for ci in cidxs)
            if any(v is not None for v in vals):
                cy_m.setdefault(t, {})[ym] = vals

    shards = {"A": {}, "HK": {}, "US": {}}
    index_items = []
    max_ym = ""

    for it in uni_items:
        matched = None
        for cand in to_bbg_candidates(it):
            if cand in ntm_m and len(ntm_m[cand]) >= 6:
                matched = cand
                break
        if not matched:
            continue

        pmap = px_m.get(matched, {})
        nmap = ntm_m.get(matched, {})
        tmap = tp_m.get(matched, {})
        cmap = cy_m.get(matched, {})

        yms = sorted(set(nmap.keys()) | set(tmap.keys()) | set(cmap.keys()))
        if len(yms) < 6:
            continue
        if yms[-1] > max_ym:
            max_ym = yms[-1]

        px_s, eps_s, sd_s, ne_s, sal_s, pe_s = [], [], [], [], [], []
        tp_s, rtg_s, buy_s, sell_s = [], [], [], []
        e26, e27, e28, s26, s27, s28, pe26, pe27, pe28 = [], [], [], [], [], [], [], [], []

        for ym in yms:
            p = pmap.get(ym)
            px_s.append(round(p[1], 2) if p else None)
            n = nmap.get(ym)
            eps_s.append(round(n[1], 3) if (n and n[1] is not None) else None)
            sd_s.append(round(n[2], 3) if (n and n[2] is not None) else None)
            ne_s.append(int(round(n[3])) if (n and n[3] is not None) else None)
            sal_s.append(round(n[4], 1) if (n and n[4] is not None) else None)
            pe_s.append(round(n[5], 2) if (n and n[5] is not None and 1 <= n[5] <= 250) else None)

            tp = tmap.get(ym)
            tp_s.append(round(tp[1], 2) if (tp and tp[1] is not None) else None)
            rtg_s.append(round(tp[2], 2) if (tp and tp[2] is not None) else None)
            buy_s.append(int(round(tp[3])) if (tp and tp[3] is not None) else None)
            sell_s.append(int(round(tp[4])) if (tp and tp[4] is not None) else None)

            cy = cmap.get(ym)
            e26.append(round(cy[0], 3) if (cy and cy[0] is not None) else None)
            e27.append(round(cy[1], 3) if (cy and cy[1] is not None) else None)
            e28.append(round(cy[2], 3) if (cy and cy[2] is not None) else None)
            s26.append(round(cy[3], 1) if (cy and cy[3] is not None) else None)
            s27.append(round(cy[4], 1) if (cy and cy[4] is not None) else None)
            s28.append(round(cy[5], 1) if (cy and cy[5] is not None) else None)
            pe26.append(round(cy[6], 2) if (cy and cy[6] is not None and 1 <= cy[6] <= 250) else None)
            pe27.append(round(cy[7], 2) if (cy and cy[7] is not None and 1 <= cy[7] <= 250) else None)
            pe28.append(round(cy[8], 2) if (cy and cy[8] is not None and 1 <= cy[8] <= 250) else None)

        code = str(it["code"]).strip()
        mk = it["market"]
        shards[mk][code] = {
            "ym": yms,
            "px": px_s, "eps": eps_s, "sd": sd_s, "ne": ne_s, "sal": sal_s, "pe": pe_s,
            "tp": tp_s, "rtg": rtg_s, "buy": buy_s, "sell": sell_s,
            "e26": e26, "e27": e27, "e28": e28,
            "s26": s26, "s27": s27, "s28": s28,
            "pe26": pe26, "pe27": pe27, "pe28": pe28,
        }
        has_cy = any(v is not None for v in e26) or any(v is not None for v in e27)
        index_items.append({
            "c": code, "m": mk,
            "n": str(it.get("name") or code).strip(),
            "s": str(it.get("sector_zh") or it.get("sector") or "其他").strip(),
            "has_cy": 1 if has_cy else 0,
        })

    out_dir = os.path.join(REPO_ROOT, "eeo", "data")
    os.makedirs(out_dir, exist_ok=True)
    for mk, data in shards.items():
        sp = os.path.join(out_dir, f"eeo_{mk}.json")
        with open(sp, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        print(f"Wrote eeo_{mk}.json: {len(data)} stocks, {os.path.getsize(sp):,} B")

    meta = {
        "updated_at": datetime.now(BJT).strftime("%Y-%m-%d %H:%M"),
        "schema_version": "1.0.0",
        "asof_date": max_ym,
        "n_stocks": len(index_items),
        "counts": {mk: len(shards[mk]) for mk in ("A", "HK", "US")},
        "items": index_items,
    }
    ip = os.path.join(out_dir, "eeo_index.json")
    with open(ip, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    print(f"Built EEO index: {len(index_items)} stocks ({meta['counts']}), eeo_index.json={os.path.getsize(ip):,} B")


if __name__ == "__main__":
    main()
