#!/usr/bin/env python3
"""
Build HVG IV/Skew supplement (30D ATM Implied Vol, 90-110 Skew, Put/Call Ratio)
strictly aligned to hs/data/hs_meta.json's 264 weekly dates from Bloomberg's
shared/bbg_5y/options_iv_skew_5y.csv.gz.

Outputs:
  - hvg/data/hvg_iv_meta.json  (updated_at first key, map of code -> {i, iv30, skew, pcr, iv_pct})
  - hvg/data/hvg_iv.bin        (Float32 [N_opt_stocks x N_dates], NaN = missing)
"""
import argparse
import csv
import gzip
import json
import math
import os
import struct
from datetime import datetime, timezone, timedelta

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BJT = timezone(timedelta(hours=8))


def to_bbg_candidates(code, mkt):
    cands = []
    if mkt == "A":
        cands.append(f"{code.split('.')[0]} CH Equity")
    elif mkt == "HK":
        try:
            cands.append(f"{int(code)} HK Equity")
        except ValueError:
            cands.append(f"{code.lstrip('0')} HK Equity")
    elif mkt == "US":
        cands.append(f"{code} US Equity")
        if "-" in code:
            cands.append(f"{code.replace('-', '/')} US Equity")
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

    with open(os.path.join(REPO_ROOT, "hs", "data", "hs_meta.json"), "r", encoding="utf-8") as f:
        hs_meta = json.load(f)
    dates = hs_meta["dates"]
    n_d = len(dates)
    d2i = {d: i for i, d in enumerate(dates)}

    iv_path = os.path.join(args.wb_dir, "shared", "bbg_5y", "options_iv_skew_5y.csv.gz")
    iv_raw = {}
    with gzip.open(iv_path, "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        it_i = hdr.index("bbg_ticker")
        id_i = hdr.index("date")
        i100 = hdr.index("30DAY_IMPVOL_100.0%MNY_DF")
        i90 = hdr.index("30DAY_IMPVOL_90.0%MNY_DF")
        i110 = hdr.index("30DAY_IMPVOL_110.0%MNY_DF")
        ipcr = hdr.index("PUT_CALL_VOLUME_RATIO_CUR_DAY")
        for r in rd:
            t = r[it_i]
            iv100 = pfloat(r[i100])
            if iv100 is None or iv100 <= 1.0 or iv100 > 300.0:
                continue
            iv_raw.setdefault(t, []).append((r[id_i], iv100, pfloat(r[i90]), pfloat(r[i110]), pfloat(r[ipcr])))

    for t in iv_raw:
        iv_raw[t].sort(key=lambda x: x[0])

    # Align to weekly dates (matching exact date or within <= 5 days prior)
    dt_objs = [datetime.strptime(d, "%Y-%m-%d") for d in dates]
    by_code = {}
    chunks = []
    idx_out = 0

    for it in hs_meta["items"]:
        if it["m"] == "IDX":
            continue
        matched = None
        for cand in to_bbg_candidates(it["c"], it["m"]):
            if cand in iv_raw and len(iv_raw[cand]) >= 12:
                matched = cand
                break
        if not matched:
            continue

        recs = iv_raw[matched]
        arr = [float("nan")] * n_d
        p = 0
        m = len(recs)
        last_rec = None
        for ti, d in enumerate(dates):
            while p < m and recs[p][0] <= d:
                last_rec = recs[p]
                p += 1
            if last_rec is not None:
                gap = (dt_objs[ti] - datetime.strptime(last_rec[0], "%Y-%m-%d")).days
                if gap <= 7:
                    arr[ti] = last_rec[1]

        valid = [x for x in arr if math.isfinite(x)]
        if len(valid) < 12:
            continue

        latest = recs[-1]
        cur_iv = latest[1]
        iv_pct = round((sum(1 for x in valid if x <= cur_iv) / len(valid)) * 100.0, 1)
        skew = round(latest[2] - latest[3], 2) if (latest[2] is not None and latest[3] is not None) else None
        pcr = round(latest[4], 2) if latest[4] is not None else None

        by_code[it["c"]] = {
            "i": idx_out,
            "iv30": round(cur_iv, 1),
            "iv_pct": iv_pct,
            "skew": skew,
            "pcr": pcr,
            "asof": latest[0],
        }
        chunks.append(struct.pack(f"<{n_d}f", *arr))
        idx_out += 1

    out_dir = os.path.join(REPO_ROOT, "hvg", "data")
    os.makedirs(out_dir, exist_ok=True)
    mp = os.path.join(out_dir, "hvg_iv_meta.json")
    bp = os.path.join(out_dir, "hvg_iv.bin")

    meta = {
        "updated_at": datetime.now(BJT).strftime("%Y-%m-%d %H:%M"),
        "schema_version": "1.0.0",
        "n_dates": n_d,
        "n_stocks": idx_out,
        "by_code": by_code,
    }
    with open(mp, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    with open(bp, "wb") as f:
        for ch in chunks:
            f.write(ch)

    print(f"Built HVG IV dataset: {idx_out} optionable stocks x {n_d} weeks")
    print(f"hvg_iv_meta.json: {os.path.getsize(mp):,} B | hvg_iv.bin: {os.path.getsize(bp):,} B")


if __name__ == "__main__":
    main()
