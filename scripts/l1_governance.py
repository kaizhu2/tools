#!/usr/bin/env python3
"""
WorkBuddy Tools — L1 Governance & Freshness Manifest Builder.
Generates shared/l1-governance.json and updates.json with the exact same schema
used by kaizhu2/workbuddy so index.html and shared/l1-governance.js work identically.
"""
import json
import os
import re
import subprocess
from datetime import datetime, timezone, timedelta

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BJT = timezone(timedelta(hours=8))

# Register every homepage tool card here (Single Source of Truth)
MODULE_SPECS = {
    "cfnd": {
        "title": "相关性探测器 (CFND)",
        "cadence": "weekly",
        "paths": ["cfnd/data/cfnd_meta.json"],
        "workflow": "update-cfnd.yml",
    },
    "seag": {
        "title": "季节性热力图 (SEAG)",
        "cadence": "weekly",
        "paths": ["seag/data/seag_meta.json"],
        "workflow": "update-seag.yml",
    },
    "ftw": {
        "title": "因子监控 (FTW)",
        "cadence": "weekly",
        "paths": ["ftw/data/ftw_index.json"],
        "workflow": "update-ftw.yml",
    },
    "hs": {
        "title": "历史价差与配对 (HS)",
        "cadence": "weekly",
        "paths": ["hs/data/hs_meta.json"],
        "workflow": "update-cfnd.yml",
    },
    "beta": {
        "title": "历史 Beta 与回归 (BETA)",
        "cadence": "weekly",
        "paths": ["hs/data/hs_meta.json"],
        "workflow": "update-cfnd.yml",
    },
    "comp": {
        "title": "多标的收益对比 (COMP)",
        "cadence": "weekly",
        "paths": ["hs/data/hs_meta.json"],
        "workflow": "update-cfnd.yml",
    },
    "ern": {
        "title": "财报与业绩反应 (ERN)",
        "cadence": "weekly",
        "paths": ["ern/data/ern_index.json"],
        "workflow": "update-ftw.yml",
    },
    "rv": {
        "title": "可比估值矩阵 (RV)",
        "cadence": "weekly",
        "paths": ["rv/data/rv_snapshot.json"],
        "workflow": "update-ftw.yml",
    },
    "hvg": {
        "title": "波动率锥与回撤 (HVG)",
        "cadence": "weekly",
        "paths": ["hs/data/hs_meta.json"],
        "workflow": "update-cfnd.yml",
    },
    "mrr": {
        "title": "成分股排行与热力图 (MRR)",
        "cadence": "weekly",
        "paths": ["mrr/data/mrr_snapshot.json"],
        "workflow": "update-cfnd.yml",
    },
    "eeo": {
        "title": "一致预期与意面图 (EEO)",
        "cadence": "weekly",
        "paths": ["eeo/data/eeo_index.json"],
        "workflow": "update-ftw.yml",
    },
    "rrg": {
        "title": "相对旋转图 (RRG)",
        "cadence": "weekly",
        "paths": ["hs/data/hs_meta.json"],
        "workflow": "update-cfnd.yml",
    },
    "eqs": {
        "title": "自由条件选股器 (EQS)",
        "cadence": "weekly",
        "paths": ["rv/data/rv_snapshot.json", "mrr/data/mrr_snapshot.json"],
        "workflow": "update-ftw.yml",
    },
    "gf": {
        "title": "基本面自由叠图 (GF)",
        "cadence": "weekly",
        "paths": ["gf/data/gf_index.json"],
        "workflow": "update-ftw.yml",
    },
    "si": {
        "title": "空头拥挤与逼空雷达 (SI)",
        "cadence": "weekly",
        "paths": ["si/data/si_snapshot.json"],
        "workflow": "update-ftw.yml",
    },
    "fa": {
        "title": "杜邦拆解与财报质量 (FA)",
        "cadence": "weekly",
        "paths": ["fa/data/fa_index.json"],
        "workflow": "update-ftw.yml",
    },
    "ovdv": {
        "title": "期权隐波与偏度扫描 (OVDV)",
        "cadence": "weekly",
        "paths": ["ovdv/data/ovdv_snapshot.json"],
        "workflow": "update-ftw.yml",
    },
    "wacc": {
        "title": "资本成本与价值创造 (WACC)",
        "cadence": "weekly",
        "paths": ["wacc/data/wacc_snapshot.json"],
        "workflow": "update-ftw.yml",
    },
    "most": {
        "title": "流动性与量价异动 (MOST)",
        "cadence": "weekly",
        "paths": ["most/data/most_snapshot.json"],
        "workflow": "update-ftw.yml",
    },
    "ycrv": {
        "title": "美债曲线与实际利率 (YCRV)",
        "cadence": "daily",
        "paths": ["ycrv/data/ycrv_data.json"],
        "workflow": "update-macro.yml",
    },
    "liq": {
        "title": "净流动性与信用利差 (LIQ)",
        "cadence": "daily",
        "paths": ["liq/data/liq_data.json"],
        "workflow": "update-macro.yml",
    },
    "macro": {
        "title": "跨资产宏观与冲击模拟 (MACRO)",
        "cadence": "daily",
        "paths": ["macro/data/macro_data.json"],
        "workflow": "update-macro.yml",
    },
    "fxc": {
        "title": "全球外汇交叉矩阵 (FXC)",
        "cadence": "daily",
        "paths": ["fxc/data/fxc_data.json"],
        "workflow": "update-macro.yml",
    },
    "clk": {
        "title": "美林投资时钟 (CLK)",
        "cadence": "daily",
        "paths": ["clk/data/clk_data.json"],
        "workflow": "update-macro.yml",
    },
    "des": {
        "title": "个股全景一页研报 (DES)",
        "cadence": "weekly",
        "paths": ["rv/data/rv_snapshot.json", "fa/data/fa_index.json", "wacc/data/wacc_snapshot.json"],
        "workflow": "update-ftw.yml",
    },
    "calc": {
        "title": "华尔街交互计算器 (CALC)",
        "cadence": "live",
        "paths": ["calc/app.js"],
        "workflow": "",
    },
    "pebd": {
        "title": "彩虹估值河道 (PEBD)",
        "cadence": "weekly",
        "paths": ["gf/data/gf_index.json"],
        "workflow": "update-ftw.yml",
    },
    "dvd": {
        "title": "股东总回报与红利排雷 (DVD)",
        "cadence": "weekly",
        "paths": ["dvd/data/dvd_snapshot.json"],
        "workflow": "update-ftw.yml",
    },
    "splc": {
        "title": "供应链上下游传导图谱 (SPLC)",
        "cadence": "weekly",
        "paths": ["splc/data/splc_data.json"],
        "workflow": "update-ftw.yml",
    },
    "themes": {
        "title": "三地主题指数与轮动分析 (THEMES)",
        "cadence": "weekly",
        "paths": ["themes/data/themes_snapshot.json"],
        "workflow": "update-ftw.yml",
    },
    "earnvol": {
        "title": "财报隐含振幅与真相 (EARN-VOL)",
        "cadence": "weekly",
        "paths": ["ovdv/data/ovdv_snapshot.json", "ern/data/ern_index.json"],
        "workflow": "update-ftw.yml",
    },
    "twin": {
        "title": "K线历史孪生探测器 (TWIN)",
        "cadence": "weekly",
        "paths": ["hs/data/hs_meta.json"],
        "workflow": "update-cfnd.yml",
    },
    "doppel": {
        "title": "跨市场灵魂替身 (DOPPEL)",
        "cadence": "weekly",
        "paths": ["rv/data/rv_snapshot.json", "macro/data/macro_data.json"],
        "workflow": "update-ftw.yml",
    },
    "whatif": {
        "title": "估值定投与择时后悔药 (WHAT-IF)",
        "cadence": "weekly",
        "paths": ["hs/data/hs_meta.json"],
        "workflow": "update-cfnd.yml",
    },
}

DEFAULT_FX = {
    "USDCNY": 6.7017,
    "HKDCNY": 0.8563,
    "USDHKD": 7.8263,
    "asof": datetime.now(BJT).strftime("%Y-%m-%d"),
}

CADENCE_THRESHOLDS = {
    "live": {"ok_days": None, "warn_days": None},
    "daily": {"ok_days": 3, "warn_days": 7},
    "weekly": {"ok_days": 8, "warn_days": 15},
    "manual": {"ok_days": 7, "warn_days": 14},
}


def extract_payload_ts(abs_path):
    """Scan both head 4KB and tail 4KB of JSON data files for updated_at / generated_at."""
    if not os.path.exists(abs_path):
        return None
    size = os.path.getsize(abs_path)
    chunks = []
    with open(abs_path, "rb") as f:
        chunks.append(f.read(4096))
        if size > 4096:
            f.seek(max(0, size - 4096))
            chunks.append(f.read(4096))
    text = b"\n".join(chunks).decode("utf-8", errors="ignore")
    for key in ("updated_at", "generated_at", "asof_date"):
        m = re.search(rf'"{key}"\s*:\s*"(\d{{4}}-\d{{2}}-\d{{2}}(?:[ T]\d{{2}}:\d{{2}})?)"', text)
        if m:
            return m.group(1).replace("T", " ")
    return None


def load_live_fx():
    """Read live spot FX from fxc/data/fxc_data.json as single source of truth; fallback to DEFAULT_FX."""
    fx = dict(DEFAULT_FX)
    fxc_path = os.path.join(REPO_ROOT, "fxc", "data", "fxc_data.json")
    if os.path.exists(fxc_path):
        try:
            with open(fxc_path, "r", encoding="utf-8") as f:
                d = json.load(f)
            codes = [x["c"] for x in (d.get("ccys") or []) if isinstance(x, dict) and "c" in x]
            spot = d.get("spot") or []
            if "USD" in codes and "CNY" in codes and "HKD" in codes:
                iu, ic, ih = codes.index("USD"), codes.index("CNY"), codes.index("HKD")
                usdcny = float(spot[iu][ic])
                usdhkd = float(spot[iu][ih])
                if 4.0 <= usdcny <= 12.0 and 7.0 <= usdhkd <= 8.5:
                    fx["USDCNY"] = round(usdcny, 4)
                    fx["USDHKD"] = round(usdhkd, 4)
                    fx["HKDCNY"] = round(usdcny / usdhkd, 4)
                    fx["asof"] = str(d.get("asof") or fx["asof"])
        except Exception:
            pass
    return fx


def extract_git_ts(rel_path):
    try:
        raw = subprocess.check_output(
            ["git", "log", "-1", "--format=%cI", "--", rel_path],
            cwd=REPO_ROOT,
            stderr=subprocess.DEVNULL,
        )
        out = raw.decode("utf-8", "replace").strip()
        if out:
            # Py3.6-compatible ISO-8601 parser (handles YYYY-MM-DDTHH:MM:SS+HH:MM or Z)
            s = out.replace("Z", "+0000")
            if len(s) >= 6 and s[-3] == ":" and s[-6] in ("+", "-"):
                s = s[:-3] + s[-2:]
            dt = datetime.strptime(s, "%Y-%m-%dT%H:%M:%S%z").astimezone(BJT)
            return dt.strftime("%Y-%m-%d %H:%M")
    except Exception:
        pass
    return None


def parse_ts(s):
    if not s:
        return None
    for fmt in ("%Y-%m-%d %H:%M", "%Y-%m-%d"):
        try:
            return datetime.strptime(s[:len(fmt) + 2].strip(), fmt).replace(tzinfo=BJT)
        except ValueError:
            continue
    return None


def compute_status(ts_str, cadence, now_bjt):
    if cadence == "live":
        return "ok", "实时"
    dt = parse_ts(ts_str)
    if dt is None:
        return "warn", "未知"
    age_days = max(0.0, (now_bjt - dt).total_seconds() / 86400.0)
    th = CADENCE_THRESHOLDS.get(cadence, CADENCE_THRESHOLDS["daily"])
    if age_days <= th["ok_days"]:
        return "ok", "正常"
    if age_days <= th["warn_days"]:
        return "warn", f"偏旧({int(age_days)}天)"
    return "stale", f"过期({int(age_days)}天)"


def main():
    now_bjt = datetime.now(BJT)
    now_str = now_bjt.strftime("%Y-%m-%d %H:%M")

    health = {}
    updates_items = {}

    for mod_id, spec in MODULE_SPECS.items():
        best_ts = None
        best_dt = None
        for rel in spec["paths"]:
            abs_p = os.path.join(REPO_ROOT, rel)
            for cand in (extract_payload_ts(abs_p), extract_git_ts(rel)):
                cdt = parse_ts(cand)
                if cdt and (best_dt is None or cdt > best_dt):
                    best_dt = cdt
                    best_ts = cand
        st, lbl = compute_status(best_ts, spec["cadence"], now_bjt)
        health[mod_id] = {
            "title": spec["title"],
            "cadence": spec["cadence"],
            "updated_at": best_ts or now_str,
            "status": st,
            "label": lbl,
            "workflow": spec.get("workflow", ""),
        }
        updates_items[mod_id] = best_ts or now_str

    live_fx = load_live_fx()
    gov = {
        "updated_at": now_str,
        "schema_version": "1.1.0",
        "fx": live_fx,
        "color_convention": {"default_mode": "hk"},
        "data_quality_gates": {
            "stale_warn_days": 3,
            "stale_critical_days": 7,
            "cadence_thresholds": CADENCE_THRESHOLDS,
        },
        "health": health,
    }

    updates = {
        "updated_at": now_str,
        "items": updates_items,
    }

    gov_path = os.path.join(REPO_ROOT, "shared", "l1-governance.json")
    upd_path = os.path.join(REPO_ROOT, "updates.json")
    with open(gov_path, "w", encoding="utf-8") as f:
        json.dump(gov, f, ensure_ascii=False, indent=2, allow_nan=False)
    with open(upd_path, "w", encoding="utf-8") as f:
        json.dump(updates, f, ensure_ascii=False, indent=2, allow_nan=False)

    print(f"L1 governance updated ({len(health)} modules): {list(health.keys())}")
    for k, v in health.items():
        print(f"  {k}: status={v['status']} ({v['label']}) updated_at={v['updated_at']}")


if __name__ == "__main__":
    main()
