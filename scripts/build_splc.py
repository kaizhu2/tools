#!/usr/bin/env python3
"""
WorkBuddy Tools — SPLC Supply-Chain Revenue & Valuation Transmission Builder
Extracts customer/supplier topology from sibling workbuddy/*/data/*_deep.json
(with self-contained seed persistence in splc/data/splc_graph_seed.json for CI)
and enriches every listed node with live valuation/growth from rv/data/rv_snapshot.json.
"""
import datetime
import glob
import json
import os
import re

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WB_ROOT = os.path.join(os.path.dirname(REPO_ROOT), "workbuddy")
OUT_DIR = os.path.join(REPO_ROOT, "splc", "data")
SEED_PATH = os.path.join(OUT_DIR, "splc_graph_seed.json")
OUT_PATH = os.path.join(OUT_DIR, "splc_data.json")
RV_PATH = os.path.join(REPO_ROOT, "rv", "data", "rv_snapshot.json")
BJT = datetime.timezone(datetime.timedelta(hours=8))

# Curated high-precision flagship chains (upstream suppliers & downstream customers)
# supplemented by automatic extraction + reverse-indexing from all 20 workbuddy *_deep.json files.
FLAGSHIP_LINKS = {
    "NVDA": {
        "suppliers": [
            {"name": "台积电 (TSMC)", "code": "TSM", "share": "CoWoS/3nm-4nm 核心代工", "role": "GPU 晶圆与先进封装独家主力"},
            {"name": "SK海力士", "code": "", "share": "HBM3E 核心主力", "role": "高带宽显存第一大供应商"},
            {"name": "美光科技 (Micron)", "code": "MU", "share": "HBM3E/GDDR 增量", "role": "AI 显存二供"},
            {"name": "中际旭创", "code": "300308.SZ", "share": "800G/1.6T 光模块", "role": "数据中心高速光互联核心"},
            {"name": "工业富联", "code": "601138.SH", "share": "AI 服务器/机柜组装", "role": "GB200/HGX 整机与液冷模组"},
            {"name": "胜宏科技", "code": "300476.SZ", "share": "AI 服务器 HDI/PCB", "role": "高多层算力板核心供应"},
        ],
        "customers": [
            {"name": "微软 (Microsoft)", "code": "MSFT", "share": "~18–20% 营收", "role": "Azure AI 集群最大云买家"},
            {"name": "Meta Platforms", "code": "META", "share": "~12–15% 营收", "role": "Llama 训练与推荐算力集群"},
            {"name": "亚马逊 (Amazon)", "code": "AMZN", "share": "~10–12% 营收", "role": "AWS EC2 GPU 实例"},
            {"name": "Alphabet (Google)", "code": "GOOGL", "share": "~8–10% 营收", "role": "GCP 商业云 GPU 算力"},
            {"name": "特斯拉 (Tesla)", "code": "TSLA", "share": "~4–6% 营收", "role": "FSD 端到端智驾超算中心"},
        ],
    },
    "AAPL": {
        "suppliers": [
            {"name": "立讯精密", "code": "002475.SZ", "share": "iPhone/AirPods/Watch", "role": "核心精密结构件与整机组装"},
            {"name": "台积电 (TSMC)", "code": "TSM", "share": "A/M 系列独家代工", "role": "3nm/2nm 移动与桌面芯片"},
            {"name": "博通 (Broadcom)", "code": "AVGO", "share": "Wi-Fi/蓝牙/射频前端", "role": "无线通信芯片核心供应商"},
            {"name": "高通 (Qualcomm)", "code": "QCOM", "share": "5G 基带调制解调器", "role": "蜂窝基带芯片供应"},
            {"name": "比亚迪电子", "code": "00285", "share": "iPad/钛金属中框", "role": "精密结构件与平板代工"},
            {"name": "舜宇光学科技", "code": "02382", "share": "镜头/摄像模组", "role": "高端光学组件切入"},
        ],
        "customers": [
            {"name": "全球运营商渠道 (AT&T/Verizon)", "code": "", "share": "北美合约机主力", "role": "旗舰机分期与换机补贴"},
            {"name": "京东 / 天猫官方直营", "code": "09618", "share": "大中华区线上主力", "role": "中国区核心零售分发"},
            {"name": "Apple Store 直营与服务生态", "code": "", "share": "高毛利直营+App Store", "role": "硬件直售与 70%+ 毛利服务"},
        ],
    },
    "TSLA": {
        "suppliers": [
            {"name": "宁德时代", "code": "300750.SZ", "share": "磷酸铁锂/储能电芯", "role": "上海工厂与 Megapack 核心电芯"},
            {"name": "三花智控", "code": "002050.SZ", "share": "热管理阀件/执行器", "role": "新能源热管理与机器人执行器"},
            {"name": "拓普集团", "code": "601689.SH", "share": "轻量化底盘/空气悬架", "role": "一体压铸与内饰核心一级供应商"},
            {"name": "福耀玻璃", "code": "600660.SH", "share": "全景天幕/夹层玻璃", "role": "全球汽车玻璃主力供应"},
            {"name": "英伟达 (NVIDIA)", "code": "NVDA", "share": "FSD 训练算力 GPU", "role": "自动驾驶数据中心训练集群"},
        ],
        "customers": [
            {"name": "北美与欧洲直营车主", "code": "", "share": "Model Y/3 核心交付", "role": "纯电乘用车与 FSD 订阅"},
            {"name": "中国区直营交付网络", "code": "", "share": "~22% 营收", "role": "上海超级工厂本土销售"},
            {"name": "全球电网与大型公用事业", "code": "", "share": "Megapack 储能高增", "role": "AI 数据中心与电网调峰储能"},
        ],
    },
    "ASML": {
        "suppliers": [
            {"name": "蔡司 (Zeiss SMT)", "code": "", "share": "EUV 反射镜独家", "role": "极紫外光学系统核心伙伴"},
            {"name": "通快 (TRUMPF)", "code": "", "share": "CO2 激光光源", "role": "EUV 驱动激光器核心"},
            {"name": "应用材料 / 泛林生态", "code": "AMAT", "share": "前道制程协同", "role": "晶圆厂全套工艺配套"},
        ],
        "customers": [
            {"name": "台积电 (TSMC)", "code": "TSM", "share": "EUV 最大买家", "role": "3nm/2nm 先进逻辑产线"},
            {"name": "三星电子 / SK海力士", "code": "", "share": "DRAM EUV 主力", "role": "先进存储与代工扩产"},
            {"name": "英特尔 (Intel)", "code": "INTC", "share": "High-NA EUV 首批", "role": "18A/14A 代工产线"},
            {"name": "中芯国际", "code": "00981", "share": "DUV 成熟制程主力", "role": "中国大陆晶圆扩产"},
        ],
    },
    "300750.SZ": {
        "suppliers": [
            {"name": "天齐锂业", "code": "002466.SZ", "share": "上游锂资源/碳酸锂", "role": "澳洲锂矿与锂盐核心供应"},
            {"name": "赣锋锂业", "code": "002460.SZ", "share": "氢氧化锂/碳酸锂", "role": "高镍三元与铁锂上游"},
            {"name": "恩捷股份", "code": "002812.SZ", "share": "湿法隔膜龙头", "role": "动力电池隔膜主力供应"},
            {"name": "天赐材料", "code": "002709.SZ", "share": "六氟磷酸锂/电解液", "role": "电解液核心供应商"},
            {"name": "先导智能", "code": "300450.SZ", "share": "锂电整线装备", "role": "卷绕/叠片核心设备伙伴"},
        ],
        "customers": [
            {"name": "特斯拉 (Tesla)", "code": "TSLA", "share": "第一大海外客户", "role": "动力电池与 Megapack 储能"},
            {"name": "理想汽车", "code": "02015", "share": "增程/纯电主力电池", "role": "麒麟与骁遥电池核心配套"},
            {"name": "蔚来 / 小鹏 / 吉利", "code": "00175", "share": "国内主力车企群", "role": "神行超充与换电生态"},
            {"name": "福特 / 宝马 / 大众", "code": "F", "share": "欧美主流整车厂", "role": "欧洲工厂与技术授权合作"},
        ],
    },
    "01211": {
        "suppliers": [
            {"name": "福耀玻璃", "code": "600660.SH", "share": "汽车天幕与前挡", "role": "高附加值汽车玻璃主力"},
            {"name": "德赛西威", "code": "002920.SZ", "share": "智能座舱/智驾域控", "role": "天神之眼高阶智驾硬件"},
            {"name": "三花智控", "code": "002050.SZ", "share": "热管理核心件", "role": "新能源热泵与电子膨胀阀"},
            {"name": "比亚迪电子", "code": "00285", "share": "车载智能模组/悬架", "role": "集团内精密制造协同"},
        ],
        "customers": [
            {"name": "中国乘用车主流消费群", "code": "", "share": "国内新能源市占~35%", "role": "王朝/海洋/腾势/方程豹矩阵"},
            {"name": "东南亚/拉美/欧洲海外市场", "code": "", "share": "出口与本地建厂高增", "role": "泰国/巴西/匈牙利产能辐射"},
            {"name": "国内网约车与商用大巴", "code": "", "share": "B端运营车队", "role": "纯电营运与电动巴士"},
        ],
    },
    "MSFT": {
        "suppliers": [
            {"name": "英伟达 (NVIDIA)", "code": "NVDA", "share": "AI 训练/推理 GPU", "role": "Azure AI 基础设施核心算力"},
            {"name": "AMD", "code": "AMD", "share": "MI300X/EPYC CPU", "role": "云数据中心算力多元化"},
            {"name": "博通 (Broadcom)", "code": "AVGO", "share": "交换芯片/定制 ASIC", "role": "高速网络与自研芯片合作"},
            {"name": "阿里斯塔 (Arista)", "code": "ANET", "share": "400G/800G 云交换机", "role": "AI 集群以太网核心交换"},
        ],
        "customers": [
            {"name": "全球财富 500 强企业", "code": "", "share": "M365 + Copilot + Azure", "role": "企业级云与办公软件刚需"},
            {"name": "OpenAI 及 AI 原生应用", "code": "", "share": "独家云算力托管", "role": "大模型 API 商业化分成"},
            {"name": "全球开发者与游戏生态", "code": "", "share": "GitHub / Xbox / LinkedIn", "role": "多产品线高粘性订阅"},
        ],
    },
    "00700": {
        "suppliers": [
            {"name": "英伟达 (NVIDIA)", "code": "NVDA", "share": "混元大模型与推荐算力", "role": "AI 广告与云算力基础设施"},
            {"name": "工业富联 / 浪潮生态", "code": "601138.SH", "share": "AI 服务器与机柜", "role": "腾讯云数据中心采购"},
            {"name": "中际旭创", "code": "300308.SZ", "share": "高速光模块", "role": "数据中心内部互联升级"},
        ],
        "customers": [
            {"name": "13亿+ 微信与 QQ 生态用户", "code": "", "share": "游戏/视频号/小程序", "role": "高毛利数字内容与交易闭环"},
            {"name": "中国电商与消费品广告主", "code": "", "share": "AI 精准营销高增", "role": "朋友圈与视频号商业化"},
            {"name": "金融/政务/企业微信客户", "code": "", "share": "金融科技与企业服务", "role": "支付结算与 SaaS 云服务"},
        ],
    },
    "09988": {
        "suppliers": [
            {"name": "英伟达 / 国产算力生态", "code": "NVDA", "share": "通义千问与阿里云 GPU", "role": "AI 资本开支核心投向"},
            {"name": "中际旭创", "code": "300308.SZ", "share": "数据中心光互联", "role": "阿里云集群扩容"},
            {"name": "万国数据 / 世纪互联", "code": "09698", "share": "第三方 IDC 机柜", "role": "国内核心节点算力托管"},
        ],
        "customers": [
            {"name": "淘宝/天猫千万品牌与商家", "code": "", "share": "CMR 广告与软件服务费", "role": "核心电商现金牛基本盘"},
            {"name": "中国企业与 AI 开发者", "code": "", "share": "阿里云 + 通义大模型", "role": "公有云与 AI 推理调用增长"},
            {"name": "跨境电商海外消费者", "code": "", "share": "AliExpress / Lazada", "role": "AIDC 国际商业增长极"},
        ],
    },
    "600519.SH": {
        "suppliers": [
            {"name": "仁怀本地有机红缨子高粱产区", "code": "", "share": "核心原料保障", "role": "地理标志产区专属种植"},
            {"name": "赤水河生态水源与陶坛包材", "code": "", "share": "基酒陈酿包材", "role": "长期老酒储能与防伪包装"},
        ],
        "customers": [
            {"name": "i茅台直营平台与自营专卖店", "code": "", "share": "直营占比超 45%", "role": "高毛利直供与数字化控价"},
            {"name": "全国优质传统经销商体系", "code": "", "share": "渠道蓄水池", "role": "商务宴请与高端礼品网络"},
            {"name": "商超/电商直供与海外免税", "code": "09618", "share": "全渠道覆盖", "role": "山姆/京东/天猫等高信誉渠道"},
        ],
    },
}

PRESETS = ["NVDA", "AAPL", "TSLA", "ASML", "MSFT", "300750.SZ", "01211", "00700", "09988", "600519.SH"]


def norm_code(raw, rv_map):
    s = str(raw or "").strip().upper()
    if s in rv_map:
        return s
    # Handle sh600519 / sz000858 / hk00700 / 600309 / 700
    m = re.match(r"^(SH|SZ)(\d{6})$", s)
    if m:
        cand = f"{m.group(2)}.{m.group(1)}"
        if cand in rv_map:
            return cand
    if re.match(r"^\d{6}$", s):
        for suf in (".SH", ".SZ"):
            if s + suf in rv_map:
                return s + suf
    if re.match(r"^HK(\d{1,5})$", s):
        cand = s[2:].zfill(5)
        if cand in rv_map:
            return cand
    if re.match(r"^\d{1,5}$", s):
        cand = s.zfill(5)
        if cand in rv_map:
            return cand
    return None


def extract_seed_from_workbuddy(rv_map):
    seed = {}
    if not os.path.isdir(WB_ROOT):
        return seed
    for fp in sorted(glob.glob(os.path.join(WB_ROOT, "*", "data", "*_deep.json"))):
        try:
            d = json.load(open(fp, encoding="utf-8"))
        except Exception:
            continue
        c5 = d.get("customers_top5")
        if not isinstance(c5, dict):
            continue
        for raw_k, obj in c5.items():
            code = norm_code(raw_k, rv_map)
            if not code or not isinstance(obj, dict):
                continue
            raw_custs = obj.get("customers") or []
            clean_c = []
            for c_item in raw_custs[:6]:
                if isinstance(c_item, dict):
                    clean_c.append({
                        "name": str(c_item.get("name") or "")[:60],
                        "share": str(c_item.get("share") or "")[:40],
                        "role": str(c_item.get("role") or "")[:60],
                    })
                elif isinstance(c_item, str) and c_item.strip():
                    clean_c.append({"name": c_item.strip()[:60], "share": "核心客户", "role": ""})
            if clean_c:
                seed[code] = {
                    "top1_pct": str(obj.get("top1_pct") if obj.get("top1_pct") is not None else "—")[:40],
                    "top5_pct": str(obj.get("top5_pct") if obj.get("top5_pct") is not None else "—")[:40],
                    "basis": str(obj.get("basis") or "")[:50],
                    "note": str(obj.get("note") or "")[:120],
                    "customers": clean_c,
                }
    return seed


def main():
    rv_obj = json.load(open(RV_PATH, encoding="utf-8"))
    rv_items = rv_obj.get("items") or []
    rv_map = {x["c"]: x for x in rv_items if isinstance(x, dict) and x.get("c")}
    # Build name -> code index for automatic cross-linking of listed customers/suppliers
    name_to_code = {}
    for c, x in rv_map.items():
        nm = str(x.get("n") or "").strip()
        if len(nm) >= 2:
            name_to_code[nm] = c

    os.makedirs(OUT_DIR, exist_ok=True)
    seed = extract_seed_from_workbuddy(rv_map)
    if seed:
        with open(SEED_PATH, "w", encoding="utf-8") as f:
            json.dump(seed, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    elif os.path.exists(SEED_PATH):
        seed = json.load(open(SEED_PATH, encoding="utf-8"))

    # Merge seed + flagship links + auto-match listed codes + build reverse supplier index
    stocks_out = {}
    rev_suppliers = {}

    def match_code_by_name(nm):
        s = str(nm or "")
        for kw, cd in [
            ("英伟达", "NVDA"), ("NVIDIA", "NVDA"), ("苹果", "AAPL"), ("Apple", "AAPL"),
            ("特斯拉", "TSLA"), ("Tesla", "TSLA"), ("微软", "MSFT"), ("Microsoft", "MSFT"),
            ("亚马逊", "AMZN"), ("Amazon", "AMZN"), ("Meta", "META"), ("谷歌", "GOOGL"), ("Google", "GOOGL"),
            ("宁德时代", "300750.SZ"), ("比亚迪", "01211"), ("腾讯", "00700"), ("阿里", "09988"),
            ("京东", "09618"), ("美团", "03690"), ("小米", "01810"), ("台积电", "TSM"), ("ASML", "ASML"),
            ("中芯国际", "00981"), ("理想", "02015"), ("茅台", "600519.SH"), ("华为", ""),
        ]:
            if kw in s and (not cd or cd in rv_map):
                return cd
        for kn, kc in name_to_code.items():
            if len(kn) >= 3 and kn in s:
                return kc
        return ""

    all_codes = sorted(set(seed.keys()) | set(FLAGSHIP_LINKS.keys()))
    for code in all_codes:
        if code not in rv_map:
            continue
        rv = rv_map[code]
        sd = seed.get(code) or {}
        fl = FLAGSHIP_LINKS.get(code) or {}

        custs = []
        seen_c = set()
        for src_list in (fl.get("customers") or [], sd.get("customers") or []):
            for item in src_list:
                nm = str(item.get("name") or "").strip()
                if not nm or nm in seen_c:
                    continue
                seen_c.add(nm)
                lc = item.get("code") or match_code_by_name(nm)
                if lc == code or (lc and lc not in rv_map):
                    lc = ""
                custs.append({
                    "name": nm,
                    "code": lc,
                    "share": str(item.get("share") or "核心客户"),
                    "role": str(item.get("role") or ""),
                })
                if lc:
                    rev_suppliers.setdefault(lc, []).append({
                        "name": rv["n"],
                        "code": code,
                        "share": str(item.get("share") or "上游核心供应"),
                        "role": str(sd.get("basis") or rv.get("s") or "产业链配套"),
                    })

        supps = []
        seen_s = set()
        for item in (fl.get("suppliers") or []):
            nm = str(item.get("name") or "").strip()
            if not nm or nm in seen_s:
                continue
            seen_s.add(nm)
            lc = item.get("code") or match_code_by_name(nm)
            if lc == code or (lc and lc not in rv_map):
                lc = ""
            supps.append({
                "name": nm,
                "code": lc,
                "share": str(item.get("share") or "核心供应"),
                "role": str(item.get("role") or ""),
            })

        stocks_out[code] = {
            "c": code,
            "m": rv.get("m", ""),
            "n": rv.get("n", code),
            "s": rv.get("s", ""),
            "px": rv.get("px"),
            "mc": rv.get("mc"),
            "pe": rv.get("pe_ntm") if rv.get("pe_ntm") is not None else rv.get("pe_ttm"),
            "pb": rv.get("pb"),
            "roe": rv.get("roe"),
            "rev_g": rv.get("rev_g"),
            "ni_g": rv.get("ni_g"),
            "tp_up": rv.get("tp_up"),
            "top1_pct": sd.get("top1_pct") or "—",
            "top5_pct": sd.get("top5_pct") or "—",
            "basis": sd.get("basis") or rv.get("s") or "",
            "note": sd.get("note") or "",
            "suppliers": supps,
            "customers": custs[:8],
        }

    # Attach reverse-indexed upstream suppliers (deduplicated) + enrich every linked node with live valuation
    total_edges = 0
    for code, st in stocks_out.items():
        existing_s_codes = {x["code"] for x in st["suppliers"] if x.get("code")}
        existing_s_names = {x["name"] for x in st["suppliers"]}
        for rs in (rev_suppliers.get(code) or []):
            if rs["code"] in existing_s_codes or rs["name"] in existing_s_names:
                continue
            if len(st["suppliers"]) >= 8:
                break
            existing_s_codes.add(rs["code"])
            existing_s_names.add(rs["name"])
            st["suppliers"].append(rs)

        for lst_key in ("suppliers", "customers"):
            for nd in st[lst_key]:
                lc = nd.get("code")
                if lc and lc in rv_map:
                    r2 = rv_map[lc]
                    nd["m"] = r2.get("m", "")
                    nd["px"] = r2.get("px")
                    nd["mc"] = r2.get("mc")
                    nd["pe"] = r2.get("pe_ntm") if r2.get("pe_ntm") is not None else r2.get("pe_ttm")
                    nd["rev_g"] = r2.get("rev_g")
                    nd["tp_up"] = r2.get("tp_up")
                total_edges += 1

    valid_presets = [p for p in PRESETS if p in stocks_out]
    now_str = datetime.datetime.now(BJT).strftime("%Y-%m-%d %H:%M")
    out = {
        "updated_at": now_str,
        "schema_version": "1.0.0",
        "asof_date": rv_obj.get("asof_date") or now_str[:10],
        "n_stocks": len(stocks_out),
        "n_edges": total_edges,
        "presets": valid_presets,
        "stocks": stocks_out,
    }
    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    print(f"Built tools/splc: {len(stocks_out)} stocks, {total_edges} supply-chain edges, presets={valid_presets}")
    print(f"  splc_data.json={os.path.getsize(OUT_PATH)/1024:.1f}KB, seed={os.path.getsize(SEED_PATH)/1024:.1f}KB")


if __name__ == "__main__":
    main()
