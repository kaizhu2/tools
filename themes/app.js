/* Thematic Analysis Dashboard (Card #29 THEMES — 199 Official UBS US + 18 HK + 18 A-Share) */
(function () {
  "use strict";

  const DATA_VER = "v4";
  const PALETTE = ["#2563eb", "#0d9488", "#d97706", "#dc2626", "#7c3aed", "#0891b2", "#db2777"];
  const CAT_COLORS = {
    "AI与硬科技": "#2563eb",
    "电力与资源": "#d97706",
    "制造与出行": "#0891b2",
    "医药与消费": "#0d9488",
    "金融与因子": "#7c3aed"
  };

  let SNAP = null;
  const HIST_CACHE = {};
  const state = {
    mkt: "US",
    cat: "",
    period: "ytd",
    mode: "abs",      // abs | alpha
    search: "",
    navWeeks: 999,
    navType: "cw",    // cw | ew | alpha
    selectedId: null,
    overlayIds: [],
    sortKey: "rytd",
    sortDir: -1
  };

  function isDark() {
    return document.documentElement.getAttribute("data-theme") === "dark";
  }
  // Emit canonical CN red-up/green-down hexes; unified-echarts.js automatically swaps them when desk_updown === 'hk'
  function upDownColors() {
    return { up: "#dc2626", dn: "#0d9488" };
  }
  function fmtPct(v, showSign = true) {
    if (v === null || v === undefined || Number.isNaN(Number(v))) return "—";
    const num = Number(v);
    const s = showSign && num > 0 ? "+" : "";
    return s + num.toFixed(1) + "%";
  }
  function fmtNum(v, dec = 1) {
    if (v === null || v === undefined || Number.isNaN(Number(v))) return "—";
    return Number(v).toFixed(dec);
  }
  function clsPct(v) {
    if (v === null || v === undefined || Number.isNaN(Number(v))) return "";
    return Number(v) >= 0 ? "pos" : "neg";
  }
  function getVal(t, period, mode) {
    if (mode === "alpha" && period !== "3y") {
      return t["a" + period];
    }
    return t["r" + period];
  }
  function getChart(id) {
    const el = document.getElementById(id);
    if (!el || typeof window.echarts === "undefined") return null;
    return echarts.getInstanceByDom(el) || echarts.init(el);
  }

  function filteredThemes() {
    if (!SNAP || !Array.isArray(SNAP.themes)) return [];
    const q = state.search.trim().toLowerCase();
    return SNAP.themes.filter((t) => {
      if (state.mkt !== "ALL" && t.mkt !== state.mkt) return false;
      if (state.cat && t.cat !== state.cat) return false;
      if (q) {
        const hitTheme =
          (t.name || "").toLowerCase().includes(q) ||
          (t.en || "").toLowerCase().includes(q) ||
          (t.gsx || "").toLowerCase().includes(q) ||
          (t.id || "").toLowerCase().includes(q);
        const hitMem = (t.members || []).some(
          (m) => (m.c || "").toLowerCase().includes(q) || (m.n || "").toLowerCase().includes(q)
        );
        if (!hitTheme && !hitMem) return false;
      }
      return true;
    });
  }

  function ensureSelection(list) {
    if (!list.length) {
      state.selectedId = null;
      state.overlayIds = [];
      return;
    }
    const ids = new Set(list.map((t) => t.id));
    if (!state.selectedId || !ids.has(state.selectedId)) {
      const sorted = [...list].sort((a, b) => (b.rytd ?? -999) - (a.rytd ?? -999));
      const withMem = sorted.find((t) => Array.isArray(t.members) && t.members.length > 0);
      state.selectedId = (withMem || sorted[0]).id;
    }
    state.overlayIds = state.overlayIds.filter((id) => ids.has(id));
    if (!state.overlayIds.length) {
      const sorted = [...list].sort((a, b) => (b.rytd ?? -999) - (a.rytd ?? -999));
      state.overlayIds = sorted.slice(0, Math.min(3, sorted.length)).map((t) => t.id);
    }
  }

  async function ensureHist(mkt) {
    const key = mkt === "ALL" ? "US" : mkt;
    if (HIST_CACHE[key]) return HIST_CACHE[key];
    const d = await WBFetch.fetchJSON([
      `./data/themes_hist_${key}.json?${DATA_VER}`,
      `data/themes_hist_${key}.json?${DATA_VER}`
    ]);
    HIST_CACHE[key] = d;
    return d;
  }

  function renderKPIs(list) {
    const el = document.getElementById("kpiGrid");
    if (!el) return;
    if (!list.length) {
      el.innerHTML = `<div class="kpi-card"><div class="kpi-lbl">无匹配主题</div><div class="kpi-val">0</div></div>`;
      return;
    }
    const p = state.period;
    const m = state.mode;
    const withV = list.filter((t) => getVal(t, p, m) !== null && getVal(t, p, m) !== undefined);
    const sorted = [...withV].sort((a, b) => getVal(b, p, m) - getVal(a, p, m));
    const best = sorted[0];
    const worst = sorted[sorted.length - 1];
    const leading = list.filter((t) => t.quad === "Leading").length;
    const pLabel = p.toUpperCase() + (m === "alpha" && p !== "3y" ? " Alpha" : "");

    const withBreadth = list.filter((t) => t.breadth !== null && t.breadth !== undefined);
    const withShare = list.filter((t) => t.to_share !== null && t.to_share !== undefined);

    let card5 = "";
    if (withBreadth.length >= 3) {
      const avgBreadth = withBreadth.reduce((s, t) => s + t.breadth, 0) / withBreadth.length;
      card5 = `
        <div class="kpi-card">
          <div class="kpi-lbl">平均成分股 1M 上涨宽度</div>
          <div class="kpi-val">${avgBreadth.toFixed(1)}%</div>
          <div class="kpi-sub">&gt;60% 偏强势扩散 · &lt;35% 偏缩量承压</div>
        </div>`;
    } else {
      const bestSharpe = [...list].filter((t) => t.sharpe !== null && t.sharpe !== undefined).sort((a, b) => b.sharpe - a.sharpe)[0];
      card5 = `
        <div class="kpi-card">
          <div class="kpi-lbl">最高风险调整收益 (1Y Sharpe)</div>
          <div class="kpi-val pos">${bestSharpe ? bestSharpe.sharpe.toFixed(2) : "—"}</div>
          <div class="kpi-sub">${bestSharpe ? `${bestSharpe.name} (${bestSharpe.gsx})` : "—"}</div>
        </div>`;
    }

    let card6 = "";
    if (withShare.length >= 3) {
      const crowded = [...withShare].sort((a, b) => b.to_share - a.to_share)[0];
      card6 = `
        <div class="kpi-card">
          <div class="kpi-lbl">成交最拥挤主线</div>
          <div class="kpi-val">${crowded ? crowded.to_share.toFixed(1) + "%" : "—"}</div>
          <div class="kpi-sub">${crowded ? crowded.name : "—"}</div>
        </div>`;
    } else {
      const vols = list.map((t) => t.vol).filter((v) => v !== null && v !== undefined).sort((a, b) => a - b);
      const mdds = list.map((t) => t.mdd_1y).filter((v) => v !== null && v !== undefined).sort((a, b) => a - b);
      const medVol = vols.length ? vols[Math.floor(vols.length / 2)] : null;
      const medMdd = mdds.length ? mdds[Math.floor(mdds.length / 2)] : null;
      card6 = `
        <div class="kpi-card">
          <div class="kpi-lbl">中位 1Y 年化波动 / 最大回撤</div>
          <div class="kpi-val">${medVol !== null ? medVol.toFixed(1) + "%" : "—"} <span style="font-size:13px;color:var(--th-muted)">/ ${medMdd !== null ? medMdd.toFixed(1) + "%" : "—"}</span></div>
          <div class="kpi-sub">Rf=4% · 近52周周度收益测算</div>
        </div>`;
    }

    el.innerHTML = `
      <div class="kpi-card">
        <div class="kpi-lbl">当前主题数量</div>
        <div class="kpi-val">${list.length} <span style="font-size:12px;font-weight:500;color:var(--th-muted)">个指数</span></div>
        <div class="kpi-sub">${state.mkt === "ALL" ? "美/港/A 三地合集" : (list[0].src || "")}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-lbl">最强主题 (${pLabel})</div>
        <div class="kpi-val ${clsPct(best ? getVal(best, p, m) : 0)}">${best ? fmtPct(getVal(best, p, m)) : "—"}</div>
        <div class="kpi-sub">${best ? `${best.name} (${best.gsx})` : "—"}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-lbl">最弱主题 (${pLabel})</div>
        <div class="kpi-val ${clsPct(worst ? getVal(worst, p, m) : 0)}">${worst ? fmtPct(getVal(worst, p, m)) : "—"}</div>
        <div class="kpi-sub">${worst ? `${worst.name} (${worst.gsx})` : "—"}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-lbl">RRG 领涨象限 (Leading)</div>
        <div class="kpi-val">${leading} / ${list.length}</div>
        <div class="kpi-sub">占比 ${(leading / list.length * 100).toFixed(0)}% · 趋势+动能双强</div>
      </div>
      ${card5}
      ${card6}
    `;
  }

  function renderRankChart(list) {
    const ch = getChart("chartRank");
    if (!ch) return;
    const p = state.period;
    const m = state.mode;
    const lbl = p.toUpperCase() + (m === "alpha" && p !== "3y" ? " 相对大盘 Alpha" : " 绝对收益");
    const sorted = [...list]
      .filter((t) => getVal(t, p, m) !== null && getVal(t, p, m) !== undefined)
      .sort((a, b) => getVal(a, p, m) - getVal(b, p, m));
    const truncated = sorted.length > 30;
    const display = truncated ? [...sorted.slice(0, 15), ...sorted.slice(-15)] : sorted;
    document.getElementById("rankTitle").textContent = `主题涨跌幅排行 (${lbl})`;
    document.getElementById("rankSub").textContent = truncated
      ? `展示 Top 15 + Bottom 15（共 ${sorted.length} 条）· 点击柱条下钻`
      : `共 ${sorted.length} 条 · 点击任意柱条下钻净值与明细`;

    const ud = upDownColors();
    const dark = isDark();

    ch.setOption({
      backgroundColor: "transparent",
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        formatter: (params) => {
          const idx = params[0].dataIndex;
          const t = display[idx];
          if (!t) return "";
          const v = getVal(t, p, m);
          const extra = t.pe ? `中位PE: ${fmtNum(t.pe)}x · 成分: ${t.n}只` : `1Y波动: ${fmtNum(t.vol)}% · 1Y夏普: ${fmtNum(t.sharpe, 2)} · 成分: ${t.n || "—"}只`;
          return `<b>${t.name}</b> (${t.mkt} · ${t.gsx})<br/>
            ${lbl}: <b>${fmtPct(v)}</b><br/>
            1W: ${fmtPct(t.r1w)} · 1M: ${fmtPct(t.r1m)} · YTD: ${fmtPct(t.rytd)}<br/>
            ${extra}`;
        }
      },
      grid: { left: 10, right: 54, top: 8, bottom: 24, containLabel: true },
      xAxis: {
        type: "value",
        axisLabel: { color: dark ? "#94a3b8" : "#64748b", fontSize: 11, formatter: "{value}%" },
        splitLine: { lineStyle: { color: dark ? "rgba(139,152,166,0.16)" : "#eef2f7" } }
      },
      yAxis: {
        type: "category",
        data: display.map((t) => (state.mkt === "ALL" ? `[${t.mkt}] ` : "") + t.name),
        axisLabel: { color: dark ? "#cbd5e1" : "#334155", fontSize: 10.5 }
      },
      series: [{
        type: "bar",
        barMaxWidth: 14,
        data: display.map((t) => {
          const v = getVal(t, p, m);
          return {
            value: v,
            itemStyle: {
              color: v >= 0 ? ud.up : ud.dn,
              borderRadius: v >= 0 ? [0, 4, 4, 0] : [4, 0, 0, 4],
              opacity: t.id === state.selectedId ? 1 : 0.86
            }
          };
        }),
        label: {
          show: true,
          position: "right",
          fontSize: 9.5,
          color: dark ? "#cbd5e1" : "#334155",
          formatter: (x) => fmtPct(x.value)
        }
      }]
    }, true);

    ch.off("click");
    ch.on("click", (params) => {
      const t = display[params.dataIndex];
      if (t) selectTheme(t.id);
    });
  }

  function renderRRGChart(list) {
    const ch = getChart("chartRRG");
    if (!ch) return;
    const dark = isDark();

    let showList = list.filter((t) => t.rs_r !== null && t.rs_m !== null);
    if (showList.length > 24) {
      const byYtd = [...showList].sort((a, b) => (b.rytd ?? -999) - (a.rytd ?? -999));
      const picked = new Map();
      const sel = showList.find((t) => t.id === state.selectedId);
      if (sel) picked.set(sel.id, sel);
      byYtd.slice(0, 12).forEach((t) => picked.set(t.id, t));
      byYtd.slice(-10).forEach((t) => picked.set(t.id, t));
      showList = Array.from(picked.values());
      document.getElementById("rrgSub").textContent = `展示 Top 12 领涨 + Bottom 10 领跌（可按分类/搜索精筛）`;
    } else {
      document.getElementById("rrgSub").textContent = `RS-Ratio (趋势) vs RS-Momentum (动能) · 共 ${showList.length} 条`;
    }

    if (!showList.length) {
      ch.clear();
      return;
    }

    // Dynamic symmetric bounds around 100 so quadrants fit data tightly without squashing
    let maxDevX = 3;
    let maxDevY = 3;
    showList.forEach((t) => {
      maxDevX = Math.max(maxDevX, Math.abs(t.rs_r - 100));
      maxDevY = Math.max(maxDevY, Math.abs(t.rs_m - 100));
      (t.trail || []).forEach((pt) => {
        if (Array.isArray(pt) && pt.length >= 2) {
          maxDevX = Math.max(maxDevX, Math.abs(pt[0] - 100));
          maxDevY = Math.max(maxDevY, Math.abs(pt[1] - 100));
        }
      });
    });
    const spanX = Math.ceil(maxDevX + 1.5);
    const spanY = Math.ceil(maxDevY + 1.5);
    const xMin = 100 - spanX, xMax = 100 + spanX;
    const yMin = 100 - spanY, yMax = 100 + spanY;

    const series = [
      {
        type: "scatter",
        silent: true,
        data: [],
        markLine: {
          silent: true,
          symbol: "none",
          lineStyle: { color: dark ? "#475569" : "#94a3b8", type: "dashed", width: 1.2 },
          data: [{ xAxis: 100 }, { yAxis: 100 }]
        },
        markArea: {
          silent: true,
          itemStyle: { opacity: 0.06 },
          label: { show: true, position: "inside", fontSize: 11, fontWeight: 700, color: dark ? "#94a3b8" : "#64748b" },
          data: [
            [{ xAxis: 100, yAxis: 100, itemStyle: { color: "#10b981" }, name: "领涨 Leading" }, { xAxis: xMax, yAxis: yMax }],
            [{ xAxis: 100, yAxis: yMin, itemStyle: { color: "#f59e0b" }, name: "转弱 Weakening" }, { xAxis: xMax, yAxis: 100 }],
            [{ xAxis: xMin, yAxis: yMin, itemStyle: { color: "#ef4444" }, name: "落后 Lagging" }, { xAxis: 100, yAxis: 100 }],
            [{ xAxis: xMin, yAxis: 100, itemStyle: { color: "#3b82f6" }, name: "改善 Improving" }, { xAxis: 100, yAxis: yMax }]
          ]
        }
      }
    ];

    showList.forEach((t, idx) => {
      const col = CAT_COLORS[t.cat] || PALETTE[idx % PALETTE.length];
      if (t.trail && t.trail.length > 1) {
        series.push({
          type: "line",
          data: t.trail,
          showSymbol: false,
          silent: true,
          lineStyle: { color: col, width: t.id === state.selectedId ? 2.6 : 1.2, opacity: t.id === state.selectedId ? 0.95 : 0.42 }
        });
      }
      series.push({
        type: "scatter",
        symbolSize: t.id === state.selectedId ? 14 : 9,
        data: [{ value: [t.rs_r, t.rs_m], theme: t }],
        itemStyle: {
          color: col,
          borderColor: t.id === state.selectedId ? "#fff" : "transparent",
          borderWidth: 2
        },
        label: {
          show: true,
          position: "top",
          fontSize: 9.5,
          color: dark ? "#e2e8f0" : "#1e293b",
          formatter: () => t.name
        }
      });
    });

    ch.setOption({
      backgroundColor: "transparent",
      tooltip: {
        trigger: "item",
        formatter: (p) => {
          const t = p.data && p.data.theme;
          if (!t) return "";
          return `<b>${t.name}</b> (${t.mkt} · ${t.quad})<br/>
            RS-Ratio: <b>${t.rs_r}</b> · RS-Mom: <b>${t.rs_m}</b><br/>
            1M Alpha: ${fmtPct(t.a1m)} · YTD Alpha: ${fmtPct(t.aytd)}`;
        }
      },
      grid: { left: 48, right: 20, top: 24, bottom: 38 },
      xAxis: {
        type: "value",
        name: "RS-Ratio (相对趋势)",
        nameLocation: "middle",
        nameGap: 22,
        min: xMin,
        max: xMax,
        axisLabel: { color: dark ? "#94a3b8" : "#64748b", fontSize: 11 },
        splitLine: { lineStyle: { color: dark ? "rgba(139,152,166,0.16)" : "#eef2f7" } }
      },
      yAxis: {
        type: "value",
        name: "RS-Momentum (相对动能)",
        min: yMin,
        max: yMax,
        axisLabel: { color: dark ? "#94a3b8" : "#64748b", fontSize: 11 },
        splitLine: { lineStyle: { color: dark ? "rgba(139,152,166,0.16)" : "#eef2f7" } }
      },
      series: series
    }, true);

    ch.off("click");
    ch.on("click", (params) => {
      const t = params.data && params.data.theme;
      if (t) selectTheme(t.id);
    });
  }

  function renderHeatmap(list) {
    const ch = getChart("chartHeat");
    if (!ch || !SNAP) return;
    const months = SNAP.months_12 || [];
    const dark = isDark();
    const ud = upDownColors();
    const showList = [...list].sort((a, b) => (b.rytd ?? -999) - (a.rytd ?? -999)).slice(0, 20);
    if (!showList.length || !months.length) {
      ch.clear();
      return;
    }
    const yLabels = showList.map((t) => (state.mkt === "ALL" ? `[${t.mkt}] ` : "") + t.name);
    const data = [];
    showList.forEach((t, yi) => {
      const arr = t.m12 || [];
      for (let xi = 0; xi < months.length; xi++) {
        const v = arr[xi];
        data.push([xi, yi, v === null || v === undefined ? "-" : v]);
      }
    });

    ch.setOption({
      backgroundColor: "transparent",
      tooltip: {
        position: "top",
        formatter: (p) => {
          const [xi, yi, v] = p.value;
          const t = showList[yi];
          return `<b>${t.name}</b> · ${months[xi]}<br/>月度收益: <b>${v === "-" ? "—" : fmtPct(v)}</b>`;
        }
      },
      grid: { left: 10, right: 16, top: 10, bottom: 48, containLabel: true },
      xAxis: {
        type: "category",
        data: months.map((m) => m.slice(2)),
        axisLabel: { color: dark ? "#94a3b8" : "#64748b", fontSize: 10 }
      },
      yAxis: {
        type: "category",
        data: yLabels,
        inverse: true,
        axisLabel: { color: dark ? "#cbd5e1" : "#334155", fontSize: 10.5 }
      },
      visualMap: {
        min: -12,
        max: 12,
        calculable: false,
        orient: "horizontal",
        left: "center",
        bottom: 4,
        itemWidth: 12,
        itemHeight: 110,
        textStyle: { color: dark ? "#94a3b8" : "#64748b", fontSize: 10 },
        inRange: { color: [ud.dn, dark ? "#1e293b" : "#f8fafc", ud.up] }
      },
      series: [{
        type: "heatmap",
        data: data,
        label: {
          show: true,
          fontSize: 9,
          color: dark ? "#f8fafc" : "#0f172a",
          formatter: (p) => (p.value[2] === "-" ? "" : Number(p.value[2]).toFixed(0))
        },
        itemStyle: { borderColor: dark ? "#0f1419" : "#ffffff", borderWidth: 1 }
      }]
    }, true);

    ch.off("click");
    ch.on("click", (params) => {
      const t = showList[params.value[1]];
      if (t) selectTheme(t.id);
    });
  }

  function renderValMomChart(list) {
    const ch = getChart("chartValMom");
    if (!ch) return;
    const dark = isDark();
    const validPE = list.filter((t) => t.pe !== null && t.pe > 0 && t.pe < 90 && t.r3m !== null);

    // Mode A: Valuation vs Momentum (US / HK / A-Share with NTM PE)
    if (validPE.length >= 5) {
      const dense = validPE.length > 24;
      document.getElementById("valMomTitle").textContent = "估值性价比 vs 动量象限（中位 NTM PE vs 3M 收益）";
      document.getElementById("valMomSub").textContent = dense
        ? `共 ${validPE.length} 条主题（展示极值与选中标签，悬停看全部）· 虚线为中位数`
        : "气泡大小 = 成交额占比拥挤度 · 虚线为中位数";
      const pes = validPE.map((t) => t.pe).sort((a, b) => a - b);
      const ms = validPE.map((t) => t.r3m).sort((a, b) => a - b);
      const medPE = pes[Math.floor(pes.length / 2)];
      const medM = ms[Math.floor(ms.length / 2)];

      const byR3m = [...validPE].sort((a, b) => b.r3m - a.r3m);
      const labelIds = new Set([
        state.selectedId,
        ...byR3m.slice(0, 10).map((t) => t.id),
        ...byR3m.slice(-6).map((t) => t.id)
      ]);

      const byCat = {};
      validPE.forEach((t) => {
        const sz = dense
          ? (t.id === state.selectedId ? 18 : Math.max(8, Math.min(20, 8 + (t.to_share || 0.6) * 1.4)))
          : Math.max(12, Math.min(34, 12 + (t.to_share || 2) * 1.4));
        (byCat[t.cat] = byCat[t.cat] || []).push({
          value: [t.pe, t.r3m, sz],
          theme: t,
          label: { show: !dense || labelIds.has(t.id) }
        });
      });

      const series = Object.keys(byCat).map((cat) => ({
        name: cat,
        type: "scatter",
        data: byCat[cat],
        symbolSize: (v) => v[2],
        itemStyle: { color: CAT_COLORS[cat] || "#2563eb", opacity: 0.82 },
        labelLayout: { hideOverlap: true },
        label: {
          position: "top",
          fontSize: dense ? 9.5 : 10,
          color: dark ? "#cbd5e1" : "#334155",
          formatter: (p) => (p.data && p.data.theme ? p.data.theme.name : "")
        }
      }));
      if (series.length) {
        series[0].markLine = {
          silent: true,
          symbol: "none",
          lineStyle: { color: dark ? "#475569" : "#94a3b8", type: "dashed" },
          data: [
            { xAxis: medPE, label: { formatter: `中位PE ${medPE.toFixed(1)}x`, fontSize: 10 } },
            { yAxis: medM, label: { formatter: `中位3M ${fmtPct(medM)}`, fontSize: 10 } }
          ]
        };
      }

      ch.setOption({
        backgroundColor: "transparent",
        legend: { top: 0, textStyle: { color: dark ? "#94a3b8" : "#64748b", fontSize: 11 } },
        tooltip: {
          trigger: "item",
          formatter: (p) => {
            const t = p.data && p.data.theme;
            if (!t) return "";
            return `<b>${t.name}</b> (${t.mkt} · ${t.cat})<br/>
              中位 NTM PE: <b>${fmtNum(t.pe)}x</b> · 中位 ROE: ${fmtNum(t.roe)}%<br/>
              3M 收益: <b>${fmtPct(t.r3m)}</b> · YTD: ${fmtPct(t.rytd)}<br/>
              1Y 夏普: ${fmtNum(t.sharpe, 2)} · 1Y 回撤: ${fmtPct(t.mdd_1y)}`;
          }
        },
        grid: { left: 52, right: 24, top: 44, bottom: 38 },
        xAxis: {
          type: "value",
          name: "中位 NTM PE (倍)",
          nameLocation: "middle",
          nameGap: 22,
          scale: true,
          axisLabel: { color: dark ? "#94a3b8" : "#64748b", fontSize: 11 },
          splitLine: { lineStyle: { color: dark ? "rgba(139,152,166,0.16)" : "#eef2f7" } }
        },
        yAxis: {
          type: "value",
          name: "3M 动量 (%)",
          scale: true,
          axisLabel: { color: dark ? "#94a3b8" : "#64748b", fontSize: 11, formatter: "{value}%" },
          splitLine: { lineStyle: { color: dark ? "rgba(139,152,166,0.16)" : "#eef2f7" } }
        },
        series
      }, true);
    } else {
      // Mode B: Risk-Return & Sharpe Quadrant (199 Official UBS US Themes)
      document.getElementById("valMomTitle").textContent = "风险收益与夏普象限（1Y 年化波动率 vs 1Y 收益）";
      document.getElementById("valMomSub").textContent = `全部 ${list.length} 条主题全览 · 左上高夏普 · 虚线为中位数`;

      const validRisk = list.filter((t) => t.vol !== null && t.vol > 0 && t.r1y !== null);
      if (!validRisk.length) {
        ch.clear();
        return;
      }
      const vols = validRisk.map((t) => t.vol).sort((a, b) => a - b);
      const r1ys = validRisk.map((t) => t.r1y).sort((a, b) => a - b);
      const medVol = vols[Math.floor(vols.length / 2)];
      const medR1y = r1ys[Math.floor(r1ys.length / 2)];

      const byR1y = [...validRisk].sort((a, b) => b.r1y - a.r1y);
      const labelIds = new Set([
        state.selectedId,
        ...byR1y.slice(0, 10).map((t) => t.id),
        ...byR1y.slice(-6).map((t) => t.id)
      ]);

      const byCat = {};
      validRisk.forEach((t) => {
        (byCat[t.cat] = byCat[t.cat] || []).push({
          value: [t.vol, t.r1y, t.id === state.selectedId ? 18 : Math.max(8, Math.min(20, 9 + Math.abs(t.sharpe || 0) * 4))],
          theme: t,
          label: { show: labelIds.has(t.id) }
        });
      });

      const series = Object.keys(byCat).map((cat) => ({
        name: cat,
        type: "scatter",
        data: byCat[cat],
        symbolSize: (v) => v[2],
        itemStyle: { color: CAT_COLORS[cat] || "#2563eb", opacity: 0.8 },
        label: {
          position: "top",
          fontSize: 9.5,
          color: dark ? "#e2e8f0" : "#1e293b",
          formatter: (p) => (p.data && p.data.theme ? p.data.theme.name : "")
        }
      }));
      if (series.length) {
        series[0].markLine = {
          silent: true,
          symbol: "none",
          lineStyle: { color: dark ? "#475569" : "#94a3b8", type: "dashed" },
          data: [
            { xAxis: medVol, label: { formatter: `中位波动 ${medVol.toFixed(1)}%`, fontSize: 10 } },
            { yAxis: medR1y, label: { formatter: `中位1Y ${fmtPct(medR1y)}`, fontSize: 10 } }
          ]
        };
      }

      ch.setOption({
        backgroundColor: "transparent",
        legend: { top: 0, textStyle: { color: dark ? "#94a3b8" : "#64748b", fontSize: 11 } },
        tooltip: {
          trigger: "item",
          formatter: (p) => {
            const t = p.data && p.data.theme;
            if (!t) return "";
            return `<b>${t.name}</b> (${t.gsx} · ${t.cat})<br/>
              1Y 收益: <b>${fmtPct(t.r1y)}</b> · YTD: ${fmtPct(t.rytd)}<br/>
              1Y 波动率: <b>${fmtNum(t.vol)}%</b> · 1Y 夏普: <b>${fmtNum(t.sharpe, 2)}</b><br/>
              1Y 最大回撤: ${fmtPct(t.mdd_1y)} · RRG: ${t.quad}`;
          }
        },
        grid: { left: 52, right: 24, top: 44, bottom: 38 },
        xAxis: {
          type: "value",
          name: "1Y 年化波动率 (%)",
          nameLocation: "middle",
          nameGap: 22,
          scale: true,
          axisLabel: { color: dark ? "#94a3b8" : "#64748b", fontSize: 11, formatter: "{value}%" },
          splitLine: { lineStyle: { color: dark ? "rgba(139,152,166,0.16)" : "#eef2f7" } }
        },
        yAxis: {
          type: "value",
          name: "1Y 收益 (%)",
          scale: true,
          axisLabel: { color: dark ? "#94a3b8" : "#64748b", fontSize: 11, formatter: "{value}%" },
          splitLine: { lineStyle: { color: dark ? "rgba(139,152,166,0.16)" : "#eef2f7" } }
        },
        series
      }, true);
    }

    ch.off("click");
    ch.on("click", (params) => {
      const t = params.data && params.data.theme;
      if (t) selectTheme(t.id);
    });
  }

  async function renderNavOverlay(list) {
    const pillBar = document.getElementById("overlayPills");
    const mktForNav = state.mkt === "ALL" ? (list.find((t) => t.id === state.selectedId)?.mkt || "US") : state.mkt;
    const mktList = list.filter((t) => t.mkt === mktForNav);
    const activeSet = new Set(state.overlayIds);

    let pillList = mktList;
    if (mktList.length > 24) {
      const sorted = [...mktList].sort((a, b) => (b.rytd ?? -999) - (a.rytd ?? -999));
      const picked = new Map();
      mktList.filter((t) => activeSet.has(t.id) || t.id === state.selectedId).forEach((t) => picked.set(t.id, t));
      sorted.slice(0, 14).forEach((t) => picked.set(t.id, t));
      sorted.slice(-6).forEach((t) => picked.set(t.id, t));
      pillList = Array.from(picked.values());
    }

    pillBar.innerHTML = pillList.map((t) => {
      const on = activeSet.has(t.id) ? " on" : "";
      return `<button type="button" class="pill sm${on}" data-id="${t.id}">${t.name}</button>`;
    }).join("") + (mktList.length > 24 ? `<span class="sec-sub" style="margin-left:6px">共 ${mktList.length} 条，点击下表或搜索可叠加任意主题</span>` : "");

    pillBar.querySelectorAll(".pill").forEach((btn) => {
      btn.onclick = () => {
        const id = btn.dataset.id;
        if (activeSet.has(id)) {
          if (state.overlayIds.length > 1) {
            state.overlayIds = state.overlayIds.filter((x) => x !== id);
          }
        } else {
          state.overlayIds = [...state.overlayIds.slice(-4), id];
        }
        renderNavOverlay(list).catch(() => {});
      };
    });

    const hist = await ensureHist(mktForNav);
    const ch = getChart("chartNav");
    if (!ch || !hist || !Array.isArray(hist.dates)) return;

    const datesAll = hist.dates;
    const n = datesAll.length;
    const startIdx = state.navWeeks >= n ? 0 : Math.max(0, n - 1 - state.navWeeks);
    const dates = datesAll.slice(startIdx);
    const bSlice = (hist.bench_nav || []).slice(startIdx);
    const bBase = bSlice.find((v) => v !== null && v !== undefined && v > 0) || 100;
    const bNorm = bSlice.map((v) => (v === null || v === undefined ? null : Number((v / bBase * 100).toFixed(2))));
    const dark = isDark();

    const series = [];
    if (state.navType !== "alpha") {
      series.push({
        name: `基准 ${hist.bench_code}`,
        type: "line",
        data: bNorm,
        showSymbol: false,
        connectNulls: true,
        lineStyle: { color: dark ? "#64748b" : "#94a3b8", width: 1.8, type: "dashed" }
      });
      if (hist.benchmarks) {
        const extraCols = { NDX: "#94a3b8", SOX: "#a855f7" };
        Object.keys(hist.benchmarks).forEach((bk) => {
          const exSlice = (hist.benchmarks[bk] || []).slice(startIdx);
          const exBase = exSlice.find((v) => v !== null && v !== undefined && v > 0) || 100;
          const exNorm = exSlice.map((v) => (v === null || v === undefined ? null : Number((v / exBase * 100).toFixed(2))));
          series.push({
            name: `参考 ${bk}`,
            type: "line",
            data: exNorm,
            showSymbol: false,
            connectNulls: true,
            lineStyle: { color: extraCols[bk] || "#94a3b8", width: 1.3, type: "dotted", opacity: 0.78 }
          });
        });
      }
    }

    const themeMap = Object.fromEntries(SNAP.themes.map((t) => [t.id, t]));
    state.overlayIds.forEach((id, idx) => {
      const sObj = hist.series && hist.series[id];
      if (!sObj) return;
      const arr = (state.navType === "ew" ? sObj.ew : sObj.cw).slice(startIdx);
      const base = arr.find((v) => v !== null && v !== undefined && v > 0);
      if (!base) return;
      const norm = arr.map((v, i) => {
        if (v === null || v === undefined) return null;
        const nVal = v / base * 100;
        if (state.navType === "alpha") {
          return bNorm[i] === null ? null : Number((nVal - bNorm[i]).toFixed(2));
        }
        return Number(nVal.toFixed(2));
      });
      series.push({
        name: themeMap[id] ? themeMap[id].name : id,
        type: "line",
        data: norm,
        showSymbol: false,
        connectNulls: true,
        lineStyle: { width: 2.3, color: PALETTE[idx % PALETTE.length] }
      });
    });

    ch.setOption({
      backgroundColor: "transparent",
      tooltip: {
        trigger: "axis",
        valueFormatter: (v) => (v === null || v === undefined ? "—" : (state.navType === "alpha" ? fmtPct(v) : Number(v).toFixed(1)))
      },
      legend: {
        top: 0,
        textStyle: { color: dark ? "#cbd5e1" : "#334155", fontSize: 11 },
        selected: { "参考 NDX": false, "参考 SOX": false }
      },
      grid: { left: 52, right: 20, top: 40, bottom: 28 },
      xAxis: {
        type: "category",
        data: dates,
        axisLabel: { color: dark ? "#94a3b8" : "#64748b", fontSize: 11 }
      },
      yAxis: {
        type: "value",
        scale: true,
        axisLabel: {
          color: dark ? "#94a3b8" : "#64748b",
          fontSize: 11,
          formatter: state.navType === "alpha" ? "{value}%" : "{value}"
        },
        splitLine: { lineStyle: { color: dark ? "rgba(139,152,166,0.16)" : "#eef2f7" } }
      },
      series: series
    }, true);
  }

  function renderDrilldown() {
    const t = SNAP && SNAP.themes.find((x) => x.id === state.selectedId);
    const tbody = document.querySelector("#memberTbl tbody");
    const ch = getChart("chartContrib");
    if (!t || !tbody) {
      if (tbody) tbody.innerHTML = "";
      return;
    }

    const mems = t.members || [];
    const ud = upDownColors();
    const dark = isDark();

    if (mems.length > 0) {
      document.getElementById("drillChartTitle").textContent = `${t.name} (${t.gsx}) · 成分股 YTD 贡献拆解`;
      document.getElementById("drillDesc").textContent = `${t.desc} · 共 ${t.n} 只成分股`;
      document.getElementById("drillTblTitle").textContent = `${t.name} 成分股权重与基本面 (${t.n}只)`;

      const withYtd = mems.filter((m) => m.rytd !== null && m.rytd !== undefined);
      const sortedYtd = [...withYtd].sort((a, b) => a.rytd - b.rytd);
      const showMems = sortedYtd.length > 16 ? [...sortedYtd.slice(0, 8), ...sortedYtd.slice(-8)] : sortedYtd;

      if (ch) {
        ch.setOption({
          backgroundColor: "transparent",
          tooltip: {
            trigger: "axis",
            axisPointer: { type: "shadow" },
            formatter: (ps) => {
              const m = showMems[ps[0].dataIndex];
              if (!m) return "";
              return `<b>${m.n}</b> (${m.c})<br/>权重: ${fmtNum(m.w, 2)}% · YTD: <b>${fmtPct(m.rytd)}</b><br/>1M: ${fmtPct(m.r1m)} · NTM PE: ${fmtNum(m.pe)}x`;
            }
          },
          grid: { left: 10, right: 48, top: 8, bottom: 24, containLabel: true },
          xAxis: {
            type: "value",
            axisLabel: { color: dark ? "#94a3b8" : "#64748b", fontSize: 10.5, formatter: "{value}%" },
            splitLine: { lineStyle: { color: dark ? "rgba(139,152,166,0.16)" : "#eef2f7" } }
          },
          yAxis: {
            type: "category",
            data: showMems.map((m) => m.n || m.c),
            axisLabel: { color: dark ? "#cbd5e1" : "#334155", fontSize: 10.5 }
          },
          series: [{
            type: "bar",
            barMaxWidth: 14,
            data: showMems.map((m) => ({
              value: m.rytd,
              itemStyle: { color: m.rytd >= 0 ? ud.up : ud.dn, borderRadius: 3 }
            })),
            label: {
              show: true,
              position: "right",
              fontSize: 9.5,
              color: dark ? "#cbd5e1" : "#334155",
              formatter: (x) => fmtPct(x.value)
            }
          }]
        }, true);
      }

      tbody.innerHTML = mems.map((m) => `
        <tr onclick="window.open('../des/?code=${encodeURIComponent(m.c)}','_blank')">
          <td><code>${m.c}</code></td>
          <td>${m.n || m.c}</td>
          <td>${fmtNum(m.w, 2)}%</td>
          <td class="${clsPct(m.r1w)}">${fmtPct(m.r1w)}</td>
          <td class="${clsPct(m.r1m)}">${fmtPct(m.r1m)}</td>
          <td class="${clsPct(m.rytd)}">${fmtPct(m.rytd)}</td>
          <td>${m.pe ? m.pe.toFixed(1) + "x" : "—"}</td>
          <td>${m.roe !== null && m.roe !== undefined ? m.roe.toFixed(1) + "%" : "—"}</td>
          <td>${m.mc ? m.mc.toFixed(1) : "—"}</td>
        </tr>
      `).join("");
    } else {
      document.getElementById("drillChartTitle").textContent = `${t.name} (${t.gsx}) · 多周期绝对收益 vs 相对 SPX Alpha`;
      document.getElementById("drillDesc").textContent = `${t.desc} · 官方成分数 ${t.n || "N/A"} 只`;
      document.getElementById("drillTblTitle").textContent = `${t.name} 官方指数风险收益画像`;

      const periods = [
        { k: "1W", r: t.r1w, a: t.a1w },
        { k: "1M", r: t.r1m, a: t.a1m },
        { k: "3M", r: t.r3m, a: t.a3m },
        { k: "YTD", r: t.rytd, a: t.aytd },
        { k: "1Y", r: t.r1y, a: t.a1y },
        { k: "3Y", r: t.r3y, a: null }
      ];

      if (ch) {
        ch.setOption({
          backgroundColor: "transparent",
          legend: { top: 0, textStyle: { color: dark ? "#cbd5e1" : "#334155", fontSize: 11 } },
          tooltip: {
            trigger: "axis",
            axisPointer: { type: "shadow" },
            valueFormatter: (v) => (v === null || v === undefined ? "—" : fmtPct(v))
          },
          grid: { left: 48, right: 16, top: 38, bottom: 26 },
          xAxis: {
            type: "category",
            data: periods.map((x) => x.k),
            axisLabel: { color: dark ? "#cbd5e1" : "#334155", fontSize: 11 }
          },
          yAxis: {
            type: "value",
            axisLabel: { color: dark ? "#94a3b8" : "#64748b", fontSize: 10.5, formatter: "{value}%" },
            splitLine: { lineStyle: { color: dark ? "rgba(139,152,166,0.16)" : "#eef2f7" } }
          },
          series: [
            {
              name: "绝对收益",
              type: "bar",
              barMaxWidth: 20,
              data: periods.map((x) => ({ value: x.r, itemStyle: { color: (x.r ?? 0) >= 0 ? ud.up : ud.dn, borderRadius: 3 } }))
            },
            {
              name: "相对 SPX Alpha",
              type: "bar",
              barMaxWidth: 20,
              data: periods.map((x) => ({ value: x.a, itemStyle: { color: "#2563eb", opacity: 0.8, borderRadius: 3 } }))
            }
          ]
        }, true);
      }

      tbody.innerHTML = `
        <tr><td><code>${t.gsx} Index</code></td><td>${t.en}</td><td>${t.n || "—"}只</td>
            <td class="${clsPct(t.r1w)}">${fmtPct(t.r1w)}</td>
            <td class="${clsPct(t.r1m)}">${fmtPct(t.r1m)}</td>
            <td class="${clsPct(t.rytd)}">${fmtPct(t.rytd)}</td>
            <td>波动 ${fmtNum(t.vol)}%</td>
            <td>夏普 ${fmtNum(t.sharpe, 2)}</td>
            <td class="neg">回撤 ${fmtPct(t.mdd_1y)}</td></tr>
        <tr><td colspan="9" style="text-align:left;white-space:normal;color:var(--th-muted);padding:12px 10px;line-height:1.6">
          当前为 <b>Bloomberg UBS 官方指数级净值</b>（官方成分股数：<b>${t.n || "N/A"}</b> 只；RRG 象限：<b>${t.quad}</b>，RS-Ratio=${t.rs_r}，RS-Mom=${t.rs_m}）。<br/>
          如需下钻具体成分股代码与 <code>INDX_MWEIGHT</code> 权重明细，请使用最新修复版 <code>scripts/fetch_gs_themes_bbg.py</code> 重跑一次即可自动填充此表。
        </td></tr>
      `;
    }
  }

  function renderSummaryTable(list) {
    const tbody = document.querySelector("#summaryTbl tbody");
    if (!tbody) return;
    const k = state.sortKey;
    const dir = state.sortDir;
    const sorted = [...list].sort((a, b) => {
      const va = a[k], vb = b[k];
      if (typeof va === "string" || typeof vb === "string") {
        return String(va || "").localeCompare(String(vb || "")) * dir;
      }
      return ((va ?? -99999) - (vb ?? -99999)) * dir;
    });

    tbody.innerHTML = sorted.map((t) => `
      <tr class="${t.id === state.selectedId ? "active-row" : ""}" data-id="${t.id}">
        <td><b>${t.name}</b> <span style="font-size:10px;color:var(--th-muted)">${t.mkt}</span></td>
        <td>${t.cat} · <span style="color:var(--th-muted)">${t.gsx}</span></td>
        <td>${t.n || "—"}</td>
        <td><span class="q-badge q-${t.quad}">${t.quad}</span></td>
        <td class="${clsPct(t.r1w)}">${fmtPct(t.r1w)}</td>
        <td class="${clsPct(t.r1m)}">${fmtPct(t.r1m)}</td>
        <td class="${clsPct(t.r3m)}">${fmtPct(t.r3m)}</td>
        <td class="${clsPct(t.rytd)}">${fmtPct(t.rytd)}</td>
        <td class="${clsPct(t.aytd)}">${fmtPct(t.aytd)}</td>
        <td class="${clsPct(t.r1y)}">${fmtPct(t.r1y)}</td>
        <td>${t.vol !== null && t.vol !== undefined ? t.vol.toFixed(1) + "%" : "—"}</td>
        <td class="${clsPct(t.sharpe)}">${t.sharpe !== null && t.sharpe !== undefined ? t.sharpe.toFixed(2) : "—"}</td>
        <td class="neg">${t.mdd_1y !== null && t.mdd_1y !== undefined ? t.mdd_1y.toFixed(1) + "%" : "—"}</td>
        <td>${t.pe ? t.pe.toFixed(1) + "x" : "—"}</td>
        <td>${t.roe !== null && t.roe !== undefined ? t.roe.toFixed(1) + "%" : "—"}</td>
      </tr>
    `).join("");

    tbody.querySelectorAll("tr").forEach((tr) => {
      tr.onclick = () => selectTheme(tr.dataset.id);
    });
  }

  function selectTheme(id) {
    state.selectedId = id;
    if (!state.overlayIds.includes(id)) {
      state.overlayIds = [...state.overlayIds.slice(-4), id];
    }
    renderAll();
  }

  function exportCSV(filename, headers, rows) {
    const csv = [headers.join(","), ...rows.map((r) => r.map((x) => `"${String(x ?? "").replace(/"/g, '""')}"`).join(","))].join("\n");
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
  }

  function safeRun(name, fn) {
    try {
      fn();
    } catch (err) {
      console.error(`[THEMES] ${name} failed:`, err);
    }
  }

  function renderAll() {
    if (!SNAP) return;
    const list = filteredThemes();
    ensureSelection(list);
    const badge = document.getElementById("srcBadge");
    if (badge) {
      badge.textContent =
        state.mkt === "US" ? SNAP.us_source : (state.mkt === "HK" ? "港股 5Y PIT 自编 (18条)" : (state.mkt === "A" ? "A股 5Y PIT 自编 (18条)" : `三地共 ${SNAP.counts.total} 主题`));
    }
    safeRun("KPIs", () => renderKPIs(list));
    safeRun("RankChart", () => renderRankChart(list));
    safeRun("RRGChart", () => renderRRGChart(list));
    safeRun("Heatmap", () => renderHeatmap(list));
    safeRun("ValMomChart", () => renderValMomChart(list));
    renderNavOverlay(list).catch((err) => console.error("[THEMES] NavOverlay failed:", err));
    safeRun("Drilldown", () => renderDrilldown());
    safeRun("SummaryTable", () => renderSummaryTable(list));
  }

  function bindPillGroup(containerId, onPick) {
    const box = document.getElementById(containerId);
    if (!box) return;
    box.querySelectorAll(".pill").forEach((btn) => {
      btn.onclick = () => {
        box.querySelectorAll(".pill").forEach((b) => b.classList.remove("on"));
        btn.classList.add("on");
        onPick(btn);
      };
    });
  }

  function bindEvents() {
    bindPillGroup("mktTabs", (btn) => {
      state.mkt = btn.dataset.mkt;
      state.overlayIds = [];
      state.selectedId = null;
      renderAll();
    });
    bindPillGroup("periodTabs", (btn) => {
      state.period = btn.dataset.p;
      renderAll();
    });
    bindPillGroup("modeTabs", (btn) => {
      state.mode = btn.dataset.mode;
      renderAll();
    });
    bindPillGroup("navRangeTabs", (btn) => {
      state.navWeeks = Number(btn.dataset.w);
      renderNavOverlay(filteredThemes()).catch(() => {});
    });
    bindPillGroup("navTypeTabs", (btn) => {
      state.navType = btn.dataset.t;
      renderNavOverlay(filteredThemes()).catch(() => {});
    });

    const catSel = document.getElementById("catSel");
    if (catSel) catSel.onchange = (e) => { state.cat = e.target.value; renderAll(); };
    const searchBox = document.getElementById("searchBox");
    if (searchBox) searchBox.oninput = (e) => { state.search = e.target.value; renderAll(); };

    document.querySelectorAll("#summaryTbl th[data-k]").forEach((th) => {
      th.onclick = () => {
        const k = th.dataset.k;
        if (state.sortKey === k) state.sortDir *= -1;
        else { state.sortKey = k; state.sortDir = -1; }
        renderSummaryTable(filteredThemes());
      };
    });

    document.getElementById("btnExportThemes").onclick = () => {
      const list = filteredThemes();
      exportCSV(
        `themes_${state.mkt}_${SNAP.asof_date}.csv`,
        ["市场", "代码", "主题名称", "英文名", "分类", "成分数", "RRG象限", "1W%", "1M%", "3M%", "YTD%", "Alpha_YTD%", "1Y%", "1Y波动%", "1Y夏普", "1Y回撤%", "中位PE", "中位ROE%"],
        list.map((t) => [t.mkt, t.gsx, t.name, t.en, t.cat, t.n, t.quad, t.r1w, t.r1m, t.r3m, t.rytd, t.aytd, t.r1y, t.vol, t.sharpe, t.mdd_1y, t.pe, t.roe])
      );
    };
    document.getElementById("btnExportMembers").onclick = () => {
      const t = SNAP && SNAP.themes.find((x) => x.id === state.selectedId);
      if (!t) return;
      if (t.members && t.members.length) {
        exportCSV(
          `theme_${t.id}_members_${SNAP.asof_date}.csv`,
          ["代码", "名称", "权重%", "1W%", "1M%", "YTD%", "NTM_PE", "ROE%", "市值_USD_B"],
          t.members.map((m) => [m.c, m.n, m.w, m.r1w, m.r1m, m.rytd, m.pe, m.roe, m.mc])
        );
      } else {
        exportCSV(
          `theme_${t.id}_profile_${SNAP.asof_date}.csv`,
          ["代码", "主题名称", "英文名", "官方成分数", "1W%", "1M%", "3M%", "YTD%", "Alpha_YTD%", "1Y%", "1Y波动%", "1Y夏普", "1Y回撤%", "RRG象限"],
          [[t.gsx, t.name, t.en, t.n, t.r1w, t.r1m, t.r3m, t.rytd, t.aytd, t.r1y, t.vol, t.sharpe, t.mdd_1y, t.quad]]
        );
      }
    };

    window.addEventListener("desk-theme-change", () => renderAll());
    window.addEventListener("desk-updown-change", () => renderAll());
    window.addEventListener("hkdesk:colormode", () => renderAll());
    window.addEventListener("resize", () => {
      ["chartRank", "chartRRG", "chartHeat", "chartValMom", "chartNav", "chartContrib"].forEach((id) => {
        const el = document.getElementById(id);
        const ins = el && window.echarts && echarts.getInstanceByDom(el);
        if (ins) ins.resize();
      });
    });
  }

  function init() {
    bindEvents();
    WBFetch.fetchJSON([
      `./data/themes_snapshot.json?${DATA_VER}`,
      `data/themes_snapshot.json?${DATA_VER}`
    ]).then((data) => {
      SNAP = data;
      document.getElementById("asof").textContent = `截至 ${data.asof_date} · ${data.counts.total} 主题`;
      renderAll();
    }).catch((err) => {
      document.getElementById("asof").textContent = "数据加载失败";
      console.error("[THEMES] load failed:", err);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
