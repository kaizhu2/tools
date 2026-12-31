#!/usr/bin/env python3
"""
Build Tri-Market Thematic Index Analytics Data (Card #29 THEMES):
- US (20 themes mirroring Goldman Sachs GSX* categories; auto-upgrades to official
  Bloomberg GSX data if themes/data/gs_us_themes_bbg.json is present)
- HK (18 curated institutional thematic indices)
- A-share (18 curated institutional thematic indices)

Outputs:
  themes/data/themes_snapshot.json   (updated_at first key)
  themes/data/themes_hist_US.json
  themes/data/themes_hist_HK.json
  themes/data/themes_hist_A.json
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import math
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
WB_REF = ROOT.parent / "wb_ref"
OUT_DIR = ROOT / "themes" / "data"

BENCH_MAP = {"US": "^GSPC", "HK": "^HSI", "A": "000300.SH"}


def safe_float(v):
    if v is None:
        return None
    try:
        f = float(v)
        return None if (math.isnan(f) or math.isinf(f)) else f
    except Exception:
        return None


def r2(v):
    return None if v is None else round(float(v), 2)


def r1(v):
    return None if v is None else round(float(v), 1)


def load_inputs():
    with open(WB_REF / "shared" / "universe.json", "r", encoding="utf-8") as f:
        univ = json.load(f)

    with open(ROOT / "hs" / "data" / "hs_meta.json", "r", encoding="utf-8") as f:
        hs_meta = json.load(f)

    n_items = hs_meta["n_items"]
    n_dates = hs_meta["n_dates"]
    prices = np.fromfile(ROOT / "hs" / "data" / "hs_prices.bin", dtype=np.float32).reshape(n_items, n_dates)
    code_to_row = {it["c"]: it["i"] for it in hs_meta["items"]}

    def load_map(rel_path):
        p = ROOT / rel_path
        if not p.exists():
            return {}
        with open(p, "r", encoding="utf-8") as f:
            d = json.load(f)
        items = d.get("items") or d.get("stocks") or []
        out = {}
        for x in items:
            c = x.get("c") or x.get("code")
            if c:
                out[c] = x
        return out

    rv_map = load_map("rv/data/rv_snapshot.json")
    si_map = load_map("si/data/si_snapshot.json")
    most_map = load_map("most/data/most_snapshot.json")
    dvd_map = load_map("dvd/data/dvd_snapshot.json")

    return univ, hs_meta["dates"], prices, code_to_row, rv_map, si_map, most_map, dvd_map


def define_themes(univ, rv_map, si_map, dvd_map):
    """Return dict market -> list of theme specs {id, gsx, name, en, cat, desc, codes}."""
    us_list = univ["us"]
    hk_list = univ["hk"]
    a_list = univ["a"]

    us_codes = {x["code"] for x in us_list}
    hk_codes = {x["code"] for x in hk_list}
    a_raw_to_code = {x["raw_code"]: x["code"] for x in a_list}

    def us_by_sub(subs, extra=None):
        s_set = set(subs)
        res = [x["code"] for x in us_list if x.get("sub_industry") in s_set]
        if extra:
            for c in extra:
                if c in us_codes and c not in res:
                    res.append(c)
        return res

    def hk_by_ind(inds, extra=None, cap=30):
        i_set = set(inds)
        res = [x["code"] for x in hk_list if x.get("industry") in i_set]
        if extra:
            for c in extra:
                if c in hk_codes and c not in res:
                    res.append(c)
        # sort by market cap desc if too many
        res.sort(key=lambda c: -(safe_float((rv_map.get(c) or {}).get("mc")) or 0.0))
        return res[:cap]

    def a_by_raw(raws):
        return [a_raw_to_code[r] for r in raws if r in a_raw_to_code]

    def top_by_metric(mkt_list, data_map, key, n=25):
        scored = []
        for x in mkt_list:
            c = x["code"]
            v = safe_float((data_map.get(c) or {}).get(key))
            if v is not None and v > 0:
                scored.append((v, c))
        scored.sort(reverse=True)
        return [c for _, c in scored[:n]]

    # --- US THEMES (20, mirroring Goldman Sachs GSX*) ---
    us_themes = [
        {
            "id": "US_AI_SEMI", "gsx": "GSXSEMI", "name": "AI算力与半导体", "en": "AI Semis & Equip",
            "cat": "AI与硬科技", "desc": "GPU/ASIC芯片设计、存储与半导体设备龙头",
            "codes": us_by_sub(["Semiconductors", "Semiconductor Materials & Equipment"]),
        },
        {
            "id": "US_OPT_NET", "gsx": "GSXOPTN", "name": "光通信与AI硬件网络", "en": "Optical & Networking",
            "cat": "AI与硬科技", "desc": "高速交换机、光模块、服务器与存储硬件",
            "codes": us_by_sub(["Communications Equipment", "Technology Hardware, Storage & Peripherals", "Electronic Components"]),
        },
        {
            "id": "US_CYBER", "gsx": "GSXCYBR", "name": "网络安全与系统软件", "en": "Cyber & Systems SW",
            "cat": "AI与硬科技", "desc": "零信任安全、云原生系统软件与基础架构",
            "codes": us_by_sub(["Systems Software"], ["CRWD", "PANW", "FTNT", "GEN", "ZS", "NET", "DDOG", "MSFT", "ORCL", "SNPS", "CDNS"]),
        },
        {
            "id": "US_CLOUD_AI", "gsx": "GSXSOFT", "name": "AI软件与云SaaS", "en": "AI Resilient Software",
            "cat": "AI与硬科技", "desc": "企业级应用软件、AI Agent与高粘性SaaS",
            "codes": us_by_sub(["Application Software", "Interactive Media & Services"]),
        },
        {
            "id": "US_MEGA_TECH", "gsx": "GSXMEGA", "name": "超大盘科技七巨头+", "en": "Mega Cap Tech",
            "cat": "AI与硬科技", "desc": "美股市值前12大科技与平台巨头",
            "codes": [c for c in ["NVDA", "AAPL", "MSFT", "AMZN", "GOOGL", "META", "AVGO", "TSLA", "ORCL", "NFLX", "AMD", "PLTR"] if c in us_codes],
        },
        {
            "id": "US_AI_PWR", "gsx": "GSXAIPW", "name": "AI电力与核能基建", "en": "AI Power & Nuclear",
            "cat": "电力与资源", "desc": "独立发电商、核电公用事业与数据中心电气设备",
            "codes": us_by_sub(["Electric Utilities", "Independent Power Producers & Energy Traders", "Electrical Components & Equipment"], ["VST", "CEG", "NRG", "GEV", "ETN", "PWR", "VRT"]),
        },
        {
            "id": "US_DEFENSE", "gsx": "GSXDEFN", "name": "国防军工与商业航天", "en": "Defense & Aerospace",
            "cat": "制造与出行", "desc": "国防主承包商、无人机、导弹防务与航空发动机",
            "codes": us_by_sub(["Aerospace & Defense"]),
        },
        {
            "id": "US_GLP1_BIO", "gsx": "GSXGLPW", "name": "GLP-1与生物制药", "en": "GLP-1 & Biotech",
            "cat": "医药与消费", "desc": "代谢/减肥药龙头、大型药企与前沿生物科技",
            "codes": us_by_sub(["Biotechnology", "Pharmaceuticals"]),
        },
        {
            "id": "US_MEDTECH", "gsx": "GSXLIFE", "name": "医疗器械与生命科学", "en": "MedTech & Life Sci",
            "cat": "医药与消费", "desc": "手术机器人、体外诊断与生命科学工具链",
            "codes": us_by_sub(["Health Care Equipment", "Life Sciences Tools & Services"]),
        },
        {
            "id": "US_GOLD_METL", "gsx": "GSXGLD", "name": "黄金铜矿与工业金属", "en": "Gold, Copper & Metals",
            "cat": "电力与资源", "desc": "黄金、铜矿、钢铁及特种工业材料",
            "codes": us_by_sub(["Gold", "Copper", "Steel", "Industrial Gases", "Specialty Chemicals"], ["NEM", "FCX", "NUE", "STLD", "LIN", "APD", "ECL"]),
        },
        {
            "id": "US_ENERGY", "gsx": "GSXENER", "name": "传统油气与能源开采", "en": "Oil, Gas & Energy",
            "cat": "电力与资源", "desc": "综合油气巨头、页岩油勘探开采与油服管道",
            "codes": us_by_sub(["Integrated Oil & Gas", "Oil & Gas Exploration & Production", "Oil & Gas Equipment & Services", "Oil & Gas Storage & Transportation", "Oil & Gas Refining & Marketing"]),
        },
        {
            "id": "US_AUTO_EV", "gsx": "GSXEVS", "name": "智能汽车与交通运输", "en": "Autos, EV & Freight",
            "cat": "制造与出行", "desc": "电动车、传统车企、铁路货运与物流运输",
            "codes": us_by_sub(["Automobile Manufacturers", "Automotive Parts & Equipment", "Rail Transportation", "Air Freight & Logistics", "Passenger Ground Transportation"]),
        },
        {
            "id": "US_RESHORING", "gsx": "GSXRESI", "name": "美国制造业回流", "en": "US Reshoring & Ind",
            "cat": "制造与出行", "desc": "工业机械、工程设备、建材与本土制造基建",
            "codes": us_by_sub(["Industrial Machinery & Supplies & Components", "Construction Machinery & Heavy Transportation Equipment", "Building Products", "Construction & Engineering"]),
        },
        {
            "id": "US_HOMEBLD", "gsx": "GSXBLDR", "name": "住宅建筑与REITs", "en": "Homebuilders & REITs",
            "cat": "金融与因子", "desc": "利率敏感型住宅建筑商、数据中心与商业REITs",
            "codes": us_by_sub(["Homebuilding", "Data Center REITs", "Industrial REITs", "Multi-Family Residential REITs", "Retail REITs", "Telecom Tower REITs"]),
        },
        {
            "id": "US_FINTECH", "gsx": "GSXPAYM", "name": "数字支付与金融数据", "en": "Payments & FinData",
            "cat": "金融与因子", "desc": "卡组织、支付清算、交易所与信用评级数据商",
            "codes": us_by_sub(["Transaction & Payment Processing Services", "Financial Exchanges & Data"]),
        },
        {
            "id": "US_BANKS", "gsx": "GSXBANK", "name": "大行投行与区域银行", "en": "Banks & Capital Mkts",
            "cat": "金融与因子", "desc": "华尔街投行、大型综合银行与区域银行",
            "codes": us_by_sub(["Diversified Banks", "Regional Banks", "Investment Banking & Brokerage"]),
        },
        {
            "id": "US_CONS_STAPLES", "gsx": "GSXSTAP", "name": "必需消费与防御龙头", "en": "Consumer Staples",
            "cat": "医药与消费", "desc": "食品饮料、日化必需品与仓储会员零售",
            "codes": us_by_sub(["Packaged Foods & Meats", "Household Products", "Soft Drinks & Non-alcoholic Beverages", "Consumer Staples Merchandise Retail"]),
        },
        {
            "id": "US_TRAVEL_LEIS", "gsx": "GSXLEIS", "name": "旅游酒店与连锁餐饮", "en": "Travel & Restaurants",
            "cat": "医药与消费", "desc": "邮轮酒店、OTA平台、航空与连锁餐饮",
            "codes": us_by_sub(["Hotels, Resorts & Cruise Lines", "Restaurants", "Passenger Airlines", "Casinos & Gaming"]),
        },
        {
            "id": "US_HIGH_SHORT", "gsx": "GSXSHRT", "name": "美股高空头逼空篮子", "en": "High Short Interest",
            "cat": "金融与因子", "desc": "FINRA卖空占流通股比例最高的前25只成分股",
            "codes": top_by_metric(us_list, si_map, "si", 25),
        },
        {
            "id": "US_CASH_COW", "gsx": "GSXBUYB", "name": "高股东回报/回购王", "en": "Shareholder Yield",
            "cat": "金融与因子", "desc": "股息率+净回购率总股东回报最高的前25只成分股",
            "codes": top_by_metric(us_list, dvd_map, "tsy", 25),
        },
    ]

    # --- HK THEMES (18, 港股原生主题) ---
    hk_themes = [
        {
            "id": "HK_AI_LLM", "gsx": "HKXAI", "name": "港股AI大模型与智驾", "en": "HK AI & Robotics",
            "cat": "AI与硬科技", "desc": "港股大模型、智驾芯片、AI软件与机器视觉核心标的",
            "codes": hk_by_ind(["Packaged Software"], ["02513", "00100", "09660", "00020", "09888", "03888", "00268", "06651", "00068", "02228", "03696", "02432"], cap=22),
        },
        {
            "id": "HK_INTERNET", "gsx": "HKXNET", "name": "恒生互联网平台巨头", "en": "HK Internet Giants",
            "cat": "AI与硬科技", "desc": "腾讯、阿里、美团、京东、网易、快手、携程等核心互联网平台",
            "codes": [c for c in ["00700", "09988", "03690", "09618", "09999", "01024", "09626", "09888", "09961", "01810", "06618", "00241", "00780", "02400", "00772"] if c in hk_codes],
        },
        {
            "id": "HK_SEMI", "gsx": "HKXSEMI", "name": "港股半导体与算力芯片", "en": "HK Semis & Compute",
            "cat": "AI与硬科技", "desc": "晶圆代工、国产GPU、光模块与芯片设计",
            "codes": hk_by_ind(["Semiconductors"], cap=24),
        },
        {
            "id": "HK_APPLE_HW", "gsx": "HKXHW", "name": "消费电子与果链小米链", "en": "HK Consumer Hardware",
            "cat": "AI与硬科技", "desc": "智能手机、光学模组、声学结构件与通信设备",
            "codes": hk_by_ind(["Electronic Components", "Telecommunications Equipment", "Electronics/Appliances"], ["01810", "02382", "02018", "00285", "00992"], cap=22),
        },
        {
            "id": "HK_EV_AUTO", "gsx": "HKXEV", "name": "港股新能源车与汽零", "en": "HK EV & Auto Parts",
            "cat": "制造与出行", "desc": "造车新势力、自主整车龙头与智能化零部件",
            "codes": hk_by_ind(["Motor Vehicles", "Auto Parts: OEM"], ["01211", "02015", "09868", "09866", "09863", "00175", "02333"], cap=20),
        },
        {
            "id": "HK_BIOTECH", "gsx": "HKXBIO", "name": "港股创新药与Biotech", "en": "HK Innovative Pharma",
            "cat": "医药与消费", "desc": "ADC/双抗创新药出海、CXO龙头与18A生物科技",
            "codes": hk_by_ind(["Biotechnology", "Pharmaceuticals: Major"], ["09926", "06160", "01801", "06990", "02359", "02269", "03692", "01177"], cap=28),
        },
        {
            "id": "HK_NEW_CONS", "gsx": "HKXCON", "name": "新消费潮玩茶饮与运动", "en": "HK New Consumption",
            "cat": "医药与消费", "desc": "国潮黄金、盲盒潮玩、运动服饰、饮料与连锁餐饮",
            "codes": hk_by_ind(["Apparel/Footwear", "Beverages: Non-Alcoholic", "Restaurants"], ["09992", "06181", "09633", "02020", "02331", "03998", "06862", "09987", "01929"], cap=24),
        },
        {
            "id": "HK_GOLD_METL", "gsx": "HKXGLD", "name": "港股黄金与铜铝资源", "en": "HK Gold & Metals",
            "cat": "电力与资源", "desc": "紫金系黄金、赤峰招金、铜铝有色周期龙头",
            "codes": hk_by_ind(["Precious Metals", "Other Metals/Minerals"], ["02899", "03993", "01378", "02600", "01208", "02259"], cap=18),
        },
        {
            "id": "HK_COAL_OIL", "gsx": "HKXENE", "name": "煤炭与三桶油高息能源", "en": "HK Coal & Oil SOEs",
            "cat": "电力与资源", "desc": "煤炭高股息现金牛与三大油气央企",
            "codes": hk_by_ind(["Coal"], ["00883", "00857", "00386", "02883"], cap=15),
        },
        {
            "id": "HK_POWER_UTIL", "gsx": "HKXPWR", "name": "核电绿电与公用事业", "en": "HK Power & Utilities",
            "cat": "电力与资源", "desc": "核电火电运营商、燃气分销与香港本地公用事业",
            "codes": hk_by_ind(["Electric Utilities", "Gas Distributors"], cap=20),
        },
        {
            "id": "HK_SHIPPING", "gsx": "HKXSHP", "name": "航运港口与跨境物流", "en": "HK Shipping & Logistics",
            "cat": "制造与出行", "desc": "集运、油运、干散货与快递物流",
            "codes": hk_by_ind(["Marine Shipping", "Air Freight/Couriers"], cap=16),
        },
        {
            "id": "HK_CN_BANKS", "gsx": "HKXBNK", "name": "中特估内银与香港银行", "en": "HK & China Banks",
            "cat": "金融与因子", "desc": "国有大行、招行及汇丰/中银香港等高股息银行",
            "codes": hk_by_ind(["Major Banks", "Regional Banks"], cap=22),
        },
        {
            "id": "HK_INSURANCE", "gsx": "HKXINS", "name": "中资寿险与跨国险企", "en": "HK Insurance & AM",
            "cat": "金融与因子", "desc": "友邦、平安、国寿、财险等险资与资管机构",
            "codes": hk_by_ind(["Multi-Line Insurance", "Investment Managers"], ["01299", "02318", "02628", "02328", "02601", "01336"], cap=18),
        },
        {
            "id": "HK_BROKERS", "gsx": "HKXBRK", "name": "港交所与中资券商", "en": "HKEX & Brokers",
            "cat": "金融与因子", "desc": "高弹性贝塔：港交所与头部H股券商",
            "codes": hk_by_ind(["Investment Banks/Brokers"], cap=15),
        },
        {
            "id": "HK_PROPERTY", "gsx": "HKXPRO", "name": "内房物管与香港本地地产", "en": "HK & CN Property",
            "cat": "金融与因子", "desc": "央国企内房、物业服务与香港本地收租股",
            "codes": hk_by_ind(["Real Estate Development"], cap=22),
        },
        {
            "id": "HK_IND_MACH", "gsx": "HKXIND", "name": "高端装备与工程基建", "en": "HK Industrial & Infra",
            "cat": "制造与出行", "desc": "工业机械、工程建筑、轨交与电气设备出海",
            "codes": hk_by_ind(["Industrial Machinery", "Engineering & Construction", "Trucks/Construction/Farm Machinery"], cap=24),
        },
        {
            "id": "HK_HIGH_DIV", "gsx": "HKXDIV", "name": "港股红利与股东回报", "en": "HK High Dividend",
            "cat": "金融与因子", "desc": "港股股息率+回购总股东回报排名前25",
            "codes": top_by_metric(hk_list, dvd_map, "tsy", 25),
        },
        {
            "id": "HK_HIGH_SHORT", "gsx": "HKXSHRT", "name": "港股SFC高空头逼空", "en": "HK High SFC Short",
            "cat": "金融与因子", "desc": "香港证监会SFC申报淡仓占比最高的前25只个股",
            "codes": top_by_metric(hk_list, si_map, "si", 25),
        },
    ]

    # --- A-SHARE THEMES (18, A股原生主题) ---
    a_pharma = [x["code"] for x in a_list if x.get("sector") == "医疗保健"]
    a_energy = [x["code"] for x in a_list if x.get("sector") == "能源"]
    a_util = [x["code"] for x in a_list if x.get("sector") == "公用事业"]
    a_banks_ins = [
        x["code"] for x in a_list
        if x.get("sector") == "金融" and any(k in x["name"] for k in ("银行", "保险", "平安", "太保", "人寿", "人保", "新华"))
    ]
    a_brokers = [
        x["code"] for x in a_list
        if x.get("sector") == "金融" and any(k in x["name"] for k in ("证券", "中金", "东方财富", "申万", "国泰", "中信建投", "银河", "光大"))
    ]

    a_themes = [
        {
            "id": "A_AI_OPTICAL", "gsx": "CNXOPT", "name": "AI算力光模块与PCB", "en": "A-Share AI Optical & PCB",
            "cat": "AI与硬科技", "desc": "CPO光模块、AI服务器、高速PCB与液冷数据中心",
            "codes": a_by_raw(["300308", "300502", "300394", "002463", "002916", "300476", "000977", "000938", "601138", "688041", "688256", "002281", "300548", "300570", "300620", "002837", "300442", "300383", "000063", "000988"]),
        },
        {
            "id": "A_SEMI_LOCAL", "gsx": "CNXSEMI", "name": "半导体设备与国产替代", "en": "A-Share Semis Local",
            "cat": "AI与硬科技", "desc": "晶圆制造、刻蚀薄膜设备、存储与模拟芯片自主可控",
            "codes": a_by_raw(["002371", "688981", "688012", "688008", "688072", "688082", "688120", "688396", "688521", "603501", "603986", "002049", "002156", "300661", "300604", "300223", "300458", "300474", "600584", "001309", "300054", "300346", "300373", "300475"]),
        },
        {
            "id": "A_AI_SOFT", "gsx": "CNXAI", "name": "AI应用与软件信创", "en": "A-Share AI Apps & SW",
            "cat": "AI与硬科技", "desc": "国产大模型、办公软件、金融IT、网安与传媒游戏",
            "codes": a_by_raw(["002230", "688111", "300033", "300454", "300339", "300496", "300418", "300058", "600588", "600570", "002415", "002236", "300017", "002558", "002602", "300251", "300413"]),
        },
        {
            "id": "A_CONS_ELEC", "gsx": "CNXHW", "name": "消费电子与果链面板", "en": "A-Share Consumer Elec",
            "cat": "AI与硬科技", "desc": "果链精密制造、AI端侧硬件、面板显示与被动元件",
            "codes": a_by_raw(["002475", "002241", "300433", "002938", "002384", "002600", "300115", "300136", "000725", "000100", "300408", "600745", "300285", "300567"]),
        },
        {
            "id": "A_BATTERY_ESS", "gsx": "CNXNEW", "name": "锂电储能与光伏新能源", "en": "A-Share Battery & Solar",
            "cat": "电力与资源", "desc": "动力电池、储能逆变器、锂电材料与光伏风电设备",
            "codes": a_by_raw(["300750", "300274", "300014", "002074", "300207", "300450", "002709", "300037", "300073", "300919", "301358", "601012", "688599", "688223", "300724", "300751", "300763", "300316", "002202", "002460", "300390"]),
        },
        {
            "id": "A_ROBOTICS", "gsx": "CNXROB", "name": "人形机器人与工控自动化", "en": "A-Share Robotics & Ind",
            "cat": "制造与出行", "desc": "执行器、伺服工控、激光自动化与工程机械出海",
            "codes": a_by_raw(["300124", "002050", "300024", "301550", "300953", "300757", "002008", "601689", "688017", "300432", "301696", "000338", "600031", "000425", "000157", "301200"]),
        },
        {
            "id": "A_DEFENSE", "gsx": "CNXDEF", "name": "国防军工与商业航天", "en": "A-Share Defense & Aero",
            "cat": "制造与出行", "desc": "主机厂、航发、军工电子、超材料与卫星导航",
            "codes": a_by_raw(["302132", "000768", "600760", "600893", "002179", "002625", "300699", "300395", "600150", "601989", "600118", "688122", "600372", "300627"]),
        },
        {
            "id": "A_AUTO_SMART", "gsx": "CNXEV", "name": "智能汽车与核心汽零", "en": "A-Share Smart Auto",
            "cat": "制造与出行", "desc": "新能源整车、智能座舱域控、热管理与汽车玻璃",
            "codes": a_by_raw(["002594", "002920", "000625", "600104", "601633", "601127", "600660", "601799", "601689", "002050", "301656", "600741"]),
        },
        {
            "id": "A_BAIJIU_CONS", "gsx": "CNXCON", "name": "白酒与必需消费白马", "en": "A-Share Baijiu & Staples",
            "cat": "医药与消费", "desc": "高端白酒、乳品调味品与农牧养殖核心白马",
            "codes": a_by_raw(["600519", "000858", "000568", "600809", "002304", "600887", "603288", "000895", "002311", "002714", "300498", "300999"]),
        },
        {
            "id": "A_APPLIANCE", "gsx": "CNXEXP", "name": "家电出海与交运消费", "en": "A-Share Appliances & Travel",
            "cat": "医药与消费", "desc": "白电出海龙头、跨境商贸、快递航空与免税消费",
            "codes": a_by_raw(["000333", "000651", "600690", "600415", "300979", "300972", "601888", "002352", "600009", "600029", "601111", "600018"]),
        },
        {
            "id": "A_PHARMA_MED", "gsx": "CNXMED", "name": "创新药CXO与医疗器械", "en": "A-Share Pharma & MedTech",
            "cat": "医药与消费", "desc": "A股核心创新药、CXO外包、医疗器械与眼科服务",
            "codes": a_pharma,
        },
        {
            "id": "A_GOLD_COPPER", "gsx": "CNXGLD", "name": "黄金铜铝与战略资源", "en": "A-Share Gold & Copper",
            "cat": "电力与资源", "desc": "黄金、铜矿、电解铝、铀矿稀土与钾盐锂矿",
            "codes": a_by_raw(["601899", "603993", "600547", "000975", "600489", "000630", "601600", "000807", "002379", "000657", "001280", "600111", "000408", "000792", "002460", "600988"]),
        },
        {
            "id": "A_COAL_OIL", "gsx": "CNXENE", "name": "煤炭石油与化工周期", "en": "A-Share Coal & Oil",
            "cat": "电力与资源", "desc": "煤炭高股息龙头、三桶油与大炼化周期核心",
            "codes": a_energy,
        },
        {
            "id": "A_POWER_GRID", "gsx": "CNXPWR", "name": "电力核电与特高压电网", "en": "A-Share Power & Grid",
            "cat": "电力与资源", "desc": "水电核电绿电运营商与特高压电网一次设备",
            "codes": list(dict.fromkeys(a_util + a_by_raw(["600406", "002028", "600089", "601179", "300001"]))),
        },
        {
            "id": "A_BANKS_INS", "gsx": "CNXBNK", "name": "大金融银行与保险", "en": "A-Share Banks & Ins",
            "cat": "金融与因子", "desc": "国有大行、优质股份城商行与头部保险集团",
            "codes": a_banks_ins,
        },
        {
            "id": "A_BROKERS", "gsx": "CNXBRK", "name": "券商与金融科技", "en": "A-Share Brokers & FinTech",
            "cat": "金融与因子", "desc": "牛市旗手：头部券商与互联网金融交易平台",
            "codes": list(dict.fromkeys(a_brokers + a_by_raw(["300033"]))),
        },
        {
            "id": "A_HIGH_DIV", "gsx": "CNXDIV", "name": "A股红利高息央国企", "en": "A-Share High Dividend",
            "cat": "金融与因子", "desc": "A股股息率+回购总股东回报排名前25",
            "codes": top_by_metric(a_list, dvd_map, "tsy", 25),
        },
        {
            "id": "A_MARGIN_HOT", "gsx": "CNXMRG", "name": "A股两融高杠杆活跃股", "en": "A-Share High Margin",
            "cat": "金融与因子", "desc": "融资余额占流通市值比例最高的前25只高弹性个股",
            "codes": top_by_metric(a_list, si_map, "si", 25),
        },
    ]

    return {"US": us_themes, "HK": hk_themes, "A": a_themes}


def compute_rrg(theme_nav: np.ndarray, bench_nav: np.ndarray):
    """Compute JdK-style RS-Ratio & RS-Momentum (centered at 100) + 8W trail."""
    with np.errstate(divide="ignore", invalid="ignore"):
        rs = np.where((bench_nav > 0) & (theme_nav > 0), theme_nav / bench_nav, np.nan)
    n = len(rs)
    if n < 30 or np.isnan(rs[-1]):
        return 100.0, 100.0, "Lagging", []

    # 10W / 26W smoothed relative strength ratio
    def sma(arr, win):
        out = np.full(len(arr), np.nan)
        for i in range(win - 1, len(arr)):
            w = arr[i - win + 1 : i + 1]
            if np.isfinite(w).sum() >= max(3, win // 2):
                out[i] = np.nanmean(w)
        return out

    rs10 = sma(rs, 10)
    rs26 = sma(rs, 26)
    raw_ratio = np.where((rs26 > 0) & np.isfinite(rs10), rs10 / rs26, np.nan)

    # Normalize rolling 52W z-score centered at 100 (scale=1.5)
    rs_ratio = np.full(n, np.nan)
    for i in range(26, n):
        w = raw_ratio[max(0, i - 51) : i + 1]
        v = w[np.isfinite(w)]
        if len(v) >= 10 and np.isfinite(raw_ratio[i]):
            sd = float(np.std(v))
            rs_ratio[i] = 100.0 + ((raw_ratio[i] - float(np.mean(v))) / sd * 1.8 if sd > 1e-9 else 0.0)

    # Momentum: 4W ROC of rs_ratio normalized
    roc = np.full(n, np.nan)
    for i in range(4, n):
        if np.isfinite(rs_ratio[i]) and np.isfinite(rs_ratio[i - 4]):
            roc[i] = rs_ratio[i] - rs_ratio[i - 4]
    rs_mom = np.full(n, np.nan)
    for i in range(30, n):
        w = roc[max(0, i - 51) : i + 1]
        v = w[np.isfinite(w)]
        if len(v) >= 10 and np.isfinite(roc[i]):
            sd = float(np.std(v))
            rs_mom[i] = 100.0 + ((roc[i] - float(np.mean(v))) / sd * 1.8 if sd > 1e-9 else 0.0)

    trail = []
    for i in range(max(0, n - 8), n):
        if np.isfinite(rs_ratio[i]) and np.isfinite(rs_mom[i]):
            trail.append([round(float(rs_ratio[i]), 2), round(float(rs_mom[i]), 2)])

    cur_r = trail[-1][0] if trail else 100.0
    cur_m = trail[-1][1] if trail else 100.0
    if cur_r >= 100 and cur_m >= 100:
        q = "Leading"
    elif cur_r >= 100 and cur_m < 100:
        q = "Weakening"
    elif cur_r < 100 and cur_m < 100:
        q = "Lagging"
    else:
        q = "Improving"
    return cur_r, cur_m, q, trail


def calc_period_ret(nav: np.ndarray, dates: list[str], weeks_back: int | None = None, ytd: bool = False):
    n = len(nav)
    if n < 2 or not np.isfinite(nav[-1]) or nav[-1] <= 0:
        return None
    if ytd:
        yr = dates[-1][:4]
        # last date of prior year
        idx = 0
        for i in range(n - 1, -1, -1):
            if dates[i][:4] < yr:
                idx = i
                break
        base = nav[idx]
    else:
        idx = max(0, n - 1 - (weeks_back or 1))
        base = nav[idx]
    if not np.isfinite(base) or base <= 0:
        return None
    return (float(nav[-1]) / float(base) - 1.0) * 100.0


def calc_monthly_returns(nav: np.ndarray, dates: list[str], last_n: int = 12):
    """Return (month_labels, monthly_returns_pct) for last N months."""
    by_ym = {}
    for i, d in enumerate(dates):
        if np.isfinite(nav[i]) and nav[i] > 0:
            by_ym[d[:7]] = float(nav[i])
    yms = sorted(by_ym.keys())
    if len(yms) < 2:
        return [], []
    tail = yms[-(last_n + 1) :]
    labels = []
    rets = []
    for k in range(1, len(tail)):
        p0, p1 = by_ym[tail[k - 1]], by_ym[tail[k]]
        labels.append(tail[k])
        rets.append(round((p1 / p0 - 1.0) * 100.0, 2) if p0 > 0 else None)
    return labels, rets




def clean_nav_list(arr):
    return [None if (x is None or not np.isfinite(x)) else round(float(x), 2) for x in arr]


def calc_mdd_1y(nav: np.ndarray):
    w = nav[-53:]
    v = w[np.isfinite(w) & (w > 0)]
    if len(v) < 5:
        return None
    peak = np.maximum.accumulate(v)
    dd = (v / peak - 1.0) * 100.0
    return float(np.min(dd))


def build_theme_series(codes, prices, code_to_row, rv_map):
    """Chain-linked weekly EW and capped-CW (max 15% per stock) NAV arrays."""
    n_dates = prices.shape[1]
    rows = []
    raw_mc = []
    valid_codes = []
    for c in codes:
        idx = code_to_row.get(c)
        if idx is None:
            continue
        arr = prices[idx]
        if np.isfinite(arr).sum() < 4:
            continue
        rows.append(arr)
        mc = safe_float((rv_map.get(c) or {}).get("mc")) or 1.0
        raw_mc.append(max(mc, 0.1))
        valid_codes.append(c)

    if not rows:
        return None, None, [], []

    mat = np.vstack(rows).astype(np.float64)  # (K, T)
    mat[mat <= 0] = np.nan

    # Capped market-cap weights (cap 15% iteratively)
    w = np.array(raw_mc, dtype=np.float64)
    w = w / w.sum()
    if len(w) >= 7:
        for _ in range(8):
            over = w > 0.15
            if not over.any():
                break
            excess = (w[over] - 0.15).sum()
            w[over] = 0.15
            under = ~over
            if under.any() and w[under].sum() > 0:
                w[under] += excess * (w[under] / w[under].sum())
        w = w / w.sum()

    # Weekly returns (K, T-1), clipped at [-50%, +80%] to prevent extreme single-week artifacts
    with np.errstate(divide="ignore", invalid="ignore"):
        rets = mat[:, 1:] / mat[:, :-1] - 1.0
    rets = np.where(np.isfinite(rets), np.clip(rets, -0.50, 0.80), np.nan)

    ew_nav = np.full(n_dates, 100.0, dtype=np.float64)
    cw_nav = np.full(n_dates, 100.0, dtype=np.float64)
    for t in range(1, n_dates):
        r_t = rets[:, t - 1]
        ok = np.isfinite(r_t)
        if ok.any():
            r_ew = float(np.mean(r_t[ok]))
            w_ok = w[ok]
            r_cw = float(np.sum(r_t[ok] * w_ok) / np.sum(w_ok))
        else:
            r_ew = 0.0
            r_cw = 0.0
        ew_nav[t] = ew_nav[t - 1] * (1.0 + r_ew)
        cw_nav[t] = cw_nav[t - 1] * (1.0 + r_cw)

    return ew_nav, cw_nav, valid_codes, [round(float(x) * 100.0, 2) for x in w]


def maybe_load_bbg_gsx():
    p = OUT_DIR / "gs_us_themes_bbg.json"
    if not p.exists():
        return None
    try:
        with open(p, "r", encoding="utf-8") as f:
            d = json.load(f)
        if d.get("themes") and d.get("dates"):
            return d
    except Exception:
        pass
    return None


def main():
    global WB_REF
    ap = argparse.ArgumentParser()
    ap.add_argument("--wb-dir", default=str(WB_REF))
    args = ap.parse_args()
    WB_REF = Path(args.wb_dir)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    univ, dates, prices, code_to_row, rv_map, si_map, most_map, dvd_map = load_inputs()

    name_map = {}
    for mk in ("us", "hk", "a"):
        for x in univ[mk]:
            name_map[x["code"]] = x.get("name", x["code"])

    # Market total daily turnover (for theme crowding share)
    mkt_to_sum = {"US": 0.0, "HK": 0.0, "A": 0.0}
    for mk_u, mk_l in [("US", "us"), ("HK", "hk"), ("A", "a")]:
        for x in univ[mk_l]:
            to = safe_float((most_map.get(x["code"]) or {}).get("to"))
            if to and to > 0:
                mkt_to_sum[mk_u] += to

    specs_by_mkt = define_themes(univ, rv_map, si_map, dvd_map)
    bbg_gsx = maybe_load_bbg_gsx()

    all_themes_out = []
    hist_by_mkt = {}
    month_labels_global = []

    for mkt in ("US", "HK", "A"):
        b_code = BENCH_MAP[mkt]
        b_row = code_to_row[b_code]
        b_px = prices[b_row].astype(np.float64)
        b_px[b_px <= 0] = np.nan
        # Backfill leading NaNs & forward-fill any interior missing benchmark point
        b_first = next((i for i, v in enumerate(b_px) if np.isfinite(v) and v > 0), None)
        if b_first is not None:
            if b_first > 0:
                b_px[:b_first] = b_px[b_first]
            for i in range(1, len(b_px)):
                if not np.isfinite(b_px[i]):
                    b_px[i] = b_px[i - 1]
            b_nav = b_px / b_px[0] * 100.0
        else:
            b_nav = np.full(len(b_px), 100.0, dtype=np.float64)

        b_r1w = calc_period_ret(b_nav, dates, 1)
        b_r1m = calc_period_ret(b_nav, dates, 4)
        b_r3m = calc_period_ret(b_nav, dates, 13)
        b_rytd = calc_period_ret(b_nav, dates, ytd=True)
        b_r1y = calc_period_ret(b_nav, dates, 52)
        b_r3y = calc_period_ret(b_nav, dates, 156)

        mkt_hist = {
            "market": mkt,
            "bench_code": b_code,
            "dates": dates,
            "bench_nav": clean_nav_list(b_nav),
            "series": {},
        }

        # Check if official Bloomberg UBS/GSX JSON is provided for US
        if mkt == "US" and bbg_gsx is not None:
            src_label = "BBG UBS官方"
            today_bjt = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).strftime("%Y-%m-%d")
            raw_dates = bbg_gsx["dates"]
            # Clamp any future W-MON label (e.g. 2027-01-04 for 2026-12-31 week) so YTD stays anchored in current year
            g_dates = [today_bjt if d > today_bjt else d for d in raw_dates]
            spx_arr = np.array([x if x is not None else np.nan for x in (bbg_gsx.get("spx_px") or [])], dtype=np.float64)
            if len(spx_arr) == len(g_dates) and np.isfinite(spx_arr[0]):
                b_nav_use = spx_arr / spx_arr[0] * 100.0
                dates_use = g_dates
            else:
                b_nav_use = b_nav
                dates_use = dates

            # Recompute SPX benchmark period returns on exact BBG dates for 100% aligned Alpha
            b_r1w = calc_period_ret(b_nav_use, dates_use, 1)
            b_r1m = calc_period_ret(b_nav_use, dates_use, 4)
            b_r3m = calc_period_ret(b_nav_use, dates_use, 13)
            b_rytd = calc_period_ret(b_nav_use, dates_use, ytd=True)
            b_r1y = calc_period_ret(b_nav_use, dates_use, 52)
            b_r3y = calc_period_ret(b_nav_use, dates_use, 156)

            mkt_hist["dates"] = dates_use
            mkt_hist["bench_nav"] = clean_nav_list(b_nav_use)
            # Extra reference benchmarks (NDX, SOX)
            extra_b = {}
            for b_lbl, b_key in [("NDX", "NDX Index"), ("SOX", "SOX Index")]:
                arr_b = (bbg_gsx.get("benchmarks") or {}).get(b_key)
                if arr_b and len(arr_b) == len(dates_use):
                    ba = np.array([x if x is not None else np.nan for x in arr_b], dtype=np.float64)
                    ok_b = next((i for i, v in enumerate(ba) if np.isfinite(v) and v > 0), None)
                    if ok_b is not None:
                        bn = ba / ba[ok_b] * 100.0
                        for i in range(1, len(bn)):
                            if not np.isfinite(bn[i]):
                                bn[i] = bn[i - 1]
                        extra_b[b_lbl] = clean_nav_list(bn)
            mkt_hist["benchmarks"] = extra_b

            cat_overrides = {
                "UBXXHCBC": "医药与消费", "UBXXHCBO": "医药与消费", "UBXXHCBS": "医药与消费",
                "UBXXBRCK": "医药与消费", "UBXXHDBD": "医药与消费",
                "UBXXAIRL": "制造与出行", "UBXXCPXA": "制造与出行",
                "UBXXRETL": "金融与因子",
            }

            for th in bbg_gsx["themes"]:
                px = np.array([x if x is not None else np.nan for x in th["px"]], dtype=np.float64)
                first_ok = next((i for i, v in enumerate(px) if np.isfinite(v) and v > 0), None)
                if first_ok is None:
                    continue
                nav = px / px[first_ok] * 100.0
                for i in range(1, len(nav)):
                    if not np.isfinite(nav[i]):
                        nav[i] = nav[i - 1]
                r1w = calc_period_ret(nav, dates_use, 1)
                r1m = calc_period_ret(nav, dates_use, 4)
                r3m = calc_period_ret(nav, dates_use, 13)
                rytd = calc_period_ret(nav, dates_use, ytd=True)
                r1y = calc_period_ret(nav, dates_use, 52)
                r3y = calc_period_ret(nav, dates_use, 156)

                w_rets = np.diff(nav[-53:]) / nav[-53:-1]
                w_rets = w_rets[np.isfinite(w_rets)]
                vol_1y = float(np.std(w_rets) * math.sqrt(52) * 100.0) if len(w_rets) >= 20 else None
                sharpe = ((r1y - 4.0) / vol_1y) if (r1y is not None and vol_1y and vol_1y > 1.0) else None
                mdd_1y = calc_mdd_1y(nav)

                rs_r, rs_m, quad, trail = compute_rrg(nav, b_nav_use)
                m_lbls, m_rets = calc_monthly_returns(nav, dates_use, 12)
                if not month_labels_global and m_lbls:
                    month_labels_global = m_lbls

                members_out = []
                pes, roes, revgs, dys = [], [], [], []
                mc_sum_us, to_sum_us, up_1m_us, cnt_1m_us = 0.0, 0.0, 0, 0
                for mem in th.get("members", []):
                    mc_c = str(mem.get("code") or "").strip()
                    if not mc_c or mc_c.upper().startswith("INDX_") or mc_c.upper() in ("FIELD", "NAME"):
                        continue
                    rv = rv_map.get(mc_c) or {}
                    pe = safe_float(rv.get("pe_ntm"))
                    roe = safe_float(rv.get("roe"))
                    rg = safe_float(rv.get("rev_g"))
                    dy = safe_float(rv.get("dy"))
                    mc = safe_float(rv.get("mc")) or 0.0
                    mc_sum_us += mc
                    to_v = safe_float((most_map.get(mc_c) or {}).get("to")) or 0.0
                    to_sum_us += to_v
                    if pe and 0 < pe < 150:
                        pes.append(pe)
                    if roe is not None and -100 < roe < 150:
                        roes.append(roe)
                    if rg is not None and -80 < rg < 200:
                        revgs.append(rg)
                    if dy is not None and 0 <= dy < 25:
                        dys.append(dy)
                    sr1w = sr1m = srytd = None
                    row_i = code_to_row.get(mc_c)
                    if row_i is not None:
                        s_px = prices[row_i].astype(np.float64)
                        s_px[s_px <= 0] = np.nan
                        sr1w = calc_period_ret(s_px, dates, 1)
                        sr1m = calc_period_ret(s_px, dates, 4)
                        srytd = calc_period_ret(s_px, dates, ytd=True)
                        if sr1m is not None:
                            cnt_1m_us += 1
                            if sr1m > 0:
                                up_1m_us += 1
                    if len(members_out) < 50:
                        members_out.append({
                            "c": mc_c, "n": name_map.get(mc_c, mc_c),
                            "w": r2(mem.get("weight")), "r1w": r2(sr1w), "r1m": r2(sr1m), "rytd": r2(srytd),
                            "pe": r1(pe), "roe": r1(roe), "mc": r1(mc) if mc > 0 else None,
                        })
                breadth_us = (up_1m_us / cnt_1m_us * 100.0) if cnt_1m_us >= 3 else None
                to_share_us = (to_sum_us / mkt_to_sum["US"] * 100.0) if (mkt_to_sum["US"] > 0 and to_sum_us > 0) else None

                sid = th["id"]
                en_name = th.get("en_name", sid)
                all_themes_out.append({
                    "id": sid, "mkt": "US", "gsx": sid, "src": src_label,
                    "name": th["name"], "en": en_name,
                    "cat": cat_overrides.get(sid, th.get("category", "AI与硬科技")),
                    "desc": f"Bloomberg UBS官方主题指数 {th['bbg_ticker']} · {en_name}",
                    "n": th.get("n_members") or len(members_out),
                    "r1w": r2(r1w), "r1m": r2(r1m), "r3m": r2(r3m), "rytd": r2(rytd), "r1y": r2(r1y), "r3y": r2(r3y),
                    "a1w": r2(r1w - b_r1w) if (r1w is not None and b_r1w is not None) else None,
                    "a1m": r2(r1m - b_r1m) if (r1m is not None and b_r1m is not None) else None,
                    "a3m": r2(r3m - b_r3m) if (r3m is not None and b_r3m is not None) else None,
                    "aytd": r2(rytd - b_rytd) if (rytd is not None and b_rytd is not None) else None,
                    "a1y": r2(r1y - b_r1y) if (r1y is not None and b_r1y is not None) else None,
                    "pe": r1(float(np.median(pes))) if pes else None,
                    "roe": r1(float(np.median(roes))) if roes else None,
                    "rev_g": r1(float(np.median(revgs))) if revgs else None,
                    "dy": r2(float(np.median(dys))) if dys else None,
                    "vol": r1(vol_1y), "sharpe": r2(sharpe),
                "mdd_1y": r1(mdd_1y), "mdd_1y": r1(mdd_1y),
                    "breadth": r1(breadth_us), "to_share": r2(to_share_us), "mc_b": r1(mc_sum_us) if mc_sum_us > 0 else None,
                    "rs_r": rs_r, "rs_m": rs_m, "quad": quad, "trail": trail,
                    "m12": m_rets, "members": members_out,
                })
                mkt_hist["series"][sid] = {"cw": clean_nav_list(nav), "ew": clean_nav_list(nav)}
            hist_by_mkt[mkt] = mkt_hist
            continue

        # Standard 5Y PIT compilation (US GSX-proxy, HK native, A-share native)
        src_label = "5Y PIT代理(GSX对标)" if mkt == "US" else ("港股5Y自编" if mkt == "HK" else "A股5Y自编")
        for spec in specs_by_mkt[mkt]:
            ew_nav, cw_nav, valid_codes, weights = build_theme_series(spec["codes"], prices, code_to_row, rv_map)
            if cw_nav is None or len(valid_codes) < 3:
                continue

            # Use capped cap-weight as primary index NAV (like institutional thematic indices)
            r1w = calc_period_ret(cw_nav, dates, 1)
            r1m = calc_period_ret(cw_nav, dates, 4)
            r3m = calc_period_ret(cw_nav, dates, 13)
            rytd = calc_period_ret(cw_nav, dates, ytd=True)
            r1y = calc_period_ret(cw_nav, dates, 52)
            r3y = calc_period_ret(cw_nav, dates, 156)

            # 1Y annualized volatility & Sharpe (Rf=4% US/HK, 2% A)
            w_rets = np.diff(cw_nav[-53:]) / cw_nav[-53:-1]
            vol_1y = float(np.std(w_rets) * math.sqrt(52) * 100.0) if len(w_rets) >= 20 else None
            rf = 2.0 if mkt == "A" else 4.0
            sharpe = ((r1y - rf) / vol_1y) if (r1y is not None and vol_1y and vol_1y > 1.0) else None
            mdd_1y = calc_mdd_1y(cw_nav)

            rs_r, rs_m, quad, trail = compute_rrg(cw_nav, b_nav)
            m_lbls, m_rets = calc_monthly_returns(cw_nav, dates, 12)
            if not month_labels_global and m_lbls:
                month_labels_global = m_lbls

            # Constituents & fundamental medians
            pes, roes, revgs, dys = [], [], [], []
            mc_sum = 0.0
            to_sum = 0.0
            up_1m = 0
            cnt_1m = 0
            members_out = []
            for c, w_pct in zip(valid_codes, weights):
                row_i = code_to_row[c]
                s_px = prices[row_i].astype(np.float64)
                s_px[s_px <= 0] = np.nan
                sr1w = calc_period_ret(s_px, dates, 1)
                sr1m = calc_period_ret(s_px, dates, 4)
                srytd = calc_period_ret(s_px, dates, ytd=True)
                if sr1m is not None:
                    cnt_1m += 1
                    if sr1m > 0:
                        up_1m += 1

                rv = rv_map.get(c) or {}
                pe = safe_float(rv.get("pe_ntm"))
                roe = safe_float(rv.get("roe"))
                rg = safe_float(rv.get("rev_g"))
                dy = safe_float(rv.get("dy"))
                mc = safe_float(rv.get("mc")) or 0.0
                mc_sum += mc
                to_v = safe_float((most_map.get(c) or {}).get("to")) or 0.0
                to_sum += to_v

                if pe and 0 < pe < 150:
                    pes.append(pe)
                if roe is not None and -100 < roe < 150:
                    roes.append(roe)
                if rg is not None and -80 < rg < 200:
                    revgs.append(rg)
                if dy is not None and 0 <= dy < 25:
                    dys.append(dy)

                members_out.append({
                    "c": c,
                    "n": name_map.get(c, c),
                    "w": w_pct,
                    "r1w": r2(sr1w),
                    "r1m": r2(sr1m),
                    "rytd": r2(srytd),
                    "pe": r1(pe),
                    "roe": r1(roe),
                    "mc": r1(mc),
                })
            members_out.sort(key=lambda x: -(x["w"] or 0))

            to_share = (to_sum / mkt_to_sum[mkt] * 100.0) if mkt_to_sum[mkt] > 0 else None
            breadth = (up_1m / cnt_1m * 100.0) if cnt_1m > 0 else None

            all_themes_out.append({
                "id": spec["id"],
                "mkt": mkt,
                "gsx": spec["gsx"],
                "src": src_label,
                "name": spec["name"],
                "en": spec["en"],
                "cat": spec["cat"],
                "desc": spec["desc"],
                "n": len(valid_codes),
                "r1w": r2(r1w),
                "r1m": r2(r1m),
                "r3m": r2(r3m),
                "rytd": r2(rytd),
                "r1y": r2(r1y),
                "r3y": r2(r3y),
                "a1w": r2(r1w - b_r1w) if (r1w is not None and b_r1w is not None) else None,
                "a1m": r2(r1m - b_r1m) if (r1m is not None and b_r1m is not None) else None,
                "a3m": r2(r3m - b_r3m) if (r3m is not None and b_r3m is not None) else None,
                "aytd": r2(rytd - b_rytd) if (rytd is not None and b_rytd is not None) else None,
                "a1y": r2(r1y - b_r1y) if (r1y is not None and b_r1y is not None) else None,
                "pe": r1(float(np.median(pes))) if pes else None,
                "roe": r1(float(np.median(roes))) if roes else None,
                "rev_g": r1(float(np.median(revgs))) if revgs else None,
                "dy": r2(float(np.median(dys))) if dys else None,
                "vol": r1(vol_1y),
                "sharpe": r2(sharpe),
                "breadth": r1(breadth),
                "to_share": r2(to_share),
                "mc_b": r1(mc_sum),
                "rs_r": rs_r,
                "rs_m": rs_m,
                "quad": quad,
                "trail": trail,
                "m12": m_rets,
                "members": members_out,
            })

            mkt_hist["series"][spec["id"]] = {
                "cw": clean_nav_list(cw_nav),
                "ew": clean_nav_list(ew_nav),
            }

        hist_by_mkt[mkt] = mkt_hist

    now_bjt = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).strftime("%Y-%m-%d %H:%M")
    by_mkt_cnt = {m: sum(1 for t in all_themes_out if t["mkt"] == m) for m in ("US", "HK", "A")}

    snapshot = {
        "updated_at": now_bjt,
        "asof_date": hist_by_mkt["US"]["dates"][-1] if bbg_gsx is not None else dates[-1],
        "us_source": f"BBG UBS官方 ({by_mkt_cnt['US']}条)" if bbg_gsx is not None else "5Y PIT代理(可一键接入BBG UBS)",
        "counts": {"total": len(all_themes_out), **by_mkt_cnt},
        "months_12": month_labels_global,
        "themes": all_themes_out,
    }

    (OUT_DIR / "themes_snapshot.json").write_text(json.dumps(snapshot, ensure_ascii=False, allow_nan=False), encoding="utf-8")
    for mkt, hd in hist_by_mkt.items():
        (OUT_DIR / f"themes_hist_{mkt}.json").write_text(json.dumps(hd, ensure_ascii=False, allow_nan=False), encoding="utf-8")

    print(f"Built {len(all_themes_out)} themes: US={by_mkt_cnt['US']}, HK={by_mkt_cnt['HK']}, A={by_mkt_cnt['A']} (asof {dates[-1]})")
    for mkt in ("US", "HK", "A"):
        sub = sorted([t for t in all_themes_out if t["mkt"] == mkt], key=lambda x: -(x["rytd"] or -999))
        print(f"  [{mkt}] Top 3 YTD: " + ", ".join(f"{t['name']}({t['n']}只) {t['rytd']:+.1f}%" for t in sub[:3]))
        print(f"  [{mkt}] Bot 2 YTD: " + ", ".join(f"{t['name']}({t['n']}只) {t['rytd']:+.1f}%" for t in sub[-2:]))


if __name__ == "__main__":
    main()
