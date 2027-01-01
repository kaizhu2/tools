#!/usr/bin/env python3
"""
Build MRR (Member Ranked Returns, Market Map Treemap, Contribution & Breadth)
snapshot across all WorkBuddy index universes (SPX500, NDX100, CSI300, ChiNext, STAR50, HKConnect, ALL).

Computes per stock:
  - Multi-horizon returns: 1W, 1M (4W), 3M (13W), YTD, 1Y (52W), 3Y (156W), 5Y (full)
  - Market Cap in USD Billions (for cross-market treemap & cap-weighted contribution)
  - Breadth indicators: above 20W MA, above 50W MA, % distance from 52W High, % from 52W Low
  - 4W avg weekly turnover ratio (%)

Output:
  - mrr/data/mrr_snapshot.json (updated_at first top-level key)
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


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--wb-dir", default=os.path.join(os.path.dirname(REPO_ROOT), "wb_ref"))
    args = ap.parse_args()

    fx = load_live_fx()
    usdcny, usdhkd = fx["USDCNY"], fx["USDHKD"]

    uni_path = os.path.join(args.wb_dir, "shared", "universe.json")
    px_path = os.path.join(args.wb_dir, "shared", "bbg_5y", "prices_vol_mc_5y.csv.gz")

    with open(uni_path, "r", encoding="utf-8") as f:
        uni = json.load(f)
    uni_items = []
    for mk in ("a", "hk", "us"):
        uni_items.extend(uni.get(mk, []))

    needed = set()
    for it in uni_items:
        for cand in to_bbg_candidates(it):
            needed.add(cand)

    # Load weekly price, mktcap, turnover series
    series_map = {}
    all_dates = set()
    with gzip.open(px_path, "rt", encoding="utf-8") as f:
        rd = csv.reader(f)
        hdr = next(rd)
        it_i, id_i, ip_i, im_i, ito_i = (
            hdr.index("bbg_ticker"), hdr.index("date"),
            hdr.index("PX_LAST"), hdr.index("CUR_MKT_CAP"), hdr.index("TURNOVER"),
        )
        iv_i = hdr.index("PX_VOLUME") if "PX_VOLUME" in hdr else -1
        _last_px = {}
        for r in rd:
            t = r[it_i]
            if t not in needed:
                continue
            p = pfloat(r[ip_i])
            if p is None or p < 1.0:
                continue
            v_val = pfloat(r[iv_i]) if (iv_i >= 0 and len(r) > iv_i) else None
            if t in _last_px and p == _last_px[t] and (v_val is None or v_val <= 0):
                continue
            _last_px[t] = p
            d = r[id_i]
            all_dates.add(d)
            series_map.setdefault(t, []).append((d, p, pfloat(r[im_i]), pfloat(r[ito_i])))

    dates = sorted(all_dates)
    asof_date = dates[-1]
    ytd_year = asof_date[:4]

    items = []
    for it in uni_items:
        matched = None
        for cand in to_bbg_candidates(it):
            if cand in series_map and len(series_map[cand]) >= 8:
                matched = cand
                break
        if not matched:
            continue

        recs = sorted(series_map[matched], key=lambda x: x[0])
        dts = [x[0] for x in recs]
        pxs = [x[1] for x in recs]
        mcs = [x[2] for x in recs]
        tos = [x[3] for x in recs]
        n = len(pxs)
        last_p = pxs[-1]

        def ret_w(w):
            if n > w and pxs[-1 - w] > 0:
                return round(((last_p / pxs[-1 - w]) - 1.0) * 100.0, 2)
            return None

        # YTD return: vs last close strictly before current year
        ytd_p = None
        for i in range(n - 1, -1, -1):
            if dts[i] < f"{ytd_year}-01-01":
                ytd_p = pxs[i]
                break
        r_ytd = round(((last_p / ytd_p) - 1.0) * 100.0, 2) if (ytd_p and ytd_p > 0) else None
        r_5y = round(((last_p / pxs[0]) - 1.0) * 100.0, 2) if (n >= 200 and pxs[0] > 0) else None

        # Breadth metrics: 20W MA, 50W MA, 52W High/Low distance
        ma20 = sum(pxs[-20:]) / 20.0 if n >= 20 else None
        ma50 = sum(pxs[-50:]) / 50.0 if n >= 50 else None
        d_ma20 = round(((last_p / ma20) - 1.0) * 100.0, 1) if ma20 else None
        d_ma50 = round(((last_p / ma50) - 1.0) * 100.0, 1) if ma50 else None

        win52 = pxs[-52:] if n >= 12 else pxs
        hi52, lo52 = max(win52), min(win52)
        from_hi52 = round(((last_p / hi52) - 1.0) * 100.0, 1) if hi52 > 0 else None
        from_lo52 = round(((last_p / lo52) - 1.0) * 100.0, 1) if lo52 > 0 else None

        # Latest MktCap in USD Billions
        mc_raw = next((v for v in reversed(mcs) if v is not None and v > 0), None)
        mk = it["market"]
        mc_usd_b = None
        if mc_raw is not None:
            if mk == "A":
                mc_usd_b = round((mc_raw / usdcny) / 1000.0, 2)
            elif mk == "HK":
                mc_usd_b = round((mc_raw / usdhkd) / 1000.0, 2)
            else:
                mc_usd_b = round(mc_raw / 1000.0, 2)

        # 4W avg weekly turnover %
        tr_vals = []
        for k in range(max(0, n - 4), n):
            if tos[k] is not None and mcs[k] is not None and mcs[k] > 0:
                tr_vals.append((tos[k] / (mcs[k] * 1e6)) * 100.0)
        turn4w = round(sum(tr_vals) / len(tr_vals), 2) if tr_vals else None

        # Normalize index membership tags
        raw_idxs = it.get("indices") or []
        idx_tags = []
        for tg in raw_idxs:
            if tg in ("CSI300", "ChiNext", "STAR50", "SPX500", "NDX100"):
                idx_tags.append(tg)
            elif tg == "HKConnect_ADT10M":
                idx_tags.append("HKConnect")
        if not idx_tags:
            idx_tags.append("HKConnect" if mk == "HK" else ("SPX500" if mk == "US" else "CSI300"))

        items.append({
            "c": str(it["code"]).strip(),
            "m": mk,
            "n": str(it.get("name") or it["code"]).strip(),
            "s": str(it.get("sector_zh") or it.get("sector") or "其他").strip(),
            "idx": idx_tags,
            "px": round(last_p, 2),
            "mc": mc_usd_b,
            "r": {
                "1w": ret_w(1),
                "1m": ret_w(4),
                "3m": ret_w(13),
                "ytd": r_ytd,
                "1y": ret_w(52),
                "3y": ret_w(156),
                "5y": r_5y,
            },
            "ma20": d_ma20,
            "ma50": d_ma50,
            "hi52": from_hi52,
            "lo52": from_lo52,
            "turn": turn4w,
        })

    now_bjt = datetime.now(BJT).strftime("%Y-%m-%d %H:%M")
    out = {
        "updated_at": now_bjt,
        "schema_version": "1.0.0",
        "asof_date": asof_date,
        "n_stocks": len(items),
        "indices": [
            {"id": "SPX500", "lbl": "标普 500 (SPX500)"},
            {"id": "NDX100", "lbl": "纳斯达克 100 (NDX100)"},
            {"id": "CSI300", "lbl": "沪深 300 (CSI300)"},
            {"id": "ChiNext", "lbl": "创业板指 (ChiNext)"},
            {"id": "STAR50", "lbl": "科创 50 (STAR50)"},
            {"id": "HKConnect", "lbl": "港股通核心 (HKConnect)"},
            {"id": "ALL", "lbl": "全三地股票池 (ALL)"},
        ],
        "items": items,
    }
    out_dir = os.path.join(REPO_ROOT, "mrr", "data")
    os.makedirs(out_dir, exist_ok=True)
    op = os.path.join(out_dir, "mrr_snapshot.json")
    with open(op, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    print(f"Built MRR snapshot: {len(items)} stocks -> {op} ({os.path.getsize(op):,} B)")


if __name__ == "__main__":
    main()
