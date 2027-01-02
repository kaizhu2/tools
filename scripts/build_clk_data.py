#!/usr/bin/env python3
"""
Build CLK (Bloomberg ECST — Merrill Lynch Investment Clock & 10Y Quadrant Asset Rotation Backtest)
dataset from official FRED monthly macro indicators + Yahoo Finance monthly asset closes.

Methodology (Trevor Greetham / Merrill Lynch Investment Clock):
  - Growth Axis (X)    = 0.5 * Z(INDPRO YoY - 12M MA) + 0.5 * Z(PAYEMS YoY - 12M MA)
  - Inflation Axis (Y) = 0.5 * Z(CPI YoY - 12M MA)    + 0.5 * Z(Core PCE YoY - 12M MA)
  - 4 Quadrants:
      Recovery (复苏):    Growth >= 0, Inflation <  0  (Equities lead)
      Overheat (过热):    Growth >= 0, Inflation >= 0  (Commodities lead)
      Stagflation (滞胀): Growth <  0, Inflation >= 0  (Cash / Gold defend)
      Reflation (衰退):   Growth <  0, Inflation <  0  (Long Bonds lead)

Outputs:
  - clk/data/clk_data.json  (updated_at first key, 10Y monthly clock trajectory + 5-asset quadrant backtest)
"""
import bisect
import gzip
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

FRED_IDS = ["CPIAUCSL", "PCEPILFE", "INDPRO", "PAYEMS", "UNRATE", "DGS3MO", "SP500"]
YF_ASSETS = [("TLT", "TLT"), ("GOLD", "GC=F"), ("OIL", "CL=F")]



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

def fetch_fred(sid, start="2014-01-01"):
    url = f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={sid}&cosd={start}"
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/csv,text/plain,*/*"})
            with urllib.request.urlopen(req, timeout=20) as resp:
                text = resp.read().decode("utf-8", errors="ignore")
            out = {}
            for line in text.splitlines()[1:]:
                p = line.split(",")
                if len(p) >= 2 and p[1].strip() and p[1].strip() != ".":
                    try:
                        v = float(p[1].strip())
                        if math.isfinite(v):
                            out[p[0].strip()] = v
                    except ValueError:
                        pass
            return sid, out
        except Exception as e:
            if attempt == 2:
                print(f"  [WARN] FRED {sid} failed after 3 attempts: {e}")
                return sid, {}
            time.sleep(1.5 * (attempt + 1))
    return sid, {}


def fetch_yf_monthly(sym):
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.request.quote(sym)}?range=12y&interval=1mo"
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
            cl = res["indicators"].get("adjclose", [{}])[0].get("adjclose") or res["indicators"]["quote"][0]["close"]
            out = {}
            for t, c in zip(ts, cl):
                if c is not None and math.isfinite(c) and c > 0:
                    ym = datetime.fromtimestamp(t, tz=timezone.utc).strftime("%Y-%m")
                    out[ym] = float(c)
            return sym, out
        except Exception:
            if attempt == 2:
                return sym, {}
    return sym, {}


def to_month_end(dmap):
    out = {}
    for d in sorted(dmap.keys()):
        out[d[:7]] = dmap[d]
    return out


def yoy_series(m_map, months):
    out = {}
    for ym in months:
        y, m = int(ym[:4]), int(ym[5:7])
        prev = f"{y - 1:04d}-{m:02d}"
        if ym in m_map and prev in m_map and m_map[prev] > 0:
            out[ym] = (m_map[ym] / m_map[prev] - 1.0) * 100.0
    return out


def momentum_z(yoy_map, months):
    # Deviation from trailing 12M moving average, standardized to Z-score (winsorized [-3, 3])
    dev = {}
    for i, ym in enumerate(months):
        if ym not in yoy_map or i < 12:
            continue
        win = [yoy_map[months[j]] for j in range(i - 12, i) if months[j] in yoy_map]
        if len(win) >= 8:
            dev[ym] = yoy_map[ym] - (sum(win) / len(win))
    vals = list(dev.values())
    if len(vals) < 10:
        return {}
    mu = sum(vals) / len(vals)
    sd = math.sqrt(sum((v - mu) ** 2 for v in vals) / len(vals)) or 1.0
    return {ym: max(-3.0, min(3.0, (v - mu) / sd)) for ym, v in dev.items()}


def quad_of(g, inf):
    if g >= 0 and inf < 0:
        return "recovery"
    if g >= 0 and inf >= 0:
        return "overheat"
    if g < 0 and inf >= 0:
        return "stagflation"
    return "reflation"


def main():
    _existing = os.path.join(REPO_ROOT, "clk/data/clk_data.json")
    if not fred_reachable() and os.path.exists(_existing):
        print(f"[SKIP] FRED unreachable; keeping existing {_existing}")
        return
    f_raw = {}
    y_raw = {}
    with ThreadPoolExecutor(max_workers=10) as ex:
        f_futs = [ex.submit(fetch_fred, s) for s in FRED_IDS]
        y_futs = [ex.submit(fetch_yf_monthly, s) for _, s in YF_ASSETS]
        for fut in f_futs:
            k, v = fut.result()
            f_raw[k] = v
            print(f"  FRED {k:10s}: {len(v)} obs")
        for fut in y_futs:
            k, v = fut.result()
            y_raw[k] = v
            print(f"  YF   {k:10s}: {len(v)} mos")

    m_cpi = to_month_end(f_raw["CPIAUCSL"])
    m_pce = to_month_end(f_raw["PCEPILFE"])
    m_ip = to_month_end(f_raw["INDPRO"])
    m_pay = to_month_end(f_raw["PAYEMS"])
    m_unr = to_month_end(f_raw["UNRATE"])
    m_spx = to_month_end(f_raw["SP500"])
    m_t3m = to_month_end(f_raw["DGS3MO"])
    m_tlt = y_raw.get("TLT", {})
    m_gold = y_raw.get("GC=F", {})
    m_oil = y_raw.get("CL=F", {})

    months = sorted(set(m_cpi.keys()) & set(m_ip.keys()) & set(m_pay.keys()))
    y_cpi = yoy_series(m_cpi, months)
    y_pce = yoy_series(m_pce, months)
    y_ip = yoy_series(m_ip, months)
    y_pay = yoy_series(m_pay, months)

    z_cpi = momentum_z(y_cpi, months)
    z_pce = momentum_z(y_pce, months)
    z_ip = momentum_z(y_ip, months)
    z_pay = momentum_z(y_pay, months)

    # Keep 2016-01 onward
    pts = []
    for ym in months:
        if ym < "2016-01":
            continue
        if ym not in z_cpi or ym not in z_ip:
            continue
        g_raw = 0.5 * z_ip[ym] + 0.5 * z_pay.get(ym, z_ip[ym])
        i_raw = 0.5 * z_cpi[ym] + 0.5 * z_pce.get(ym, z_cpi[ym])
        pts.append({
            "ym": ym,
            "g_raw": g_raw,
            "i_raw": i_raw,
            "cpi": round(y_cpi[ym], 2),
            "pce": round(y_pce[ym], 2) if ym in y_pce else None,
            "ip": round(y_ip[ym], 2),
            "pay": round(y_pay[ym], 2) if ym in y_pay else None,
            "unr": round(m_unr[ym], 1) if ym in m_unr else None,
        })

    # Smooth 3M moving average for clean clock trajectory
    for i in range(len(pts)):
        win = pts[max(0, i - 2):i + 1]
        g = sum(x["g_raw"] for x in win) / len(win)
        inf = sum(x["i_raw"] for x in win) / len(win)
        pts[i]["g"] = round(g, 2)
        pts[i]["inf"] = round(inf, 2)
        pts[i]["q"] = quad_of(g, inf)

    # Compute 10Y monthly asset returns per quadrant (next-month / contemporaneous monthly return)
    asset_maps = {
        "SPX": m_spx,
        "TLT": m_tlt,
        "GOLD": m_gold,
        "OIL": m_oil,
    }
    q_rets = {q: {a: [] for a in ("SPX", "TLT", "GOLD", "OIL", "CASH")} for q in ("recovery", "overheat", "stagflation", "reflation")}
    for i in range(1, len(pts)):
        ym0, ym1 = pts[i - 1]["ym"], pts[i]["ym"]
        q = pts[i]["q"]
        for a, amap in asset_maps.items():
            if ym0 in amap and ym1 in amap and amap[ym0] > 0:
                q_rets[q][a].append((amap[ym1] / amap[ym0] - 1.0) * 100.0)
        if ym1 in m_t3m:
            q_rets[q]["CASH"].append(m_t3m[ym1] / 12.0)

    quad_stats = {}
    for q, am in q_rets.items():
        quad_stats[q] = {"n_months": len(am["SPX"]), "assets": {}}
        for a, arr in am.items():
            if arr:
                ann = round((sum(arr) / len(arr)) * 12.0, 1)
                win_r = round(sum(1 for r in arr if r > 0) / len(arr) * 100.0, 1)
                quad_stats[q]["assets"][a] = {"ann": ann, "win": win_r}
            else:
                quad_stats[q]["assets"][a] = {"ann": None, "win": None}

    out_dir = os.path.join(REPO_ROOT, "clk", "data")
    os.makedirs(out_dir, exist_ok=True)
    now_str = datetime.now(BJT).strftime("%Y-%m-%d %H:%M")

    # Strip raw intermediate keys
    clean_pts = [{k: x[k] for k in ("ym", "g", "inf", "q", "cpi", "pce", "ip", "pay", "unr")} for x in pts]
    cur = clean_pts[-1]

    payload = {
        "updated_at": now_str,
        "schema_version": "1.0.0",
        "asof": cur["ym"],
        "current": cur,
        "quad_stats": quad_stats,
        "pts": clean_pts,
    }
    out_p = os.path.join(out_dir, "clk_data.json")
    with open(out_p, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    print(f"CLK built: asof={cur['ym']}, quad={cur['q']} (G={cur['g']}, Inf={cur['inf']}, CPI={cur['cpi']}%, CorePCE={cur['pce']}%, IP={cur['ip']}%)")
    for q, st in quad_stats.items():
        print(f"  {q:12s} ({st['n_months']:2d}m):", {a: f"{v['ann']}%" for a, v in st["assets"].items()})
    print(f"  clk_data.json: {os.path.getsize(out_p)/1024:.1f} KB")


if __name__ == "__main__":
    main()
