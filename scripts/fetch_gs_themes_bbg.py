#!/usr/bin/env python3
"""
Bloomberg Terminal (Windows Python 3.13 + xbbg 1.9.x / 0.7.x) Script:
Fetch Goldman Sachs US Thematic Baskets (GSX* Index) 5Y weekly prices & constituent weights.

Usage (on Windows PC with Bloomberg Terminal logged in):
    python fetch_gs_themes_bbg.py --years 5 --out themes/data/gs_us_themes_bbg.json

Optional flags:
    --from-csv gsx_screen.csv     # Use ONLY tickers exported from your BBG screen (columns: Security, Description)
    --extra-csv my_gsx_list.csv   # Append custom BBG tickers (columns: ticker,name,category)
    --no-members                  # Skip INDX_MWEIGHT/INDX_MEMBERS (faster price-only refresh)
    --batch-size 10               # BDH batch size (default: 10; auto-falls back to 1-by-1 on BAD_SEC)

Compatible with BOTH xbbg 1.9.0+ (Rust pyo3-xbbg, no separate blpapi needed) and legacy xbbg 0.7.x.
After running, copy `themes/data/gs_us_themes_bbg.json` into `kaizhu2/tools/themes/data/`
and run `python scripts/build_themes_data.py` to upgrade the US panel to Official GSX data.
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import json
import sys
import time
from pathlib import Path

# Flagship Goldman Sachs US Thematic Baskets (GSX* Index)
# Format: (bbg_ticker, short_id, zh_name, en_name, category)
GSX_BASKETS: list[tuple[str, str, str, str, str]] = [
    # 1. AI / 科技硬核
    ("GSXQTUM Index", "GSXQTUM", "量子计算", "Quantum Computing", "AI与硬科技"),
    ("GSXCYBR Index", "GSXCYBR", "网络安全", "Cyber Security", "AI与硬科技"),
    ("GSXSOFT Index", "GSXSOFT", "AI抗冲击软件", "Software AI Resilient", "AI与硬科技"),
    ("GSXAISF Index", "GSXAISF", "AI软件先锋", "AI Software Pioneers", "AI与硬科技"),
    ("GSXOPAI Index", "GSXOPAI", "OpenAI生态链", "OpenAI Ecosystem", "AI与硬科技"),
    ("GSXANTH Index", "GSXANTH", "Anthropic生态链", "Anthropic Ecosystem", "AI与硬科技"),
    ("GSXMEMO Index", "GSXMEMO", "存储芯片", "Memory", "AI与硬科技"),
    ("GSXOPTN Index", "GSXOPTN", "光通信与网络", "Optical & Networking", "AI与硬科技"),
    ("GSXSEMI Index", "GSXSEMI", "半导体及设备", "Semis & Semi Equip", "AI与硬科技"),
    ("GSXSCHP Index", "GSXSCHP", "AI暴露半导体", "AI-Exposed Semis", "AI与硬科技"),
    ("GSXMEGA Index", "GSXMEGA", "超大盘科技", "Mega Cap Tech", "AI与硬科技"),
    ("GSXDATC Index", "GSXDATC", "数据中心", "Data Centers", "AI与硬科技"),
    ("GSXAIAD Index", "GSXAIAD", "AI应用采纳者", "AI Adopters", "AI与硬科技"),
    ("GSXAIRK Index", "GSXAIRK", "AI颠覆风险", "AI Risk", "AI与硬科技"),
    ("GSXSAAS Index", "GSXSAAS", "高增长SaaS", "High Growth SaaS", "AI与硬科技"),
    ("GSXTECH Index", "GSXTECH", "科技硬件", "Tech Hardware", "AI与硬科技"),
    ("GSXCRYP Index", "GSXCRYP", "加密货币生态", "Crypto & Crypto Linked", "AI与硬科技"),
    ("GSXMETA Index", "GSXMETA", "元宇宙与AR", "Metaverse", "AI与硬科技"),
    # 2. 电力 / 核电 / 资源能源
    ("GSXAIPW Index", "GSXAIPW", "AI电力基建", "AI Power", "电力与资源"),
    ("GSXNUCL Index", "GSXNUCL", "核能发电", "Nuclear Energy", "电力与资源"),
    ("GSXURNM Index", "GSXURNM", "铀矿开采", "Uranium Miners", "电力与资源"),
    ("GSXGOLD Index", "GSXGOLD", "黄金矿业", "Gold Miners", "电力与资源"),
    ("GSXCOPR Index", "GSXCOPR", "铜矿开采", "Copper Miners", "电力与资源"),
    ("GSXRARE Index", "GSXRARE", "稀土战略金属", "Rare Earths", "电力与资源"),
    ("GSXRNW Index", "GSXRNW", "可再生能源", "Renewable Energy", "电力与资源"),
    ("GSXENER Index", "GSXENER", "传统油气能源", "Energy", "电力与资源"),
    ("GSXEXPD Index", "GSXEXPD", "油气勘探开采", "Exploration & Production", "电力与资源"),
    ("GSXMETL Index", "GSXMETL", "金属与采矿", "Metals & Mining", "电力与资源"),
    ("GSXCHEM Index", "GSXCHEM", "基础化工", "Basic Chemicals", "电力与资源"),
    ("GSXUTIL Index", "GSXUTIL", "公用事业", "Utilities", "电力与资源"),
    # 3. 军工 / 航空航天 / 智驾出行
    ("GSXDEFN Index", "GSXDEFN", "国防军工", "Defense", "制造与出行"),
    ("GSXSPND Index", "GSXSPND", "国防开支受益", "Defense Spending", "制造与出行"),
    ("GSXDRON Index", "GSXDRON", "无人机与eVTOL", "Drones & eVTOLs", "制造与出行"),
    ("GSXSPC Index", "GSXSPC", "太空探索商业航天", "Space Exploration", "制造与出行"),
    ("GSXAERO Index", "GSXAERO", "航空航天", "Aerospace", "制造与出行"),
    ("GSXAUTV Index", "GSXAUTV", "自动驾驶", "Autonomous Vehicles", "制造与出行"),
    ("GSXEVS Index", "GSXEVS", "电动车产业链", "Electric Vehicles", "制造与出行"),
    ("GSXAUTO Index", "GSXAUTO", "汽车及零部件", "Autos & Auto Parts", "制造与出行"),
    ("GSXRESI Index", "GSXRESI", "美国制造业回流", "US Reshoring", "制造与出行"),
    ("GSXBLDR Index", "GSXBLDR", "住宅建筑商", "Homebuilders", "制造与出行"),
    ("GSXTRAN Index", "GSXTRAN", "交通运输", "Transportation", "制造与出行"),
    # 4. 医药 / GLP-1 / 消费
    ("GSXGLPW Index", "GSXGLPW", "GLP-1减肥药赢家", "GLP-1 Winners", "医药与消费"),
    ("GSXGLPL Index", "GSXGLPL", "GLP-1冲击受损", "GLP-1 Food Losers", "医药与消费"),
    ("GSXBIOT Index", "GSXBIOT", "生物科技", "Biotechnology", "医药与消费"),
    ("GSXPHRM Index", "GSXPHRM", "大型制药", "Pharmaceuticals", "医药与消费"),
    ("GSXHLTH Index", "GSXHLTH", "医疗保健", "Health Care", "医药与消费"),
    ("GSXLIFE Index", "GSXLIFE", "生命科学工具", "Life Sciences Tools", "医药与消费"),
    ("GSXSTAP Index", "GSXSTAP", "必需消费品", "Consumer Staples", "医药与消费"),
    ("GSXDISC Index", "GSXDISC", "可选消费", "Consumer Discretionary", "医药与消费"),
    ("GSXSHOP Index", "GSXSHOP", "零售百货", "Retail", "医药与消费"),
    ("GSXLEIS Index", "GSXLEIS", "旅游休闲酒店", "Travel & Leisure", "医药与消费"),
    ("GSXREST Index", "GSXREST", "餐饮连锁", "Restaurants", "医药与消费"),
    ("GSXAPRL Index", "GSXAPRL", "服装鞋履", "Apparel & Footwear", "医药与消费"),
    # 5. 金融 / 宏观 / 因子
    ("GSXBANK Index", "GSXBANK", "大型银行", "Banks", "金融与因子"),
    ("GSXREGB Index", "GSXREGB", "区域银行", "Regional Banks", "金融与因子"),
    ("GSXFINL Index", "GSXFINL", "大金融", "Financials", "金融与因子"),
    ("GSXALTS Index", "GSXALTS", "另类资管PE", "Alternative AMs", "金融与因子"),
    ("GSXPAYM Index", "GSXPAYM", "数字支付", "Payments", "金融与因子"),
    ("GSXREIT Index", "GSXREIT", "房地产REITs", "Real Estate", "金融与因子"),
    ("GSXSHRT Index", "GSXSHRT", "高空头逼空篮子", "High Short Interest", "金融与因子"),
    ("GSXMEME Index", "GSXMEME", "散户Meme热股", "Meme Stocks", "金融与因子"),
    ("GSXIPO Index", "GSXIPO", "次新股IPO篮子", "IPO Basket", "金融与因子"),
    ("GSXQUAL Index", "GSXQUAL", "高质量资产负债表", "High Quality Bal Sheets", "金融与因子"),
    ("GSXLOQL Index", "GSXLOQL", "低质量资产负债表", "Low Quality Bal Sheets", "金融与因子"),
    ("GSXGROW Index", "GSXGROW", "纯粹成长因子", "Pure Growth", "金融与因子"),
    ("GSXVALU Index", "GSXVALU", "纯粹价值因子", "Pure Value", "金融与因子"),
    ("GSXRATE Index", "GSXRATE", "降息受益篮子", "Rate Cut Winners", "金融与因子"),
    ("GSXINFL Index", "GSXINFL", "通胀受益篮子", "Inflation Beneficiaries", "金融与因子"),
    ("GSXCHIN Index", "GSXCHIN", "中国营收敞口", "China Exposed", "金融与因子"),
]


def load_csv_baskets(csv_path: str) -> list[tuple[str, str, str, str, str]]:
    """Load tickers from a BBG export CSV (supports Security/Description or ticker/name/category)."""
    out = []
    with open(csv_path, "r", encoding="utf-8-sig") as f:
        for row in csv.DictReader(f):
            norm = {k.strip().lower(): (v or "").strip() for k, v in row.items() if k}
            tkr = norm.get("security") or norm.get("ticker") or ""
            if not tkr:
                continue
            if " " not in tkr:
                tkr = f"{tkr} Index"
            sid = norm.get("id") or tkr.split()[0]
            desc = norm.get("description") or norm.get("name") or sid
            zh = norm.get("zh_name") or desc
            en = norm.get("en_name") or desc
            cat = norm.get("category") or "高盛GSX主题"
            out.append((tkr, sid, zh, en, cat))
    return out


def init_xbbg():
    """Configure xbbg cleanly for both xbbg 1.9.x (pyo3-xbbg) and legacy 0.7.x."""
    import xbbg
    from xbbg import blp

    # xbbg 1.9.x backend & column configuration
    for obj in (xbbg, blp):
        if hasattr(obj, "set_backend"):
            try:
                obj.set_backend("pandas")
            except Exception:
                pass
        if hasattr(obj, "configure"):
            try:
                obj.configure(key_column="security")
            except Exception:
                pass
    return blp


def extract_bdh_series(df, expected_tickers: list[str]):
    """
    Universal parser for blp.bdh() output across xbbg 1.9.x (long/flat DataFrame)
    and xbbg 0.7.x (MultiIndex columns). Returns dict[ticker -> pd.Series(DatetimeIndex -> float)].
    """
    import pandas as pd

    out: dict[str, pd.Series] = {}
    if df is None or getattr(df, "empty", True):
        return out

    # Case 1: MultiIndex columns (legacy xbbg: level 0 = ticker, level 1 = field)
    if isinstance(df.columns, pd.MultiIndex):
        lvl0 = set(df.columns.get_level_values(0))
        for tkr in expected_tickers:
            if tkr in lvl0:
                sub = df[tkr]
                s = sub.iloc[:, 0] if isinstance(sub, pd.DataFrame) else sub
                s = pd.to_numeric(s, errors="coerce").dropna()
                s.index = pd.to_datetime(s.index)
                if len(s) >= 5:
                    out[tkr] = s.sort_index()
        return out

    # Case 2: Flat / long DataFrame (xbbg 1.9.x pyo3-xbbg)
    cols_lower = {str(c).lower(): c for c in df.columns}
    sec_col = cols_lower.get("security") or cols_lower.get("ticker")
    dt_col = cols_lower.get("date")
    val_col = cols_lower.get("px_last") or cols_lower.get("value")
    if val_col is None:
        # Pick first numeric-like column that is not security/date
        for c in df.columns:
            if c not in (sec_col, dt_col):
                val_col = c
                break

    if sec_col is not None and val_col is not None:
        work = df.copy()
        if dt_col is not None:
            work["_dt"] = pd.to_datetime(work[dt_col])
        else:
            work["_dt"] = pd.to_datetime(work.index)
        work["_val"] = pd.to_numeric(work[val_col], errors="coerce")
        for sec, grp in work.groupby(sec_col):
            s = grp.set_index("_dt")["_val"].dropna().sort_index()
            s = s[~s.index.duplicated(keep="last")]
            if len(s) >= 5:
                out[str(sec).strip()] = s
        return out

    # Case 3: Single-ticker flat DataFrame (no security column)
    if len(expected_tickers) == 1 and val_col is not None:
        idx = pd.to_datetime(df[dt_col]) if dt_col is not None else pd.to_datetime(df.index)
        s = pd.Series(pd.to_numeric(df[val_col], errors="coerce").values, index=idx).dropna().sort_index()
        s = s[~s.index.duplicated(keep="last")]
        if len(s) >= 5:
            out[expected_tickers[0]] = s
    return out


def fetch_bdh_chunk(blp, tickers: list[str], start_str: str, end_str: str) -> dict:
    """Fetch daily PX_LAST for a chunk; auto-fallback to single-ticker on BAD_SEC/batch error."""
    res = {}
    try:
        df = blp.bdh(tickers, "PX_LAST", start_date=start_str, end_date=end_str)
        res.update(extract_bdh_series(df, tickers))
    except Exception:
        pass

    missing = [t for t in tickers if t not in res]
    if missing and len(tickers) > 1:
        for tkr in missing:
            try:
                df1 = blp.bdh(tkr, "PX_LAST", start_date=start_str, end_date=end_str)
                res.update(extract_bdh_series(df1, [tkr]))
            except Exception:
                pass
    return res


def normalize_member_code(bbg_member: str) -> str:
    parts = str(bbg_member).strip().split()
    if not parts:
        return ""
    return parts[0].replace("/", ".")


def fetch_members(blp, ticker: str) -> list[dict]:
    """Fetch INDX_MWEIGHT (preferred) with fallback to INDX_MEMBERS (works on xbbg 1.9 & 0.7)."""
    for field in ("INDX_MWEIGHT", "INDX_MEMBERS"):
        try:
            df = blp.bds(ticker, field)
            if df is None or getattr(df, "empty", True):
                continue
            cols = {str(c).lower(): c for c in df.columns}
            m_col = (
                cols.get("member_ticker_and_exchange_code")
                or cols.get("index_member")
                or cols.get("member")
            )
            if m_col is None:
                # Skip leading 'security'/'ticker' column if xbbg 1.9 includes it
                non_sec = [c for c in df.columns if str(c).lower() not in ("security", "ticker")]
                m_col = non_sec[0] if non_sec else df.columns[0]
            w_col = cols.get("percentage_weight") or cols.get("weight")

            members = []
            for _, row in df.iterrows():
                c = normalize_member_code(row[m_col])
                if not c:
                    continue
                w = None
                if w_col is not None:
                    try:
                        w = round(float(row[w_col]), 4)
                    except Exception:
                        w = None
                members.append({"code": c, "bbg": str(row[m_col]).strip(), "weight": w})

            if members:
                if field == "INDX_MEMBERS" or all(m["weight"] is None for m in members):
                    ew = round(100.0 / len(members), 4)
                    for m in members:
                        m["weight"] = ew
                return members
        except Exception:
            continue
    return []


def main() -> None:
    ap = argparse.ArgumentParser(description="Fetch Goldman Sachs GSX Thematic Baskets from Bloomberg (xbbg 1.9+ / 0.7)")
    ap.add_argument("--years", type=int, default=5, help="History lookback in years (default: 5)")
    ap.add_argument("--out", default="themes/data/gs_us_themes_bbg.json", help="Output JSON path")
    ap.add_argument("--from-csv", default="", help="Use ONLY tickers from a BBG exported CSV (Security, Description)")
    ap.add_argument("--extra-csv", default="", help="Append additional BBG index tickers from CSV")
    ap.add_argument("--no-members", action="store_true", help="Skip INDX_MWEIGHT/INDX_MEMBERS fetch")
    ap.add_argument("--batch-size", type=int, default=10, help="BDH batch size (default: 10)")
    args = ap.parse_args()

    try:
        import pandas as pd
        blp = init_xbbg()
    except ImportError as exc:
        print(f"[ERROR] Missing dependency: {exc}", file=sys.stderr)
        print("Install on Windows Bloomberg PC: pip install xbbg pandas", file=sys.stderr)
        sys.exit(1)

    end_dt = dt.date.today()
    start_dt = end_dt - dt.timedelta(days=int(args.years * 365.25) + 14)
    start_str = start_dt.strftime("%Y-%m-%d")
    end_str = end_dt.strftime("%Y-%m-%d")

    # 0. Smoke test SPX Index first so any API / schema issue is visible immediately
    print("[0/3] Testing Bloomberg connection with SPX Index...")
    smoke_df = None
    try:
        smoke_df = blp.bdh("SPX Index", "PX_LAST", start_date=(end_dt - dt.timedelta(days=30)).strftime("%Y-%m-%d"), end_date=end_str)
    except Exception as e:
        print(f"[ERROR] Bloomberg smoke test failed: {e}", file=sys.stderr)
        sys.exit(2)
    smoke_parsed = extract_bdh_series(smoke_df, ["SPX Index"])
    if "SPX Index" not in smoke_parsed:
        print(f"[ERROR] SPX Index returned unexpected DataFrame format. Columns={list(smoke_df.columns) if smoke_df is not None else None}", file=sys.stderr)
        if smoke_df is not None:
            print(smoke_df.head(3), file=sys.stderr)
        sys.exit(2)
    print(f"  OK! SPX Index latest={smoke_parsed['SPX Index'].iloc[-1]:.2f} (cols={list(smoke_df.columns)})")

    if args.from_csv:
        baskets = load_csv_baskets(args.from_csv)
    else:
        baskets = list(GSX_BASKETS)
        if args.extra_csv:
            baskets.extend(load_csv_baskets(args.extra_csv))

    tickers = [b[0] for b in baskets] + ["SPX Index"]
    print(f"[1/3] Fetching {len(tickers)} GSX/SPX daily price series ({start_str} .. {end_str}), resampling to weekly...")

    series_map: dict[str, pd.Series] = {}
    bad_tickers: list[str] = []
    for i in range(0, len(tickers), args.batch_size):
        chunk = tickers[i : i + args.batch_size]
        got = fetch_bdh_chunk(blp, chunk, start_str, end_str)
        for tkr in chunk:
            if tkr in got:
                # Resample daily -> weekly Monday close (matches tools_repo hs_dates)
                w = got[tkr].resample("W-MON").last().dropna()
                if len(w) >= 5:
                    series_map[tkr] = w
            else:
                bad_tickers.append(tkr)
        print(f"  Progress: {min(i + args.batch_size, len(tickers))}/{len(tickers)} fetched ({len(series_map)} ok, {len(bad_tickers)} skipped)")
        time.sleep(0.15)

    if not series_map:
        print("[ERROR] No price data retrieved.", file=sys.stderr)
        sys.exit(2)

    all_dates = sorted({d.strftime("%Y-%m-%d") for s in series_map.values() for d in s.index})
    idx_dt = pd.to_datetime(all_dates)

    ok_baskets = [b for b in baskets if b[0] in series_map]
    print(f"[2/3] Fetching constituent weights (INDX_MWEIGHT) for {len(ok_baskets)} valid themes...")
    themes_out = []
    for k, (tkr, sid, zh, en, cat) in enumerate(ok_baskets, 1):
        s_re = series_map[tkr].reindex(idx_dt).ffill()
        vals = [None if pd.isna(v) else round(float(v), 4) for v in s_re.tolist()]
        members = [] if args.no_members else fetch_members(blp, tkr)
        themes_out.append({
            "id": sid,
            "bbg_ticker": tkr,
            "name": zh,
            "en_name": en,
            "category": cat,
            "n_members": len(members),
            "members": members,
            "px": vals,
        })
        if not args.no_members and k % 10 == 0:
            print(f"  Members progress: {k}/{len(ok_baskets)}")

    spx_vals = None
    if "SPX Index" in series_map:
        s_re = series_map["SPX Index"].reindex(idx_dt).ffill()
        spx_vals = [None if pd.isna(v) else round(float(v), 4) for v in s_re.tolist()]

    now_bjt = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).strftime("%Y-%m-%d %H:%M")
    payload = {
        "updated_at": now_bjt,
        "source": "Bloomberg GSX Official",
        "freq": "W",
        "asof_date": all_dates[-1],
        "n_themes": len(themes_out),
        "dates": all_dates,
        "spx_px": spx_vals,
        "themes": themes_out,
    }

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    print(f"[3/3] Saved {len(themes_out)} official GSX themes -> {out_path} ({out_path.stat().st_size/1024:.1f} KB)")
    if bad_tickers:
        print(f"  Skipped invalid/unentitled tickers ({len(bad_tickers)}): {', '.join(bad_tickers[:20])}")


if __name__ == "__main__":
    main()
