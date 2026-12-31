#!/usr/bin/env python3
"""
Build FXC (Bloomberg FXC — Global 9x9 FX Cross-Rate Matrix, Currency Strength & Carry/Vol Radar)
dataset from Yahoo Finance v8 daily FX pairs (5Y history).

All 9 major currencies (USD, EUR, JPY, GBP, CNY, HKD, AUD, CHF, CAD) are normalized to USD-per-1-unit
(usd_val[ccy]) so every cross rate BASE/QUOTE = usd_val[BASE] / usd_val[QUOTE] is 100% arbitrage-free.

Outputs:
  - fxc/data/fxc_data.json  (updated_at first key, 9x9 matrices across 6 windows + 5Y weekly series)
"""
import bisect
import gzip
import json
import math
import os
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BJT = timezone(timedelta(hours=8))
UA = "Mozilla/5.0 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)"

# (code, name, yahoo_sym, quote_is_usd_per_ccy, policy_rate_pct_ref)
CCYS = [
    ("USD", "美元",   None,       True,  4.15),
    ("EUR", "欧元",   "EURUSD=X", True,  2.50),
    ("JPY", "日元",   "JPY=X",    False, 0.75),
    ("GBP", "英镑",   "GBPUSD=X", True,  4.00),
    ("CNY", "人民币", "CNY=X",    False, 1.50),
    ("HKD", "港元",   "HKD=X",    False, 4.10),
    ("AUD", "澳元",   "AUDUSD=X", True,  3.85),
    ("CHF", "瑞郎",   "CHF=X",    False, 0.50),
    ("CAD", "加元",   "CAD=X",    False, 2.75),
]


def fetch_yf_daily(sym):
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.request.quote(sym)}?range=5y&interval=1d"
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "gzip"})
            with urllib.request.urlopen(req, timeout=18) as resp:
                raw = resp.read()
                if resp.headers.get("Content-Encoding") == "gzip":
                    raw = gzip.decompress(raw)
            j = json.loads(raw.decode("utf-8"))
            res = j["chart"]["result"][0]
            ts = res.get("timestamp", [])
            cl = res["indicators"]["quote"][0]["close"]
            out = {}
            for t, c in zip(ts, cl):
                if c is None or not math.isfinite(c) or c <= 0:
                    continue
                d = datetime.fromtimestamp(t, tz=timezone.utc).strftime("%Y-%m-%d")
                out[d] = float(c)
            return sym, out
        except Exception:
            if attempt == 2:
                return sym, {}
    return sym, {}


def nearest(dates, dmap, target_d):
    if not dates:
        return None
    pos = bisect.bisect_right(dates, target_d) - 1
    if pos < 0:
        return None
    return dmap[dates[pos]]


def main():
    syms = [c[2] for c in CCYS if c[2]]
    raw = {}
    with ThreadPoolExecutor(max_workers=8) as ex:
        for sym, dmap in ex.map(fetch_yf_daily, syms):
            raw[sym] = dmap
            print(f"  FX {sym:10s}: {len(dmap)} daily bars")

    # Convert each currency to USD value of 1 unit of currency
    usd_val = {}
    all_dates = set()
    for code, name, sym, is_direct, rate in CCYS:
        if code == "USD":
            continue
        dm = raw.get(sym, {})
        all_dates.update(dm.keys())
        usd_val[code] = {d: (v if is_direct else 1.0 / v) for d, v in dm.items() if v > 0}

    master_dates = sorted(all_dates)
    asof = master_dates[-1]
    usd_val["USD"] = {d: 1.0 for d in master_dates}
    d_lists = {c[0]: sorted(usd_val[c[0]].keys()) for c in CCYS}

    def shift_d(days):
        return (datetime.strptime(asof, "%Y-%m-%d") - timedelta(days=days)).strftime("%Y-%m-%d")

    ytd_base = f"{int(asof[:4]) - 1}-12-31"
    prev_1d = master_dates[-2] if len(master_dates) >= 2 else shift_d(1)
    win_dates = {
        "1d": prev_1d,
        "1w": shift_d(7),
        "1m": shift_d(30),
        "3m": shift_d(90),
        "ytd": ytd_base,
        "1y": shift_d(365),
    }

    # Build spot & multi-window % change 9x9 matrices
    codes = [c[0] for c in CCYS]
    spot_mat = []
    chg_mats = {w: [] for w in win_dates}

    for b in codes:
        s_row = []
        vb_now = nearest(d_lists[b], usd_val[b], asof)
        for q in codes:
            vq_now = nearest(d_lists[q], usd_val[q], asof)
            if b == q:
                s_row.append(1.0)
            else:
                rate = vb_now / vq_now
                dec = 2 if q == "JPY" else 4
                s_row.append(round(rate, dec))
        spot_mat.append(s_row)

        for w, td in win_dates.items():
            w_row = []
            vb_old = nearest(d_lists[b], usd_val[b], td)
            for q in codes:
                if b == q:
                    w_row.append(0.0)
                else:
                    vq_now = nearest(d_lists[q], usd_val[q], asof)
                    vq_old = nearest(d_lists[q], usd_val[q], td)
                    r_now = vb_now / vq_now
                    r_old = vb_old / vq_old
                    w_row.append(round((r_now / r_old - 1.0) * 100.0, 2))
            chg_mats[w].append(w_row)

    # Equal-weight currency strength index (average % change vs all other 8 currencies) + 30D vol & Carry
    strength = []
    for i, (code, name, sym, is_direct, pol_rate) in enumerate(CCYS):
        row = {"c": code, "n": name, "rate": pol_rate}
        for w in win_dates:
            others = [chg_mats[w][i][j] for j in range(len(codes)) if j != i]
            row[w] = round(sum(others) / len(others), 2)
        # 30D annualized realized vol vs USD (or vs basket for USD)
        recent = master_dates[-32:]
        lrs = []
        for k in range(1, len(recent)):
            if code == "USD":
                # USD vs EUR proxy for vol
                v0 = nearest(d_lists["EUR"], usd_val["EUR"], recent[k - 1])
                v1 = nearest(d_lists["EUR"], usd_val["EUR"], recent[k])
            else:
                v0 = nearest(d_lists[code], usd_val[code], recent[k - 1])
                v1 = nearest(d_lists[code], usd_val[code], recent[k])
            if v0 and v1 and v0 > 0 and v1 > 0:
                lrs.append(math.log(v1 / v0))
        if len(lrs) >= 10:
            mu = sum(lrs) / len(lrs)
            var = sum((x - mu) ** 2 for x in lrs) / (len(lrs) - 1)
            vol = round(math.sqrt(var * 252.0) * 100.0, 2)
        else:
            vol = None
        row["vol30"] = vol
        # Carry-to-Vol vs JPY (classic funding currency)
        jpy_rate = 0.75
        row["carry_jpy"] = round(pol_rate - jpy_rate, 2)
        row["c2v"] = round((pol_rate - jpy_rate) / max(2.0, vol), 2) if vol else None
        strength.append(row)

    # 5Y weekly usd_val series (~260 pts) so browser can plot ANY of the 72 cross pairs dynamically!
    by_wk = {}
    for d in master_dates:
        dt = datetime.strptime(d, "%Y-%m-%d")
        by_wk[dt.strftime("%G-W%V")] = d
    wk_dates = sorted(by_wk.values())
    if wk_dates[-1] != asof:
        wk_dates.append(asof)

    hist_usd = {}
    for code, *_ in CCYS:
        hist_usd[code] = [round(nearest(d_lists[code], usd_val[code], d), 6) for d in wk_dates]

    out_dir = os.path.join(REPO_ROOT, "fxc", "data")
    os.makedirs(out_dir, exist_ok=True)
    now_str = datetime.now(BJT).strftime("%Y-%m-%d %H:%M")

    payload = {
        "updated_at": now_str,
        "schema_version": "1.0.0",
        "asof": asof,
        "ccys": [{"c": c[0], "n": c[1], "rate": c[4]} for c in CCYS],
        "spot": spot_mat,
        "chg": chg_mats,
        "strength": strength,
        "hist": {"d": wk_dates, "u": hist_usd},
    }
    out_p = os.path.join(out_dir, "fxc_data.json")
    with open(out_p, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    print(f"FXC built: asof={asof}, 9x9 matrix + {len(wk_dates)} weekly pts, size={os.path.getsize(out_p)/1024:.1f} KB")
    print("  1M Currency Strength:", [(x["c"], f"{x['1m']:+.2f}%") for x in sorted(strength, key=lambda r: -r["1m"])])


if __name__ == "__main__":
    main()
