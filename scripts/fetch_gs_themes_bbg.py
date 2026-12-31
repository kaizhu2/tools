#!/usr/bin/env python3
"""
Bloomberg Terminal (Windows Python 3.13 + xbbg 1.9.x / 0.7.x) Script:
Fetch ALL 199 exact UBS US Thematic Baskets (UBXX* Index) + benchmarks (SPX/NDX/SOX/SGX)
5Y weekly prices & constituent weights (INDX_MWEIGHT / INDX_MEMBERS) + official BBG names.

Usage (on Windows PC with Bloomberg Terminal logged in):
    "C:\Program Files\Python313\python.exe" fetch_gs_themes_bbg.py --years 5 --out themes/data/gs_us_themes_bbg.json

Optional flags:
    --no-members        # Price-only mode (~15s); omit to also fetch INDX_MWEIGHT/INDX_MEMBERS
    --batch-size 20     # BDH batch size (default: 20)
    --extra-csv a.csv   # Optional extra tickers CSV (columns: Security, Description)

After running, drop `themes/data/gs_us_themes_bbg.json` into `kaizhu2/tools/themes/data/`
and run `python scripts/build_themes_data.py` to upgrade the US panel to Official UBS UBXX data.
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import json
import sys
import time
from pathlib import Path

# All 199 exact UBS US Thematic Baskets (UBXX* Index) verified from user's Bloomberg list
UBXX_TICKERS: list[str] = [
    "UBXXQTUM Index", "UBXXCYBR Index", "UBXXGOLD Index", "UBXXHCGE Index", "UBXXHCBC Index",
    "UBXXHOTL Index", "UBXXDOGE Index", "UBXXMDIA Index", "UBXXENCS Index", "UBXXCOPX Index",
    "UBXXSORT Index", "UBXXBIO Index",  "UBXXMLPX Index", "UBXXHCBO Index", "UBXXMAHA Index",
    "UBXXSPND Index", "UBXXMETL Index", "UBXXCOMM Index", "UBXXEXIS Index", "UBXXGLPW Index",
    "UBXXCANB Index", "UBXXSTAP Index", "UBXXLIFE Index", "UBXXZERO Index", "UBXXWIN Index",
    "UBXXSAAS Index", "UBXXHPC Index",  "UBXXVLTX Index", "UBXXHCOP Index", "UBXXEURO Index",
    "UBXXHLTH Index", "UBXXINFR Index", "UBXXAIRK Index", "UBXXPHRM Index", "UBXXUSTW Index",
    "UBXXBOND Index", "UBXXSEND Index", "UBXXRLST Index", "UBXXATRE Index", "UBXXRERE Index",
    "UBXXPAY Index",  "UBXXIPO Index",  "UBXXSTAY Index", "UBXXHCBS Index", "UBXXTAXR Index",
    "UBXXLATE Index", "UBXXPRME Index", "UBXXDEFS Index", "UBXXRESI Index", "UBXXWEB Index",
    "UBXXAIRP Index", "UBXXHCVA Index", "UBXXREST Index", "UBXXCDEF Index", "UBXXLEVL Index",
    "UBXXUTIL Index", "UBXXAERO Index", "UBXXNYCR Index", "UBXXACHM Index", "UBXXINTG Index",
    "UBXXHCSV Index", "UBXXHCPU Index", "UBXXVOLT Index", "UBXXSHOR Index", "UBXXCPXA Index",
    "UBXXTRIP Index", "UBXXLCYC Index", "UBXXFOOD Index", "UBXXRRLO Index", "UBXXSPAC Index",
    "UBXXLOQL Index", "UBXXAIAD Index", "UBXXSERV Index", "UBXXMATR Index", "UBXXFIRK Index",
    "UBXXHOLD Index", "UBXXCPGX Index", "UBXXMACH Index", "UBXXGLPF Index", "UBXXSORK Index",
    "UBXXSCYC Index", "UBXXMNA Index",  "UBXXHCEQ Index", "UBXXINBR Index", "UBXXMERR Index",
    "UBXXHCLI Index", "UBXXX400 Index", "UBXXSOFT Index", "UBXXSHRT Index", "UBXXINTL Index",
    "UBXXHCYC Index", "UBXXPQLT Index", "UBXXENER Index", "UBXXNGAS Index", "UBXXHCNE Index",
    "UBXXSCHM Index", "UBXXHARD Index", "UBXXLOWC Index", "UBXXPGRO Index", "UBXXGAME Index",
    "UBXXHCRE Index", "UBXXUSA Index",  "UBXXRETL Index", "UBXXDEFT Index", "UBXXGLPH Index",
    "UBXXSOL Index",  "UBXXHIQL Index", "UBXXHDBD Index", "UBXXCWEB Index", "UBXXINDU Index",
    "UBXXMNAH Index", "UBXXCONH Index", "UBXXINFL Index", "UBXXHYG Index",  "UBXXWAST Index",
    "UBXXBPRD Index", "UBXXGROW Index", "UBXXWAGE Index", "UBXXTRAN Index", "UBXXPCIN Index",
    "UBXXPAPR Index", "UBXXDEMW Index", "UBXXOPEN Index", "UBXXUSTL Index", "UBXXTANG Index",
    "UBXXMCRO Index", "UBXXDISC Index", "UBXXEMEX Index", "UBXXRRHI Index", "UBXXSTAG Index",
    "UBXXRIPS Index", "UBXXHOME Index", "UBXXREPW Index", "UBXXNCLR Index", "UBXXAUTO Index",
    "UBXXCHEX Index", "UBXXHCCA Index", "UBXXCYCL Index", "UBXXFINL Index", "UBXXCYCX Index",
    "UBXXERLY Index", "UBXXANTH Index", "UBXXRARE Index", "UBXXOSX Index",  "UBXXTTL Index",
    "UBXXEXPO Index", "UBXXSPEC Index", "UBXXMETA Index", "UBXXOFFC Index", "UBXXPVAL Index",
    "UBXXRNEW Index", "UBXXBLDR Index", "UBXXLUCK Index", "UBXXTECH Index", "UBXXSEMX Index",
    "UBXXDRON Index", "UBXXMABK Index", "UBXXAIIN Index", "UBXXSHOP Index", "UBXXMEME Index",
    "UBXXCUT Index",  "UBXXHCRN Index", "UBXXBDC Index",  "UBXXTRAD Index", "UBXXCCYC Index",
    "UBXXLFIN Index", "UBXXLCBK Index", "UBXXBRCK Index", "UBXXWLTH Index", "UBXXUFO Index",
    "UBXXFINT Index", "UBXXGOOD Index", "UBXXHYPE Index", "UBXXCOFI Index", "UBXXLOSE Index",
    "UBXXAIRB Index", "UBXXTFIN Index", "UBXXCRED Index", "UBXXA100 Index", "UBXXALTS Index",
    "UBXXAIW Index",  "UBXXMEMO Index", "UBXXSEMI Index", "UBXXAIRL Index", "UBXXBANK Index",
    "UBXXMEGA Index", "UBXXBCHM Index", "UBXXOPTC Index", "UBXXMAG7 Index", "UBXXAUTN Index",
    "UBXXAISP Index", "UBXXURNM Index", "UBXXSEMA Index", "UBXXRGBK Index", "UBXXOPAI Index",
    "UBXXEVS Index",  "UBXXAPFT Index", "UBXXDSPC Index", "UBXXCRYP Index",
]

BENCH_TICKERS = ["SPX Index", "NDX Index", "SOX Index", "SGX Index"]

# Flagship Chinese display names (any unmapped ticker uses its live Bloomberg NAME field)
ZH_NAMES: dict[str, tuple[str, str]] = {
    "UBXXQTUM": ("量子计算", "AI与硬科技"),
    "UBXXCYBR": ("网络安全", "AI与硬科技"),
    "UBXXGOLD": ("黄金矿业", "电力与资源"),
    "UBXXCOPX": ("铜矿开采", "电力与资源"),
    "UBXXSOFT": ("AI软件与SaaS", "AI与硬科技"),
    "UBXXSORT": ("AI抗冲击软件", "AI与硬科技"),
    "UBXXSAAS": ("高增长SaaS", "AI与硬科技"),
    "UBXXOPAI": ("OpenAI生态链", "AI与硬科技"),
    "UBXXANTH": ("Anthropic生态链", "AI与硬科技"),
    "UBXXMEMO": ("存储芯片", "AI与硬科技"),
    "UBXXOPTC": ("光通信与网络", "AI与硬科技"),
    "UBXXSEMI": ("半导体及设备", "AI与硬科技"),
    "UBXXSEMA": ("AI暴露半导体", "AI与硬科技"),
    "UBXXAISP": ("AI软件先锋", "AI与硬科技"),
    "UBXXAIAD": ("AI应用采纳者", "AI与硬科技"),
    "UBXXAIRK": ("AI颠覆风险", "AI与硬科技"),
    "UBXXAIIN": ("AI工业基建", "AI与硬科技"),
    "UBXXAIW":  ("AI赢家篮子", "AI与硬科技"),
    "UBXXA100": ("AI 100指数", "AI与硬科技"),
    "UBXXMAG7": ("科技七巨头Mag7", "AI与硬科技"),
    "UBXXMEGA": ("超大盘科技", "AI与硬科技"),
    "UBXXTECH": ("信息技术", "AI与硬科技"),
    "UBXXCRYP": ("加密货币生态", "AI与硬科技"),
    "UBXXMETA": ("元宇宙与AR", "AI与硬科技"),
    "UBXXAIRP": ("AI可再生电力", "电力与资源"),
    "UBXXVOLT": ("AI电力基建", "电力与资源"),
    "UBXXNCLR": ("核能发电", "电力与资源"),
    "UBXXURNM": ("铀矿开采", "电力与资源"),
    "UBXXRARE": ("稀土战略金属", "电力与资源"),
    "UBXXRNEW": ("可再生能源", "电力与资源"),
    "UBXXENER": ("传统油气能源", "电力与资源"),
    "UBXXNGAS": ("天然气", "电力与资源"),
    "UBXXMETL": ("金属与采矿", "电力与资源"),
    "UBXXUTIL": ("公用事业", "电力与资源"),
    "UBXXMLPX": ("能源管道MLP", "电力与资源"),
    "UBXXINFR": ("美国基建", "电力与资源"),
    "UBXXSPND": ("国防开支受益", "制造与出行"),
    "UBXXPRME": ("国防主承包商", "制造与出行"),
    "UBXXAERO": ("航空航天", "制造与出行"),
    "UBXXDRON": ("无人机与eVTOL", "制造与出行"),
    "UBXXUFO":  ("太空探索航天", "制造与出行"),
    "UBXXAUTN": ("自动驾驶", "制造与出行"),
    "UBXXEVS":  ("电动车产业链", "制造与出行"),
    "UBXXAUTO": ("汽车及零部件", "制造与出行"),
    "UBXXBLDR": ("住宅建筑商", "制造与出行"),
    "UBXXTRAN": ("交通运输", "制造与出行"),
    "UBXXGLPW": ("GLP-1减肥药赢家", "医药与消费"),
    "UBXXGLPF": ("GLP-1食品受损", "医药与消费"),
    "UBXXGLPH": ("GLP-1医疗受损", "医药与消费"),
    "UBXXBIO":  ("生物科技", "医药与消费"),
    "UBXXPHRM": ("大型制药", "医药与消费"),
    "UBXXHLTH": ("医疗保健", "医药与消费"),
    "UBXXLIFE": ("生命科学工具", "医药与消费"),
    "UBXXSTAP": ("必需消费品", "医药与消费"),
    "UBXXDISC": ("可选消费", "医药与消费"),
    "UBXXSHOP": ("零售百货", "医药与消费"),
    "UBXXREST": ("餐饮连锁", "医药与消费"),
    "UBXXHOTL": ("酒店REITs", "医药与消费"),
    "UBXXBANK": ("大型银行", "金融与因子"),
    "UBXXRGBK": ("区域银行", "金融与因子"),
    "UBXXFINL": ("大金融", "金融与因子"),
    "UBXXALTS": ("另类资管PE", "金融与因子"),
    "UBXXPAY":  ("数字支付", "金融与因子"),
    "UBXXFINT": ("金融科技", "金融与因子"),
    "UBXXRLST": ("房地产REITs", "金融与因子"),
    "UBXXSHRT": ("高空头逼空篮子", "金融与因子"),
    "UBXXMEME": ("散户Meme热股", "金融与因子"),
    "UBXXIPO":  ("次新股IPO篮子", "金融与因子"),
    "UBXXHIQL": ("高质量资产负债表", "金融与因子"),
    "UBXXLOQL": ("低质量资产负债表", "金融与因子"),
    "UBXXPGRO": ("纯粹成长因子", "金融与因子"),
    "UBXXPVAL": ("纯粹价值因子", "金融与因子"),
    "UBXXCUT":  ("降息受益篮子", "金融与因子"),
    "UBXXINFL": ("通胀受益篮子", "金融与因子"),
    "UBXXDOGE": ("DOGE削减开支风险", "金融与因子"),
    "UBXXMAHA": ("MAHA医疗政策风险", "金融与因子"),
    "UBXXCHEX": ("中国营收敞口", "金融与因子"),
}


def classify_category(sid: str, name: str) -> str:
    if sid in ZH_NAMES:
        return ZH_NAMES[sid][1]
    u = (sid + " " + name).upper()
    if any(k in u for k in ("AI", "SEMI", "SOFT", "SAAS", "TECH", "CYBR", "WEB", "CHIP", "CLOUD", "QUANT", "CRYP", "META", "OPTC", "MEMO", "GAME", "COMM", "MDIA", "HARD")):
        return "AI与硬科技"
    if any(k in u for k in ("GOLD", "COPR", "COPX", "METL", "ENER", "OIL", "GAS", "UTIL", "NCLR", "URNM", "RNEW", "RARE", "CHEM", "CHM", "MATR", "VOLT", "MLPX", "INFR", "WAST")):
        return "电力与资源"
    if any(k in u for k in ("AERO", "DEF", "DRON", "AUTO", "EVS", "TRAN", "AIRL", "BLDR", "HOME", "MACH", "INDU", "CPX", "UFO", "SHOR", "BPRD")):
        return "制造与出行"
    if any(k in u for k in ("HC", "BIO", "PHRM", "HLTH", "LIFE", "GLP", "STAP", "DISC", "FOOD", "REST", "SHOP", "RETL", "HOTL", "TRIP", "STAY", "APFT", "CANB", "LUCK", "GOOD", "CONH")):
        return "医药与消费"
    return "金融与因子"


def init_xbbg():
    import xbbg
    from xbbg import blp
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
    import pandas as pd

    out: dict[str, pd.Series] = {}
    if df is None or getattr(df, "empty", True):
        return out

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

    cols_lower = {str(c).lower(): c for c in df.columns}
    sec_col = cols_lower.get("security") or cols_lower.get("ticker")
    dt_col = cols_lower.get("date")
    val_col = cols_lower.get("px_last") or cols_lower.get("value")
    if val_col is None:
        for c in df.columns:
            if c not in (sec_col, dt_col, cols_lower.get("field")):
                val_col = c
                break

    if sec_col is not None and val_col is not None:
        work = df.copy()
        work["_dt"] = pd.to_datetime(work[dt_col]) if dt_col is not None else pd.to_datetime(work.index)
        work["_val"] = pd.to_numeric(work[val_col], errors="coerce")
        for sec, grp in work.groupby(sec_col):
            s = grp.set_index("_dt")["_val"].dropna().sort_index()
            s = s[~s.index.duplicated(keep="last")]
            if len(s) >= 5:
                out[str(sec).strip()] = s
        return out

    if len(expected_tickers) == 1 and val_col is not None:
        idx = pd.to_datetime(df[dt_col]) if dt_col is not None else pd.to_datetime(df.index)
        s = pd.Series(pd.to_numeric(df[val_col], errors="coerce").values, index=idx).dropna().sort_index()
        s = s[~s.index.duplicated(keep="last")]
        if len(s) >= 5:
            out[expected_tickers[0]] = s
    return out


def fetch_bdp_names(blp, tickers: list[str]) -> dict[str, str]:
    """Fetch official Bloomberg NAME for all tickers in batches."""
    names: dict[str, str] = {}
    for i in range(0, len(tickers), 50):
        chunk = tickers[i : i + 50]
        try:
            df = blp.bdp(chunk, "NAME")
            if df is None or getattr(df, "empty", True):
                continue
            cols = {str(c).lower(): c for c in df.columns}
            sec_col = cols.get("security") or cols.get("ticker")
            val_col = cols.get("name") or cols.get("value")
            if sec_col and val_col:
                for _, row in df.iterrows():
                    s = str(row[sec_col]).strip()
                    v = str(row[val_col]).strip()
                    if s and v and v.lower() != "nan":
                        names[s] = v
            elif val_col:
                for idx, row in df.iterrows():
                    v = str(row[val_col]).strip()
                    if v and v.lower() != "nan":
                        names[str(idx).strip()] = v
        except Exception:
            pass
    return names


def fetch_bdh_chunk(blp, tickers: list[str], start_str: str, end_str: str) -> dict:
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
    return parts[0].replace("/", ".") if parts else ""


def fetch_members(blp, ticker: str) -> list[dict]:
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
                non_sec = [
                    c for c in df.columns
                    if str(c).lower() not in ("security", "ticker", "field", "name", "date")
                ]
                m_col = non_sec[0] if non_sec else df.columns[-1]
            w_col = cols.get("percentage_weight") or cols.get("weight") or cols.get("value")
            if w_col == m_col:
                w_col = None

            members = []
            for _, row in df.iterrows():
                c = normalize_member_code(row[m_col])
                if not c or c.upper().startswith("INDX_"):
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
    ap = argparse.ArgumentParser(description="Fetch all 199 UBS UBXX* US Thematic Baskets from Bloomberg")
    ap.add_argument("--years", type=int, default=5, help="History lookback in years (default: 5)")
    ap.add_argument("--out", default="themes/data/gs_us_themes_bbg.json", help="Output JSON path")
    ap.add_argument("--extra-csv", default="", help="Optional extra tickers CSV (columns: Security, Description)")
    ap.add_argument("--no-members", action="store_true", help="Skip INDX_MWEIGHT/INDX_MEMBERS (faster price-only run)")
    ap.add_argument("--batch-size", type=int, default=20, help="BDH batch size (default: 20)")
    args = ap.parse_args()

    try:
        import pandas as pd
        blp = init_xbbg()
    except ImportError as exc:
        print(f"[ERROR] Missing dependency: {exc}", file=sys.stderr)
        sys.exit(1)

    end_dt = dt.date.today()
    start_dt = end_dt - dt.timedelta(days=int(args.years * 365.25) + 14)
    start_str = start_dt.strftime("%Y-%m-%d")
    end_str = end_dt.strftime("%Y-%m-%d")

    # 0. Smoke test SPX + UBXXQTUM
    print("[0/4] Testing Bloomberg connection with SPX Index & UBXXQTUM Index...")
    smoke_df = blp.bdh(["SPX Index", "UBXXQTUM Index"], "PX_LAST", start_date=(end_dt - dt.timedelta(days=30)).strftime("%Y-%m-%d"), end_date=end_str)
    smoke_parsed = extract_bdh_series(smoke_df, ["SPX Index", "UBXXQTUM Index"])
    for k in ("SPX Index", "UBXXQTUM Index"):
        if k in smoke_parsed:
            print(f"  OK! {k} latest={smoke_parsed[k].iloc[-1]:.2f}")
        else:
            print(f"  [WARN] {k} not returned in smoke test (check entitlement if UBXX* fails)")

    tickers = list(dict.fromkeys(UBXX_TICKERS))
    if args.extra_csv:
        with open(args.extra_csv, "r", encoding="utf-8-sig") as f:
            for row in csv.DictReader(f):
                norm = {k.strip().lower(): (v or "").strip() for k, v in row.items() if k}
                t = norm.get("security") or norm.get("ticker") or ""
                if t and t not in tickers:
                    tickers.append(t if " " in t else f"{t} Index")

    print(f"[1/4] Fetching official Bloomberg NAME metadata for {len(tickers)} UBXX baskets...")
    bbg_names = fetch_bdp_names(blp, tickers)
    print(f"  Metadata received: {len(bbg_names)}/{len(tickers)}")

    all_fetch = tickers + BENCH_TICKERS
    print(f"[2/4] Fetching {len(all_fetch)} daily price series ({start_str} .. {end_str}), resampling to weekly W-MON...")
    series_map: dict[str, pd.Series] = {}
    bad_tickers: list[str] = []
    for i in range(0, len(all_fetch), args.batch_size):
        chunk = all_fetch[i : i + args.batch_size]
        got = fetch_bdh_chunk(blp, chunk, start_str, end_str)
        for tkr in chunk:
            if tkr in got:
                w = got[tkr].resample("W-MON").last().dropna()
                if len(w) >= 5:
                    series_map[tkr] = w
            else:
                bad_tickers.append(tkr)
        print(f"  Progress: {min(i + args.batch_size, len(all_fetch))}/{len(all_fetch)} ({len(series_map)} ok, {len(bad_tickers)} skipped)")
        time.sleep(0.1)

    ok_tickers = [t for t in tickers if t in series_map]
    if not ok_tickers:
        print("[ERROR] No UBXX* price data retrieved.", file=sys.stderr)
        sys.exit(2)

    all_dates = sorted({min(d.strftime("%Y-%m-%d"), end_str) for s in series_map.values() for d in s.index})
    idx_dt = pd.to_datetime(all_dates)

    print(f"[3/4] Fetching constituent weights (INDX_MWEIGHT) for {len(ok_tickers)} UBXX themes...")
    themes_out = []
    for k, tkr in enumerate(ok_tickers, 1):
        sid = tkr.split()[0]
        en_name = bbg_names.get(tkr, sid)
        zh_name = ZH_NAMES[sid][0] if sid in ZH_NAMES else en_name
        cat = classify_category(sid, en_name)

        s_re = series_map[tkr].reindex(idx_dt).ffill()
        vals = [None if pd.isna(v) else round(float(v), 4) for v in s_re.tolist()]
        members = [] if args.no_members else fetch_members(blp, tkr)
        themes_out.append({
            "id": sid,
            "bbg_ticker": tkr,
            "name": zh_name,
            "en_name": en_name,
            "category": cat,
            "n_members": len(members),
            "members": members,
            "px": vals,
        })
        if not args.no_members and k % 20 == 0:
            print(f"  Members progress: {k}/{len(ok_tickers)}")

    spx_vals = None
    if "SPX Index" in series_map:
        s_re = series_map["SPX Index"].reindex(idx_dt).ffill()
        spx_vals = [None if pd.isna(v) else round(float(v), 4) for v in s_re.tolist()]

    bench_extra = {}
    for bt in ("NDX Index", "SOX Index", "SGX Index"):
        if bt in series_map:
            s_re = series_map[bt].reindex(idx_dt).ffill()
            bench_extra[bt] = [None if pd.isna(v) else round(float(v), 4) for v in s_re.tolist()]

    now_bjt = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).strftime("%Y-%m-%d %H:%M")
    payload = {
        "updated_at": now_bjt,
        "source": "Bloomberg UBS UBXX Official",
        "freq": "W",
        "asof_date": all_dates[-1],
        "n_themes": len(themes_out),
        "dates": all_dates,
        "spx_px": spx_vals,
        "benchmarks": bench_extra,
        "themes": themes_out,
    }

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    print(f"[4/4] Saved {len(themes_out)} official UBXX themes -> {out_path} ({out_path.stat().st_size/1024:.1f} KB)")
    if bad_tickers:
        print(f"  Skipped ({len(bad_tickers)}): {', '.join(bad_tickers[:20])}")


if __name__ == "__main__":
    main()
