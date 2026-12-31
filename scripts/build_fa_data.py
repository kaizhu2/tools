#!/usr/bin/env python3
"""
Build FA (Bloomberg Financial Analysis — DuPont Decomposition & Earnings Quality X-Ray)
dataset from WorkBuddy's 5Y Bloomberg PIT tables:
  - shared/bbg_5y/fundamentals_5y.csv.gz
  - shared/bbg_5y/fundamentals_extra_5y.csv.gz

Outputs:
  - fa/data/fa_index.json        (updated_at first key, searchable directory + latest quality scores)
  - fa/data/fa_{A,HK,US}.json    (sharded 5Y rolling-TTM quarterly DuPont & Cash Flow trajectories)
"""
import argparse
import bisect
import csv
import gzip
import json
import math
import os
from datetime import datetime, timezone, timedelta

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BJT = timezone(timedelta(hours=8))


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


def date_to_qtr(d):
    if len(d) < 7:
        return None
    try:
        m = int(d[5:7])
        return f"{d[:4]}-Q{(m - 1) // 3 + 1}"
    except ValueError:
        return None


def pct_ranks(vals, invert=False):
    valid = sorted(v for v in vals if v is not None and math.isfinite(v))
    n = len(valid)
    if n < 2:
        return [50.0 for _ in vals]
    out = []
    for v in vals:
        if v is None or not math.isfinite(v):
            out.append(50.0)
        else:
            p = (bisect.bisect_right(valid, v) / n) * 100.0
            out.append(round(100.0 - p if invert else p, 1))
    return out


def r2(v):
    return round(v, 2) if (v is not None and math.isfinite(v)) else None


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

    # 1. Load fundamentals_5y.csv.gz by quarter
    # ticker -> {qtr: {field: (date, val)}}
    qdata = {}
    max_date = ""
    with gzip.open(os.path.join(bbg_dir, "fundamentals_5y.csv.gz"), "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        idx = {c: i for i, c in enumerate(hdr)}
        it_i, id_i = idx["bbg_ticker"], idx["date"]
        for r in rd:
            t = r[it_i]
            if t not in needed:
                continue
            d = r[id_i]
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

            roe = pfloat(r[idx["RETURN_ON_EQUITY"]], -300, 300)
            if roe is None and "RETURN_COM_EQY" in idx:
                roe = pfloat(r[idx["RETURN_COM_EQY"]], -300, 300)
            roic = pfloat(r[idx["RETURN_ON_INVESTED_CAP"]], -300, 300)
            if roic is None and "RETURN_ON_INV_CAPITAL" in idx:
                roic = pfloat(r[idx["RETURN_ON_INV_CAPITAL"]], -300, 300)

            put("roe", roe)
            put("roic", roic)
            put("gm", pfloat(r[idx["GROSS_MARGIN"]], -100, 100))
            put("opm", pfloat(r[idx["OPER_MARGIN"]], -300, 100))
            put("lev", pfloat(r[idx["TOT_DEBT_TO_TOT_ASSET"]], 0, 150))
            put("ni", pfloat(r[idx["NET_INCOME"]]))
            put("ocf", pfloat(r[idx["CF_CASH_FROM_OPER"]]))
            if "CF_FREE_CASH_FLOW" in idx:
                put("fcf", pfloat(r[idx["CF_FREE_CASH_FLOW"]]))
            put("gp", pfloat(r[idx["GROSS_PROFIT"]]))
            put("ast", pfloat(r[idx["BS_TOT_ASSET"]], lo=0.01))
            put("rcv", pfloat(r[idx["BS_ACCT_NOTE_RCV"]], lo=0.0))
            put("inv", pfloat(r[idx["BS_INVENTORIES"]], lo=0.0))
            put("capex", pfloat(r[idx["CAPITAL_EXPEND"]]))
            put("rd", pfloat(r[idx["IS_RD_EXPEND"]], lo=0.0))
            put("sh", pfloat(r[idx["EQY_SH_OUT"]], lo=0.001))

    # 2. Load dividend yield & TTM OCF fallback from fundamentals_extra_5y.csv.gz
    dy_map = {}
    with gzip.open(os.path.join(bbg_dir, "fundamentals_extra_5y.csv.gz"), "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        idx = {c: i for i, c in enumerate(hdr)}
        it_i, id_i = idx["bbg_ticker"], idx["date"]
        i_dy = idx.get("EQY_DVD_YLD_IND")
        if i_dy is not None:
            for r in rd:
                t = r[it_i]
                if t not in needed:
                    continue
                v = pfloat(r[i_dy], 0, 40)
                if v is None:
                    continue
                prev = dy_map.get(t)
                if prev is None or r[id_i] >= prev[0]:
                    dy_map[t] = (r[id_i], v)

    shards = {"A": {}, "HK": {}, "US": {}}
    index_items = []

    for it in uni_items:
        code = str(it["code"]).strip()
        mkt = it["market"]
        if mkt not in shards:
            continue
        matched_t = None
        for cand in to_bbg_candidates(it):
            if cand in qdata:
                matched_t = cand
                break
        if not matched_t:
            continue

        qm_all = qdata[matched_t]
        # Keep only quarters that actually have accounting flow/balance sheet data (NI and Asset)
        valid_qtrs = sorted(
            q for q, fm in qm_all.items()
            if "ni" in fm and "ast" in fm
        )
        if len(valid_qtrs) < 5:
            continue

        # Pre-extract per-quarter raw values
        raw_q = []
        for q in valid_qtrs:
            fm = qm_all[q]
            get = lambda k: fm[k][1] if k in fm else None
            gp = get("gp")
            gm = get("gm")
            rev = (gp / (gm / 100.0)) if (gp is not None and gm is not None and gm > 1.0) else None
            raw_q.append({
                "q": q,
                "roe": get("roe"),
                "roic": get("roic"),
                "gm": gm,
                "opm": get("opm"),
                "lev": get("lev"),
                "ni": get("ni"),
                "ocf": get("ocf"),
                "fcf": get("fcf"),
                "gp": gp,
                "rev": rev,
                "ast": get("ast"),
                "rcv": get("rcv"),
                "inv": get("inv"),
                "capex": get("capex"),
                "rd": get("rd"),
                "sh": get("sh"),
            })

        # Build rolling 4Q TTM series starting at index 3
        series_keys = (
            "q", "roe", "roic", "npm", "ato", "em", "roa",
            "ni_ttm", "ocf_ttm", "fcf_ttm",
            "ocf_ni", "fcf_ni", "accrual", "capex_ocf", "rd_rev",
            "dso", "dio", "lev", "sh_yoy"
        )
        rec = {k: [] for k in series_keys}

        for i in range(3, len(raw_q)):
            w4 = raw_q[i - 3:i + 1]
            cur = raw_q[i]
            ast = cur["ast"]
            roe = cur["roe"]
            roic = cur["roic"]
            lev = cur["lev"]

            ni_ttm = sum(x["ni"] for x in w4)
            ocf_vals = [x["ocf"] for x in w4 if x["ocf"] is not None]
            ocf_ttm = sum(ocf_vals) if len(ocf_vals) == 4 else None

            fcf_vals = [x["fcf"] for x in w4 if x["fcf"] is not None]
            capex_vals = [abs(x["capex"]) for x in w4 if x["capex"] is not None]
            capex_ttm = sum(capex_vals) if len(capex_vals) == 4 else None
            # Prefer exact 4Q BBG CF_FREE_CASH_FLOW; fallback to 4Q OCF - 4Q CapEx (never assume CapEx=0 when unreported)
            if len(fcf_vals) == 4:
                fcf_ttm = sum(fcf_vals)
            elif ocf_ttm is not None and capex_ttm is not None:
                fcf_ttm = ocf_ttm - capex_ttm
            else:
                fcf_ttm = None

            rev_vals = [x["rev"] for x in w4 if x["rev"] is not None and x["rev"] > 0]
            rev_ttm = sum(rev_vals) if len(rev_vals) == 4 else None
            gp_vals = [x["gp"] for x in w4 if x["gp"] is not None]
            gp_ttm = sum(gp_vals) if len(gp_vals) == 4 else None
            rd_vals = [x["rd"] for x in w4 if x["rd"] is not None]
            rd_ttm = sum(rd_vals) if len(rd_vals) >= 3 else None

            roa = (ni_ttm / ast * 100.0) if (ast and ast > 0) else None
            npm = (ni_ttm / rev_ttm * 100.0) if (rev_ttm and rev_ttm > 0) else None
            if npm is not None and (npm < -200 or npm > 150):
                npm = None
            ato = (rev_ttm / ast) if (rev_ttm and ast and ast > 0) else None
            if ato is not None and ato > 15.0:
                ato = None

            # Exact DuPont Equity Multiplier: ROE / ROA when both positive, else 1/(1-lev)
            em = None
            if roe is not None and roa is not None and roe > 0 and roa > 0.2:
                cand_em = roe / roa
                if 0.5 <= cand_em <= 40.0:
                    em = cand_em
            if em is None and lev is not None and lev < 95.0:
                em = 1.0 / max(0.05, 1.0 - lev / 100.0)

            ocf_ni = None
            fcf_ni = None
            if ni_ttm > 0 and ocf_ttm is not None:
                v = ocf_ttm / ni_ttm
                if -5.0 <= v <= 10.0:
                    ocf_ni = v
            if ni_ttm > 0 and fcf_ttm is not None:
                v = fcf_ttm / ni_ttm
                if -5.0 <= v <= 10.0:
                    fcf_ni = v

            accrual = ((ni_ttm - ocf_ttm) / ast * 100.0) if (ocf_ttm is not None and ast > 0) else None
            if accrual is not None and (accrual < -100 or accrual > 100):
                accrual = None

            capex_ocf = (capex_ttm / ocf_ttm * 100.0) if (capex_ttm is not None and ocf_ttm is not None and ocf_ttm > 0) else None
            if capex_ocf is not None and capex_ocf > 300.0:
                capex_ocf = 300.0

            rd_rev = (rd_ttm / rev_ttm * 100.0) if (rd_ttm is not None and rev_ttm and rev_ttm > 0) else None
            if rd_rev is not None and rd_rev > 100.0:
                rd_rev = None

            dso = (cur["rcv"] / rev_ttm * 365.0) if (cur["rcv"] is not None and rev_ttm and rev_ttm > 0) else None
            if dso is not None and dso > 500.0:
                dso = None

            cogs_ttm = (rev_ttm - gp_ttm) if (rev_ttm is not None and gp_ttm is not None and rev_ttm > gp_ttm) else None
            dio = (cur["inv"] / cogs_ttm * 365.0) if (cur["inv"] is not None and cogs_ttm and cogs_ttm > 0) else None
            if dio is not None and dio > 500.0:
                dio = None

            sh_yoy = None
            if i >= 4 and cur["sh"] is not None and raw_q[i - 4]["sh"] is not None and raw_q[i - 4]["sh"] > 0:
                v = (cur["sh"] / raw_q[i - 4]["sh"] - 1.0) * 100.0
                if -50.0 <= v <= 200.0:
                    sh_yoy = v

            rec["q"].append(cur["q"])
            rec["roe"].append(r2(roe))
            rec["roic"].append(r2(roic))
            rec["npm"].append(r2(npm))
            rec["ato"].append(r2(ato))
            rec["em"].append(r2(em))
            rec["roa"].append(r2(roa))
            rec["ni_ttm"].append(r2(ni_ttm))
            rec["ocf_ttm"].append(r2(ocf_ttm))
            rec["fcf_ttm"].append(r2(fcf_ttm))
            rec["ocf_ni"].append(r2(ocf_ni))
            rec["fcf_ni"].append(r2(fcf_ni))
            rec["accrual"].append(r2(accrual))
            rec["capex_ocf"].append(r2(capex_ocf))
            rec["rd_rev"].append(r2(rd_rev))
            rec["dso"].append(r2(dso))
            rec["dio"].append(r2(dio))
            rec["lev"].append(r2(lev))
            rec["sh_yoy"].append(r2(sh_yoy))

        if len(rec["q"]) < 4:
            continue

        def last_v(k):
            for v in reversed(rec[k]):
                if v is not None:
                    return v
            return None

        dy_val = round(dy_map[matched_t][1], 2) if matched_t in dy_map else None

        shards[mkt][code] = rec
        index_items.append({
            "c": code,
            "n": it.get("name", code),
            "m": mkt,
            "s": it.get("sector", ""),
            "nq": len(rec["q"]),
            "q_last": rec["q"][-1],
            "roe": last_v("roe"),
            "roic": last_v("roic"),
            "npm": last_v("npm"),
            "ato": last_v("ato"),
            "em": last_v("em"),
            "ocf_ni": last_v("ocf_ni"),
            "fcf_ni": last_v("fcf_ni"),
            "accrual": last_v("accrual"),
            "capex_ocf": last_v("capex_ocf"),
            "rd_rev": last_v("rd_rev"),
            "dso": last_v("dso"),
            "lev": last_v("lev"),
            "sh_yoy": last_v("sh_yoy"),
            "dy": dy_val,
        })

    # Compute 5-dimension Earnings Quality Radar Scores (0-100) across full universe
    r_roe = pct_ranks([x["roe"] for x in index_items])
    r_roic = pct_ranks([x["roic"] for x in index_items])
    r_ocf = pct_ranks([x["ocf_ni"] for x in index_items])
    r_acc = pct_ranks([x["accrual"] for x in index_items], invert=True)  # lower accrual = higher cash quality
    r_ato = pct_ranks([x["ato"] for x in index_items])
    r_dso = pct_ranks([x["dso"] for x in index_items], invert=True)
    r_lev = pct_ranks([x["lev"] for x in index_items], invert=True)
    r_fcf = pct_ranks([x["fcf_ni"] for x in index_items])
    r_sh = pct_ranks([x["sh_yoy"] for x in index_items], invert=True)   # negative sh_yoy (buyback) = higher score
    r_dy = pct_ranks([x["dy"] for x in index_items])

    for i, x in enumerate(index_items):
        s_prof = round(0.5 * r_roe[i] + 0.5 * r_roic[i], 1)
        s_cash = round(0.55 * r_ocf[i] + 0.45 * r_acc[i], 1)
        s_eff = round(0.6 * r_ato[i] + 0.4 * r_dso[i], 1)
        s_safe = round(0.55 * r_lev[i] + 0.45 * r_fcf[i], 1)
        s_ret = round(0.55 * r_sh[i] + 0.45 * r_dy[i], 1)
        q_score = round(0.30 * s_prof + 0.30 * s_cash + 0.15 * s_eff + 0.15 * s_safe + 0.10 * s_ret, 1)
        x["qs"] = q_score
        x["sub"] = [s_prof, s_cash, s_eff, s_safe, s_ret]

    index_items.sort(key=lambda x: -x["qs"])

    out_dir = os.path.join(REPO_ROOT, "fa", "data")
    os.makedirs(out_dir, exist_ok=True)
    now_str = datetime.now(BJT).strftime("%Y-%m-%d %H:%M")

    idx_payload = {
        "updated_at": now_str,
        "schema_version": "1.0.0",
        "asof": max_date,
        "count": len(index_items),
        "markets": {k: len(v) for k, v in shards.items()},
        "items": index_items,
    }
    with open(os.path.join(out_dir, "fa_index.json"), "w", encoding="utf-8") as f:
        json.dump(idx_payload, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    for mk, data in shards.items():
        with open(os.path.join(out_dir, f"fa_{mk}.json"), "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    print(f"FA built: {len(index_items)} stocks (A={len(shards['A'])}, HK={len(shards['HK'])}, US={len(shards['US'])}), asof={max_date}")
    by_c = {x["c"]: x for x in index_items}
    for c in ("NVDA", "AAPL", "00700", "600519.SH"):
        if c in by_c:
            x = by_c[c]
            print(f"  {c:10s}: ROE={x['roe']}% = NPM {x['npm']}% × ATO {x['ato']}x × EM {x['em']}x | OCF/NI={x['ocf_ni']}x | Accr={x['accrual']}% | ShYoY={x['sh_yoy']}% | QS={x['qs']}")
    for fn in ("fa_index.json", "fa_A.json", "fa_HK.json", "fa_US.json"):
        print(f"  {fn}: {os.path.getsize(os.path.join(out_dir, fn))/1024:.1f} KB")


if __name__ == "__main__":
    main()
