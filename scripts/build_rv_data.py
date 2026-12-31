#!/usr/bin/env python3
"""
Build RV (Relative Valuation) latest cross-market valuation & fundamentals snapshot
from WorkBuddy's 5Y Bloomberg PIT tables.

Converts Market Cap to USD Billions using L1 unified FX (USDCNY=6.7017, USDHKD=7.8263)
so cross-market A/HK/US peer comparisons and market-cap-weighted averages are consistent.

Output:
  - rv/data/rv_snapshot.json  (updated_at first top-level key)
"""
import argparse
import csv
import gzip
import json
import math
import os
from datetime import datetime, timezone, timedelta

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BJT = timezone(timedelta(hours=8))
DEFAULT_FX = {"USDCNY": 6.657, "USDHKD": 7.842, "HKDCNY": 0.8489}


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
                fx["HKDCNY"] = round(fx["USDCNY"] / fx["USDHKD"], 4)
                return fx
            codes = [x["c"] for x in (d.get("ccys") or []) if isinstance(x, dict) and "c" in x]
            spot = d.get("spot") or []
            if "USD" in codes and "CNY" in codes and "HKD" in codes:
                iu, ic, ih = codes.index("USD"), codes.index("CNY"), codes.index("HKD")
                fx["USDCNY"] = round(float(spot[iu][ic]), 4)
                fx["USDHKD"] = round(float(spot[iu][ih]), 4)
                fx["HKDCNY"] = round(fx["USDCNY"] / fx["USDHKD"], 4)
                return fx
        except Exception:
            pass
    return fx


def infer_hk_rep_fx(mc_hkd, pe, pb, ni_4q, ast, lev, fx):
    """Snap HK company reporting currency -> HKD multiplier (HKD=1.0, CNY=1/HKDCNY, USD=USDHKD)."""
    cny_to_hkd = fx["USDHKD"] / fx["USDCNY"]
    ratios = []
    if mc_hkd and pe and pe > 0.5 and ni_4q and ni_4q > 0:
        ratios.append((mc_hkd / pe) / ni_4q)
    if mc_hkd and pb and pb > 0.05 and ast and ast > 0 and lev is not None and lev < 95.0:
        # Approximate common equity from total assets & debt-to-asset only as secondary cross-check
        pass
    for r in ratios:
        if 5.8 <= r <= 9.8:
            return fx["USDHKD"]
        if 1.09 <= r <= 1.45:
            return cny_to_hkd
        if 0.80 <= r < 1.09:
            return 1.0
    return 1.0


def date_to_qtr(d):
    if len(d) < 7:
        return None
    try:
        return f"{d[:4]}-Q{(int(d[5:7]) - 1) // 3 + 1}"
    except ValueError:
        return None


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
        return v if math.isfinite(v) else None
    except ValueError:
        return None


def load_latest(path, needed, cols):
    """Keep latest non-null observation per column for each needed ticker, plus max_date."""
    out = {}
    max_date = ""
    with gzip.open(path, "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        it_i = hdr.index("bbg_ticker")
        id_i = hdr.index("date")
        cidxs = [(c, hdr.index(c)) for c in cols if c in hdr]
        for r in rd:
            t = r[it_i]
            if t not in needed:
                continue
            dt = r[id_i]
            if dt > max_date:
                max_date = dt
            rec = out.get(t)
            if rec is None:
                rec = {}
                out[t] = rec
            for cname, ci in cidxs:
                if ci < len(r):
                    v = pfloat(r[ci])
                    if v is not None:
                        prev = rec.get(cname)
                        if prev is None or dt >= prev[0]:
                            rec[cname] = (dt, v)
    return {t: {k: v[1] for k, v in rec.items()} for t, rec in out.items()}, max_date


def load_ttm_flows(path, needed):
    """Aggregate exact rolling 4-quarter TTM FCF, OCF, CapEx, and Net Income from fundamentals_5y.csv.gz."""
    qdata = {}
    with gzip.open(path, "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        idx = {c: i for i, c in enumerate(hdr)}
        it_i, id_i = idx["bbg_ticker"], idx["date"]
        cols = [c for c in ("CF_FREE_CASH_FLOW", "CF_CASH_FROM_OPER", "CAPITAL_EXPEND", "NET_INCOME", "BS_TOT_ASSET") if c in idx]
        cidxs = [(c, idx[c]) for c in cols]
        for r in rd:
            t = r[it_i]
            if t not in needed:
                continue
            dt = r[id_i]
            q = date_to_qtr(dt)
            if not q:
                continue
            qm = qdata.setdefault(t, {}).setdefault(q, {})
            for cname, ci in cidxs:
                if ci < len(r):
                    v = pfloat(r[ci])
                    if v is not None:
                        prev = qm.get(cname)
                        if prev is None or dt >= prev[0]:
                            qm[cname] = (dt, v)
    out = {}
    for t, qmap in qdata.items():
        qtrs = sorted(qmap.keys())
        def sum_last_4q(col):
            vals = [qmap[q][col][1] for q in qtrs if col in qmap[q]]
            return sum(vals[-4:]) if len(vals) >= 4 else None
        fcf_4q = sum_last_4q("CF_FREE_CASH_FLOW")
        ocf_4q = sum_last_4q("CF_CASH_FROM_OPER")
        cap_4q = sum_last_4q("CAPITAL_EXPEND")
        ni_4q = sum_last_4q("NET_INCOME")
        # True TTM FCF: prefer 4Q reported CF_FREE_CASH_FLOW, else 4Q OCF - abs(4Q CapEx)
        fcf_ttm = fcf_4q
        if fcf_ttm is None and ocf_4q is not None and cap_4q is not None:
            fcf_ttm = ocf_4q - abs(cap_4q)
        out[t] = {"fcf_ttm": fcf_ttm, "ocf_4q": ocf_4q, "ni_4q": ni_4q}
    return out


def clip_val(v, lo, hi, dec=2):
    if v is None or not math.isfinite(v):
        return None
    if v < lo or v > hi:
        return None
    return round(v, dec)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--wb-dir", default=os.path.join(os.path.dirname(REPO_ROOT), "wb_ref"))
    args = ap.parse_args()

    bbg_dir = os.path.join(args.wb_dir, "shared", "bbg_5y")
    uni_path = os.path.join(args.wb_dir, "shared", "universe.json")

    with open(uni_path, "r", encoding="utf-8") as f:
        uni = json.load(f)
    uni_items = []
    for mk in ("a", "hk", "us"):
        uni_items.extend(uni.get(mk, []))

    needed = set()
    for it in uni_items:
        for cand in to_bbg_candidates(it):
            needed.add(cand)

    fx = load_live_fx()
    usdcny, usdhkd = fx["USDCNY"], fx["USDHKD"]

    px_latest, px_max_date = load_latest(os.path.join(bbg_dir, "prices_vol_mc_5y.csv.gz"), needed, ["PX_LAST", "CUR_MKT_CAP"])
    fund_latest, _ = load_latest(
        os.path.join(bbg_dir, "fundamentals_5y.csv.gz"),
        needed,
        [
            "RETURN_ON_EQUITY", "RETURN_ON_INVESTED_CAP", "GROSS_MARGIN", "OPER_MARGIN",
            "SALES_GROWTH", "NET_INCOME_GROWTH", "TOT_DEBT_TO_TOT_ASSET",
            "PE_RATIO", "PX_TO_BOOK_RATIO", "PX_TO_SALES_RATIO", "DVD_SH_12M",
            "ENTERPRISE_VALUE", "EBITDA", "CF_FREE_CASH_FLOW", "BS_TOT_ASSET",
        ],
    )
    ttm_flows = load_ttm_flows(os.path.join(bbg_dir, "fundamentals_5y.csv.gz"), needed)
    fext_latest, _ = load_latest(
        os.path.join(bbg_dir, "fundamentals_extra_5y.csv.gz"),
        needed,
        ["EV_TO_T12M_EBITDA", "EQY_DVD_YLD_IND", "TRAIL_12M_CASH_FROM_OPER", "CAPITAL_EXPEND", "NET_DEBT_TO_EBITDA"],
    )
    ntm_latest, _ = load_latest(
        os.path.join(bbg_dir, "ntm_consensus_5y.csv.gz"),
        needed,
        ["BEST_PE_RATIO", "BEST_PX_SALES_RATIO", "BEST_PX_BPS_RATIO", "BEST_TARGET_PRICE", "BEST_EPS_NUMEST"],
    )

    items = []
    for it in uni_items:
        matched = None
        for cand in to_bbg_candidates(it):
            if cand in px_latest:
                matched = cand
                break
        if not matched:
            continue

        px = px_latest.get(matched, {})
        fu = fund_latest.get(matched, {})
        fe = fext_latest.get(matched, {})
        nt = ntm_latest.get(matched, {})

        mk = it["market"]
        mc_raw = px.get("CUR_MKT_CAP")
        mc_usd_b = None
        if mc_raw is not None and mc_raw > 0:
            # CUR_MKT_CAP in BBG is in local currency millions
            if mk == "A":
                mc_usd_b = round((mc_raw / usdcny) / 1000.0, 2)
            elif mk == "HK":
                mc_usd_b = round((mc_raw / usdhkd) / 1000.0, 2)
            else:
                mc_usd_b = round(mc_raw / 1000.0, 2)

        ev_eb = fe.get("EV_TO_T12M_EBITDA")
        if ev_eb is None and fu.get("ENTERPRISE_VALUE") and fu.get("EBITDA") and fu["EBITDA"] > 0:
            ev_eb = fu["ENTERPRISE_VALUE"] / fu["EBITDA"]

        dy = fe.get("EQY_DVD_YLD_IND")
        if dy is None and fu.get("DVD_SH_12M") is not None and px.get("PX_LAST"):
            dy = (fu["DVD_SH_12M"] / px["PX_LAST"]) * 100.0

        # True BBG TTM FCF Yield with reporting-to-trading currency normalization (HK CNY/USD vs HKD)
        fl = ttm_flows.get(matched, {})
        fcf_ttm = fl.get("fcf_ttm")
        rep_fx = 1.0
        if mk == "HK":
            rep_fx = infer_hk_rep_fx(
                mc_raw, fu.get("PE_RATIO"), fu.get("PX_TO_BOOK_RATIO"),
                fl.get("ni_4q"), fu.get("BS_TOT_ASSET"), fu.get("TOT_DEBT_TO_TOT_ASSET"), fx
            )
        fcf_y_raw = None
        if mc_raw and mc_raw > 0 and fcf_ttm is not None:
            fcf_y_raw = ((fcf_ttm * rep_fx) / mc_raw) * 100.0

        items.append({
            "c": str(it["code"]).strip(),
            "m": mk,
            "n": str(it.get("name") or it["code"]).strip(),
            "s": str(it.get("sector_zh") or it.get("sector") or "其他").strip(),
            "px": clip_val(px.get("PX_LAST"), 0.001, 1e6, 2),
            "mc": mc_usd_b,
            "pe_ntm": clip_val(nt.get("BEST_PE_RATIO"), 1.0, 250.0, 2),
            "pe_ttm": clip_val(fu.get("PE_RATIO"), 1.0, 250.0, 2),
            "pb": clip_val(nt.get("BEST_PX_BPS_RATIO") or fu.get("PX_TO_BOOK_RATIO"), 0.1, 80.0, 2),
            "ps": clip_val(nt.get("BEST_PX_SALES_RATIO") or fu.get("PX_TO_SALES_RATIO"), 0.05, 80.0, 2),
            "ev_eb": clip_val(ev_eb, 1.0, 150.0, 2),
            "roe": clip_val(fu.get("RETURN_ON_EQUITY"), -80.0, 150.0, 1),
            "roic": clip_val(fu.get("RETURN_ON_INVESTED_CAP"), -80.0, 120.0, 1),
            "gm": clip_val(fu.get("GROSS_MARGIN"), -20.0, 100.0, 1),
            "opm": clip_val(fu.get("OPER_MARGIN"), -80.0, 90.0, 1),
            "rev_g": clip_val(fu.get("SALES_GROWTH"), -80.0, 250.0, 1),
            "ni_g": clip_val(fu.get("NET_INCOME_GROWTH"), -100.0, 300.0, 1),
            "dy": clip_val(dy, 0.0, 25.0, 2),
            "lev": clip_val(fu.get("TOT_DEBT_TO_TOT_ASSET"), 0.0, 100.0, 1),
            "fcf_y": clip_val(fcf_y_raw, -30.0, 35.0, 2),
            "peg": clip_val(
                (nt.get("BEST_PE_RATIO") / fu.get("NET_INCOME_GROWTH"))
                if (nt.get("BEST_PE_RATIO") and nt.get("BEST_PE_RATIO") > 1 and fu.get("NET_INCOME_GROWTH") and fu.get("NET_INCOME_GROWTH") > 2.0) else None,
                0.05, 20.0, 2
            ),
            "tp_up": clip_val(
                ((nt.get("BEST_TARGET_PRICE") / px.get("PX_LAST")) - 1.0) * 100.0
                if (nt.get("BEST_TARGET_PRICE") and px.get("PX_LAST") and px.get("PX_LAST") > 0) else None,
                -60.0, 150.0, 1
            ),
            "n_est": int(round(nt["BEST_EPS_NUMEST"])) if nt.get("BEST_EPS_NUMEST") else None,
            "nd_eb": clip_val(fe.get("NET_DEBT_TO_EBITDA"), -15.0, 25.0, 2),
        })

    now_bjt = datetime.now(BJT).strftime("%Y-%m-%d %H:%M")
    out = {
        "updated_at": now_bjt,
        "schema_version": "1.1.0",
        "asof_date": px_max_date or datetime.now(BJT).strftime("%Y-%m-%d"),
        "fx": {"USDCNY": usdcny, "USDHKD": usdhkd},
        "n_stocks": len(items),
        "items": items,
    }
    out_dir = os.path.join(REPO_ROOT, "rv", "data")
    os.makedirs(out_dir, exist_ok=True)
    op = os.path.join(out_dir, "rv_snapshot.json")
    with open(op, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    print(f"Built RV snapshot: {len(items)} stocks -> {op} ({os.path.getsize(op):,} B)")


if __name__ == "__main__":
    main()
