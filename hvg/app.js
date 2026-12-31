(function () {
  'use strict';

  var TENORS = [
    { w: 4,   lbl: '1M (4W)' },
    { w: 8,   lbl: '2M (8W)' },
    { w: 13,  lbl: '3M (13W)' },
    { w: 26,  lbl: '6M (26W)' },
    { w: 52,  lbl: '1Y (52W)' },
    { w: 104, lbl: '2Y (104W)' }
  ];

  var state = {
    meta: null,
    prices: null,
    itemIdx: 0,
    ivMeta: null,
    ivArr: null,
    lastModel: null
  };

  function toSimp(s) {
    return (window.WBUtils && WBUtils.toSimp) ? WBUtils.toSimp(s || '') : String(s || '');
  }
  function esc(s) {
    return (window.WBUtils && WBUtils.esc) ? WBUtils.esc(s || '') : String(s || '').replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function getChart(id) {
    var el = document.getElementById(id);
    if (!el || !window.echarts) return null;
    return echarts.getInstanceByDom(el) || echarts.init(el);
  }
  function fmtPct(v, d, plus) {
    if (v == null || !isFinite(v)) return '—';
    return (plus && v > 0 ? '+' : '') + v.toFixed(d == null ? 1 : d) + '%';
  }
  function fetchArrayBuffer(urls) {
    var i = 0;
    function next(err) {
      if (i >= urls.length) return Promise.reject(err || new Error('Binary load failed'));
      var u = urls[i++];
      return fetch(u, { cache: 'default' })
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); })
        .catch(function (e) { return next(e); });
    }
    return next();
  }

  function mean(a) {
    var s = 0;
    for (var i = 0; i < a.length; i++) s += a[i];
    return a.length ? s / a.length : NaN;
  }
  function std(a) {
    if (a.length < 2) return NaN;
    var mu = mean(a), s = 0;
    for (var i = 0; i < a.length; i++) s += (a[i] - mu) * (a[i] - mu);
    return Math.sqrt(s / (a.length - 1));
  }
  function quantile(sorted, q) {
    if (!sorted.length) return NaN;
    var pos = (sorted.length - 1) * q;
    var lo = Math.floor(pos), hi = Math.ceil(pos);
    return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }

  function buildModel() {
    if (!state.meta || !state.prices) return null;
    var nD = state.meta.n_dates;
    var datesAll = state.meta.dates;
    var base = state.itemIdx * nD;

    var dates = [], px = [];
    for (var t = 0; t < nD; t++) {
      var v = state.prices[base + t];
      if (isFinite(v) && v > 0) { dates.push(datesAll[t]); px.push(v); }
    }
    if (px.length < 16) return null;

    // Exact Bloomberg HVG log weekly returns
    var logR = [], simpR = [], rDates = [];
    for (var i = 1; i < px.length; i++) {
      rDates.push(dates[i]);
      logR.push(Math.log(px[i] / px[i - 1]));
      simpR.push((px[i] / px[i - 1] - 1) * 100);
    }

    // Volatility Cone across 6 tenors
    var rollByW = {};
    var cone = TENORS.map(function (tn) {
      var w = tn.w;
      var vols = [];
      var series = new Array(logR.length).fill(null);
      for (var i = w; i <= logR.length; i++) {
        var sd = std(logR.slice(i - w, i)) * Math.sqrt(52) * 100;
        if (isFinite(sd)) {
          vols.push(sd);
          series[i - 1] = +sd.toFixed(2);
        }
      }
      rollByW[w] = series;
      if (!vols.length) return { w: w, lbl: tn.lbl, cur: NaN };
      var cur = vols[vols.length - 1];
      var sorted = vols.slice().sort(function (a, b) { return a - b; });
      var le = vols.filter(function (v) { return v <= cur; }).length;
      return {
        w: w, lbl: tn.lbl, cur: cur, pct: (le / vols.length) * 100,
        min: sorted[0], p10: quantile(sorted, 0.1), p25: quantile(sorted, 0.25),
        med: quantile(sorted, 0.5), p75: quantile(sorted, 0.75), p90: quantile(sorted, 0.9),
        max: sorted[sorted.length - 1]
      };
    });

    // Distribution & Tail Risk (95% / 99% weekly VaR & CVaR, Skew, Excess Kurtosis)
    var sSorted = simpR.slice().sort(function (a, b) { return a - b; });
    var var95 = quantile(sSorted, 0.05);
    var var99 = quantile(sSorted, 0.01);
    var tail95 = sSorted.filter(function (v) { return v <= var95; });
    var cvar95 = tail95.length ? mean(tail95) : var95;
    var muR = mean(simpR), sdR = std(simpR);
    var m3 = 0, m4 = 0;
    simpR.forEach(function (v) {
      var z = (v - muR) / Math.max(1e-9, sdR);
      m3 += z * z * z;
      m4 += z * z * z * z;
    });
    var skew = m3 / simpR.length;
    var kurt = m4 / simpR.length - 3;

    // Full 5Y Drawdown Series & Top 10 Episodes
    var ddArr = [];
    var episodes = [];
    var peakVal = px[0], peakIdx = 0;
    var inDd = false, trVal = px[0], trIdx = 0;

    for (var i = 0; i < px.length; i++) {
      var p = px[i];
      if (p >= peakVal) {
        if (inDd && trVal < peakVal) {
          episodes.push({
            peakDt: dates[peakIdx], trDt: dates[trIdx], recDt: dates[i],
            depth: (trVal / peakVal - 1) * 100,
            downW: trIdx - peakIdx, recW: i - trIdx, totW: i - peakIdx, recovered: true
          });
        }
        peakVal = p; peakIdx = i; inDd = false; trVal = p; trIdx = i;
        ddArr.push(0);
      } else {
        inDd = true;
        if (p < trVal) { trVal = p; trIdx = i; }
        ddArr.push(+((p / peakVal - 1) * 100).toFixed(2));
      }
    }
    if (inDd && trVal < peakVal) {
      episodes.push({
        peakDt: dates[peakIdx], trDt: dates[trIdx], recDt: '未修复',
        depth: (trVal / peakVal - 1) * 100,
        downW: trIdx - peakIdx, recW: null, totW: px.length - 1 - peakIdx, recovered: false
      });
    }
    episodes.sort(function (a, b) { return a.depth - b.depth; });
    var top10 = episodes.slice(0, 10);

    return {
      item: state.meta.items[state.itemIdx],
      dates: dates, rDates: rDates, simpR: simpR,
      cone: cone, rollByW: rollByW,
      var95: var95, var99: var99, cvar95: cvar95, skew: skew, kurt: kurt,
      ddArr: ddArr, curDd: ddArr[ddArr.length - 1], maxDd: Math.min.apply(null, ddArr),
      top10: top10
    };
  }

  function renderAll() {
    var M = buildModel();
    state.lastModel = M;
    if (!M) return;
    renderKpis(M);
    renderConeChart(M);
    renderRollVolChart(M);
    renderConeTable(M);
    renderDdChart(M);
    renderDistChart(M);
    renderVrpChart(M);
    renderDdTable(M);
    syncChips();
  }

  function renderKpis(M) {
    var c1m = M.cone[0], c3m = M.cone[2], c1y = M.cone[4];
    var regime = isFinite(c3m.pct)
      ? (c3m.pct >= 75 ? '高波扩张区 (偏贵)' : (c3m.pct <= 25 ? '低波压缩区 (偏便宜)' : '常态波动区间'))
      : '—';

    document.getElementById('kpiStrip').innerHTML =
      '<div class="hvg-kpi">' +
        '<div class="hvg-kpi-lbl">标的 · ' + esc(M.item.m) + ' · ' + esc(M.item.s) + '</div>' +
        '<div class="hvg-kpi-val">' + esc(toSimp(M.item.n)) + ' <span style="font-size:12.5px;color:var(--blue)">' + esc(M.item.c) + '</span></div>' +
        '<div class="hvg-kpi-sub">5Y 样本 ' + M.dates.length + ' 周 · ' + M.dates[0] + ' ~ ' + M.dates[M.dates.length - 1] + '</div>' +
      '</div>' +
      '<div class="hvg-kpi">' +
        '<div class="hvg-kpi-lbl">当前 3M (13W) 年化波动率</div>' +
        '<div class="hvg-kpi-val">' + fmtPct(c3m.cur, 1) + ' <span style="font-size:13px;color:var(--ink3)">(' + (isFinite(c3m.pct) ? c3m.pct.toFixed(0) + '%分位' : '—') + ')</span></div>' +
        '<div class="hvg-kpi-sub">' + regime + ' · 5Y中位数 ' + fmtPct(c3m.med, 1) + '</div>' +
      '</div>' +
      '<div class="hvg-kpi">' +
        '<div class="hvg-kpi-lbl">期限结构 (1M vs 1Y 波动率)</div>' +
        '<div class="hvg-kpi-val">' + fmtPct(c1m.cur, 1) + ' <span style="font-size:13px;color:var(--ink3)">/ ' + fmtPct(c1y.cur, 1) + '</span></div>' +
        '<div class="hvg-kpi-sub">' + (isFinite(c1m.cur) && isFinite(c1y.cur) ? (c1m.cur > c1y.cur ? '倒挂 (近期波动放大)' : '正向 (近期波动收敛)') : '—') + '</div>' +
      '</div>' +
      '<div class="hvg-kpi">' +
        '<div class="hvg-kpi-lbl">5Y 最大回撤 &amp; 当前水下深度</div>' +
        '<div class="hvg-kpi-val val-down">' + fmtPct(M.maxDd, 1) + '</div>' +
        '<div class="hvg-kpi-sub">当前距前高 ' + fmtPct(M.curDd, 1) + '</div>' +
      '</div>' +
      '<div class="hvg-kpi">' +
        '<div class="hvg-kpi-lbl">周频 95% VaR / CVaR (尾部风险)</div>' +
        '<div class="hvg-kpi-val val-down">' + fmtPct(M.var95, 2) + ' <span style="font-size:13px;color:var(--ink3)">/ ' + fmtPct(M.cvar95, 2) + '</span></div>' +
        '<div class="hvg-kpi-sub">99% 极端周 VaR: ' + fmtPct(M.var99, 2) + '</div>' +
      '</div>' +
      '<div class="hvg-kpi">' +
        '<div class="hvg-kpi-lbl">收益分布偏度 / 超额峰度</div>' +
        '<div class="hvg-kpi-val">' + M.skew.toFixed(2) + ' <span style="font-size:13px;color:var(--ink3)">/ ' + M.kurt.toFixed(2) + '</span></div>' +
        '<div class="hvg-kpi-sub">' + (M.kurt > 1.5 ? '显著肥尾 (极端波动频发)' : '接近常态分布') + '</div>' +
      '</div>';
  }

  function renderConeChart(M) {
    var ch = getChart('chartCone');
    if (!ch) return;
    var lbls = M.cone.map(function (c) { return c.lbl; });
    var rnd = function (v) { return isFinite(v) ? +v.toFixed(1) : null; };

    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      legend: { top: 0, type: 'scroll', data: ['当前波动率', 'Max', 'P75', '中位数', 'P25', 'Min'] },
      grid: { top: 38, left: 46, right: 20, bottom: 26, containLabel: true },
      xAxis: { type: 'category', data: lbls },
      yAxis: { type: 'value', axisLabel: { formatter: '{value}%' } },
      series: [
        { name: 'Max', type: 'line', data: M.cone.map(function (c) { return rnd(c.max); }), showSymbol: false, lineStyle: { width: 1.2, type: 'dotted', color: '#dc2626' }, itemStyle: { color: '#dc2626' } },
        { name: 'P75', type: 'line', data: M.cone.map(function (c) { return rnd(c.p75); }), showSymbol: false, lineStyle: { width: 1.5, type: 'dashed', color: '#f59e0b' }, itemStyle: { color: '#f59e0b' } },
        { name: '中位数', type: 'line', data: M.cone.map(function (c) { return rnd(c.med); }), showSymbol: false, lineStyle: { width: 1.8, color: '#64748b' }, itemStyle: { color: '#64748b' } },
        { name: 'P25', type: 'line', data: M.cone.map(function (c) { return rnd(c.p25); }), showSymbol: false, lineStyle: { width: 1.5, type: 'dashed', color: '#10b981' }, itemStyle: { color: '#10b981' } },
        { name: 'Min', type: 'line', data: M.cone.map(function (c) { return rnd(c.min); }), showSymbol: false, lineStyle: { width: 1.2, type: 'dotted', color: '#059669' }, itemStyle: { color: '#059669' } },
        { name: '当前波动率', type: 'line', data: M.cone.map(function (c) { return rnd(c.cur); }), symbolSize: 8, lineStyle: { width: 3, color: '#2563eb' }, itemStyle: { color: '#2563eb' }, z: 6 }
      ]
    }, true);
  }

  function renderRollVolChart(M) {
    var ch = getChart('chartRollVol');
    if (!ch) return;
    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      legend: { top: 0, type: 'scroll', data: ['4W (1M)', '13W (3M)', '26W (6M)', '52W (1Y)'] },
      grid: { top: 38, left: 46, right: 20, bottom: 48, containLabel: true },
      dataZoom: [{ type: 'slider', height: 18, bottom: 6, start: 0, end: 100 }],
      xAxis: { type: 'category', data: M.rDates, axisLabel: { hideOverlap: true } },
      yAxis: { type: 'value', axisLabel: { formatter: '{value}%' } },
      series: [
        { name: '4W (1M)', type: 'line', data: M.rollByW[4], showSymbol: false, lineStyle: { width: 1.1, opacity: 0.45, color: '#94a3b8' }, itemStyle: { color: '#94a3b8' } },
        { name: '13W (3M)', type: 'line', data: M.rollByW[13], showSymbol: false, lineStyle: { width: 1.8, color: '#3b82f6' }, itemStyle: { color: '#3b82f6' } },
        { name: '26W (6M)', type: 'line', data: M.rollByW[26], showSymbol: false, lineStyle: { width: 2.0, color: '#d97706' }, itemStyle: { color: '#d97706' } },
        { name: '52W (1Y)', type: 'line', data: M.rollByW[52], showSymbol: false, lineStyle: { width: 2.4, color: '#dc2626' }, itemStyle: { color: '#dc2626' } }
      ]
    }, true);
  }

  function renderConeTable(M) {
    var body = M.cone.map(function (c) {
      var cls = !isFinite(c.pct) ? 'mid' : (c.pct >= 75 ? 'hi' : (c.pct <= 25 ? 'lo' : 'mid'));
      return '<tr>' +
        '<td class="tl"><b>' + c.lbl + '</b></td>' +
        '<td style="font-weight:700;color:var(--blue)">' + fmtPct(c.cur, 1) + '</td>' +
        '<td><span class="hvg-pill ' + cls + '">' + (isFinite(c.pct) ? c.pct.toFixed(0) + '%' : '—') + '</span></td>' +
        '<td>' + fmtPct(c.min, 1) + '</td>' +
        '<td>' + fmtPct(c.p10, 1) + '</td>' +
        '<td>' + fmtPct(c.p25, 1) + '</td>' +
        '<td style="font-weight:700">' + fmtPct(c.med, 1) + '</td>' +
        '<td>' + fmtPct(c.p75, 1) + '</td>' +
        '<td>' + fmtPct(c.p90, 1) + '</td>' +
        '<td>' + fmtPct(c.max, 1) + '</td>' +
      '</tr>';
    }).join('');
    document.getElementById('coneTableWrap').innerHTML =
      '<table class="hvg-tbl"><thead><tr><th class="tl">期限窗口</th><th>当前波动率</th><th>历史分位</th><th>Min</th><th>P10</th><th>P25</th><th>中位数</th><th>P75</th><th>P90</th><th>Max</th></tr></thead><tbody>' + body + '</tbody></table>';
  }

  function renderDdChart(M) {
    var ch = getChart('chartDd');
    if (!ch) return;
    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      grid: { top: 24, left: 48, right: 20, bottom: 26, containLabel: true },
      xAxis: { type: 'category', data: M.dates, axisLabel: { hideOverlap: true } },
      yAxis: { type: 'value', max: 0, axisLabel: { formatter: '{value}%' } },
      series: [{
        name: '水下回撤 (%)', type: 'line', data: M.ddArr, showSymbol: false,
        lineStyle: { width: 2, color: '#dc2626' },
        areaStyle: { color: 'rgba(220,38,38,0.16)' }
      }]
    }, true);
  }

  function renderDistChart(M) {
    var ch = getChart('chartDist');
    if (!ch) return;
    var lo = Math.max(-25, Math.floor(Math.min.apply(null, M.simpR)));
    var hi = Math.min(25, Math.ceil(Math.max.apply(null, M.simpR)));
    var bins = 22;
    var step = Math.max(0.5, (hi - lo) / bins);
    var counts = new Array(bins).fill(0);
    var lbls = [];
    for (var b = 0; b < bins; b++) lbls.push((lo + (b + 0.5) * step).toFixed(1) + '%');
    M.simpR.forEach(function (v) {
      var idx = Math.min(bins - 1, Math.max(0, Math.floor((v - lo) / step)));
      counts[idx]++;
    });
    document.getElementById('distNote').textContent = '95% VaR ' + fmtPct(M.var95, 2) + ' · 99% VaR ' + fmtPct(M.var99, 2);

    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      grid: { top: 24, left: 42, right: 20, bottom: 32, containLabel: true },
      xAxis: { type: 'category', data: lbls, axisLabel: { rotate: 30, hideOverlap: true, fontSize: 10.5 } },
      yAxis: { type: 'value', name: '周数' },
      series: [{
        name: '频次', type: 'bar',
        data: counts.map(function (c, b) {
          var mid = lo + (b + 0.5) * step;
          var col = mid <= M.var95 ? '#dc2626' : (mid >= 0 ? '#2563eb' : '#64748b');
          return { value: c, itemStyle: { color: col, borderRadius: [3, 3, 0, 0] } };
        })
      }]
    }, true);
  }


  function renderVrpChart(M) {
    var sub = document.getElementById('vrpSub');
    var el = document.getElementById('chartVrp');
    if (!sub || !el) return;
    var rec = state.ivMeta && state.ivMeta.by_code && state.ivMeta.by_code[M.item.c];
    var ch = getChart('chartVrp');
    if (!rec || !state.ivArr) {
      sub.textContent = toSimp(M.item.n) + ' 暂无彭博 30D 期权隐含波动率数据（A股或非期权标的）';
      if (ch) ch.clear();
      el.innerHTML = '<div style="padding:48px 16px;text-align:center;color:var(--ink3);font-size:13px">该标的暂无 30D 期权隐含波动率序列（支持 659 只美/港股期权标的，如 NVDA / AAPL / META / 00700 / 09988）。</div>';
      return;
    }
    var nD = state.ivMeta.n_dates;
    var ivBase = rec.i * nD;
    var rv4 = M.rollByW[4] || [];
    // Align M.rDates against state.meta.dates
    var d2i = {};
    state.meta.dates.forEach(function (d, idx) { d2i[d] = idx; });
    var xs = [], ivS = [], rvS = [], vrpS = [];
    for (var i = 0; i < M.rDates.length; i++) {
      var gi = d2i[M.rDates[i]];
      if (gi == null) continue;
      var ivv = state.ivArr[ivBase + gi];
      var rvv = rv4[i];
      if (isFinite(ivv) || rvv != null) {
        xs.push(M.rDates[i]);
        ivS.push(isFinite(ivv) ? +ivv.toFixed(1) : null);
        rvS.push(rvv != null ? +rvv.toFixed(1) : null);
        vrpS.push((isFinite(ivv) && rvv != null) ? +(ivv - rvv).toFixed(1) : null);
      }
    }
    var curRv4 = M.cone[0] && isFinite(M.cone[0].cur) ? M.cone[0].cur : NaN;
    var curVrp = isFinite(curRv4) ? (rec.iv30 - curRv4) : NaN;
    sub.textContent =
      '当前 IV30: ' + rec.iv30.toFixed(1) + '% (' + rec.iv_pct.toFixed(0) + '%分位) · ' +
      'VRP (IV−RV4W): ' + (isFinite(curVrp) ? (curVrp >= 0 ? '+' : '') + curVrp.toFixed(1) + 'pp' : '—') +
      (rec.skew != null ? ' · 90/110偏度 ' + (rec.skew >= 0 ? '+' : '') + rec.skew.toFixed(1) + '%' : '') +
      (rec.pcr != null ? ' · Put/Call ' + rec.pcr.toFixed(2) : '');

    if (!ch) ch = echarts.init(el);
    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      legend: { top: 0, type: 'scroll', data: ['30D 隐含波动率 IV30 (%)', '4W 已实现波动率 RV4W (%)', 'VRP (IV−RV, pp)'] },
      grid: { top: 38, left: 48, right: 44, bottom: 46, containLabel: true },
      dataZoom: [{ type: 'slider', height: 18, bottom: 6, start: 0, end: 100 }],
      xAxis: { type: 'category', data: xs, axisLabel: { hideOverlap: true } },
      yAxis: [
        { type: 'value', name: '波动率%', scale: true },
        { type: 'value', name: 'VRP pp', splitLine: { show: false } }
      ],
      series: [
        { name: '30D 隐含波动率 IV30 (%)', type: 'line', data: ivS, showSymbol: false, lineStyle: { width: 2.3, color: '#d97706' }, itemStyle: { color: '#d97706' } },
        { name: '4W 已实现波动率 RV4W (%)', type: 'line', data: rvS, showSymbol: false, lineStyle: { width: 1.8, color: '#2563eb' }, itemStyle: { color: '#2563eb' } },
        { name: 'VRP (IV−RV, pp)', type: 'bar', yAxisIndex: 1, data: vrpS.map(function (v) { return { value: v, itemStyle: { color: v >= 0 ? 'rgba(18,135,74,0.38)' : 'rgba(200,54,43,0.40)' } }; }) }
      ]
    }, true);
  }

  function renderDdTable(M) {
    var body = M.top10.map(function (ep, i) {
      return '<tr>' +
        '<td class="tl">' + (i + 1) + '</td>' +
        '<td class="tl">' + ep.peakDt + '</td>' +
        '<td class="tl">' + ep.trDt + '</td>' +
        '<td class="tl">' + (ep.recovered ? ep.recDt : '<span class="hvg-pill hi">尚未修复</span>') + '</td>' +
        '<td class="val-down">' + fmtPct(ep.depth, 2) + '</td>' +
        '<td>' + ep.downW + ' 周</td>' +
        '<td>' + (ep.recW != null ? ep.recW + ' 周' : '—') + '</td>' +
        '<td style="font-weight:700">' + ep.totW + ' 周</td>' +
      '</tr>';
    }).join('');
    document.getElementById('ddTableWrap').innerHTML =
      '<table class="hvg-tbl"><thead><tr><th class="tl">#</th><th class="tl">峰值日</th><th class="tl">谷底日</th><th class="tl">修复日</th><th>最大跌幅</th><th>下跌耗时</th><th>修复耗时</th><th>总水下时长</th></tr></thead><tbody>' + body + '</tbody></table>';
  }

  function exportCsv() {
    var M = state.lastModel;
    if (!M) return;
    var lines = ['Rank,PeakDate,TroughDate,RecoveryDate,MaxDrawdown%,DownWeeks,RecoveryWeeks,TotalUnderwaterWeeks'];
    M.top10.forEach(function (ep, i) {
      lines.push([i + 1, ep.peakDt, ep.trDt, ep.recDt, ep.depth.toFixed(2), ep.downW, ep.recW == null ? '' : ep.recW, ep.totW].join(','));
    });
    var blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'HVG_Drawdowns_' + M.item.c + '.csv';
    a.click();
  }

  function findIdx(q) {
    if (!q || !state.meta) return -1;
    var s = String(q).trim().toUpperCase();
    var items = state.meta.items;
    for (var i = 0; i < items.length; i++) {
      var c = items[i].c.toUpperCase();
      if (c === s || c.split('.')[0] === s || c.replace(/^0+/, '') === s.replace(/^0+/, '')) return i;
    }
    for (var i = 0; i < items.length; i++) {
      if ((items[i].c + ' ' + toSimp(items[i].n) + ' ' + items[i].n).toUpperCase().indexOf(s) !== -1) return i;
    }
    return -1;
  }

  function selectIdx(idx) {
    if (idx < 0 || !state.meta) return;
    state.itemIdx = idx;
    var it = state.meta.items[idx];
    document.getElementById('tickerInput').value = it.c + ' · ' + toSimp(it.n) + ' (' + it.m + ')';
    renderAll();
  }

  function syncChips() {
    var c = state.meta && state.meta.items[state.itemIdx] ? state.meta.items[state.itemIdx].c : '';
    document.querySelectorAll('#quickChips .hvg-chip').forEach(function (b) { b.classList.toggle('on', b.dataset.code === c); });
  }

  function bindUI() {
    var inp = document.getElementById('tickerInput'), dd = document.getElementById('tickerDd');
    function showDd() {
      var q = (inp.value || '').trim().toLowerCase();
      if (!q || !state.meta) { dd.classList.remove('open'); return; }
      var hits = [];
      for (var i = 0; i < state.meta.items.length && hits.length < 14; i++) {
        var it = state.meta.items[i], nm = toSimp(it.n);
        if ((it.c + ' ' + nm + ' ' + it.n).toLowerCase().indexOf(q) !== -1) hits.push({ idx: i, it: it, nm: nm });
      }
      if (!hits.length) { dd.classList.remove('open'); return; }
      dd.innerHTML = hits.map(function (h) {
        return '<div class="hvg-dd-item" data-idx="' + h.idx + '"><span class="hvg-dd-code">' + esc(h.it.c) + '</span><span class="hvg-dd-mkt">' + esc(h.it.m) + '</span><span>' + esc(h.nm) + '</span></div>';
      }).join('');
      dd.classList.add('open');
    }
    inp.addEventListener('input', showDd);
    inp.addEventListener('focus', function () { inp.select(); });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        var i = findIdx(inp.value.split('·')[0].trim());
        if (i >= 0) { dd.classList.remove('open'); selectIdx(i); }
      }
    });
    document.getElementById('tickerClear').addEventListener('click', function () { inp.value = ''; inp.focus(); dd.classList.remove('open'); });
    dd.addEventListener('click', function (e) {
      var el = e.target.closest('.hvg-dd-item');
      if (!el) return;
      dd.classList.remove('open');
      selectIdx(parseInt(el.dataset.idx, 10));
    });
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.hvg-search')) dd.classList.remove('open');
    });
    document.getElementById('quickChips').addEventListener('click', function (e) {
      var b = e.target.closest('.hvg-chip');
      if (!b) return;
      var i = findIdx(b.dataset.code);
      if (i >= 0) selectIdx(i);
    });
    document.getElementById('btnExportCsv').addEventListener('click', exportCsv);
  }

  function init() {
    bindUI();
    var mUrls = ['../hs/data/hs_meta.json', '/tools/hs/data/hs_meta.json'];
    var bUrls = ['../hs/data/hs_prices.bin', '/tools/hs/data/hs_prices.bin'];
    var pMeta = (window.WBFetch && WBFetch.fetchJSON)
      ? WBFetch.fetchJSON(mUrls, { cacheKey: 'hs_meta_v1', timeoutMs: 15000 })
      : fetch(mUrls[0]).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });

    var pIvM = (window.WBFetch && WBFetch.fetchJSON)
      ? WBFetch.fetchJSON(['./data/hvg_iv_meta.json', '/tools/hvg/data/hvg_iv_meta.json'], { cacheKey: 'hvg_iv_m1', timeoutMs: 12000 }).catch(function () { return null; })
      : fetch('./data/hvg_iv_meta.json').then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
    var pIvB = fetchArrayBuffer(['./data/hvg_iv.bin', '/tools/hvg/data/hvg_iv.bin']).catch(function () { return null; });

    Promise.all([pMeta, fetchArrayBuffer(bUrls), pIvM, pIvB])
      .then(function (res) {
        state.meta = res[0];
        state.prices = new Float32Array(res[1]);
        state.ivMeta = res[2];
        state.ivArr = res[3] ? new Float32Array(res[3]) : null;
        document.getElementById('asofTxt').textContent =
          '数据截至 ' + (state.meta.asof_date || '') + ' · ' + state.meta.n_items + ' 只标的 · 5Y 波动率锥';
        var qs = new URLSearchParams(location.search).get('code');
        var i = findIdx(qs || 'NVDA');
        selectIdx(i >= 0 ? i : 0);
      })
      .catch(function (err) {
        document.getElementById('ddTableWrap').innerHTML =
          '<div class="hvg-err">HVG 数据加载失败：' + esc(err && err.message ? err.message : String(err)) + '</div>';
      });
  }

  init();
})();
