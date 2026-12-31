#!/usr/bin/env python3
"""
Build ERN (Earnings Analysis) 5-Year historical earnings & post-earnings price reaction dataset
from WorkBuddy's Bloomberg PIT tables:
  - shared/bbg_5y/earnings_surprise_5y.csv.gz (official ann_date, ann_time, eps_actual, eps_comp)
  - shared/bbg_5y/prices_vol_mc_5y.csv.gz     (weekly PX_LAST for T-2W .. T+4W event study)
  - shared/benchmarks_3y.json                 (market benchmark for excess return)

Outputs:
  - ern/data/ern_index.json                   (updated_at first key, searchable stock directory)
  - ern/data/ern_{A,HK,US}.json               (per-market sharded quarterly earnings & event-study arrays)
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
        if not math.isfinite(v) or abs(v) < 1e-11:
            return None
        return v
    except ValueError:
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--wb-dir", default=os.path.join(os.path.dirname(REPO_ROOT), "wb_ref"))
    args = ap.parse_args()

    bbg_dir = os.path.join(args.wb_dir, "shared", "bbg_5y")
    uni_path = os.path.join(args.wb_dir, "shared", "universe.json")
    bm_path = os.path.join(args.wb_dir, "shared", "benchmarks_3y.json")

    with open(uni_path, "r", encoding="utf-8") as f:
        uni = json.load(f)
    uni_items = []
    for mk in ("a", "hk", "us"):
        uni_items.extend(uni.get(mk, []))

    needed = set()
    for it in uni_items:
        for cand in to_bbg_candidates(it):
            needed.add(cand)

    # 1. Load weekly prices
    px_map = {}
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
                px_map.setdefault(t, []).append((r[id_i], p))
    for t in px_map:
        px_map[t].sort(key=lambda x: x[0])

    # Load benchmark daily series for excess return
    bm_map = {}
    if os.path.exists(bm_path):
        with open(bm_path, "r", encoding="utf-8") as f:
            bm = json.load(f)
        for mk in ("A", "HK", "US"):
            arr = sorted((str(x[0]), float(x[1])) for x in bm.get(mk, []) if x and x[1] is not None and float(x[1]) > 0)
            bm_map[mk] = ([x[0] for x in arr], [x[1] for x in arr])

    # 2. Load quarterly earnings rows (filter to Q1..Q4 and ann_date <= 2026-12-31)
    ern_map = {}
    future_ann = {}
    with gzip.open(os.path.join(bbg_dir, "earnings_surprise_5y.csv.gz"), "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        it_i, ip_i, id_i, itm_i, ia_i, ic_i = (
            hdr.index("bbg_ticker"), hdr.index("year_period"),
            hdr.index("ann_date"), hdr.index("ann_time"),
            hdr.index("eps_actual"), hdr.index("eps_comp"),
        )
        for r in rd:
            t = r[it_i]
            if t not in needed:
                continue
            per = r[ip_i].strip()
            ad = r[id_i].strip()
            if ad and ad > "2026-12-31":
                prev_f = future_ann.get(t)
                if prev_f is None or ad < prev_f:
                    future_ann[t] = ad
                continue
            if not ad or ad < "2019-01-01":
                continue
            if ":Q" not in per and ":S" not in per:
                continue
            act = pfloat(r[ia_i])
            comp = pfloat(r[ic_i])
            eps = comp if comp is not None else act
            if eps is None:
                continue
            ern_map.setdefault(t, []).append({
                "p": per,
                "d": ad,
                "tm": r[itm_i].strip(),
                "act": round(act, 4) if act is not None else None,
                "eps": round(eps, 4),
            })

    def lookup_bm_ret(mk, d0, d1):
        rec = bm_map.get(mk)
        if not rec:
            return None
        b_dts, b_vs = rec
        i0 = bisect.bisect_right(b_dts, d0) - 1
        i1 = bisect.bisect_right(b_dts, d1) - 1
        if i0 >= 0 and i1 > i0 and b_vs[i0] > 0:
            return ((b_vs[i1] / b_vs[i0]) - 1.0) * 100.0
        return None

    shards = {"A": {}, "HK": {}, "US": {}}
    index_items = []
    asof_max = ""

    for it in uni_items:
        matched = None
        for cand in to_bbg_candidates(it):
            if cand in ern_map and cand in px_map:
                matched = cand
                break
        if not matched:
            continue

        # Deduplicate by period, sort ascending by announcement date
        by_per = {}
        for rec in ern_map[matched]:
            by_per[rec["p"]] = rec
        q_list = sorted(by_per.values(), key=lambda x: x["d"])
        if len(q_list) < 4:
            continue

        # Compute YoY, QoQ, and SUE (standardized seasonal EPS change)
        # Map period -> eps for exact 4Q-ago YoY lookup (e.g. 2026:Q3 -> 2025:Q3)
        per_eps = {x["p"]: x["eps"] for x in q_list}
        yoy_deltas = []
        for i, q in enumerate(q_list):
            parts = q["p"].split(":")
            prev_yr_p = f"{int(parts[0]) - 1}:{parts[1]}" if len(parts) == 2 and parts[0].isdigit() else ""
            e_prev = per_eps.get(prev_yr_p)
            if e_prev is not None and abs(e_prev) > 0.01:
                q["yoy"] = round(((q["eps"] - e_prev) / abs(e_prev)) * 100.0, 1)
                q["yoy"] = max(-500.0, min(500.0, q["yoy"]))
                yoy_deltas.append(q["eps"] - e_prev)
            else:
                q["yoy"] = None
                yoy_deltas.append(None)
            if i > 0 and abs(q_list[i - 1]["eps"]) > 0.01:
                qoq = ((q["eps"] - q_list[i - 1]["eps"]) / abs(q_list[i - 1]["eps"])) * 100.0
                q["qoq"] = round(max(-500.0, min(500.0, qoq)), 1)
            else:
                q["qoq"] = None

        for i, q in enumerate(q_list):
            d_cur = yoy_deltas[i]
            if d_cur is not None:
                hist = [x for x in yoy_deltas[max(0, i - 8):i] if x is not None]
                if len(hist) >= 4:
                    mu = sum(hist) / len(hist)
                    sd = math.sqrt(sum((x - mu) ** 2 for x in hist) / (len(hist) - 1))
                    q["sue"] = round(max(-5.0, min(5.0, (d_cur - mu) / sd)), 2) if sd > 1e-6 else 0.0
                else:
                    q["sue"] = None
            else:
                q["sue"] = None

        # Align post-earnings price reactions (T-2W .. T+4W) against weekly PX_LAST
        p_recs = px_map[matched]
        p_dts = [x[0] for x in p_recs]
        p_vs = [x[1] for x in p_recs]
        mk = it["market"]

        recent = q_list[-20:]  # keep up to 20 most recent quarters
        for q in recent:
            ad = q["d"]
            if ad > asof_max:
                asof_max = ad
            # Base price = last weekly close strictly BEFORE announcement date (or <= ad - 1d)
            i_base = bisect.bisect_left(p_dts, ad) - 1
            if i_base < 0 or i_base + 1 >= len(p_dts):
                q["r1w"] = None
                q["r1m"] = None
                q["a1w"] = None
                q["path"] = None
                continue
            p0 = p_vs[i_base]
            p1w = p_vs[i_base + 1]
            r1w = round(((p1w / p0) - 1.0) * 100.0, 2)
            q["r1w"] = r1w
            q["pre1w"] = round(((p0 / p_vs[i_base - 1]) - 1.0) * 100.0, 2) if (i_base >= 1 and p_vs[i_base - 1] > 0) else None
            bm1w = lookup_bm_ret(mk, p_dts[i_base], p_dts[i_base + 1])
            q["a1w"] = round(r1w - bm1w, 2) if bm1w is not None else None

            if i_base + 4 < len(p_dts):
                q["r1m"] = round(((p_vs[i_base + 4] / p0) - 1.0) * 100.0, 2)
            else:
                q["r1m"] = None

            # Event-study path [T-2W, T-1W, T0(base=0), T+1W, T+2W, T+3W, T+4W]
            path = []
            for off in (-2, -1, 0, 1, 2, 3, 4):
                k = i_base + off
                if 0 <= k < len(p_vs):
                    path.append(round(((p_vs[k] / p0) - 1.0) * 100.0, 2))
                else:
                    path.append(None)
            q["path"] = path

        # Only keep stocks with at least 4 quarters having price reactions
        n_rx = sum(1 for q in recent if q["r1w"] is not None)
        if n_rx < 4:
            continue

        code = str(it["code"]).strip()
        shards[mk][code] = recent
        index_items.append({
            "c": code,
            "m": mk,
            "n": str(it.get("name") or code).strip(),
            "s": str(it.get("sector_zh") or it.get("sector") or "其他").strip(),
            "nq": len(recent),
            "last_d": recent[-1]["d"],
            "next_d": future_ann.get(matched),
        })

    out_dir = os.path.join(REPO_ROOT, "ern", "data")
    os.makedirs(out_dir, exist_ok=True)
    for mk, data in shards.items():
        sp = os.path.join(out_dir, f"ern_{mk}.json")
        with open(sp, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        print(f"Wrote ern_{mk}.json: {len(data)} stocks, {os.path.getsize(sp):,} B")

    now_bjt = datetime.now(BJT).strftime("%Y-%m-%d %H:%M")
    idx_meta = {
        "updated_at": now_bjt,
        "schema_version": "1.0.0",
        "asof_date": asof_max,
        "n_stocks": len(index_items),
        "counts": {mk: len(shards[mk]) for mk in ("A", "HK", "US")},
        "items": index_items,
    }
    ip = os.path.join(out_dir, "ern_index.json")
    with open(ip, "w", encoding="utf-8") as f:
        json.dump(idx_meta, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    print(f"Built ERN index: {len(index_items)} stocks ({idx_meta['counts']}), ern_index.json={os.path.getsize(ip):,} B")


if __name__ == "__main__":
    main()
