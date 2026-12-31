#!/usr/bin/env python3
"""
Build CFND Daily (1.5Y ~360 trading days) return matrix & Cross-Asset Macro returns
from Yahoo Finance daily adjusted closes so CFND supports exact Bloomberg Daily 30D/60D/90D/120D/252D
correlation alongside 5Y Weekly/Monthly.

Outputs:
  - cfnd/data/cfnd_daily_meta.json     (updated_at first key, trading dates, macro daily returns, code->row index)
  - cfnd/data/cfnd_daily_returns.bin   (Int16 little-endian [N_stocks x N_dates], unit=1bp, -32768=NaN)
"""
import argparse
import concurrent.futures
import gzip
import json
import math
import os
import struct
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone, timedelta

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BJT = timezone(timedelta(hours=8))
UA = "Mozilla/5.0 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)"
NAN_I16 = -32768

MACRO_ASSETS = [
    ("GOLD", "黄金 Gold", "GC=F"),
    ("OIL", "WTI 原油", "CL=F"),
    ("COPPER", "COMEX 铜", "HG=F"),
    ("DXY", "美元指数 DXY", "DX-Y.NYB"),
    ("US10Y", "美债10Y收益率", "^TNX"),
    ("BTC", "比特币 BTC", "BTC-USD"),
]


def fetch_yf_daily(sym):
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(sym)}?range=2y&interval=1d"
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "gzip"})
            with urllib.request.urlopen(req, timeout=14) as r:
                raw = r.read()
                if r.headers.get("Content-Encoding") == "gzip":
                    raw = gzip.decompress(raw)
            d = json.loads(raw.decode("utf-8"))
            res = (d.get("chart") or {}).get("result")
            if not res:
                return None
            r0 = res[0]
            ts = r0.get("timestamp") or []
            if len(ts) < 40:
                return None
            ind = r0.get("indicators") or {}
            adj = (ind.get("adjclose") or [{}])[0].get("adjclose")
            cls = (ind.get("quote") or [{}])[0].get("close")
            vals = adj if (adj and len(adj) == len(ts)) else cls
            if not vals:
                return None
            out = {}
            for t, v in zip(ts, vals):
                if v is not None and math.isfinite(v) and v > 0:
                    dt = time.strftime("%Y-%m-%d", time.gmtime(t))
                    out[dt] = float(v)
            return out
        except Exception:
            time.sleep(0.35 * (attempt + 1))
    return None


def to_yf_symbol(st):
    c = st["c"]
    m = st["m"]
    if m == "A":
        return c.replace(".SH", ".SS")
    if m == "HK":
        try:
            return f"{int(c):04d}.HK"
        except ValueError:
            return f"{c}.HK"
    return c


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=16)
    ap.add_argument("--days", type=int, default=360)
    args = ap.parse_args()
    t0 = time.time()

    with open(os.path.join(REPO_ROOT, "cfnd", "data", "cfnd_meta.json"), "r", encoding="utf-8") as f:
        cfnd_meta = json.load(f)
    stocks = cfnd_meta["stocks"]

    # 1. Fetch macro assets
    macro_px = {}
    for mid, mname, sym in MACRO_ASSETS:
        dmap = fetch_yf_daily(sym)
        if dmap:
            macro_px[mid] = (mname, dmap)
    print(f"Fetched {len(macro_px)}/{len(MACRO_ASSETS)} macro assets in {time.time() - t0:.1f}s")

    # 2. Fetch all WorkBuddy stocks in parallel
    stock_px = {}

    def worker(st):
        return st["c"], fetch_yf_daily(to_yf_symbol(st))

    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as ex:
        for code, dmap in ex.map(worker, stocks):
            if dmap:
                stock_px[code] = dmap
    print(f"Fetched {len(stock_px)}/{len(stocks)} stocks daily closes in {time.time() - t0:.1f}s")

    # Build unified calendar of last `args.days + 1` active dates (where >= 200 stocks traded)
    date_counts = {}
    for dmap in stock_px.values():
        for d in dmap:
            date_counts[d] = date_counts.get(d, 0) + 1
    valid_dates = sorted(d for d, cnt in date_counts.items() if cnt >= 200)
    cal_dates = valid_dates[-(args.days + 1):]
    ret_dates = cal_dates[1:]
    n_d = len(ret_dates)

    # Pack stock daily returns strictly aligned to cal_dates
    # Use stock's own consecutive trading days mapped to ret_dates (no forward-fill of returns!)
    code_to_row = {}
    chunks = []
    row_i = 0
    for st in stocks:
        dmap = stock_px.get(st["c"])
        if not dmap:
            continue
        rets = [NAN_I16] * n_d
        valid_n = 0
        prev_p = None
        for t_idx, d in enumerate(cal_dates):
            p = dmap.get(d)
            if t_idx > 0 and p is not None and prev_p is not None and prev_p > 0:
                r = (p / prev_p) - 1.0
                bp = int(round(r * 10000.0))
                if bp > 32766:
                    bp = 32766
                elif bp < -32767:
                    bp = -32767
                rets[t_idx - 1] = bp
                valid_n += 1
            if p is not None:
                prev_p = p
        if valid_n < 30:
            continue
        code_to_row[st["c"]] = row_i
        chunks.append(struct.pack(f"<{n_d}h", *rets))
        row_i += 1

    # Pack macro daily returns aligned to ret_dates
    macros_out = {}
    for mid, (mname, dmap) in macro_px.items():
        mrets = [None] * n_d
        prev_p = None
        for t_idx, d in enumerate(cal_dates):
            p = dmap.get(d)
            if t_idx > 0 and p is not None and prev_p is not None and prev_p > 0:
                mrets[t_idx - 1] = round((p / prev_p) - 1.0, 6)
            if p is not None:
                prev_p = p
        macros_out[mid] = {"name": mname, "rets": mrets}

    out_dir = os.path.join(REPO_ROOT, "cfnd", "data")
    mp = os.path.join(out_dir, "cfnd_daily_meta.json")
    bp = os.path.join(out_dir, "cfnd_daily_returns.bin")

    meta = {
        "updated_at": datetime.now(BJT).strftime("%Y-%m-%d %H:%M"),
        "schema_version": "1.0.0",
        "asof_date": ret_dates[-1],
        "start_date": ret_dates[0],
        "n_stocks": row_i,
        "n_dates": n_d,
        "scale": 10000,
        "nan_sentinel": NAN_I16,
        "dates": ret_dates,
        "code_to_row": code_to_row,
        "macros": macros_out,
    }
    with open(mp, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    with open(bp, "wb") as f:
        for ch in chunks:
            f.write(ch)

    print(f"Built CFND Daily in {time.time() - t0:.1f}s: {row_i} stocks x {n_d} trading days ({ret_dates[0]} .. {ret_dates[-1]})")
    print(f"cfnd_daily_meta.json: {os.path.getsize(mp):,} B | cfnd_daily_returns.bin: {os.path.getsize(bp):,} B")


if __name__ == "__main__":
    main()
