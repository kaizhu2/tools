#!/usr/bin/env python3
"""
Build SEAG (Seasonality Chart) 16-year (2011-2026) semi-monthly close matrix
for Major Global/CN/HK/US Indices + all WorkBuddy universe stocks.

Outputs:
  - seag/data/seag_meta.json    (updated_at first key, periods, index & stock directory)
  - seag/data/seag_closes.bin   (Float32 little-endian [N_items x N_slots], NaN = missing)

Slot layout:
  Slot 0 = 2010-12-2H (baseline close for 2011-01-1H return)
  Slots 1..384 = 2011..2026 x 24 semi-monthly periods (Jan 1H, Jan 2H, ..., Dec 2H)
  Total = 385 Float32 values per security.
"""
import argparse
import concurrent.futures
import csv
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

START_YEAR = 2011
END_YEAR = 2026
N_YEARS = END_YEAR - START_YEAR + 1
N_SLOTS = 1 + N_YEARS * 24  # slot 0 = 2010-12-2H, then 2011-01-1H .. 2026-12-2H

INDICES = [
    # China A-share
    {"c": "000300.SH", "n": "沪深300", "m": "IDX", "s": "中国宽基", "yf": "510300.SS", "em": "1.000300"},
    {"c": "000001.SH", "n": "上证指数", "m": "IDX", "s": "中国宽基", "yf": "000001.SS", "em": "1.000001"},
    {"c": "399001.SZ", "n": "深证成指", "m": "IDX", "s": "中国宽基", "yf": "399001.SZ", "em": "0.399001"},
    {"c": "399006.SZ", "n": "创业板指", "m": "IDX", "s": "中国宽基", "yf": "159915.SZ", "em": "0.399006"},
    {"c": "000688.SH", "n": "科创50", "m": "IDX", "s": "中国宽基", "yf": "588000.SS", "em": "1.000688"},
    {"c": "000905.SH", "n": "中证500", "m": "IDX", "s": "中国宽基", "yf": "510500.SS", "em": "1.000905"},
    # Hong Kong
    {"c": "^HSI", "n": "恒生指数", "m": "IDX", "s": "港股宽基", "yf": "^HSI"},
    {"c": "^HSCE", "n": "恒生国企指数", "m": "IDX", "s": "港股宽基", "yf": "^HSCE"},
    {"c": "HSTECH", "n": "恒生科技(ETF)", "m": "IDX", "s": "港股宽基", "yf": "3033.HK", "em": "124.HSTECH"},
    # US
    {"c": "^GSPC", "n": "标普500", "m": "IDX", "s": "美股宽基", "yf": "^GSPC"},
    {"c": "^NDX", "n": "纳斯达克100", "m": "IDX", "s": "美股宽基", "yf": "^NDX"},
    {"c": "^IXIC", "n": "纳斯达克综合", "m": "IDX", "s": "美股宽基", "yf": "^IXIC"},
    {"c": "^DJI", "n": "道琼斯工业", "m": "IDX", "s": "美股宽基", "yf": "^DJI"},
    {"c": "^RUT", "n": "罗素2000", "m": "IDX", "s": "美股宽基", "yf": "^RUT"},
    {"c": "^SOX", "n": "费城半导体", "m": "IDX", "s": "美股行业", "yf": "^SOX"},
    {"c": "^VIX", "n": "VIX 恐慌指数", "m": "IDX", "s": "波动率", "yf": "^VIX"},
    # Global & Macro
    {"c": "^N225", "n": "日经225", "m": "IDX", "s": "全球宽基", "yf": "^N225"},
    {"c": "^GDAXI", "n": "德国DAX", "m": "IDX", "s": "全球宽基", "yf": "^GDAXI"},
    {"c": "GC=F", "n": "COMEX 黄金", "m": "IDX", "s": "大宗商品", "yf": "GC=F"},
    {"c": "CL=F", "n": "WTI 原油", "m": "IDX", "s": "大宗商品", "yf": "CL=F"},
    {"c": "HG=F", "n": "COMEX 铜", "m": "IDX", "s": "大宗商品", "yf": "HG=F"},
    {"c": "DX-Y.NYB", "n": "美元指数 DXY", "m": "IDX", "s": "外汇利率", "yf": "DX-Y.NYB"},
    {"c": "^TNX", "n": "美债10Y收益率", "m": "IDX", "s": "外汇利率", "yf": "^TNX"},
    {"c": "BTC-USD", "n": "比特币 BTC", "m": "IDX", "s": "加密资产", "yf": "BTC-USD"},
]


def date_to_slot(date_str):
    """Map YYYY-MM-DD to semi-monthly slot index (0 = 2010-12-2H, 1..384 = 2011..2026)."""
    y = int(date_str[0:4])
    m = int(date_str[5:7])
    d = int(date_str[8:10])
    half = 0 if d <= 15 else 1
    if y == START_YEAR - 1 and m == 12 and half == 1:
        return 0
    if y < START_YEAR or y > END_YEAR:
        return -1
    return 1 + (y - START_YEAR) * 24 + (m - 1) * 2 + half


def daily_to_slots(pairs):
    """Convert [(YYYY-MM-DD, close), ...] into N_SLOTS list keeping the latest close per half-month."""
    slots = [float("nan")] * N_SLOTS
    # pairs assumed sorted ascending by date
    for dt, px in pairs:
        if px is None or not math.isfinite(px) or px <= 0:
            continue
        idx = date_to_slot(dt)
        if 0 <= idx < N_SLOTS:
            slots[idx] = float(px)
    # Filter Yahoo Finance pre-IPO 0.005 placeholder blocks: if any valid p0 < 0.05 jumps >50x
    # to the next valid bar p1 (even across NaN gaps), mask the entire prefix 0..prev_idx to NaN.
    prev_idx = None
    for t in range(N_SLOTS):
        v = slots[t]
        if not (math.isfinite(v) and v > 0):
            continue
        if prev_idx is not None:
            p0 = slots[prev_idx]
            if math.isfinite(p0) and p0 < 0.05 and v / max(p0, 1e-9) > 50.0:
                for k in range(prev_idx + 1):
                    slots[k] = float("nan")
        prev_idx = t
    return slots


def fetch_yf(sym):
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(sym)}?range=17y&interval=1d"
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
            if len(ts) < 20:
                return None
            ind = r0.get("indicators") or {}
            adj = (ind.get("adjclose") or [{}])[0].get("adjclose")
            cls = (ind.get("quote") or [{}])[0].get("close")
            vals = adj if (adj and len(adj) == len(ts)) else cls
            if not vals:
                return None
            pairs = []
            for t, v in zip(ts, vals):
                if v is not None and math.isfinite(v) and v > 0:
                    dt = time.strftime("%Y-%m-%d", time.gmtime(t))
                    pairs.append((dt, float(v)))
            return pairs
        except Exception:
            time.sleep(0.4 * (attempt + 1))
    return None


def fetch_em(secid):
    url = (
        f"https://push2his.eastmoney.com/api/qt/stock/kline/get?secid={secid}"
        "&fields1=f1,f2,f3&fields2=f51,f53&klt=101&fqt=1&beg=20101201&end=20261231"
    )
    for attempt in range(2):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "gzip"})
            with urllib.request.urlopen(req, timeout=12) as r:
                raw = r.read()
                if r.headers.get("Content-Encoding") == "gzip":
                    raw = gzip.decompress(raw)
            kl = (json.loads(raw.decode("utf-8")).get("data") or {}).get("klines") or []
            if len(kl) < 20:
                return None
            pairs = []
            for row in kl:
                parts = row.split(",")
                if len(parts) >= 2:
                    pairs.append((parts[0], float(parts[1])))
            return pairs
        except Exception:
            time.sleep(0.6 * (attempt + 1))
    return None


def to_yf_symbol(item):
    if item.get("yf_symbol"):
        return item["yf_symbol"].replace(".SH", ".SS")
    m = item["market"]
    c = str(item["code"]).strip()
    if m == "A":
        return c.replace(".SH", ".SS")
    if m == "HK":
        try:
            return f"{int(c):04d}.HK"
        except ValueError:
            return f"{c}.HK"
    return c


def load_bbg_5y_fallback(px_path):
    """Load 5Y Bloomberg weekly closes as fallback for any stock failing Yahoo."""
    out = {}
    if not os.path.exists(px_path):
        return out
    with gzip.open(px_path, "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        it, idt, ip = hdr.index("bbg_ticker"), hdr.index("date"), hdr.index("PX_LAST")
        for r in rd:
            if len(r) <= ip or not r[ip]:
                continue
            try:
                p = float(r[ip])
            except ValueError:
                continue
            if p > 0:
                out.setdefault(r[it], []).append((r[idt], p))
    for k in out:
        out[k].sort()
    return out


def to_bbg(item):
    m = item["market"]
    c = str(item["code"]).strip()
    if m == "A":
        return f"{item.get('raw_code') or c.split('.')[0]} CH Equity"
    if m == "HK":
        try:
            return f"{int(c)} HK Equity"
        except ValueError:
            return f"{c} HK Equity"
    return f"{c} US Equity"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--wb-dir", default=os.path.join(os.path.dirname(REPO_ROOT), "wb_ref"))
    ap.add_argument("--workers", type=int, default=14)
    args = ap.parse_args()

    t0 = time.time()
    uni_path = os.path.join(args.wb_dir, "shared", "universe.json")
    px_path = os.path.join(args.wb_dir, "shared", "bbg_5y", "prices_vol_mc_5y.csv.gz")

    with open(uni_path, "r", encoding="utf-8") as f:
        uni = json.load(f)
    stocks_raw = []
    for mk in ("a", "hk", "us"):
        stocks_raw.extend(uni.get(mk, []))

    # 1. Fetch Indices (prefer EastMoney for CN indices if available, else Yahoo)
    idx_results = []
    for idx_cfg in INDICES:
        pairs = None
        if idx_cfg.get("em"):
            pairs = fetch_em(idx_cfg["em"])
        if not pairs and idx_cfg.get("yf"):
            pairs = fetch_yf(idx_cfg["yf"])
        if pairs:
            slots = daily_to_slots(pairs)
            valid = sum(1 for x in slots if math.isfinite(x))
            if valid >= 12:
                idx_results.append((idx_cfg, slots, pairs[0][0], pairs[-1][0], valid))
    print(f"Indices fetched: {len(idx_results)}/{len(INDICES)} in {time.time() - t0:.1f}s")

    # 2. Fetch all WorkBuddy stocks in parallel from Yahoo Finance
    yf_pairs_map = {}

    def worker(item):
        sym = to_yf_symbol(item)
        return item["code"], fetch_yf(sym)

    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as ex:
        for code, pairs in ex.map(worker, stocks_raw):
            if pairs:
                yf_pairs_map[code] = pairs
    print(f"Yahoo stocks fetched: {len(yf_pairs_map)}/{len(stocks_raw)} in {time.time() - t0:.1f}s")

    # 3. Fallback to 5Y Bloomberg weekly for any stock missed by Yahoo
    bbg_map = load_bbg_5y_fallback(px_path) if len(yf_pairs_map) < len(stocks_raw) else {}

    items = []
    packed_chunks = []
    asof_max = ""
    yf_ok = 0
    fb_ok = 0

    for cfg, slots, d0, d1, valid in idx_results:
        if d1 > asof_max:
            asof_max = d1
        items.append({
            "i": len(items),
            "c": cfg["c"],
            "n": cfg["n"],
            "m": "IDX",
            "s": cfg["s"],
            "d0": d0[:7],
            "d1": d1,
            "n_obs": valid,
            "src": "IDX",
        })
        packed_chunks.append(struct.pack(f"<{N_SLOTS}f", *slots))

    for st in stocks_raw:
        pairs = yf_pairs_map.get(st["code"])
        src = "YF"
        if not pairs:
            bt = to_bbg(st)
            pairs = bbg_map.get(bt) or bbg_map.get(bt.replace("-", "/"))
            src = "BBG5Y"
        if not pairs:
            continue
        slots = daily_to_slots(pairs)
        valid = sum(1 for x in slots if math.isfinite(x))
        if valid < 12:
            continue
        if src == "YF":
            yf_ok += 1
        else:
            fb_ok += 1
        if pairs[-1][0] > asof_max:
            asof_max = pairs[-1][0]
        items.append({
            "i": len(items),
            "c": str(st["code"]).strip(),
            "n": str(st.get("name") or st["code"]).strip(),
            "m": st["market"],
            "s": str(st.get("sector_zh") or st.get("sector") or "其他").strip(),
            "d0": pairs[0][0][:7],
            "d1": pairs[-1][0],
            "n_obs": valid,
            "src": src,
        })
        packed_chunks.append(struct.pack(f"<{N_SLOTS}f", *slots))

    now_bjt = datetime.now(BJT).strftime("%Y-%m-%d %H:%M")
    meta = {
        "updated_at": now_bjt,
        "schema_version": "1.0.0",
        "start_year": START_YEAR,
        "end_year": END_YEAR,
        "n_slots": N_SLOTS,
        "asof_date": asof_max,
        "n_items": len(items),
        "counts": {
            "IDX": sum(1 for x in items if x["m"] == "IDX"),
            "A": sum(1 for x in items if x["m"] == "A"),
            "HK": sum(1 for x in items if x["m"] == "HK"),
            "US": sum(1 for x in items if x["m"] == "US"),
        },
        "items": items,
    }

    out_dir = os.path.join(REPO_ROOT, "seag", "data")
    os.makedirs(out_dir, exist_ok=True)
    meta_path = os.path.join(out_dir, "seag_meta.json")
    bin_path = os.path.join(out_dir, "seag_closes.bin")

    with open(meta_path, "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    with open(bin_path, "wb") as f:
        for ch in packed_chunks:
            f.write(ch)

    print(f"Built SEAG dataset in {time.time() - t0:.1f}s: {len(items)} items ({meta['counts']}), YF={yf_ok}, BBG5Y_fallback={fb_ok}")
    print(f"seag_meta.json: {os.path.getsize(meta_path):,} bytes")
    print(f"seag_closes.bin: {os.path.getsize(bin_path):,} bytes")


if __name__ == "__main__":
    main()
