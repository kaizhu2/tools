#!/usr/bin/env python3
"""
Build MACRO (Bloomberg GLCO / ECST — Cross-Asset Correlation Matrix, Macro Ratios & Multi-Factor Equity Stress-Test)
dataset from:
  - Yahoo Finance v8 5Y weekly data (18 global cross-assets: equities, rates, FX, commodities, BTC, VIX)
  - hs/data/hs_meta.json + hs_prices.bin (CSI300 + 1,480+ tri-market stocks 5Y weekly prices)

Outputs:
  - macro/data/macro_data.json  (updated_at first key, cross-asset corr/ratios + 6-factor OLS stock sensitivities)
"""
import bisect
import gzip
import json
import math
import os
import struct
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta

import numpy as np

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BJT = timezone(timedelta(hours=8))
UA = "Mozilla/5.0 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)"

ASSETS = [
    ("SPX",    "^GSPC",     "标普500",    "equity", False),
    ("NDX",    "^NDX",      "纳指100",    "equity", False),
    ("HSI",    "^HSI",      "恒生指数",   "equity", False),
    ("CSI300", "000300.SH", "沪深300",    "equity", False),  # loaded from hs_prices.bin
    ("N225",   "^N225",     "日经225",    "equity", False),
    ("SX5E",   "^STOXX50E", "欧洲50",     "equity", False),
    ("US10Y",  "^TNX",      "美债10Y",    "rate",   True),   # level diff (pp)
    ("TLT",    "TLT",       "20Y美债ETF", "rate",   False),
    ("HYG",    "HYG",       "高收益债",   "rate",   False),
    ("DXY",    "DX-Y.NYB",  "美元指数",   "fx",     False),
    ("USDCNY", "CNY=X",     "美元人民币", "fx",     False),
    ("USDJPY", "JPY=X",     "美元日元",   "fx",     False),
    ("EURUSD", "EURUSD=X",  "欧元美元",   "fx",     False),
    ("GOLD",   "GC=F",      "黄金",       "cmdty",  False),
    ("SILVER", "SI=F",      "白银",       "cmdty",  False),
    ("COPPER", "HG=F",      "铜",         "cmdty",  False),
    ("WTI",    "CL=F",      "WTI原油",    "cmdty",  False),
    ("BTC",    "BTC-USD",   "比特币",     "crypto", False),
    ("VIX",    "^VIX",      "VIX恐慌",    "vol",    True),   # level diff (pts)
]

# 6 standard shock units for equity sensitivity regression
# (key, unit_shock_in_raw_diff_or_pct, label)
FACTOR_SHOCKS = [
    ("US10Y",  0.50,  True),   # +50bp = +0.50 pp
    ("DXY",    0.03,  False),  # +3%
    ("WTI",    0.10,  False),  # +10%
    ("GOLD",   0.10,  False),  # +10%
    ("COPPER", 0.10,  False),  # +10%
    ("VIX",    5.00,  True),   # +5 pts
]


def fetch_yahoo_weekly(sym):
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


def r2(v):
    return round(float(v), 2) if (v is not None and math.isfinite(v)) else None


def nearest(dates, dmap, target_d):
    if not dates:
        return None
    pos = bisect.bisect_right(dates, target_d) - 1
    if pos < 0:
        return None
    return dmap[dates[pos]]


def main():
    # 1. Load hs_meta.json + hs_prices.bin (gives master weekly calendar + CSI300 + 1,487 stocks)
    meta = json.load(open(os.path.join(REPO_ROOT, "hs", "data", "hs_meta.json"), "r", encoding="utf-8"))
    n_items = meta["n_items"]
    n_dates = meta["n_dates"]
    hs_dates = meta["dates"]
    raw_bytes = open(os.path.join(REPO_ROOT, "hs", "data", "hs_prices.bin"), "rb").read()
    hs_mat = np.frombuffer(raw_bytes, dtype="<f4").reshape((n_items, n_dates))

    # 2. Fetch 18 Yahoo cross-assets in parallel
    y_syms = [a[1] for a in ASSETS if a[0] != "CSI300"]
    y_raw = {}
    with ThreadPoolExecutor(max_workers=10) as ex:
        for sym, dmap in ex.map(fetch_yahoo_weekly, y_syms):
            y_raw[sym] = dmap
            print(f"  Yahoo {sym:12s}: {len(dmap)} wks")

    # Align all 19 assets onto hs_dates (exact 264 weekly calendar)
    asset_px = {}
    csi_item = next((it for it in meta["items"] if it["c"] == "000300.SH"), None)
    for key, sym, name, grp, is_lvl in ASSETS:
        if key == "CSI300" and csi_item is not None:
            arr = hs_mat[csi_item["i"]].astype(float)
            asset_px[key] = [None if (math.isnan(v) or v <= 0) else float(v) for v in arr]
        else:
            dmap = y_raw.get(sym, {})
            ds = sorted(dmap.keys())
            asset_px[key] = [nearest(ds, dmap, d) for d in hs_dates]

    # Compute weekly changes matrix (pct return for prices, level diff for US10Y & VIX)
    keys = [a[0] for a in ASSETS]
    is_lvl_map = {a[0]: a[4] for a in ASSETS}
    n_a = len(keys)
    chg_mat = np.full((n_a, n_dates - 1), np.nan, dtype=np.float64)
    for ai, k in enumerate(keys):
        arr = asset_px[k]
        lvl = is_lvl_map[k]
        for t in range(1, n_dates):
            a, b = arr[t - 1], arr[t]
            if a is not None and b is not None and a > 0 and b > 0:
                chg_mat[ai, t - 1] = (b - a) if lvl else (b / a - 1.0)

    # 3. Precompute 4 rolling correlation matrices (13W, 26W, 52W, 156W)
    corr_mats = {}
    for label, win in (("3m", 13), ("6m", 26), ("1y", 52), ("3y", 156)):
        sub = chg_mat[:, -win:]
        mat = []
        for i in range(n_a):
            row = []
            for j in range(n_a):
                if i == j:
                    row.append(1.0)
                    continue
                mask = np.isfinite(sub[i]) & np.isfinite(sub[j])
                if mask.sum() < 8:
                    row.append(None)
                else:
                    xi, xj = sub[i, mask], sub[j, mask]
                    s1, s2 = xi.std(), xj.std()
                    if s1 < 1e-10 or s2 < 1e-10:
                        row.append(0.0)
                    else:
                        c = float(np.corrcoef(xi, xj)[0, 1])
                        row.append(round(c, 2) if math.isfinite(c) else None)
            mat.append(row)
        corr_mats[label] = mat

    # 4. Compute 5Y Macro Ratios + 26W rolling Stock-Bond correlation (SPX vs TLT)
    spx_i, tlt_i = keys.index("SPX"), keys.index("TLT")
    sb_corr = [None] * n_dates
    for t in range(26, n_dates):
        xi = chg_mat[spx_i, t - 26:t]
        xj = chg_mat[tlt_i, t - 26:t]
        mask = np.isfinite(xi) & np.isfinite(xj)
        if mask.sum() >= 15:
            c = float(np.corrcoef(xi[mask], xj[mask])[0, 1])
            sb_corr[t] = round(c, 2) if math.isfinite(c) else None

    cu_au = []
    au_ag = []
    au_oil = []
    spx_au = []
    for t in range(n_dates):
        cu, au, ag, oil, spx = asset_px["COPPER"][t], asset_px["GOLD"][t], asset_px["SILVER"][t], asset_px["WTI"][t], asset_px["SPX"][t]
        cu_au.append(r2(cu / au * 1000.0) if (cu and au and au > 0) else None)
        au_ag.append(r2(au / ag) if (au and ag and ag > 0) else None)
        au_oil.append(r2(au / oil) if (au and oil and oil > 0) else None)
        spx_au.append(r2(spx / au) if (spx and au and au > 0) else None)

    # Latest KPI snapshot for the 6 headline macro indicators
    def last_and_chg(k, is_bp=False):
        arr = asset_px[k]
        cur = arr[-1]
        prev4 = arr[-5] if len(arr) >= 5 else None
        if cur is None or prev4 is None:
            return r2(cur), None
        chg = round((cur - prev4) * 100) if is_bp else round((cur / prev4 - 1.0) * 100.0, 2)
        return r2(cur), chg

    kpis = {
        "us10y": last_and_chg("US10Y", is_bp=True),
        "dxy": last_and_chg("DXY"),
        "wti": last_and_chg("WTI"),
        "gold": last_and_chg("GOLD"),
        "cu_au": (cu_au[-1], r2(cu_au[-1] - cu_au[-5]) if (cu_au[-1] and cu_au[-5]) else None),
        "sb_corr": (sb_corr[-1], r2(sb_corr[-1] - sb_corr[-5]) if (sb_corr[-1] is not None and sb_corr[-5] is not None) else None),
    }

    # 5. Multivariate Ridge-OLS 6-Factor Macro Sensitivity for all ~1,487 stocks (trailing 156W = 3Y)
    win_reg = 156
    f_indices = [keys.index(f[0]) for f in FACTOR_SHOCKS]
    f_units = np.array([f[1] for f in FACTOR_SHOCKS], dtype=np.float64)
    X_full = chg_mat[f_indices, -win_reg:].T  # (156, 6)
    # Normalize each factor column by its unit shock so OLS coef directly = % stock response per unit shock!
    X_scaled = X_full / f_units[None, :]

    stock_betas = []
    for it in meta["items"]:
        mkt = it.get("m")
        if mkt not in ("US", "HK", "A"):
            continue
        p = hs_mat[it["i"]].astype(np.float64)
        p_win = p[-(win_reg + 1):]
        y = np.full(win_reg, np.nan, dtype=np.float64)
        for t in range(win_reg):
            a, b = p_win[t], p_win[t + 1]
            if np.isfinite(a) and np.isfinite(b) and a > 0 and b > 0:
                ret = (b / a - 1.0) * 100.0  # in %
                if abs(ret) < 60.0:
                    y[t] = ret

        mask = np.isfinite(y) & np.all(np.isfinite(X_scaled), axis=1)
        n_obs = int(mask.sum())
        if n_obs < 30:
            continue
        Xm = X_scaled[mask]
        ym = y[mask]
        # Center X and y (intercept removed cleanly)
        Xc = Xm - Xm.mean(axis=0)
        yc = ym - ym.mean()
        # Ridge regression (X^T X + lam * I)^-1 X^T y (lam = 0.08 keeps multi-collinear shocks stable)
        xtx = Xc.T @ Xc + 0.08 * np.eye(6)
        xty = Xc.T @ yc
        try:
            coef = np.linalg.solve(xtx, xty)
        except np.linalg.LinAlgError:
            continue
        pred = Xc @ coef
        ss_tot = float(np.sum(yc ** 2))
        ss_res = float(np.sum((yc - pred) ** 2))
        r2_pct = round(max(0.0, min(100.0, (1.0 - ss_res / ss_tot) * 100.0)), 1) if ss_tot > 1e-8 else 0.0

        # Bound each unit-shock sensitivity cleanly to [-25, +25] %
        b_list = [round(max(-25.0, min(25.0, float(v))), 2) for v in coef]
        stock_betas.append({
            "c": it["c"],
            "n": it["n"],
            "m": mkt,
            "s": it.get("s", ""),
            "b": b_list,   # [US10Y(+50bp), DXY(+3%), WTI(+10%), GOLD(+10%), COPPER(+10%), VIX(+5pt)]
            "r2": r2_pct,
            "n_w": n_obs,
        })

    # Compute per-market sector average sensitivities
    sector_betas = {}
    for mk in ("ALL", "US", "HK", "A"):
        sub = stock_betas if mk == "ALL" else [x for x in stock_betas if x["m"] == mk]
        smap = {}
        for x in sub:
            if x["s"]:
                smap.setdefault(x["s"], []).append(x["b"])
        slist = []
        for sn, mat_b in sorted(smap.items()):
            arr = np.array(mat_b)
            slist.append({
                "s": sn,
                "n": len(mat_b),
                "b": [round(float(v), 2) for v in np.median(arr, axis=0)],
            })
        sector_betas[mk] = slist

    out_dir = os.path.join(REPO_ROOT, "macro", "data")
    os.makedirs(out_dir, exist_ok=True)
    now_str = datetime.now(BJT).strftime("%Y-%m-%d %H:%M")

    # Downsample 5Y ratio series every 2nd week (~132 pts) for fast rendering, keeping latest
    step_idx = list(range(0, n_dates, 2))
    if step_idx[-1] != n_dates - 1:
        step_idx.append(n_dates - 1)

    payload = {
        "updated_at": now_str,
        "schema_version": "1.0.0",
        "asof": hs_dates[-1],
        "assets": [{"k": a[0], "n": a[2], "g": a[3]} for a in ASSETS],
        "kpis": kpis,
        "corr": corr_mats,
        "ratios": {
            "d": [hs_dates[i] for i in step_idx],
            "cu_au": [cu_au[i] for i in step_idx],
            "us10y": [r2(asset_px["US10Y"][i]) for i in step_idx],
            "au_ag": [au_ag[i] for i in step_idx],
            "au_oil": [au_oil[i] for i in step_idx],
            "spx_au": [spx_au[i] for i in step_idx],
            "sb_corr": [sb_corr[i] for i in step_idx],
        },
        "factor_meta": [
            {"k": "US10Y",  "l": "美债 10Y",   "unit": "bp", "step": 50},
            {"k": "DXY",    "l": "美元指数",   "unit": "%",  "step": 3},
            {"k": "WTI",    "l": "WTI 原油",   "unit": "%",  "step": 10},
            {"k": "GOLD",   "l": "COMEX 黄金", "unit": "%",  "step": 10},
            {"k": "COPPER", "l": "COMEX 铜",   "unit": "%",  "step": 10},
            {"k": "VIX",    "l": "VIX 恐慌",   "unit": "pt", "step": 5},
        ],
        "sector_betas": sector_betas,
        "count": len(stock_betas),
        "stocks": stock_betas,
    }
    out_p = os.path.join(out_dir, "macro_data.json")
    with open(out_p, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    print(f"MACRO built: {len(stock_betas)} stocks regressed, asof={hs_dates[-1]}, SB_Corr={sb_corr[-1]}")
    # Print top 3 US beneficiaries of +10% WTI Oil as sanity check
    oil_top = sorted([x for x in stock_betas if x["m"] == "US"], key=lambda x: -x["b"][2])[:3]
    print("  Sanity check — Top 3 US +10% Oil beneficiaries:", [(x["c"], x["n"], f"{x['b'][2]:+.2f}%", f"R2={x['r2']}%") for x in oil_top])
    print(f"  macro_data.json: {os.path.getsize(out_p)/1024:.1f} KB")


if __name__ == "__main__":
    main()
