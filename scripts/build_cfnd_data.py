#!/usr/bin/env python3
"""
Build CFND (Correlation Finder) 5Y weekly return matrix & metadata
from WorkBuddy's shared/universe.json, shared/bbg_5y/prices_vol_mc_5y.csv.gz,
and shared/benchmarks_3y.json.

Outputs:
  - cfnd/data/cfnd_meta.json     (metadata, dates, stock directory, benchmark returns)
  - cfnd/data/cfnd_returns.bin   (Int16 little-endian [N_stocks x N_ret_dates], unit = 1bp = 0.0001, -32768 = NaN)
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
NAN_I16 = -32768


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
        if "." in c:
            cands.append(f"{c.replace('.', '/')} US Equity")
    return cands


def build_benchmark_returns(bm_series, dates):
    """Align daily benchmark series [[date, close], ...] to weekly `dates` and return weekly returns (len = len(dates)-1)."""
    if not bm_series:
        return [None] * (len(dates) - 1)
    bm_sorted = sorted((str(x[0]), float(x[1])) for x in bm_series if x and x[1] is not None and float(x[1]) > 0)
    bm_dates = [x[0] for x in bm_sorted]
    bm_vals = [x[1] for x in bm_sorted]
    aligned_px = []
    for d in dates:
        idx = bisect.bisect_right(bm_dates, d) - 1
        if idx >= 0:
            # Check gap <= 10 calendar days
            d0 = datetime.strptime(bm_dates[idx], "%Y-%m-%d")
            d1 = datetime.strptime(d, "%Y-%m-%d")
            if (d1 - d0).days <= 10:
                aligned_px.append(bm_vals[idx])
                continue
        aligned_px.append(None)

    rets = []
    for t in range(1, len(aligned_px)):
        p0, p1 = aligned_px[t - 1], aligned_px[t]
        if p0 and p1 and p0 > 0:
            rets.append(round((p1 / p0) - 1.0, 6))
        else:
            rets.append(None)
    return rets


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--wb-dir", default=os.path.join(os.path.dirname(REPO_ROOT), "wb_ref"),
                    help="Path containing shared/universe.json, shared/bbg_5y/prices_vol_mc_5y.csv.gz, shared/benchmarks_3y.json")
    ap.add_argument("--min-obs", type=int, default=12, help="Minimum valid weekly returns per stock")
    args = ap.parse_args()

    uni_path = os.path.join(args.wb_dir, "shared", "universe.json")
    px_path = os.path.join(args.wb_dir, "shared", "bbg_5y", "prices_vol_mc_5y.csv.gz")
    bm_path = os.path.join(args.wb_dir, "shared", "benchmarks_3y.json")

    with open(uni_path, "r", encoding="utf-8") as f:
        uni = json.load(f)

    universe_items = []
    for m_key in ("a", "hk", "us"):
        universe_items.extend(uni.get(m_key, []))

    # Build lookup of needed bbg tickers
    needed_bbg = set()
    for it in universe_items:
        for cand in to_bbg_candidates(it):
            needed_bbg.add(cand)

    # Read 5Y weekly prices
    px_by_ticker = {}
    all_dates = set()
    with gzip.open(px_path, "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        idx_t = hdr.index("bbg_ticker")
        idx_d = hdr.index("date")
        idx_p = hdr.index("PX_LAST")
        idx_v = hdr.index("PX_VOLUME") if "PX_VOLUME" in hdr else -1
        _last_px = {}
        for r in rd:
            if len(r) <= idx_p:
                continue
            t = r[idx_t]
            if t not in needed_bbg:
                continue
            p_str = r[idx_p]
            if not p_str:
                continue
            try:
                p = float(p_str)
            except ValueError:
                continue
            if not math.isfinite(p) or p < 1.0:
                continue
            v_ok = True
            if idx_v >= 0 and len(r) > idx_v:
                try:
                    v_val = float(r[idx_v]) if r[idx_v] else 0.0
                    v_ok = math.isfinite(v_val) and v_val > 0
                except ValueError:
                    v_ok = False
            if t in _last_px and p == _last_px[t] and not v_ok:
                continue
            _last_px[t] = p
            d = r[idx_d]
            all_dates.add(d)
            dmap = px_by_ticker.get(t)
            if dmap is None:
                dmap = {}
                px_by_ticker[t] = dmap
            dmap[d] = p

    dates = sorted(all_dates)
    ret_dates = dates[1:]
    n_ret = len(ret_dates)
    date_to_idx = {d: i for i, d in enumerate(dates)}

    stocks = []
    packed_chunks = []
    extreme_count = 0

    for it in universe_items:
        matched_bbg = None
        for cand in to_bbg_candidates(it):
            if cand in px_by_ticker:
                matched_bbg = cand
                break
        if not matched_bbg:
            continue

        dmap = px_by_ticker[matched_bbg]
        # Build dense price array aligned to `dates`
        px_arr = [None] * len(dates)
        for d, p in dmap.items():
            idx = date_to_idx.get(d)
            if idx is not None:
                px_arr[idx] = p

        # Compute weekly simple returns
        rets = [NAN_I16] * n_ret
        valid_rets = []
        for t in range(1, len(dates)):
            p0 = px_arr[t - 1]
            p1 = px_arr[t]
            if p0 is not None and p1 is not None and p0 > 0:
                r = (p1 / p0) - 1.0
                if abs(r) > 1.5:
                    extreme_count += 1
                bp = int(round(r * 10000.0))
                if bp > 32766:
                    bp = 32766
                elif bp < -32767:
                    bp = -32767
                rets[t - 1] = bp
                valid_rets.append(r)

        if len(valid_rets) < args.min_obs:
            continue

        # Latest price & 1Y (52W) stats
        last_px = None
        last_idx = -1
        for t in range(len(dates) - 1, -1, -1):
            if px_arr[t] is not None:
                last_px = px_arr[t]
                last_idx = t
                break

        r1y = None
        if last_idx >= 52 and px_arr[last_idx - 52] and last_px:
            r1y = round(((last_px / px_arr[last_idx - 52]) - 1.0) * 100.0, 2)

        # Trailing 52W annualized volatility
        tail_52 = [rets[t] / 10000.0 for t in range(max(0, n_ret - 52), n_ret) if rets[t] != NAN_I16]
        vol1y = None
        if len(tail_52) >= 12:
            mu = sum(tail_52) / len(tail_52)
            var = sum((x - mu) ** 2 for x in tail_52) / (len(tail_52) - 1)
            vol1y = round(math.sqrt(var * 52.0) * 100.0, 2)

        idx_out = len(stocks)
        stocks.append({
            "i": idx_out,
            "c": str(it["code"]).strip(),
            "m": it["market"],
            "n": str(it.get("name") or it["code"]).strip(),
            "s": str(it.get("sector_zh") or it.get("sector") or "其他").strip(),
            "bbg": matched_bbg,
            "px": round(last_px, 3) if last_px is not None else None,
            "r1y": r1y,
            "vol1y": vol1y,
            "n_obs": len(valid_rets),
        })
        packed_chunks.append(struct.pack(f"<{n_ret}h", *rets))

    # Build aligned benchmarks
    benchmarks = {}
    if os.path.exists(bm_path):
        with open(bm_path, "r", encoding="utf-8") as f:
            bm = json.load(f)
        bm_names = {"A": "沪深300", "HK": "恒生指数", "US": "标普500"}
        for mk, nm in bm_names.items():
            benchmarks[mk] = {
                "name": nm,
                "rets": build_benchmark_returns(bm.get(mk, []), dates),
            }

    now_bjt = datetime.now(BJT).strftime("%Y-%m-%d %H:%M")
    meta = {
        "updated_at": now_bjt,
        "schema_version": "1.0.0",
        "source": "WorkBuddy 5Y Bloomberg PIT Weekly Prices",
        "asof_date": dates[-1] if dates else "",
        "start_date": dates[0] if dates else "",
        "freq": "weekly",
        "scale": 10000,
        "nan_sentinel": NAN_I16,
        "n_stocks": len(stocks),
        "n_dates": n_ret,
        "counts": {
            "A": sum(1 for x in stocks if x["m"] == "A"),
            "HK": sum(1 for x in stocks if x["m"] == "HK"),
            "US": sum(1 for x in stocks if x["m"] == "US"),
        },
        "dates": ret_dates,
        "benchmarks": benchmarks,
        "stocks": stocks,
    }

    out_dir = os.path.join(REPO_ROOT, "cfnd", "data")
    os.makedirs(out_dir, exist_ok=True)
    meta_path = os.path.join(out_dir, "cfnd_meta.json")
    bin_path = os.path.join(out_dir, "cfnd_returns.bin")

    with open(meta_path, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    with open(bin_path, "wb") as f:
        for ch in packed_chunks:
            f.write(ch)

    print(f"Built CFND dataset: {len(stocks)} stocks ({meta['counts']}), {n_ret} weekly returns ({dates[0]} .. {dates[-1]})")
    print(f"Extreme weekly returns (|r|>150%): {extreme_count}")
    print(f"cfnd_meta.json: {os.path.getsize(meta_path):,} bytes")
    print(f"cfnd_returns.bin: {os.path.getsize(bin_path):,} bytes")


if __name__ == "__main__":
    main()
