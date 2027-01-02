#!/usr/bin/env python3
"""
Build YCRV (Bloomberg GC / YCRV — US Treasury Yield Curve, Spreads, Real vs Breakeven Inflation)
dataset from official Federal Reserve Economic Data (FRED) daily CSVs.

Outputs:
  - ycrv/data/ycrv_data.json  (updated_at first key, 10Y weekly history + full-tenor curve snapshots)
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

TENORS = [
    ("1M", "DGS1MO", 1 / 12),
    ("3M", "DGS3MO", 0.25),
    ("6M", "DGS6MO", 0.5),
    ("1Y", "DGS1", 1.0),
    ("2Y", "DGS2", 2.0),
    ("3Y", "DGS3", 3.0),
    ("5Y", "DGS5", 5.0),
    ("7Y", "DGS7", 7.0),
    ("10Y", "DGS10", 10.0),
    ("20Y", "DGS20", 20.0),
    ("30Y", "DGS30", 30.0),
]

EXTRA_SERIES = ["DFII5", "DFII10", "DFII30", "T5YIE", "T10YIE", "T5YIFR", "DFF"]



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
                        out[d] = round(fv, 3)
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


def nearest_val(dates, dmap, target_d):
    if not dates:
        return None
    pos = bisect.bisect_right(dates, target_d) - 1
    if pos < 0:
        return None
    return dmap[dates[pos]]


def classify_regime(d2, d10):
    if d2 is None or d10 is None:
        return "平稳", "neutral"
    ds = d10 - d2
    if abs(ds) < 0.05 and abs(d10) < 0.08:
        return "窄幅震荡", "neutral"
    if ds > 0:
        return ("熊陡 (Bear Steepener)", "bear_steep") if d10 >= 0 else ("牛陡 (Bull Steepener)", "bull_steep")
    return ("熊平 (Bear Flattener)", "bear_flat") if d2 >= 0 else ("牛平 (Bull Flattener)", "bull_flat")


def main():
    _existing = os.path.join(REPO_ROOT, "ycrv/data/ycrv_data.json")
    if not fred_reachable() and os.path.exists(_existing):
        print(f"[SKIP] FRED unreachable; keeping existing {_existing}")
        return
    all_ids = [s[1] for s in TENORS] + EXTRA_SERIES
    raw = {}
    with ThreadPoolExecutor(max_workers=4) as ex:
        for sid, dmap in ex.map(fetch_fred, all_ids):
            raw[sid] = dmap
            print(f"  FRED {sid:8s}: {len(dmap)} obs")

    # Sorted date arrays per series
    s_dates = {sid: sorted(dmap.keys()) for sid, dmap in raw.items()}
    # Master calendar from DGS10
    master_dates = s_dates.get("DGS10", [])
    if len(master_dates) < 50:
        raise RuntimeError("Failed to fetch DGS10 from FRED")
    asof = master_dates[-1]

    def curve_at(target_d):
        return [nearest_val(s_dates[sid], raw[sid], target_d) for _, sid, _ in TENORS]

    def shift_date(base_d, days):
        return (datetime.strptime(base_d, "%Y-%m-%d") - timedelta(days=days)).strftime("%Y-%m-%d")

    # Key curve snapshots
    snap_specs = [
        ("now", f"最新 ({asof})", asof),
        ("1w", "1周前", shift_date(asof, 7)),
        ("1m", "1月前", shift_date(asof, 30)),
        ("3m", "3月前", shift_date(asof, 90)),
        ("6m", "6月前", shift_date(asof, 180)),
        ("1y", "1年前", shift_date(asof, 365)),
        ("2y", "2年前", shift_date(asof, 730)),
        ("inv", "2023倒挂极值 (2023-07-03)", "2023-07-03"),
    ]
    snapshots = {}
    for key, label, td in snap_specs:
        snapshots[key] = {"label": label, "date": td, "vals": curve_at(td)}

    # Per-tenor table summary (latest, 1w/1m/3m/1y bp changes, 10Y min/max/pct)
    tenor_table = []
    for lbl, sid, yrs in TENORS:
        ds = s_dates[sid]
        dm = raw[sid]
        cur = nearest_val(ds, dm, asof)
        v1w = nearest_val(ds, dm, shift_date(asof, 7))
        v1m = nearest_val(ds, dm, shift_date(asof, 30))
        v3m = nearest_val(ds, dm, shift_date(asof, 90))
        v1y = nearest_val(ds, dm, shift_date(asof, 365))
        all_v = sorted(dm.values())
        pct10y = round(bisect.bisect_right(all_v, cur) / len(all_v) * 100.0, 1) if (cur is not None and all_v) else None
        tenor_table.append({
            "t": lbl, "sid": sid, "yrs": round(yrs, 3),
            "now": r2(cur),
            "d1w": round((cur - v1w) * 100) if (cur is not None and v1w is not None) else None,
            "d1m": round((cur - v1m) * 100) if (cur is not None and v1m is not None) else None,
            "d3m": round((cur - v3m) * 100) if (cur is not None and v3m is not None) else None,
            "d1y": round((cur - v1y) * 100) if (cur is not None and v1y is not None) else None,
            "lo10y": r2(all_v[0]) if all_v else None,
            "hi10y": r2(all_v[-1]) if all_v else None,
            "pct10y": pct10y,
        })

    # Compute implied forward rates from latest spot curve (1Y1Y, 2Y1Y, 3Y2Y, 5Y2Y, 5Y5Y, 10Y10Y)
    now_map = {x["t"]: x["now"] for x in tenor_table}

    def fwd_rate(t1, t2, r1, r2_val):
        if r1 is None or r2_val is None or t2 <= t1:
            return None
        f = (((1.0 + r2_val / 100.0) ** t2) / ((1.0 + r1 / 100.0) ** t1)) ** (1.0 / (t2 - t1)) - 1.0
        return round(f * 100.0, 2)

    forwards = [
        {"lbl": "1Y Spot", "val": now_map.get("1Y")},
        {"lbl": "1Y1Y Fwd", "val": fwd_rate(1, 2, now_map.get("1Y"), now_map.get("2Y"))},
        {"lbl": "2Y1Y Fwd", "val": fwd_rate(2, 3, now_map.get("2Y"), now_map.get("3Y"))},
        {"lbl": "3Y2Y Fwd", "val": fwd_rate(3, 5, now_map.get("3Y"), now_map.get("5Y"))},
        {"lbl": "5Y2Y Fwd", "val": fwd_rate(5, 7, now_map.get("5Y"), now_map.get("7Y"))},
        {"lbl": "5Y5Y Fwd", "val": fwd_rate(5, 10, now_map.get("5Y"), now_map.get("10Y"))},
        {"lbl": "10Y10Y Fwd", "val": fwd_rate(10, 20, now_map.get("10Y"), now_map.get("20Y"))},
    ]

    # Regime diagnosis (1M and 3M)
    c_now = snapshots["now"]["vals"]
    c_1m = snapshots["1m"]["vals"]
    c_3m = snapshots["3m"]["vals"]
    # indices: 2Y=4, 10Y=8
    reg_1m, reg_1m_k = classify_regime(
        (c_now[4] - c_1m[4]) if (c_now[4] and c_1m[4]) else None,
        (c_now[8] - c_1m[8]) if (c_now[8] and c_1m[8]) else None,
    )
    reg_3m, reg_3m_k = classify_regime(
        (c_now[4] - c_3m[4]) if (c_now[4] and c_3m[4]) else None,
        (c_now[8] - c_3m[8]) if (c_now[8] and c_3m[8]) else None,
    )

    # 10Y weekly sampled history (every Friday / week-end, ~520 pts)
    by_wk = {}
    for d in master_dates:
        dt = datetime.strptime(d, "%Y-%m-%d")
        wk_key = dt.strftime("%G-W%V")
        by_wk[wk_key] = d
    wk_dates = sorted(by_wk.values())
    if wk_dates[-1] != asof:
        wk_dates.append(asof)

    hist = {
        "d": [], "y2": [], "y10": [], "y30": [], "y3m": [], "dff": [],
        "s10_2": [], "s10_3m": [], "s30_5": [], "bfly": [],
        "real10": [], "be10": [], "fwd5y5y": [],
    }
    for d in wk_dates:
        y3m = nearest_val(s_dates["DGS3MO"], raw["DGS3MO"], d)
        y2 = nearest_val(s_dates["DGS2"], raw["DGS2"], d)
        y5 = nearest_val(s_dates["DGS5"], raw["DGS5"], d)
        y10 = nearest_val(s_dates["DGS10"], raw["DGS10"], d)
        y30 = nearest_val(s_dates["DGS30"], raw["DGS30"], d)
        dff = nearest_val(s_dates["DFF"], raw["DFF"], d)
        r10 = nearest_val(s_dates["DFII10"], raw["DFII10"], d)
        be10 = nearest_val(s_dates["T10YIE"], raw["T10YIE"], d)
        f55 = nearest_val(s_dates["T5YIFR"], raw["T5YIFR"], d)

        hist["d"].append(d)
        hist["y2"].append(r2(y2))
        hist["y10"].append(r2(y10))
        hist["y30"].append(r2(y30))
        hist["y3m"].append(r2(y3m))
        hist["dff"].append(r2(dff))
        hist["s10_2"].append(round((y10 - y2) * 100) if (y10 is not None and y2 is not None) else None)
        hist["s10_3m"].append(round((y10 - y3m) * 100) if (y10 is not None and y3m is not None) else None)
        hist["s30_5"].append(round((y30 - y5) * 100) if (y30 is not None and y5 is not None) else None)
        hist["bfly"].append(round((2 * y5 - y2 - y10) * 100) if (y5 is not None and y2 is not None and y10 is not None) else None)
        hist["real10"].append(r2(r10))
        hist["be10"].append(r2(be10))
        hist["fwd5y5y"].append(r2(f55))

    # 3Y weekly full-curve frames for interactive scrubber/animation (~156 frames)
    anim_dates = [d for d in wk_dates if d >= shift_date(asof, 365 * 3)]
    anim_curves = [[r2(v) for v in curve_at(d)] for d in anim_dates]

    out_dir = os.path.join(REPO_ROOT, "ycrv", "data")
    os.makedirs(out_dir, exist_ok=True)
    now_str = datetime.now(BJT).strftime("%Y-%m-%d %H:%M")

    payload = {
        "updated_at": now_str,
        "schema_version": "1.0.0",
        "asof": asof,
        "tenors": [t[0] for t in TENORS],
        "dff": r2(nearest_val(s_dates["DFF"], raw["DFF"], asof)),
        "tips": {
            "5Y": r2(nearest_val(s_dates["DFII5"], raw["DFII5"], asof)),
            "10Y": r2(nearest_val(s_dates["DFII10"], raw["DFII10"], asof)),
            "30Y": r2(nearest_val(s_dates["DFII30"], raw["DFII30"], asof)),
        },
        "breakeven": {
            "5Y": r2(nearest_val(s_dates["T5YIE"], raw["T5YIE"], asof)),
            "10Y": r2(nearest_val(s_dates["T10YIE"], raw["T10YIE"], asof)),
            "5Y5Y": r2(nearest_val(s_dates["T5YIFR"], raw["T5YIFR"], asof)),
        },
        "regime": {"m1": reg_1m, "m1_k": reg_1m_k, "m3": reg_3m, "m3_k": reg_3m_k},
        "snapshots": snapshots,
        "forwards": forwards,
        "tenor_table": tenor_table,
        "hist": hist,
        "anim": {"d": anim_dates, "c": anim_curves},
    }
    out_p = os.path.join(out_dir, "ycrv_data.json")
    with open(out_p, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    print(f"YCRV built: asof={asof}, 10Y={now_map.get('10Y')}%, 2Y={now_map.get('2Y')}%, 10Y-2Y={hist['s10_2'][-1]}bp, 1M regime={reg_1m}")
    print(f"  ycrv_data.json: {os.path.getsize(out_p)/1024:.1f} KB ({len(wk_dates)} weekly pts, {len(anim_dates)} anim frames)")


if __name__ == "__main__":
    main()
