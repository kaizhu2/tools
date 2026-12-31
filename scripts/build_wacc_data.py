#!/usr/bin/env python3
"""
Build WACC (Bloomberg Cost of Capital, ROIC-WACC EVA Spread & Value Creation Map)
dataset from WorkBuddy's 5Y PIT tables:
  - shared/bbg_5y/prices_vol_mc_5y.csv.gz     (5Y weekly prices -> Blume Adjusted Beta vs market index)
  - shared/bbg_5y/fundamentals_5y.csv.gz      (ROIC, Debt/Asset, Total Assets, P/B, ROE)
  - shared/bbg_5y/fundamentals_extra_5y.csv.gz (EV/EBITDA, Net Debt/EBITDA)
  - shared/benchmarks_3y.json / hs/data/hs_prices.bin (benchmark weekly series)

Outputs:
  - wacc/data/wacc_snapshot.json              (updated_at first key, cross-sectional WACC/EVA + sector stats)
  - wacc/data/wacc_hist_{US,HK,A}.json        (sharded 5Y quarterly ROIC & Leverage history)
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

DEFAULT_FX = {"USDCNY": 6.657, "USDHKD": 7.842}


def load_live_fx():
    fx = dict(DEFAULT_FX)
    for rel in ("shared/l1-governance.json", "fxc/data/fxc_data.json"):
        p = os.path.join(REPO_ROOT, rel)
        if not os.path.exists(p):
            continue
        try:
            d = json.load(open(p, "r", encoding="utf-8"))
            if isinstance(d.get("fx"), dict):
                fx["USDCNY"] = float(d["fx"].get("USDCNY", fx["USDCNY"]))
                fx["USDHKD"] = float(d["fx"].get("USDHKD", fx["USDHKD"]))
                return fx
            codes = [x["c"] for x in (d.get("ccys") or []) if isinstance(x, dict) and "c" in x]
            spot = d.get("spot") or []
            if "USD" in codes and "CNY" in codes and "HKD" in codes:
                iu, ic, ih = codes.index("USD"), codes.index("CNY"), codes.index("HKD")
                fx["USDCNY"] = round(float(spot[iu][ic]), 4)
                fx["USDHKD"] = round(float(spot[iu][ih]), 4)
                return fx
        except Exception:
            pass
    return fx


def infer_hk_rep_fx(mc_hkd, pe, ni_4q, fx):
    """Snap HK reporting currency -> HKD multiplier (HKD=1.0, CNY=1/HKDCNY, USD=USDHKD)."""
    cny_to_hkd = fx["USDHKD"] / fx["USDCNY"]
    if mc_hkd and pe and pe > 0.5 and ni_4q and ni_4q > 0:
        r = (mc_hkd / pe) / ni_4q
        if 5.8 <= r <= 9.8:
            return fx["USDHKD"]
        if 1.09 <= r <= 1.45:
            return cny_to_hkd
        if 0.80 <= r < 1.09:
            return 1.0
    return 1.0


DEFAULT_PARAMS = {
    "US": {"rf": 4.25, "erp": 5.00, "tax": 21.0, "bm": "^GSPC"},  # dynamically synced to ycrv_data.json 10Y below
    "HK": {"rf": 3.80, "erp": 6.50, "tax": 16.5, "bm": "^HSI"},
    "A":  {"rf": 1.80, "erp": 6.00, "tax": 25.0, "bm": "000300.SH"},  # dynamically synced to GTCNY10Y Govt below
}

try:
    _yp = os.path.join(REPO_ROOT, "ycrv", "data", "ycrv_data.json")
    if os.path.exists(_yp):
        _yd = json.load(open(_yp, encoding="utf-8"))
        _i10 = _yd.get("tenors", []).index("10Y")
        _v10 = _yd["snapshots"]["now"]["vals"][_i10]
        if isinstance(_v10, (int, float)) and 0.5 <= _v10 <= 12.0:
            DEFAULT_PARAMS["US"]["rf"] = round(float(_v10), 2)
except Exception:
    pass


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


def pfloat(s, lo=None, hi=None):
    if not s:
        return None
    try:
        v = float(s)
        if not math.isfinite(v):
            return None
        if lo is not None and v < lo:
            return None
        if hi is not None and v > hi:
            return None
        return v
    except ValueError:
        return None


def r2(v):
    return round(v, 2) if (v is not None and math.isfinite(v)) else None


def date_to_qtr(d):
    if len(d) < 7:
        return None
    try:
        return f"{d[:4]}-Q{(int(d[5:7]) - 1) // 3 + 1}"
    except ValueError:
        return None


def compute_beta_from_hs():
    """Compute 2Y (104W) Raw & Blume Adjusted Beta directly from hs/data/hs_meta.json + hs_prices.bin."""
    meta_p = os.path.join(REPO_ROOT, "hs", "data", "hs_meta.json")
    bin_p = os.path.join(REPO_ROOT, "hs", "data", "hs_prices.bin")
    if not (os.path.exists(meta_p) and os.path.exists(bin_p)):
        return {}
    meta = json.load(open(meta_p, "r", encoding="utf-8"))
    n_items = meta["n_items"]
    n_dates = meta["n_dates"]
    raw_bytes = open(bin_p, "rb").read()
    vals = struct.unpack(f"<{n_items * n_dates}f", raw_bytes)

    def get_series(idx):
        off = idx * n_dates
        return vals[off:off + n_dates]

    bm_idx = {}
    for it in meta["items"]:
        if it["c"] in ("^GSPC", "^HSI", "000300.SH"):
            bm_idx[it["c"]] = it["i"]

    bm_rets = {}
    for bcode, bidx in bm_idx.items():
        s = get_series(bidx)
        r = [None]
        for i in range(1, n_dates):
            a, b = s[i - 1], s[i]
            if not math.isnan(a) and not math.isnan(b) and a > 0 and b > 0:
                r.append(b / a - 1.0)
            else:
                r.append(None)
        bm_rets[bcode] = r

    betas = {}
    win_start = max(1, n_dates - 104)  # 2Y weekly beta (Bloomberg BETA default)
    for it in meta["items"]:
        mkt = it.get("m")
        if mkt not in DEFAULT_PARAMS:
            continue
        bcode = DEFAULT_PARAMS[mkt]["bm"]
        if bcode not in bm_rets:
            continue
        br = bm_rets[bcode]
        s = get_series(it["i"])
        xs, ys = [], []
        for i in range(win_start, n_dates):
            a, b = s[i - 1], s[i]
            if br[i] is not None and not math.isnan(a) and not math.isnan(b) and a > 0 and b > 0:
                sr = b / a - 1.0
                if abs(sr) < 0.8:
                    xs.append(br[i])
                    ys.append(sr)
        if len(xs) >= 26:
            mx = sum(xs) / len(xs)
            my = sum(ys) / len(ys)
            vx = sum((x - mx) ** 2 for x in xs)
            if vx > 1e-10:
                cov = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
                raw_b = max(0.1, min(3.0, cov / vx))
                adj_b = 0.67 * raw_b + 0.33
                betas[it["c"]] = (round(raw_b, 2), round(adj_b, 2))
    return betas


def credit_spread_pct(lev_pct):
    if lev_pct is None:
        return 1.50
    if lev_pct < 15.0:
        return 0.80
    if lev_pct < 35.0:
        return 1.40
    if lev_pct < 55.0:
        return 2.20
    return 3.40


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--wb-dir", default=os.path.join(os.path.dirname(REPO_ROOT), "wb_ref"))
    args = ap.parse_args()

    bbg_dir = os.path.join(args.wb_dir, "shared", "bbg_5y")
    uni = json.load(open(os.path.join(args.wb_dir, "shared", "universe.json"), "r", encoding="utf-8"))
    uni_items = []
    for mk in ("a", "hk", "us"):
        uni_items.extend(uni.get(mk, []))

    needed = set()
    for it in uni_items:
        for cand in to_bbg_candidates(it):
            needed.add(cand)

    # 1. Betas from hs_prices.bin
    betas = compute_beta_from_hs()

    # 2. Latest Market Cap (local millions) from prices_vol_mc_5y.csv.gz
    mc_map = {}
    with gzip.open(os.path.join(bbg_dir, "prices_vol_mc_5y.csv.gz"), "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        i_t, i_d, i_mc = hdr.index("bbg_ticker"), hdr.index("date"), hdr.index("CUR_MKT_CAP")
        for r in rd:
            t = r[i_t]
            if t not in needed:
                continue
            mc = pfloat(r[i_mc], lo=0.01)
            if mc is not None:
                prev = mc_map.get(t)
                if prev is None or r[i_d] >= prev[0]:
                    mc_map[t] = (r[i_d], mc)

    # Sync China 10Y CGB yield (GTCNY10Y Govt) from macro_factors_5y.csv.gz if available
    mf_path = os.path.join(bbg_dir, "macro_factors_5y.csv.gz")
    if os.path.exists(mf_path):
        try:
            best_cgb = None
            with gzip.open(mf_path, "rt", encoding="utf-8") as f:
                rd = csv.reader(f)
                hdr = next(rd)
                i_t, i_d, i_p = hdr.index("bbg_ticker"), hdr.index("date"), hdr.index("PX_LAST")
                for r in rd:
                    if r[i_t] == "GTCNY10Y Govt":
                        v = pfloat(r[i_p], 0.3, 10.0)
                        if v is not None and (best_cgb is None or r[i_d] >= best_cgb[0]):
                            best_cgb = (r[i_d], v)
            if best_cgb is not None:
                DEFAULT_PARAMS["A"]["rf"] = round(best_cgb[1], 2)
        except Exception:
            pass

    fx = load_live_fx()

    # 3. Fundamentals quarterly history (ROIC, ROE, Debt/Asset, Total Assets, P/B, P/E, Net Income)
    qdata = {}
    max_date = ""
    with gzip.open(os.path.join(bbg_dir, "fundamentals_5y.csv.gz"), "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        idx = {c: i for i, c in enumerate(hdr)}
        i_t, i_d = idx["bbg_ticker"], idx["date"]
        for r in rd:
            t = r[i_t]
            if t not in needed:
                continue
            d = r[i_d]
            if d > max_date:
                max_date = d
            q = date_to_qtr(d)
            if not q:
                continue
            qm = qdata.setdefault(t, {}).setdefault(q, {})

            def put(k, v):
                if v is None:
                    return
                prev = qm.get(k)
                if prev is None or d >= prev[0]:
                    qm[k] = (d, v)

            roic = pfloat(r[idx["RETURN_ON_INVESTED_CAP"]], -150, 250)
            if roic is None and "RETURN_ON_INV_CAPITAL" in idx:
                roic = pfloat(r[idx["RETURN_ON_INV_CAPITAL"]], -150, 250)
            roe = pfloat(r[idx["RETURN_ON_EQUITY"]], -200, 300)
            put("roic", roic)
            put("roe", roe)
            put("lev", pfloat(r[idx["TOT_DEBT_TO_TOT_ASSET"]], 0, 120))
            put("ast", pfloat(r[idx["BS_TOT_ASSET"]], lo=0.01))
            put("pb", pfloat(r[idx["PX_TO_BOOK_RATIO"]], 0.05, 150))
            if "PE_RATIO" in idx:
                put("pe", pfloat(r[idx["PE_RATIO"]], 0.5, 500))
            if "NET_INCOME" in idx:
                put("ni", pfloat(r[idx["NET_INCOME"]]))

    # 4. EV/EBITDA & Net Debt/EBITDA from fundamentals_extra_5y.csv.gz
    ev_map = {}
    with gzip.open(os.path.join(bbg_dir, "fundamentals_extra_5y.csv.gz"), "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        idx = {c: i for i, c in enumerate(hdr)}
        i_t, i_d = idx["bbg_ticker"], idx["date"]
        i_ev = idx.get("EV_TO_T12M_EBITDA")
        i_nd = idx.get("NET_DEBT_TO_EBITDA")
        for r in rd:
            t = r[i_t]
            if t not in needed:
                continue
            ev = pfloat(r[i_ev], 0.1, 200) if i_ev is not None else None
            nd = pfloat(r[i_nd], -20, 50) if i_nd is not None else None
            if ev is not None or nd is not None:
                cur = ev_map.setdefault(t, {})
                if ev is not None and ("ev_d" not in cur or r[i_d] >= cur["ev_d"]):
                    cur["ev_d"], cur["ev"] = r[i_d], ev
                if nd is not None and ("nd_d" not in cur or r[i_d] >= cur["nd_d"]):
                    cur["nd_d"], cur["nd"] = r[i_d], nd

    items = []
    hist_shards = {"US": {}, "HK": {}, "A": {}}

    for it in uni_items:
        code = str(it["code"]).strip()
        mkt = it["market"]
        if mkt not in DEFAULT_PARAMS:
            continue
        matched_t = None
        for cand in to_bbg_candidates(it):
            if cand in qdata:
                matched_t = cand
                break
        if not matched_t:
            continue

        qm_all = qdata[matched_t]
        qtrs = sorted(q for q in qm_all.keys() if q >= "2021-Q4")
        roic_arr = [qm_all[q]["roic"][1] if "roic" in qm_all[q] else None for q in qtrs]
        lev_arr = [qm_all[q]["lev"][1] if "lev" in qm_all[q] else None for q in qtrs]
        valid_roics = [v for v in roic_arr if v is not None]
        if len(valid_roics) < 2:
            continue

        def last_f(k):
            for q in reversed(qtrs):
                if k in qm_all[q]:
                    return qm_all[q][k][1]
            return None

        cur_roic = last_f("roic")
        cur_roe = last_f("roe")
        cur_lev = last_f("lev")
        cur_ast = last_f("ast")
        cur_pb = last_f("pb")
        cur_pe = last_f("pe")
        cur_mc = mc_map[matched_t][1] if matched_t in mc_map else None

        # Normalize HK reporting currency (CNY/USD -> HKD) so Total Debt & Market Cap share the exact same currency
        rep_fx = 1.0
        if mkt == "HK":
            ni_vals = [qm_all[q]["ni"][1] for q in qtrs if "ni" in qm_all[q]]
            ni_4q = sum(ni_vals[-4:]) if len(ni_vals) >= 4 else None
            rep_fx = infer_hk_rep_fx(cur_mc, cur_pe, ni_4q, fx)

        # Capital weights W_e, W_d (both numerator & denominator in trading currency)
        wd = 0.20
        if cur_mc and cur_mc > 0 and cur_ast and cur_lev is not None:
            tot_debt = cur_ast * rep_fx * (cur_lev / 100.0)
            wd = max(0.0, min(0.85, tot_debt / (cur_mc + tot_debt)))
        elif cur_lev is not None:
            wd = max(0.0, min(0.85, cur_lev / 100.0 * 0.6))
        we = 1.0 - wd

        # Beta & default WACC
        raw_b, adj_b = betas.get(code, (1.0, 1.0))
        prm = DEFAULT_PARAMS[mkt]
        ke = prm["rf"] + adj_b * prm["erp"]
        cs = credit_spread_pct(cur_lev)
        kd_pre = prm["rf"] + cs
        kd_at = kd_pre * (1.0 - prm["tax"] / 100.0)
        wacc = we * ke + wd * kd_at
        eva = cur_roic - wacc

        sr = sorted(valid_roics)
        roic_5y_med = sr[len(sr) // 2]
        roic_5y_chg = cur_roic - valid_roics[0]
        # Consistency: % of quarters with ROIC > current WACC
        beat_pct = round(sum(1 for v in valid_roics if v > wacc) / len(valid_roics) * 100.0, 1)

        ev_info = ev_map.get(matched_t, {})

        hist_shards[mkt][code] = {
            "q": qtrs,
            "roic": [r2(v) for v in roic_arr],
            "lev": [r2(v) for v in lev_arr],
        }

        items.append({
            "c": code,
            "n": it.get("name", code),
            "m": mkt,
            "s": it.get("sector", ""),
            "roic": r2(cur_roic),
            "roic_med": r2(roic_5y_med),
            "roic_chg": r2(roic_5y_chg),
            "roe": r2(cur_roe),
            "b_raw": raw_b,
            "b_adj": adj_b,
            "we": round(we * 100.0, 1),
            "wd": round(wd * 100.0, 1),
            "cs": cs,
            "ke": r2(ke),
            "kd": r2(kd_at),
            "wacc": r2(wacc),
            "eva": r2(eva),
            "beat": beat_pct,
            "lev": r2(cur_lev),
            "pb": r2(cur_pb),
            "ev_eb": r2(ev_info.get("ev")),
            "nd_eb": r2(ev_info.get("nd")),
        })

    items.sort(key=lambda x: -(x["eva"] if x["eva"] is not None else -999))

    # Sector summaries for ALL, US, HK, A
    sector_summary = {}
    for mk in ("ALL", "US", "HK", "A"):
        sub = items if mk == "ALL" else [x for x in items if x["m"] == mk]
        smap = {}
        for x in sub:
            if x["s"]:
                smap.setdefault(x["s"], []).append(x)
        slist = []
        for sn, arr in smap.items():
            evas = sorted(a["eva"] for a in arr if a["eva"] is not None)
            roics = sorted(a["roic"] for a in arr if a["roic"] is not None)
            waccs = sorted(a["wacc"] for a in arr if a["wacc"] is not None)
            slist.append({
                "s": sn,
                "n": len(arr),
                "med_eva": r2(evas[len(evas) // 2]) if evas else 0.0,
                "med_roic": r2(roics[len(roics) // 2]) if roics else 0.0,
                "med_wacc": r2(waccs[len(waccs) // 2]) if waccs else 0.0,
            })
        slist.sort(key=lambda x: -x["med_eva"])
        sector_summary[mk] = slist

    out_dir = os.path.join(REPO_ROOT, "wacc", "data")
    os.makedirs(out_dir, exist_ok=True)
    now_str = datetime.now(BJT).strftime("%Y-%m-%d %H:%M")

    snap = {
        "updated_at": now_str,
        "schema_version": "1.0.0",
        "asof": max_date,
        "defaults": DEFAULT_PARAMS,
        "count": len(items),
        "markets": {k: len(v) for k, v in hist_shards.items()},
        "sector_summary": sector_summary,
        "items": items,
    }
    with open(os.path.join(out_dir, "wacc_snapshot.json"), "w", encoding="utf-8") as f:
        json.dump(snap, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    for mk, data in hist_shards.items():
        with open(os.path.join(out_dir, f"wacc_hist_{mk}.json"), "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    print(f"WACC built: {len(items)} stocks (US={len(hist_shards['US'])}, HK={len(hist_shards['HK'])}, A={len(hist_shards['A'])})")
    by_c = {x["c"]: x for x in items}
    for c in ("NVDA", "AAPL", "00700", "600519.SH"):
        if c in by_c:
            x = by_c[c]
            print(f"  {c:10s}: ROIC={x['roic']}% WACC={x['wacc']}% (Ke={x['ke']}% Kd={x['kd']}% We={x['we']}% Beta={x['b_adj']}) -> EVA={x['eva']:+.2f}pp")
    for fn in ("wacc_snapshot.json", "wacc_hist_US.json", "wacc_hist_HK.json", "wacc_hist_A.json"):
        print(f"  {fn}: {os.path.getsize(os.path.join(out_dir, fn))/1024:.1f} KB")


if __name__ == "__main__":
    main()
