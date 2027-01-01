#!/usr/bin/env python3
"""
Build FTW (Factors to Watch) 5-Year strict PIT quintile factor backtest & monitor
across WorkBuddy's A-share, HK, US, and ALL universes and every GICS/WorkBuddy sector.

Strict PIT Rules:
  - At each weekly rebalance date t, only factor observations with date <= dates[t]
    (and ann_date <= dates[t] for earnings surprise) are used.
  - Quintiles Q1 (highest exposure) .. Q5 (lowest exposure) are formed cross-sectionally
    within each (Market, Sector) slice, and realized equal-weight returns are measured on t -> t+1.
  - Zero look-ahead bias; extreme single-week stock returns clipped to [-80%, +150%] to prevent
    IPO debut-week distortions in equal-weight quintile averages.

Outputs:
  - ftw/data/ftw_index.json            (updated_at first key, markets, sectors, factor catalog)
  - ftw/data/ftw_{ALL,A,HK,US}.json    (per-market sharded PIT quintile returns, curves & Q1/Q5 stocks)
"""
import argparse
import bisect
import csv
import gzip
import json
import math
import os
import time
from datetime import datetime, timezone, timedelta

import numpy as np

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BJT = timezone(timedelta(hours=8))

FACTORS = [
    {"id": "growth", "style": "Growth", "zh": "成长", "driver": "营收与净利润增速复合 (Sales & NI Growth)", "desc": "营业收入同比增速与净利润同比增速横截面等权 Z-Score。"},
    {"id": "size", "style": "Size", "zh": "市值", "driver": "总市值 (Market Capitalization)", "desc": "对数总市值 ln(CUR_MKT_CAP)，Q1 为大盘股、Q5 为小盘股。"},
    {"id": "liquidity", "style": "Trade Activity", "zh": "流动性", "driver": "4周换手率 (4W Turnover / MktCap)", "desc": "近 4 周平均周成交额/总市值，衡量交易活跃度与筹码换手。"},
    {"id": "momentum", "style": "Momentum", "zh": "动量", "driver": "12M-1M 价格动量 (52W ex-4W)", "desc": "过去 52 周剔除最近 4 周的累计收益率，经典中长期趋势因子。"},
    {"id": "revisions", "style": "Revisions", "zh": "盈利上修", "driver": "3M EPS 一致预期上修率 (NTM EPS Rev)", "desc": "过去 13 周 Bloomberg 一致预期 NTM EPS 变化率。"},
    {"id": "multifactor", "style": "Multi-Factor", "zh": "综合多因子", "driver": "五维风格复合分 (Q+V+M+R+G)", "desc": "质量、价值、动量、盈利上修与成长五大核心因子等权复合。"},
    {"id": "fcf_yield", "style": "Capital Return", "zh": "现金流收益", "driver": "自由现金流收益率 (FCF Yield)", "desc": "TTM 自由现金流 / 总市值，衡量内生造血与股东回报潜力。"},
    {"id": "quality", "style": "Quality", "zh": "质量", "driver": "盈利能力与稳健度 (ROE+ROIC+OPM-Lev)", "desc": "ROE、ROIC、营业利润率与低资产负债率四维等权 Z-Score。"},
    {"id": "low_vol", "style": "Volatility", "zh": "低波动", "driver": "26周低波动率 (Inverse 26W Realized Vol)", "desc": "近 26 周周收益率年化波动率的相反数，Q1 为最低波动标的。"},
    {"id": "value", "style": "Value", "zh": "价值", "driver": "盈利/账面/营收收益率 (EY+BP+SP)", "desc": "倒数 PE、倒数 PB 与倒数 PS 三维估值收益率等权复合。"},
    {"id": "short_int", "style": "Short Interest", "zh": "沽空/回补", "driver": "沽空比例 / 回补天数 (SI / SFC Short)", "desc": "美股 SI Ratio/Float 与港股 SFC 淡仓占比，Q1 为最高沽空拥挤度。"},
    {"id": "dividends", "style": "Dividends", "zh": "股息率", "driver": "预期/滚动股息率 (Dividend Yield)", "desc": "Bloomberg 预期股息率 EQY_DVD_YLD_IND（缺失时回退 12M 股息/股价）。"},
    {"id": "surprise", "style": "Earnings Surprise", "zh": "业绩超预期", "driver": "最新季报 EPS 超预期幅度 (PIT 95D)", "desc": "严格按公告日 ann_date<=t 对齐的最近 95 天季报 EPS 超预期比例。"},
]

HORIZONS = [
    ("1w", 1),
    ("1m", 4),
    ("3m", 13),
    ("ytd", None),
    ("1y", 52),
    ("3y", 156),
    ("5y", 260),
]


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
        return math.nan
    try:
        v = float(s)
        return v if math.isfinite(v) else math.nan
    except ValueError:
        return math.nan


def load_pit_series(path, needed_bbg, cols, date_col="date", ticker_col="bbg_ticker"):
    """Load PIT rows into {bbg: (sorted_dates, [col_arrays...])}."""
    raw = {}
    with gzip.open(path, "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        it = hdr.index(ticker_col)
        id_ = hdr.index(date_col)
        cidxs = [hdr.index(c) for c in cols]
        for r in rd:
            if len(r) <= id_:
                continue
            t = r[it]
            if t not in needed_bbg:
                continue
            dt = r[id_]
            if not dt:
                continue
            vals = tuple(pfloat(r[ci]) if ci < len(r) else math.nan for ci in cidxs)
            raw.setdefault(t, []).append((dt, vals))
    out = {}
    for t, rows in raw.items():
        rows.sort(key=lambda x: x[0])
        dts = [x[0] for x in rows]
        vs = [x[1] for x in rows]
        out[t] = (dts, vs)
    return out


def align_pit_to_dates(pit_map, bbg_list, dates, n_cols, max_age_days=None):
    """Align PIT series to weekly `dates` -> shape [N_stocks, N_dates, n_cols] float32."""
    n_s = len(bbg_list)
    n_d = len(dates)
    arr = np.full((n_s, n_d, n_cols), np.nan, dtype=np.float32)
    dt_objs = [datetime.strptime(d, "%Y-%m-%d") for d in dates] if max_age_days else None

    for si, bbg in enumerate(bbg_list):
        rec = pit_map.get(bbg)
        if not rec:
            continue
        dts, vs = rec
        # Forward-fill per column strictly PIT (<= dates[t])
        last_valid = [math.nan] * n_cols
        last_dt = [None] * n_cols
        p = 0
        m = len(dts)
        for ti, d in enumerate(dates):
            while p < m and dts[p] <= d:
                row = vs[p]
                for ci in range(n_cols):
                    if math.isfinite(row[ci]):
                        last_valid[ci] = row[ci]
                        if max_age_days:
                            last_dt[ci] = dts[p]
                p += 1
            for ci in range(n_cols):
                v = last_valid[ci]
                if math.isfinite(v):
                    if max_age_days and last_dt[ci]:
                        age = (dt_objs[ti] - datetime.strptime(last_dt[ci], "%Y-%m-%d")).days
                        if age > max_age_days:
                            continue
                    arr[si, ti, ci] = v
    return arr


def cs_zscore(mat):
    """Cross-sectional rank-normal / winsorized Z-score per date column [N_stocks, N_dates]."""
    out = np.full_like(mat, np.nan, dtype=np.float32)
    for t in range(mat.shape[1]):
        col = mat[:, t]
        mask = np.isfinite(col)
        if mask.sum() < 10:
            continue
        v = col[mask]
        lo, hi = np.percentile(v, [2, 98])
        vc = np.clip(v, lo, hi)
        mu = vc.mean()
        sd = vc.std()
        if sd > 1e-9:
            out[mask, t] = (vc - mu) / sd
    return out


def mean_ignore_nan(mats):
    stack = np.stack(mats, axis=0)
    with np.errstate(invalid="ignore"):
        cnt = np.isfinite(stack).sum(axis=0)
        s = np.nansum(stack, axis=0)
        res = np.where(cnt > 0, s / np.maximum(cnt, 1), np.nan)
    return res.astype(np.float32)


def compute_slice_metrics(q_rets, ew_rets, dates, ytd_idx):
    """
    q_rets: shape [5, T] weekly returns for Q1..Q5 (t -> t+1)
    ew_rets: shape [T] weekly equal-weight universe returns
    Returns summary metrics for LO (Q1..Q5 Total & Active) and LS (Q1-Q5), plus compact curves.
    """
    T = len(ew_rets)

    def compound(r, start_i):
        sl = r[max(0, start_i):]
        sl = sl[np.isfinite(sl)]
        if len(sl) == 0:
            return None
        val = float(np.prod(1.0 + sl) - 1.0) * 100.0
        return round(val, 2)

    def sharpe_mdd(r):
        sl = r[np.isfinite(r)]
        if len(sl) < 20:
            return None, None
        mu = float(sl.mean())
        sd = float(sl.std(ddof=1))
        sh = round((mu / sd) * math.sqrt(52.0), 2) if sd > 1e-9 else None
        nav = np.cumprod(1.0 + sl)
        peak = np.maximum.accumulate(nav)
        dd = (nav / peak) - 1.0
        mdd = round(float(dd.min()) * 100.0, 2)
        return sh, mdd

    def build_horizons(r):
        out = {}
        for hk, n_w in HORIZONS:
            s_i = ytd_idx if hk == "ytd" else max(0, T - n_w)
            out[hk] = compound(r, s_i)
        sh, mdd = sharpe_mdd(r)
        out["sharpe"] = sh
        out["mdd"] = mdd
        return out

    ew_m = build_horizons(ew_rets)
    q_total = [build_horizons(q_rets[q]) for q in range(5)]
    q_active = []
    for q in range(5):
        qa = build_horizons(q_rets[q] - ew_rets)
        # Align with Bloomberg FTW: Active Return for each horizon = Total(Q) - Total(EW)
        for hk, _ in HORIZONS:
            if q_total[q].get(hk) is not None and ew_m.get(hk) is not None:
                qa[hk] = round(q_total[q][hk] - ew_m[hk], 2)
        q_active.append(qa)
    ls_rets = q_rets[0] - q_rets[4]
    ls_m = build_horizons(ls_rets)

    # Compact weekly curves (Int16 bps or 2-decimal cumulative nav indexed to 100)
    def to_nav(r):
        nav = []
        v = 100.0
        for x in r:
            if math.isfinite(x):
                v *= (1.0 + float(x))
            nav.append(round(v, 2))
        return nav

    return {
        "ew": ew_m,
        "q_tot": q_total,
        "q_act": q_active,
        "ls": ls_m,
        "nav_q": [to_nav(q_rets[q]) for q in range(5)],
        "nav_ls": to_nav(ls_rets),
        "nav_ew": to_nav(ew_rets),
        "ls_w": [round(float(x) * 100.0, 2) if math.isfinite(x) else None for x in ls_rets],
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--wb-dir", default=os.path.join(os.path.dirname(REPO_ROOT), "wb_ref"))
    args = ap.parse_args()
    t0 = time.time()

    bbg_dir = os.path.join(args.wb_dir, "shared", "bbg_5y")
    uni_path = os.path.join(args.wb_dir, "shared", "universe.json")
    with open(uni_path, "r", encoding="utf-8") as f:
        uni = json.load(f)

    uni_items = []
    for mk in ("a", "hk", "us"):
        uni_items.extend(uni.get(mk, []))

    needed_bbg = set()
    for it in uni_items:
        for cand in to_bbg_candidates(it):
            needed_bbg.add(cand)

    # 1. Load weekly prices, volume, mktcap, turnover
    px_map = {}
    all_dates = set()
    with gzip.open(os.path.join(bbg_dir, "prices_vol_mc_5y.csv.gz"), "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        it_i = hdr.index("bbg_ticker")
        id_i = hdr.index("date")
        ip_i = hdr.index("PX_LAST")
        iv_i = hdr.index("PX_VOLUME") if "PX_VOLUME" in hdr else -1
        im_i = hdr.index("CUR_MKT_CAP")
        ito_i = hdr.index("TURNOVER")
        _last_px = {}
        for r in rd:
            t = r[it_i]
            if t not in needed_bbg:
                continue
            p = pfloat(r[ip_i])
            if not math.isfinite(p) or p < 1.0:
                continue
            v_val = pfloat(r[iv_i]) if (iv_i >= 0 and len(r) > iv_i) else float("nan")
            if t in _last_px and p == _last_px[t] and (not math.isfinite(v_val) or v_val <= 0):
                continue
            _last_px[t] = p
            d = r[id_i]
            all_dates.add(d)
            px_map.setdefault(t, {})[d] = (p, pfloat(r[im_i]), pfloat(r[ito_i]))

    dates = sorted(all_dates)
    n_d = len(dates)
    date_to_i = {d: i for i, d in enumerate(dates)}

    # Match stocks
    stocks = []
    bbg_list = []
    for it in uni_items:
        matched = None
        for cand in to_bbg_candidates(it):
            if cand in px_map and len(px_map[cand]) >= 20:
                matched = cand
                break
        if not matched:
            continue
        stocks.append({
            "c": str(it["code"]).strip(),
            "m": it["market"],
            "n": str(it.get("name") or it["code"]).strip(),
            "s": str(it.get("sector_zh") or it.get("sector") or "其他").strip(),
            "bbg": matched,
        })
        bbg_list.append(matched)

    n_s = len(stocks)
    print(f"Matched {n_s} stocks across {n_d} weeks ({dates[0]} .. {dates[-1]}) in {time.time() - t0:.1f}s")

    px = np.full((n_s, n_d), np.nan, dtype=np.float32)
    mc = np.full((n_s, n_d), np.nan, dtype=np.float32)
    to = np.full((n_s, n_d), np.nan, dtype=np.float32)
    for si, bbg in enumerate(bbg_list):
        for d, (p, m_v, to_v) in px_map[bbg].items():
            ti = date_to_i[d]
            px[si, ti] = p
            if math.isfinite(m_v) and m_v > 0:
                mc[si, ti] = m_v
            if math.isfinite(to_v) and to_v >= 0:
                to[si, ti] = to_v

    # Forward 1-week return: fwd_ret[:, t] = px[:, t+1] / px[:, t] - 1 (length n_d - 1)
    with np.errstate(divide="ignore", invalid="ignore"):
        w_ret = (px[:, 1:] / px[:, :-1]) - 1.0
    w_ret = np.where(np.isfinite(w_ret), np.clip(w_ret, -0.80, 1.50), np.nan).astype(np.float32)
    ret_dates = dates[1:]  # realization dates
    T = len(ret_dates)

    # 2. Load PIT fundamental, consensus, short, surprise files
    f_cols = [
        "RETURN_ON_EQUITY", "RETURN_ON_INVESTED_CAP", "OPER_MARGIN", "SALES_GROWTH",
        "NET_INCOME_GROWTH", "CF_FREE_CASH_FLOW", "TOT_DEBT_TO_TOT_ASSET",
        "PE_RATIO", "PX_TO_BOOK_RATIO", "PX_TO_SALES_RATIO", "DVD_SH_12M",
    ]
    fund_pit = load_pit_series(os.path.join(bbg_dir, "fundamentals_5y.csv.gz"), set(bbg_list), f_cols)
    fund = align_pit_to_dates(fund_pit, bbg_list, dates, len(f_cols))

    fe_cols = ["TRAIL_12M_CASH_FROM_OPER", "CAPITAL_EXPEND", "EQY_DVD_YLD_IND"]
    fext_pit = load_pit_series(os.path.join(bbg_dir, "fundamentals_extra_5y.csv.gz"), set(bbg_list), fe_cols)
    fext = align_pit_to_dates(fext_pit, bbg_list, dates, len(fe_cols))

    ntm_cols = ["BEST_PE_RATIO", "BEST_EPS"]
    ntm_pit = load_pit_series(os.path.join(bbg_dir, "ntm_consensus_5y.csv.gz"), set(bbg_list), ntm_cols)
    ntm = align_pit_to_dates(ntm_pit, bbg_list, dates, len(ntm_cols))

    si_pit = load_pit_series(os.path.join(bbg_dir, "short_interest_5y.csv.gz"), set(bbg_list), ["SHORT_INT_RATIO", "SI_PERCENT_EQUITY_FLOAT"])
    si_us = align_pit_to_dates(si_pit, bbg_list, dates, 2, max_age_days=45)

    hk_si_pit = load_pit_series(os.path.join(bbg_dir, "sfc_hk_short_5y.csv.gz"), set(bbg_list), ["SFC_SHORT_HKD"])
    si_hk = align_pit_to_dates(hk_si_pit, bbg_list, dates, 1, max_age_days=30)

    # Earnings surprise: compute (actual - est) / max(|est|, 0.05) strictly PIT by ann_date
    surp_raw = {}
    with gzip.open(os.path.join(bbg_dir, "earnings_surprise_5y.csv.gz"), "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        it_i, ia_i, iac_i, ie_i, ic_i = (
            hdr.index("bbg_ticker"), hdr.index("ann_date"),
            hdr.index("eps_actual"), hdr.index("eps_est"), hdr.index("eps_comp"),
        )
        for r in rd:
            t = r[it_i]
            if t not in needed_bbg:
                continue
            ad = r[ia_i]
            if not ad:
                continue
            act = pfloat(r[iac_i])
            est = pfloat(r[ie_i])
            if not math.isfinite(est):
                est = pfloat(r[ic_i])
            if math.isfinite(act) and math.isfinite(est):
                val = (act - est) / max(abs(est), 0.05)
                surp_raw.setdefault(t, []).append((ad, (max(-2.0, min(2.0, val)),)))
    for t in surp_raw:
        surp_raw[t].sort(key=lambda x: x[0])
    surp_pit = {t: ([x[0] for x in v], [x[1] for x in v]) for t, v in surp_raw.items()}
    surp = align_pit_to_dates(surp_pit, bbg_list, dates, 1, max_age_days=95)[:, :, 0]
    print(f"Loaded & aligned all PIT tables in {time.time() - t0:.1f}s")

    # 3. Compute 13 raw factor matrices [n_s, n_d] (evaluated at t, used to pick t -> t+1)
    with np.errstate(divide="ignore", invalid="ignore"):
        # Size
        f_size = np.log(np.where(mc > 0, mc, np.nan))

        # Liquidity (4W avg turnover / mktcap)
        turn_ratio = to / np.where(mc > 0, mc * 1e6, np.nan)
        f_liq = np.full_like(px, np.nan)
        for t in range(3, n_d):
            f_liq[:, t] = np.nanmean(turn_ratio[:, t - 3:t + 1], axis=1)

        # Momentum 12M-1M (52W ex-4W)
        f_mom = np.full_like(px, np.nan)
        for t in range(52, n_d):
            f_mom[:, t] = (px[:, t - 4] / px[:, t - 52]) - 1.0

        # Low Volatility (-26W realized vol)
        f_lvol = np.full_like(px, np.nan)
        for t in range(26, n_d):
            sl = w_ret[:, t - 26:t]
            cnt = np.isfinite(sl).sum(axis=1)
            sd = np.nanstd(sl, axis=1)
            f_lvol[:, t] = np.where((cnt >= 16) & (sd > 1e-6), -sd, np.nan)

        # Growth
        f_growth = mean_ignore_nan([cs_zscore(fund[:, :, 3]), cs_zscore(fund[:, :, 4])])

        # Quality (ROE, ROIC, OperMargin, -DebtToAsset)
        f_qual = mean_ignore_nan([
            cs_zscore(fund[:, :, 0]),
            cs_zscore(fund[:, :, 1]),
            cs_zscore(fund[:, :, 2]),
            cs_zscore(-fund[:, :, 6]),
        ])

        # Value (1/BEST_PE or 1/PE, 1/PB, 1/PS)
        pe_use = np.where((ntm[:, :, 0] > 0) & np.isfinite(ntm[:, :, 0]), ntm[:, :, 0],
                          np.where((fund[:, :, 7] > 0) & np.isfinite(fund[:, :, 7]), fund[:, :, 7], np.nan))
        ey = 1.0 / pe_use
        bp = 1.0 / np.where(fund[:, :, 8] > 0, fund[:, :, 8], np.nan)
        sp = 1.0 / np.where(fund[:, :, 9] > 0, fund[:, :, 9], np.nan)
        f_val = mean_ignore_nan([cs_zscore(ey), cs_zscore(bp), cs_zscore(sp)])

        # Revisions (13W % change in BEST_EPS)
        beps = ntm[:, :, 1]
        f_rev = np.full_like(px, np.nan)
        for t in range(13, n_d):
            prev = beps[:, t - 13]
            cur = beps[:, t]
            ok = np.isfinite(prev) & np.isfinite(cur) & (np.abs(prev) > 0.02)
            f_rev[:, t] = np.where(ok, np.clip((cur - prev) / np.abs(prev), -1.0, 2.0), np.nan)

        # FCF Yield
        fcf_raw = np.where(np.isfinite(fund[:, :, 5]), fund[:, :, 5], fext[:, :, 0] - np.abs(fext[:, :, 1]))
        f_fcf = fcf_raw / np.where(mc > 0, mc, np.nan)

        # Dividends
        f_div = np.where(np.isfinite(fext[:, :, 2]), fext[:, :, 2], (fund[:, :, 10] / px) * 100.0)
        f_div = np.where((f_div >= 0) & (f_div <= 30), f_div, np.nan)

        # Short Interest (US SI % Float or Ratio; HK SFC Short HKD / MktCap)
        hk_si_pct = (si_hk[:, :, 0] / np.where(mc > 0, mc * 1e6, np.nan)) * 100.0
        us_si = np.where(np.isfinite(si_us[:, :, 1]), si_us[:, :, 1], si_us[:, :, 0])
        f_si = np.where(np.isfinite(us_si), us_si, hk_si_pct)

        # Multi-Factor Composite
        f_mf = mean_ignore_nan([
            cs_zscore(f_qual), cs_zscore(f_val), cs_zscore(f_mom), cs_zscore(f_rev), cs_zscore(f_growth)
        ])

    factor_mats = {
        "growth": f_growth,
        "size": f_size,
        "liquidity": f_liq,
        "momentum": f_mom,
        "revisions": f_rev,
        "multifactor": f_mf,
        "fcf_yield": f_fcf,
        "quality": f_qual,
        "low_vol": f_lvol,
        "value": f_val,
        "short_int": f_si,
        "dividends": f_div,
        "surprise": surp,
    }
    print(f"Computed all 13 PIT factor matrices in {time.time() - t0:.1f}s")

    # 4. Evaluate quintile portfolios for each Market (ALL, A, HK, US) x Sector (ALL + sectors >= 15 stocks)
    ytd_year = ret_dates[-1][:4]
    ytd_idx = next((i for i, d in enumerate(ret_dates) if d.startswith(ytd_year)), max(0, T - 52))

    markets = ["ALL", "A", "HK", "US"]
    mkt_arr = np.array([s["m"] for s in stocks])
    sec_arr = np.array([s["s"] for s in stocks])
    all_sectors = sorted(set(s["s"] for s in stocks))

    out_dir = os.path.join(REPO_ROOT, "ftw", "data")
    os.makedirs(out_dir, exist_ok=True)
    market_sectors_map = {}

    for mkt in markets:
        m_mask = np.ones(n_s, dtype=bool) if mkt == "ALL" else (mkt_arr == mkt)
        valid_secs = ["ALL"] + [s for s in all_sectors if (m_mask & (sec_arr == s)).sum() >= 15]
        market_sectors_map[mkt] = valid_secs

        shard = {
            "market": mkt,
            "asof_date": ret_dates[-1],
            "dates": ret_dates,
            "n_stocks": int(m_mask.sum()),
            "sectors": {},
            "constituents": {},
        }

        for sec in valid_secs:
            s_mask = m_mask if sec == "ALL" else (m_mask & (sec_arr == sec))
            idxs = np.where(s_mask)[0]
            if len(idxs) < 10:
                continue

            # Equal-weight benchmark for this (market, sector) slice
            sub_ret = w_ret[idxs, :]  # [n_sub, T]
            with np.errstate(invalid="ignore"):
                ew_rets = np.nanmean(sub_ret, axis=0)

            sec_factors = {}
            for fc in FACTORS:
                fid = fc["id"]
                fmat = factor_mats[fid][idxs, :-1]  # signal at t -> return at t (dates[t] -> dates[t+1])
                q_rets = np.full((5, T), np.nan, dtype=np.float32)

                for t in range(T):
                    sig = fmat[:, t]
                    rr = sub_ret[:, t]
                    ok = np.isfinite(sig) & np.isfinite(rr)
                    n_ok = int(ok.sum())
                    if n_ok < 10:
                        continue
                    s_ok = sig[ok]
                    r_ok = rr[ok]
                    order = np.argsort(-s_ok)  # descending: Q1 = highest exposure, Q5 = lowest
                    # Split into 5 quintiles
                    for q in range(5):
                        a = (q * n_ok) // 5
                        b = ((q + 1) * n_ok) // 5
                        if b > a:
                            q_rets[q, t] = float(r_ok[order[a:b]].mean())

                m_data = compute_slice_metrics(q_rets, ew_rets, ret_dates, ytd_idx)
                # For non-ALL sectors, keep full horizon metrics + Q1/Q5/LS/EW curves (drop Q2-Q4 curves to save space)
                if sec != "ALL":
                    m_data["nav_q"] = [m_data["nav_q"][0], [], [], [], m_data["nav_q"][4]]
                    del m_data["ls_w"]
                sec_factors[fid] = m_data

            shard["sectors"][sec] = {
                "n": int(len(idxs)),
                "ew": compute_slice_metrics(np.zeros((5, T), dtype=np.float32), ew_rets, ret_dates, ytd_idx)["ew"],
                "factors": sec_factors,
            }

        # Latest Q1 (Top 10) and Q5 (Bottom 10) constituents for ALL sectors in this market
        idxs_all = np.where(m_mask)[0]
        for fc in FACTORS:
            fid = fc["id"]
            # Use latest available date index (n_d - 1)
            sig_last = factor_mats[fid][idxs_all, -1]
            ok = np.isfinite(sig_last)
            if ok.sum() < 10:
                shard["constituents"][fid] = {"q1": [], "q5": []}
                continue
            ok_idxs = idxs_all[ok]
            ok_vals = sig_last[ok]
            order = np.argsort(-ok_vals)

            def fmt_stock(pos):
                si = int(ok_idxs[pos])
                st = stocks[si]
                r1y = None
                if n_d > 52 and math.isfinite(px[si, -1]) and math.isfinite(px[si, -53]) and px[si, -53] > 0:
                    r1y = round(((float(px[si, -1]) / float(px[si, -53])) - 1.0) * 100.0, 1)
                return {
                    "c": st["c"], "n": st["n"], "m": st["m"], "s": st["s"],
                    "v": round(float(ok_vals[pos]), 2), "r1y": r1y,
                }

            q1_list = [fmt_stock(p) for p in order[:10]]
            q5_list = [fmt_stock(p) for p in order[-10:][::-1]]
            shard["constituents"][fid] = {"q1": q1_list, "q5": q5_list}

        sp = os.path.join(out_dir, f"ftw_{mkt}.json")
        with open(sp, "w", encoding="utf-8") as f:
            json.dump(shard, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        print(f"Wrote ftw_{mkt}.json: {os.path.getsize(sp):,} bytes ({len(valid_secs)} sectors)")

    now_bjt = datetime.now(BJT).strftime("%Y-%m-%d %H:%M")
    idx_meta = {
        "updated_at": now_bjt,
        "schema_version": "1.0.0",
        "asof_date": ret_dates[-1],
        "start_date": ret_dates[0],
        "n_weeks": T,
        "n_stocks": n_s,
        "markets": markets,
        "market_sectors": market_sectors_map,
        "factors": FACTORS,
    }
    ip = os.path.join(out_dir, "ftw_index.json")
    with open(ip, "w", encoding="utf-8") as f:
        json.dump(idx_meta, f, ensure_ascii=False, indent=2, allow_nan=False)
    print(f"Built FTW dataset in {time.time() - t0:.1f}s -> ftw_index.json ({os.path.getsize(ip):,} B)")


if __name__ == "__main__":
    main()
