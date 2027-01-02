#!/usr/bin/env python3
"""
Build LIQ (Bloomberg FED / CRVD — Fed Net Liquidity, TGA/RRP, Credit OAS & Financial Stress Gauge)
dataset from official FRED daily/weekly CSVs.

Exact Unit Verification:
  - WALCL, WTREGEN, WRESBAL : Millions USD -> divide by 1e6 for Trillions USD ($T)
  - RRPONTSYD               : Billions USD -> divide by 1e3 for Trillions USD ($T)
  - Net Liquidity ($T)      = WALCL/1e6 - WTREGEN/1e6 - RRPONTSYD/1e3
  - BAMLH0A0HYM2, BAMLC0A0CM, BAMLH0A3HYC : Percentage points -> multiply by 100 for bp

Outputs:
  - liq/data/liq_data.json  (updated_at first key, 10Y weekly aligned series + gauge + matrix)
"""
import bisect
import json
import math
import os
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BJT = timezone(timedelta(hours=8))
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

SERIES = [
    "WALCL", "WTREGEN", "RRPONTSYD", "WRESBAL",
    "BAMLH0A0HYM2", "BAMLC0A0CM", "BAMLH0A3HYC",
    "STLFSI4", "NFCI", "VIXCLS", "SP500", "NASDAQ100",
    "SOFR", "IORB",
]



def fred_reachable(timeout=8):
    """Fast-fail probe so tarpitted cloud IPs don't burn 10+ min timing out on 40 series."""
    url = "https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS10&cosd=2026-01-01"
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/csv,text/plain,*/*"})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            head = resp.read(256).decode("utf-8", errors="ignore")
            return "," in head and ("DATE" in head.upper() or "OBSERVATION_DATE" in head.upper())
    except Exception as e:
        print(f"  [FRED probe] unreachable ({e}); preserving existing dataset.")
        return False

def fetch_fred(sid, start="2016-01-01"):
    url = f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={sid}&cosd={start}"
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/csv,text/plain,*/*"})
            with urllib.request.urlopen(req, timeout=20) as resp:
                text = resp.read().decode("utf-8", errors="ignore")
            out = {}
            for line in text.splitlines()[1:]:
                parts = line.split(",")
                if len(parts) < 2:
                    continue
                d, v = parts[0].strip(), parts[1].strip()
                if not v or v == ".":
                    continue
                try:
                    fv = float(v)
                    if math.isfinite(fv):
                        out[d] = fv
                except ValueError:
                    continue
            return sid, out
        except Exception as e:
            if attempt == 2:
                print(f"  [WARN] FRED {sid} failed after 3 attempts: {e}")
                return sid, {}
            time.sleep(1.5 * (attempt + 1))
    return sid, {}


def r2(v):
    return round(v, 2) if (v is not None and math.isfinite(v)) else None


def r3(v):
    return round(v, 3) if (v is not None and math.isfinite(v)) else None


def nearest(dates, dmap, target_d):
    if not dates:
        return None
    pos = bisect.bisect_right(dates, target_d) - 1
    if pos < 0:
        return None
    return dmap[dates[pos]]


def pct_rank(arr, cur, invert=False):
    vals = sorted(v for v in arr if v is not None and math.isfinite(v))
    if len(vals) < 5 or cur is None:
        return 50.0
    p = bisect.bisect_right(vals, cur) / len(vals) * 100.0
    return round(100.0 - p if invert else p, 1)


def main():
    _existing = os.path.join(REPO_ROOT, "liq/data/liq_data.json")
    if not fred_reachable() and os.path.exists(_existing):
        print(f"[SKIP] FRED unreachable; keeping existing {_existing}")
        return
    raw = {}
    with ThreadPoolExecutor(max_workers=4) as ex:
        for sid, dmap in ex.map(fetch_fred, SERIES):
            raw[sid] = dmap
            print(f"  FRED {sid:14s}: {len(dmap)} obs")

    s_dates = {sid: sorted(dmap.keys()) for sid, dmap in raw.items()}
    master_dates = s_dates.get("SP500", []) or s_dates.get("WALCL", [])
    if len(master_dates) < 50:
        raise RuntimeError("Failed to fetch core FRED series")
    asof = master_dates[-1]

    # Sample weekly (week-end) across 10Y
    by_wk = {}
    for d in master_dates:
        dt = datetime.strptime(d, "%Y-%m-%d")
        by_wk[dt.strftime("%G-W%V")] = d
    wk_dates = sorted(by_wk.values())
    if wk_dates[-1] != asof:
        wk_dates.append(asof)

    hist = {
        "d": [], "walcl": [], "tga": [], "rrp": [], "res": [], "net_liq": [],
        "hy": [], "ig": [], "ccc": [], "hy_ig": [],
        "stlfsi": [], "nfci": [], "vix": [], "sofr_iorb": [],
        "spx": [], "ndx": [],
    }

    for d in wk_dates:
        w = nearest(s_dates["WALCL"], raw["WALCL"], d)
        tga = nearest(s_dates["WTREGEN"], raw["WTREGEN"], d)
        rrp = nearest(s_dates["RRPONTSYD"], raw["RRPONTSYD"], d)
        res = nearest(s_dates["WRESBAL"], raw["WRESBAL"], d)
        hy = nearest(s_dates["BAMLH0A0HYM2"], raw["BAMLH0A0HYM2"], d)
        ig = nearest(s_dates["BAMLC0A0CM"], raw["BAMLC0A0CM"], d)
        ccc = nearest(s_dates["BAMLH0A3HYC"], raw["BAMLH0A3HYC"], d)
        stl = nearest(s_dates["STLFSI4"], raw["STLFSI4"], d)
        nfci = nearest(s_dates["NFCI"], raw["NFCI"], d)
        vix = nearest(s_dates["VIXCLS"], raw["VIXCLS"], d)
        spx = nearest(s_dates["SP500"], raw["SP500"], d)
        ndx = nearest(s_dates["NASDAQ100"], raw["NASDAQ100"], d)
        sofr = nearest(s_dates["SOFR"], raw["SOFR"], d)
        iorb = nearest(s_dates["IORB"], raw["IORB"], d)

        w_t = (w / 1e6) if w is not None else None
        tga_t = (tga / 1e6) if tga is not None else None
        rrp_t = (rrp / 1e3) if rrp is not None else None
        res_t = (res / 1e6) if res is not None else None
        nl_t = (w_t - tga_t - rrp_t) if (w_t is not None and tga_t is not None and rrp_t is not None) else None

        hy_bp = round(hy * 100) if hy is not None else None
        ig_bp = round(ig * 100) if ig is not None else None
        ccc_bp = round(ccc * 100) if ccc is not None else None
        hy_ig_bp = (hy_bp - ig_bp) if (hy_bp is not None and ig_bp is not None) else None
        si_bp = round((sofr - iorb) * 100, 1) if (sofr is not None and iorb is not None) else None

        hist["d"].append(d)
        hist["walcl"].append(r3(w_t))
        hist["tga"].append(r3(tga_t))
        hist["rrp"].append(r3(rrp_t))
        hist["res"].append(r3(res_t))
        hist["net_liq"].append(r3(nl_t))
        hist["hy"].append(hy_bp)
        hist["ig"].append(ig_bp)
        hist["ccc"].append(ccc_bp)
        hist["hy_ig"].append(hy_ig_bp)
        hist["stlfsi"].append(r2(stl))
        hist["nfci"].append(r2(nfci))
        hist["vix"].append(r2(vix))
        hist["sofr_iorb"].append(si_bp)
        hist["spx"].append(r2(spx))
        hist["ndx"].append(r2(ndx))

    # 13W net liquidity impulse series ($B) for percentile ranking
    nl_arr = hist["net_liq"]
    imp13 = [None] * len(nl_arr)
    for i in range(13, len(nl_arr)):
        if nl_arr[i] is not None and nl_arr[i - 13] is not None:
            imp13[i] = round((nl_arr[i] - nl_arr[i - 13]) * 1000.0, 1)

    cur_nl = nl_arr[-1]
    nl_chg4w = round((nl_arr[-1] - nl_arr[-5]) * 1000.0, 1) if (len(nl_arr) >= 5 and nl_arr[-1] and nl_arr[-5]) else None
    nl_chg13w = imp13[-1]

    # 5-component Macro Liquidity & Risk-On Temperature (0-100)
    sc_liq = pct_rank(imp13, nl_chg13w, invert=False)
    sc_hy = pct_rank(hist["hy"], hist["hy"][-1], invert=True)
    sc_nfci = pct_rank(hist["nfci"], hist["nfci"][-1], invert=True)
    sc_vix = pct_rank(hist["vix"], hist["vix"][-1], invert=True)
    sc_repo = pct_rank(hist["sofr_iorb"], hist["sofr_iorb"][-1], invert=True)
    temp_score = round(0.25 * sc_liq + 0.25 * sc_hy + 0.20 * sc_nfci + 0.15 * sc_vix + 0.15 * sc_repo, 1)

    if temp_score >= 70:
        temp_lbl = "流动性充裕 · 风险偏好顺风"
    elif temp_score >= 45:
        temp_lbl = "流动性中性 · 信用温和"
    elif temp_score >= 25:
        temp_lbl = "边际偏紧 · 关注信用利差"
    else:
        temp_lbl = "流动性紧张 · 风险防御预警"

    # Build summary matrix table
    def row_stat(name, code, unit, arr, dec=2):
        cur = arr[-1]
        v1w = arr[-2] if len(arr) >= 2 else None
        v1m = arr[-5] if len(arr) >= 5 else None
        v3m = arr[-14] if len(arr) >= 14 else None
        v1y = arr[-53] if len(arr) >= 53 else None
        valid = sorted(v for v in arr if v is not None)
        return {
            "name": name, "code": code, "unit": unit, "dec": dec,
            "now": cur,
            "d1w": round(cur - v1w, dec) if (cur is not None and v1w is not None) else None,
            "d1m": round(cur - v1m, dec) if (cur is not None and v1m is not None) else None,
            "d3m": round(cur - v3m, dec) if (cur is not None and v3m is not None) else None,
            "d1y": round(cur - v1y, dec) if (cur is not None and v1y is not None) else None,
            "lo": valid[0] if valid else None,
            "hi": valid[-1] if valid else None,
            "pct": pct_rank(arr, cur, invert=False),
        }

    matrix = [
        row_stat("美联储净流动性 (Net Liq)", "WALCL−TGA−RRP", "$T", hist["net_liq"], 3),
        row_stat("美联储总资产", "WALCL", "$T", hist["walcl"], 3),
        row_stat("财政部 TGA 账户", "WTREGEN", "$T", hist["tga"], 3),
        row_stat("隔夜逆回购 ON RRP", "RRPONTSYD", "$T", hist["rrp"], 3),
        row_stat("银行准备金余额", "WRESBAL", "$T", hist["res"], 3),
        row_stat("美国高收益债利差 (HY OAS)", "BAMLH0A0HYM2", "bp", hist["hy"], 0),
        row_stat("美国投资级债利差 (IG OAS)", "BAMLC0A0CM", "bp", hist["ig"], 0),
        row_stat("CCC 级尾部信用利差", "BAMLH0A3HYC", "bp", hist["ccc"], 0),
        row_stat("圣路易斯金融压力指数", "STLFSI4", "idx", hist["stlfsi"], 2),
        row_stat("芝加哥金融条件指数", "NFCI", "idx", hist["nfci"], 2),
        row_stat("VIX 恐慌指数", "VIXCLS", "pt", hist["vix"], 2),
        row_stat("Repo 融资利差 (SOFR−IORB)", "SOFR−IORB", "bp", hist["sofr_iorb"], 1),
    ]

    out_dir = os.path.join(REPO_ROOT, "liq", "data")
    os.makedirs(out_dir, exist_ok=True)
    now_str = datetime.now(BJT).strftime("%Y-%m-%d %H:%M")

    payload = {
        "updated_at": now_str,
        "schema_version": "1.0.0",
        "asof": asof,
        "fed_asof": s_dates["WALCL"][-1] if s_dates.get("WALCL") else asof,
        "latest": {
            "net_liq": cur_nl,
            "nl_chg4w": nl_chg4w,
            "nl_chg13w": nl_chg13w,
            "walcl": hist["walcl"][-1],
            "tga": hist["tga"][-1],
            "rrp": hist["rrp"][-1],
            "res": hist["res"][-1],
            "hy": hist["hy"][-1],
            "ig": hist["ig"][-1],
            "ccc": hist["ccc"][-1],
            "nfci": hist["nfci"][-1],
            "stlfsi": hist["stlfsi"][-1],
            "vix": hist["vix"][-1],
            "sofr_iorb": hist["sofr_iorb"][-1],
            "spx": hist["spx"][-1],
            "ndx": hist["ndx"][-1],
        },
        "gauge": {
            "score": temp_score,
            "label": temp_lbl,
            "subs": [
                {"k": "净流动性13W脉冲", "v": sc_liq},
                {"k": "HY 信用宽松度", "v": sc_hy},
                {"k": "金融条件 NFCI", "v": sc_nfci},
                {"k": "VIX 波动率平静度", "v": sc_vix},
                {"k": "Repo 融资充裕度", "v": sc_repo},
            ],
        },
        "matrix": matrix,
        "hist": hist,
    }
    out_p = os.path.join(out_dir, "liq_data.json")
    with open(out_p, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    print(f"LIQ built: asof={asof}, NetLiq=${cur_nl}T (4W {nl_chg4w:+}B, 13W {nl_chg13w:+}B), HY={hist['hy'][-1]}bp, Temp={temp_score} ({temp_lbl})")
    print(f"  liq_data.json: {os.path.getsize(out_p)/1024:.1f} KB ({len(wk_dates)} weekly pts)")


if __name__ == "__main__":
    main()
