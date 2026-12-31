#!/usr/bin/env python3
"""
Bloomberg Terminal (Windows Python 3.13 + xbbg) Script:
Fetch Goldman Sachs US Thematic Baskets (GSX* Index) 5Y weekly prices & constituent weights.

Usage (on Windows PC with Bloomberg Terminal logged in):
    pip install xbbg blpapi pandas
    python scripts/fetch_gs_themes_bbg.py --years 5 --out themes/data/gs_us_themes_bbg.json

Optional flags:
    --extra-csv my_gsx_list.csv   # Add custom BBG tickers (columns: ticker,name,category)
    --no-members                  # Skip INDX_MWEIGHT/INDX_MEMBERS (faster price-only refresh)
    --freq W                      # W (weekly Monday-aligned) or D (daily)

After running, drop `themes/data/gs_us_themes_bbg.json` into `kaizhu2/tools/themes/data/`
and run `python scripts/build_themes_data.py` (or push directly — the builder auto-detects
and upgrades US themes from 5Y PIT proxy to Bloomberg Official GSX data).
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import json
import sys
import time
from pathlib import Path

# 72 flagship Goldman Sachs US Thematic Baskets (GSX* Index)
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
    ("GSXGLD Index", "GSXGLD", "黄金矿业", "Gold Miners", "电力与资源"),
    ("GSXCOPR Index", "GSXCOPR", "铜矿开采", "Copper Miners", "电力与资源"),
    ("GSXRARE Index", "GSXRARE", "稀土战略金属", "Rare Earths", "电力与资源"),
    ("GSXRNW Index", "GSXRNW", "可再生能源", "Renewable Energy", "电力与资源"),
    ("GSXENER Index", "GSXENER", "传统油气能源", "Energy", "电力与资源"),
    ("GSXEXPD Index", "GSXEXPD", "油气勘探开采", "Exploration & Production", "电力与资源"),
    ("GSXMETL Index", "GSXMETL", "金属与采矿", "Metals & Mining", "电力与资源"),
    ("GSXCHEM Index", "GSXCHEM", "基础化工", "Basic Chemicals", "电力与资源"),
    ("GSXUTIL Index", "GSXUTIL", "公用事业", "Utilities", "电力与资源"),
    # 3. 军工 / 航空航天 / 机器人 / 智驾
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
    # 5. 金融 / 宏观 / 政策 / 因子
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
    ("GSXTRIF Index", "GSXTRIF", "关税受损敞口", "Trump Tariff Losers", "金融与因子"),
    ("GSXCHIN Index", "GSXCHIN", "中国营收敞口", "China Exposed", "金融与因子"),
    ("GSXDOGE Index", "GSXDOGE", "政府削减开支风险", "DOGE Risk", "金融与因子"),
    ("GSXMAHA Index", "GSXMAHA", "MAHA医疗政策风险", "MAHA Risk", "金融与因子"),
]


def load_extra_csv(csv_path: str) -> list[tuple[str, str, str, str, str]]:
    out = []
    with open(csv_path, "r", encoding="utf-8-sig") as f:
        for row in csv.DictReader(f):
            tkr = (row.get("ticker") or "").strip()
            if not tkr:
                continue
            sid = (row.get("id") or tkr.split()[0]).strip()
            zh = (row.get("zh_name") or row.get("name") or sid).strip()
            en = (row.get("en_name") or row.get("name") or sid).strip()
            cat = (row.get("category") or "自定义主题").strip()
            out.append((tkr, sid, zh, en, cat))
    return out


def normalize_member_code(bbg_member: str) -> str:
    """Convert BBG member string like 'NVDA US Equity' -> 'NVDA'."""
    parts = str(bbg_member).strip().split()
    if not parts:
        return ""
    code = parts[0].replace("/", ".")
    return code


def fetch_members(blp, ticker: str) -> list[dict]:
    """Fetch INDX_MWEIGHT (preferred) with fallback to INDX_MEMBERS."""
    try:
        df = blp.bds(ticker, "INDX_MWEIGHT")
        if df is not None and not df.empty:
            cols = {c.lower(): c for c in df.columns}
            m_col = cols.get("member_ticker_and_exchange_code") or cols.get("index_member") or list(df.columns)[0]
            w_col = cols.get("percentage_weight") or cols.get("weight") or (list(df.columns)[1] if len(df.columns) > 1 else None)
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
                return members
    except Exception:
        pass

    # Fallback: INDX_MEMBERS (equal weight)
    try:
        df = blp.bds(ticker, "INDX_MEMBERS")
        if df is not None and not df.empty:
            m_col = list(df.columns)[0]
            codes = [normalize_member_code(v) for v in df[m_col].tolist()]
            codes = [c for c in codes if c]
            if codes:
                ew = round(100.0 / len(codes), 4)
                return [{"code": c, "bbg": f"{c} US Equity", "weight": ew} for c in codes]
    except Exception:
        pass
    return []


def main() -> None:
    ap = argparse.ArgumentParser(description="Fetch Goldman Sachs GSX Thematic Baskets from Bloomberg")
    ap.add_argument("--years", type=int, default=5, help="History lookback in years (default: 5)")
    ap.add_argument("--freq", choices=["W", "D"], default="W", help="Price frequency: W (weekly) or D (daily)")
    ap.add_argument("--out", default="themes/data/gs_us_themes_bbg.json", help="Output JSON path")
    ap.add_argument("--extra-csv", default="", help="Optional CSV of additional BBG index tickers")
    ap.add_argument("--no-members", action="store_true", help="Skip INDX_MWEIGHT/INDX_MEMBERS fetch")
    ap.add_argument("--batch-size", type=int, default=20, help="BDH batch size (default: 20)")
    args = ap.parse_args()

    try:
        import pandas as pd
        from xbbg import blp
    except ImportError as exc:
        print(f"[ERROR] Missing dependency: {exc}", file=sys.stderr)
        print("Install on Windows Bloomberg PC: pip install xbbg blpapi pandas", file=sys.stderr)
        sys.exit(1)

    baskets = list(GSX_BASKETS)
    if args.extra_csv:
        baskets.extend(load_extra_csv(args.extra_csv))

    end_dt = dt.date.today()
    start_dt = end_dt - dt.timedelta(days=int(args.years * 365.25) + 14)
    start_str = start_dt.strftime("%Y-%m-%d")
    end_str = end_dt.strftime("%Y-%m-%d")

    tickers = [b[0] for b in baskets] + ["SPX Index"]
    print(f"[1/3] Fetching {len(tickers)} GSX/SPX {args.freq} price series ({start_str} .. {end_str})...")

    series_map: dict[str, pd.Series] = {}
    for i in range(0, len(tickers), args.batch_size):
        chunk = tickers[i : i + args.batch_size]
        try:
            df = blp.bdh(chunk, "PX_LAST", start_date=start_str, end_date=end_str, Per=args.freq)
            if df is not None and not df.empty:
                for tkr in chunk:
                    if tkr in df.columns.get_level_values(0):
                        s = df[tkr]["PX_LAST"].dropna()
                        if len(s) >= 10:
                            series_map[tkr] = s
        except Exception as e:
            print(f"  [WARN] Batch {i//args.batch_size + 1} failed ({e}), retrying individually...")
            for tkr in chunk:
                try:
                    df1 = blp.bdh(tkr, "PX_LAST", start_date=start_str, end_date=end_str, Per=args.freq)
                    if df1 is not None and not df1.empty:
                        s = df1.iloc[:, 0].dropna()
                        if len(s) >= 10:
                            series_map[tkr] = s
                except Exception:
                    pass
        print(f"  Progress: {min(i + args.batch_size, len(tickers))}/{len(tickers)} fetched ({len(series_map)} ok)")
        time.sleep(0.2)

    if not series_map:
        print("[ERROR] No price data retrieved. Check Bloomberg Terminal login & API status.", file=sys.stderr)
        sys.exit(2)

    # Align to unified sorted date grid
    all_dates = sorted({d.strftime("%Y-%m-%d") for s in series_map.values() for d in s.index})
    idx_dt = pd.to_datetime(all_dates)

    print(f"[2/3] Fetching constituent weights (INDX_MWEIGHT) for {len(baskets)} themes...")
    themes_out = []
    for k, (tkr, sid, zh, en, cat) in enumerate(baskets, 1):
        s = series_map.get(tkr)
        if s is None:
            continue
        s_re = s.reindex(idx_dt).ffill()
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
            print(f"  Members progress: {k}/{len(baskets)}")

    spx_vals = None
    if "SPX Index" in series_map:
        s_re = series_map["SPX Index"].reindex(idx_dt).ffill()
        spx_vals = [None if pd.isna(v) else round(float(v), 4) for v in s_re.tolist()]

    now_bjt = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).strftime("%Y-%m-%d %H:%M:%S BJT")
    payload = {
        "updated_at": now_bjt,
        "source": "Bloomberg GSX Official",
        "freq": args.freq,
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


if __name__ == "__main__":
    main()
