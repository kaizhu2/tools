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
USDCNY = 6.7017
USDHKD = 7.8263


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
    """Keep latest non-null observation per column for each needed ticker."""
    out = {}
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
    return {t: {k: v[1] for k, v in rec.items()} for t, rec in out.items()}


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

    px_latest = load_latest(os.path.join(bbg_dir, "prices_vol_mc_5y.csv.gz"), needed, ["PX_LAST", "CUR_MKT_CAP"])
    fund_latest = load_latest(
        os.path.join(bbg_dir, "fundamentals_5y.csv.gz"),
        needed,
        [
            "RETURN_ON_EQUITY", "RETURN_ON_INVESTED_CAP", "GROSS_MARGIN", "OPER_MARGIN",
            "SALES_GROWTH", "NET_INCOME_GROWTH", "TOT_DEBT_TO_TOT_ASSET",
            "PE_RATIO", "PX_TO_BOOK_RATIO", "PX_TO_SALES_RATIO", "DVD_SH_12M",
            "ENTERPRISE_VALUE", "EBITDA", "CF_FREE_CASH_FLOW",
        ],
    )
    fext_latest = load_latest(
        os.path.join(bbg_dir, "fundamentals_extra_5y.csv.gz"),
        needed,
        ["EV_TO_T12M_EBITDA", "EQY_DVD_YLD_IND", "TRAIL_12M_CASH_FROM_OPER", "CAPITAL_EXPEND", "NET_DEBT_TO_EBITDA"],
    )
    ntm_latest = load_latest(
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
                mc_usd_b = round((mc_raw / USDCNY) / 1000.0, 2)
            elif mk == "HK":
                mc_usd_b = round((mc_raw / USDHKD) / 1000.0, 2)
            else:
                mc_usd_b = round(mc_raw / 1000.0, 2)

        ev_eb = fe.get("EV_TO_T12M_EBITDA")
        if ev_eb is None and fu.get("ENTERPRISE_VALUE") and fu.get("EBITDA") and fu["EBITDA"] > 0:
            ev_eb = fu["ENTERPRISE_VALUE"] / fu["EBITDA"]

        dy = fe.get("EQY_DVD_YLD_IND")
        if dy is None and fu.get("DVD_SH_12M") is not None and px.get("PX_LAST"):
            dy = (fu["DVD_SH_12M"] / px["PX_LAST"]) * 100.0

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
            "fcf_y": clip_val(
                (((fe.get("TRAIL_12M_CASH_FROM_OPER") - abs(fe.get("CAPITAL_EXPEND"))) / mc_raw) * 100.0)
                if (mc_raw and mc_raw > 0 and fe.get("TRAIL_12M_CASH_FROM_OPER") is not None and fe.get("CAPITAL_EXPEND") is not None) else None,
                -30.0, 35.0, 2
            ),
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
        "schema_version": "1.0.0",
        "asof_date": "2026-12-21",
        "fx": {"USDCNY": USDCNY, "USDHKD": USDHKD},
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
