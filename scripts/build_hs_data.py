#!/usr/bin/env python3
"""
Build HS (Historical Spread) 5-Year Bloomberg PIT weekly close matrix
for all WorkBuddy A/HK/US stocks + 3 major benchmarks (CSI300, HSI, SPX500).

Outputs:
  - hs/data/hs_meta.json     (updated_at first key, dates, items directory)
  - hs/data/hs_prices.bin    (Float32 little-endian [N_items x N_dates], NaN = missing)
"""
import argparse
import bisect
import csv
import gzip
import json
import math
import os
import struct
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


def align_bm(bm_series, dates):
    if not bm_series:
        return [float("nan")] * len(dates)
    s = sorted((str(x[0]), float(x[1])) for x in bm_series if x and x[1] is not None and float(x[1]) > 0)
    b_dates = [x[0] for x in s]
    b_vals = [x[1] for x in s]
    out = []
    for d in dates:
        idx = bisect.bisect_right(b_dates, d) - 1
        if idx >= 0:
            gap = (datetime.strptime(d, "%Y-%m-%d") - datetime.strptime(b_dates[idx], "%Y-%m-%d")).days
            if gap <= 10:
                out.append(b_vals[idx])
                continue
        out.append(float("nan"))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--wb-dir", default=os.path.join(os.path.dirname(REPO_ROOT), "wb_ref"))
    args = ap.parse_args()

    uni_path = os.path.join(args.wb_dir, "shared", "universe.json")
    px_path = os.path.join(args.wb_dir, "shared", "bbg_5y", "prices_vol_mc_5y.csv.gz")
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

    px_map = {}
    all_dates = set()
    with gzip.open(px_path, "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        it_i, id_i, ip_i = hdr.index("bbg_ticker"), hdr.index("date"), hdr.index("PX_LAST")
        iv_i = hdr.index("PX_VOLUME") if "PX_VOLUME" in hdr else -1
        _last_px = {}
        for r in rd:
            t = r[it_i]
            if t not in needed or not r[ip_i]:
                continue
            try:
                p = float(r[ip_i])
            except ValueError:
                continue
            if not math.isfinite(p) or p < 1.0:
                continue
            v_ok = True
            if iv_i >= 0 and len(r) > iv_i:
                try:
                    v_val = float(r[iv_i]) if r[iv_i] else 0.0
                    v_ok = math.isfinite(v_val) and v_val > 0
                except ValueError:
                    v_ok = False
            if t in _last_px and p == _last_px[t] and not v_ok:
                continue
            _last_px[t] = p
            d = r[id_i]
            all_dates.add(d)
            px_map.setdefault(t, {})[d] = p

    dates = sorted(all_dates)
    n_d = len(dates)
    d2i = {d: i for i, d in enumerate(dates)}

    items = []
    chunks = []

    # Add 3 core benchmarks first (daily benchmarks_3y.json + 5Y macro_factors_5y backfill for early dates)
    mf_bm = {}
    mf_path = os.path.join(args.wb_dir, "shared", "bbg_5y", "macro_factors_5y.csv.gz")
    if os.path.exists(mf_path):
        try:
            with gzip.open(mf_path, "rt", encoding="utf-8") as f:
                rd = csv.reader(f)
                hdr = next(rd)
                it_i, id_i, ip_i = hdr.index("bbg_ticker"), hdr.index("date"), hdr.index("PX_LAST")
                for r in rd:
                    t = r[it_i]
                    if t in ("SHSZ300 Index", "SPX Index") and r[ip_i]:
                        try:
                            v = float(r[ip_i])
                            if math.isfinite(v) and v > 0:
                                mf_bm.setdefault(t, []).append([r[id_i], v])
                        except ValueError:
                            pass
        except Exception:
            pass

    if os.path.exists(bm_path) or mf_bm:
        bm = json.load(open(bm_path, "r", encoding="utf-8")) if os.path.exists(bm_path) else {}
        bm_defs = [
            ("000300.SH", "沪深300", "IDX", "中国宽基", "A", "SHSZ300 Index"),
            ("^HSI", "恒生指数", "IDX", "港股宽基", "HK", None),
            ("^GSPC", "标普500", "IDX", "美股宽基", "US", None),
        ]
        for code, name, mkt, sec, bkey, mf_key in bm_defs:
            primary = bm.get(bkey, [])
            # Backfill dates strictly before primary starts using exact BBG macro_factors_5y (e.g. CSI300 2021-12..2023-03)
            merged_series = list(primary)
            if mf_key and mf_key in mf_bm:
                first_p = min((str(x[0]) for x in primary if x and x[1] is not None), default="9999-99-99")
                for dt, val in mf_bm[mf_key]:
                    if dt < first_p:
                        merged_series.append([dt, val])
            arr = align_bm(merged_series, dates)
            valid = sum(1 for x in arr if math.isfinite(x))
            if valid >= 20:
                items.append({"i": len(items), "c": code, "n": name, "m": mkt, "s": sec})
                chunks.append(struct.pack(f"<{n_d}f", *arr))

    for it in uni_items:
        matched = None
        for cand in to_bbg_candidates(it):
            if cand in px_map and len(px_map[cand]) >= 20:
                matched = cand
                break
        if not matched:
            continue
        arr = [float("nan")] * n_d
        for d, p in px_map[matched].items():
            arr[d2i[d]] = p
        items.append({
            "i": len(items),
            "c": str(it["code"]).strip(),
            "n": str(it.get("name") or it["code"]).strip(),
            "m": it["market"],
            "s": str(it.get("sector_zh") or it.get("sector") or "其他").strip(),
        })
        chunks.append(struct.pack(f"<{n_d}f", *arr))

    now_bjt = datetime.now(BJT).strftime("%Y-%m-%d %H:%M")
    meta = {
        "updated_at": now_bjt,
        "schema_version": "1.0.0",
        "asof_date": dates[-1],
        "start_date": dates[0],
        "n_dates": n_d,
        "n_items": len(items),
        "dates": dates,
        "items": items,
    }

    out_dir = os.path.join(REPO_ROOT, "hs", "data")
    os.makedirs(out_dir, exist_ok=True)
    mp = os.path.join(out_dir, "hs_meta.json")
    bp = os.path.join(out_dir, "hs_prices.bin")
    with open(mp, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    with open(bp, "wb") as f:
        for ch in chunks:
            f.write(ch)


    # Also align 5Y PIT BEST_PE_RATIO -> hs/data/hs_pe.bin (exact same [N_items x N_dates] layout)
    ntm_path = os.path.join(args.wb_dir, "shared", "bbg_5y", "ntm_consensus_5y.csv.gz")
    pe_raw = {}
    if os.path.exists(ntm_path):
        with gzip.open(ntm_path, "rt", encoding="utf-8") as f:
            rd = csv.reader(f)
            hdr = next(rd)
            it_i, id_i, ipe = hdr.index("bbg_ticker"), hdr.index("date"), hdr.index("BEST_PE_RATIO")
            for r in rd:
                t = r[it_i]
                if t not in needed or not r[ipe]:
                    continue
                try:
                    v = float(r[ipe])
                except ValueError:
                    continue
                if math.isfinite(v) and 1.0 <= v <= 250.0:
                    pe_raw.setdefault(t, []).append((r[id_i], v))
        for t in pe_raw:
            pe_raw[t].sort(key=lambda x: x[0])

    pe_chunks = []
    for it_out in items:
        if it_out["m"] == "IDX":
            pe_chunks.append(struct.pack(f"<{n_d}f", *([float("nan")] * n_d)))
            continue
        matched_pe = None
        for cand in to_bbg_candidates({"code": it_out["c"], "market": it_out["m"]}):
            if cand in pe_raw:
                matched_pe = cand
                break
        if not matched_pe:
            pe_chunks.append(struct.pack(f"<{n_d}f", *([float("nan")] * n_d)))
            continue
        recs = pe_raw[matched_pe]
        arr_pe = [float("nan")] * n_d
        p = 0
        m = len(recs)
        last_v = float("nan")
        for ti, d in enumerate(dates):
            while p < m and recs[p][0] <= d:
                last_v = recs[p][1]
                p += 1
            arr_pe[ti] = last_v
        pe_chunks.append(struct.pack(f"<{n_d}f", *arr_pe))
    pe_bp = os.path.join(out_dir, "hs_pe.bin")
    with open(pe_bp, "wb") as f:
        for ch in pe_chunks:
            f.write(ch)
    print(f"hs_pe.bin: {os.path.getsize(pe_bp):,} B")

    print(f"Built HS dataset: {len(items)} items x {n_d} weeks ({dates[0]} .. {dates[-1]})")
    print(f"hs_meta.json: {os.path.getsize(mp):,} B | hs_prices.bin: {os.path.getsize(bp):,} B")


if __name__ == "__main__":
    main()
