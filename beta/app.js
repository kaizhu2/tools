(function () {
  'use strict';

  var state = {
    meta: null,
    prices: null,     // Float32Array [nItems * nDates]
    secIdx: 0,
    bmIdx: 0,
    freq: 'W',        // 'W' | 'M'
    win: 104,         // Bloomberg BETA default = 2Y Weekly (104W)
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
  function updownMode() {
    if (window.WB && typeof window.WB.updownMode === 'function') return window.WB.updownMode();
    try { return localStorage.getItem('desk_updown') === 'cn' ? 'cn' : 'hk'; } catch (e) { return 'hk'; }
  }
  function upHex() { return updownMode() === 'cn' ? '#c8322b' : '#12874a'; }
  function downHex() { return updownMode() === 'cn' ? '#1f8a5f' : '#c8362b'; }
  function getChart(id) {
    var el = document.getElementById(id);
    if (!el || !window.echarts) return null;
    return echarts.getInstanceByDom(el) || echarts.init(el);
  }
  function fmtN(v, d) {
    if (v == null || !isFinite(v)) return '—';
    return v.toFixed(d == null ? 2 : d);
  }
  function fmtPct(v, plus) {
    if (v == null || !isFinite(v)) return '—';
    return (plus && v > 0 ? '+' : '') + v.toFixed(2) + '%';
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

  /* ---- Extract aligned return series (Weekly or Monthly) ---- */
  function extractReturns(idxY, idxX, freq, winWeeks) {
    var nD = state.meta.n_dates;
    var datesAll = state.meta.dates;
    var baseY = idxY * nD, baseX = idxX * nD;
    var start = Math.max(0, nD - winWeeks - 1);

    if (freq === 'M') {
      // Sample month-end prices first
      var mMap = {};
      var mOrder = [];
      for (var t = start; t < nD; t++) {
        var py = state.prices[baseY + t], px = state.prices[baseX + t];
        if (isFinite(py) && isFinite(px) && py > 0 && px > 0) {
          var ym = datesAll[t].slice(0, 7);
          if (!mMap[ym]) mOrder.push(ym);
          mMap[ym] = { d: datesAll[t], py: py, px: px };
        }
      }
      var dts = [], ys = [], xs = [];
      for (var i = 1; i < mOrder.length; i++) {
        var p0 = mMap[mOrder[i - 1]], p1 = mMap[mOrder[i]];
        dts.push(p1.d);
        ys.push((p1.py / p0.py - 1) * 100);
        xs.push((p1.px / p0.px - 1) * 100);
      }
      return { dates: dts, ys: ys, xs: xs, ppy: 12 };
    }

    var dts = [], ys = [], xs = [];
    for (var t = start + 1; t < nD; t++) {
      var y0 = state.prices[baseY + t - 1], y1 = state.prices[baseY + t];
      var x0 = state.prices[baseX + t - 1], x1 = state.prices[baseX + t];
      if (isFinite(y0) && isFinite(y1) && isFinite(x0) && isFinite(x1) && y0 > 0 && x0 > 0) {
        dts.push(datesAll[t]);
        ys.push((y1 / y0 - 1) * 100);
        xs.push((x1 / x0 - 1) * 100);
      }
    }
    return { dates: dts, ys: ys, xs: xs, ppy: 52 };
  }

  /* ---- Exact Bloomberg OLS Regression ---- */
  function ols(xs, ys) {
    var n = xs.length;
    if (n < 6) return null;
    var sx = 0, sy = 0;
    for (var i = 0; i < n; i++) { sx += xs[i]; sy += ys[i]; }
    var mx = sx / n, my = sy / n;
    var sxx = 0, syy = 0, sxy = 0;
    for (var i = 0; i < n; i++) {
      var dx = xs[i] - mx, dy = ys[i] - my;
      sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
    }
    if (sxx <= 1e-12) return null;
    var beta = sxy / sxx;
    var alpha = my - beta * mx;
    var r = Math.sqrt(sxx * syy) > 1e-12 ? sxy / Math.sqrt(sxx * syy) : NaN;
    var r2 = isFinite(r) ? r * r : NaN;
    var sse = 0;
    var resids = [];
    for (var i = 0; i < n; i++) {
      var e = ys[i] - (alpha + beta * xs[i]);
      resids.push(e);
      sse += e * e;
    }
    var seEst = Math.sqrt(sse / Math.max(1, n - 2));
    var seBeta = seEst / Math.sqrt(sxx);
    var seAlpha = seEst * Math.sqrt(1 / n + (mx * mx) / sxx);
    var adjBeta = (2 / 3) * beta + (1 / 3); // Exact Bloomberg Blume Adjusted Beta
    return {
      n: n, beta: beta, adjBeta: adjBeta, alpha: alpha,
      r: r, r2: r2, seEst: seEst, seBeta: seBeta, seAlpha: seAlpha,
      tBeta: seBeta > 1e-12 ? beta / seBeta : NaN,
      tAlpha: seAlpha > 1e-12 ? alpha / seAlpha : NaN,
      resids: resids
    };
  }

  function buildModel() {
    if (!state.meta || !state.prices) return null;
    var ser = extractReturns(state.secIdx, state.bmIdx, state.freq, state.win);
    var reg = ols(ser.xs, ser.ys);
    if (!reg) return null;

    // Asymmetric Up-Market vs Down-Market regression & capture ratios
    var upX = [], upY = [], dnX = [], dnY = [];
    var upProdY = 1, upProdX = 1, dnProdY = 1, dnProdX = 1;
    for (var i = 0; i < ser.xs.length; i++) {
      var x = ser.xs[i], y = ser.ys[i];
      if (x > 0) {
        upX.push(x); upY.push(y);
        upProdY *= (1 + y / 100); upProdX *= (1 + x / 100);
      } else if (x < 0) {
        dnX.push(x); dnY.push(y);
        dnProdY *= (1 + y / 100); dnProdX *= (1 + x / 100);
      }
    }
    var regUp = ols(upX, upY);
    var regDn = ols(dnX, dnY);
    var upCap = (upProdX > 1.0001) ? ((upProdY - 1) / (upProdX - 1)) * 100 : NaN;
    var dnCap = (dnProdX < 0.9999) ? ((dnProdY - 1) / (dnProdX - 1)) * 100 : NaN;

    // Rolling weekly Beta (26W, 52W, 104W) over full 5Y history
    var fullW = extractReturns(state.secIdx, state.bmIdx, 'W', 264);
    var rollDates = [], b26 = [], b52 = [], b104 = [];
    for (var i = 26; i <= fullW.xs.length; i++) {
      rollDates.push(fullW.dates[i - 1]);
      var r26 = ols(fullW.xs.slice(i - 26, i), fullW.ys.slice(i - 26, i));
      var r52 = i >= 52 ? ols(fullW.xs.slice(i - 52, i), fullW.ys.slice(i - 52, i)) : null;
      var r104 = i >= 104 ? ols(fullW.xs.slice(i - 104, i), fullW.ys.slice(i - 104, i)) : null;
      b26.push(r26 ? +r26.beta.toFixed(3) : null);
      b52.push(r52 ? +r52.beta.toFixed(3) : null);
      b104.push(r104 ? +r104.beta.toFixed(3) : null);
    }

    // Multi-Benchmark comparison (CSI300, HSI, SPX500 + Own Equal-Weight Sector Index ex-self)
    var multiBm = ['000300.SH', '^HSI', '^GSPC'].map(function (code) {
      var idx = findIdx(code);
      if (idx < 0) return null;
      var s = extractReturns(state.secIdx, idx, state.freq, state.win);
      var r = ols(s.xs, s.ys);
      return r ? { item: state.meta.items[idx], reg: r } : null;
    }).filter(Boolean);

    // Compute Equal-Weight Own Sector Index (same market & sector, excluding self)
    var curSecItem = state.meta.items[state.secIdx];
    if (curSecItem && curSecItem.m !== 'IDX') {
      var peerIdxs = [];
      for (var pi = 0; pi < state.meta.items.length; pi++) {
        var pit = state.meta.items[pi];
        if (pi !== state.secIdx && pit.m === curSecItem.m && pit.s === curSecItem.s) peerIdxs.push(pi);
      }
      if (peerIdxs.length >= 5) {
        var nD = state.meta.n_dates;
        var stW = Math.max(0, nD - state.win - 1);
        var baseY = state.secIdx * nD;
        var sx = [], sy = [];
        for (var t = stW + 1; t < nD; t++) {
          var y0 = state.prices[baseY + t - 1], y1 = state.prices[baseY + t];
          if (!isFinite(y0) || !isFinite(y1) || y0 <= 0) continue;
          var sumP = 0, cntP = 0;
          for (var k = 0; k < peerIdxs.length; k++) {
            var pb = peerIdxs[k] * nD;
            var p0 = state.prices[pb + t - 1], p1 = state.prices[pb + t];
            if (isFinite(p0) && isFinite(p1) && p0 > 0) { sumP += (p1 / p0 - 1) * 100; cntP++; }
          }
          if (cntP >= 3) { sx.push(sumP / cntP); sy.push((y1 / y0 - 1) * 100); }
        }
        var rSec = ols(sx, sy);
        if (rSec) multiBm.push({ item: { n: '同业(' + curSecItem.s + ')', c: 'SECTOR' }, reg: rSec });
      }
    }

    return {
      sec: state.meta.items[state.secIdx],
      bm: state.meta.items[state.bmIdx],
      ser: ser, reg: reg,
      regUp: regUp, regDn: regDn,
      upCap: upCap, dnCap: dnCap,
      rollDates: rollDates, b26: b26, b52: b52, b104: b104,
      multiBm: multiBm
    };
  }

  function renderAll() {
    var M = buildModel();
    state.lastModel = M;
    if (!M) {
      document.getElementById('statsBox').innerHTML = '<div class="beta-err">样本不足，无法完成回归分析。</div>';
      return;
    }
    renderKpis(M);
    renderStatsBox(M);
    renderScatterChart(M);
    renderRollBetaChart(M);
    renderAsymChart(M);
    renderResidChart(M);
    renderMultiBmChart(M);
  }

  function renderKpis(M) {
    var r = M.reg;
    var annAlpha = r.alpha * M.ser.ppy;
    var idioVol = r.seEst * Math.sqrt(M.ser.ppy);
    var asym = (M.regUp && M.regDn) ? (M.regUp.beta - M.regDn.beta) : NaN;
    var asymTag = !isFinite(asym) ? '—' : (asym > 0.12 ? '进攻凸性 (涨多跌少)' : (asym < -0.12 ? '防守脆弱 (跌多涨少)' : '牛熊对称'));

    document.getElementById('kpiStrip').innerHTML =
      '<div class="beta-kpi">' +
        '<div class="beta-kpi-lbl">原始 Beta (Raw Beta)</div>' +
        '<div class="beta-kpi-val">' + fmtN(r.beta, 3) + '</div>' +
        '<div class="beta-kpi-sub">t-Stat ' + fmtN(r.tBeta, 2) + ' · SE ' + fmtN(r.seBeta, 3) + '</div>' +
      '</div>' +
      '<div class="beta-kpi">' +
        '<div class="beta-kpi-lbl">彭博调整 Beta (Adjusted Beta)</div>' +
        '<div class="beta-kpi-val" style="color:var(--blue)">' + fmtN(r.adjBeta, 3) + '</div>' +
        '<div class="beta-kpi-sub">Blume 公式: 0.67×Raw + 0.33</div>' +
      '</div>' +
      '<div class="beta-kpi">' +
        '<div class="beta-kpi-lbl">年化 Alpha (Jensen α)</div>' +
        '<div class="beta-kpi-val ' + (annAlpha >= 0 ? 'val-up' : 'val-down') + '">' + fmtPct(annAlpha, true) + '</div>' +
        '<div class="beta-kpi-sub">单期 α ' + fmtPct(r.alpha, true) + ' · t-Stat ' + fmtN(r.tAlpha, 2) + '</div>' +
      '</div>' +
      '<div class="beta-kpi">' +
        '<div class="beta-kpi-lbl">决定系数 R² &amp; 相关性 R</div>' +
        '<div class="beta-kpi-val">' + (r.r2 * 100).toFixed(1) + '% <span style="font-size:13px;color:var(--ink3)">(R ' + fmtN(r.r, 2) + ')</span></div>' +
        '<div class="beta-kpi-sub">特质风险占比 ' + ((1 - r.r2) * 100).toFixed(1) + '% · 特质波动 ' + idioVol.toFixed(1) + '%</div>' +
      '</div>' +
      '<div class="beta-kpi">' +
        '<div class="beta-kpi-lbl">牛市 β vs 熊市 β (非对称性)</div>' +
        '<div class="beta-kpi-val">' + (M.regUp ? fmtN(M.regUp.beta, 2) : '—') + ' <span style="font-size:13px;color:var(--ink3)">/ ' + (M.regDn ? fmtN(M.regDn.beta, 2) : '—') + '</span></div>' +
        '<div class="beta-kpi-sub">' + asymTag + ' (Δ ' + (isFinite(asym) ? (asym >= 0 ? '+' : '') + asym.toFixed(2) : '—') + ')</div>' +
      '</div>' +
      '<div class="beta-kpi">' +
        '<div class="beta-kpi-lbl">上行 / 下行捕获率 (Capture)</div>' +
        '<div class="beta-kpi-val">' + (isFinite(M.upCap) ? M.upCap.toFixed(0) + '%' : '—') + ' <span style="font-size:13px;color:var(--ink3)">/ ' + (isFinite(M.dnCap) ? M.dnCap.toFixed(0) + '%' : '—') + '</span></div>' +
        '<div class="beta-kpi-sub">捕获比 ' + (isFinite(M.upCap) && isFinite(M.dnCap) && Math.abs(M.dnCap) > 1 ? (M.upCap / M.dnCap).toFixed(2) + 'x' : '—') + ' · 样本 ' + r.n + ' 期</div>' +
      '</div>';
  }

  function renderStatsBox(M) {
    var r = M.reg;
    var rows = [
      ['Raw Beta (原始)', fmtN(r.beta, 3)],
      ['Adjusted Beta (彭博调整)', fmtN(r.adjBeta, 3)],
      ['Alpha (单期截距)', fmtPct(r.alpha, true)],
      ['Alpha (年化)', fmtPct(r.alpha * M.ser.ppy, true)],
      ['R² (决定系数)', fmtN(r.r2, 3) + ' (' + (r.r2 * 100).toFixed(1) + '%)'],
      ['R (相关系数)', fmtN(r.r, 3)],
      ['Std Error of Beta', fmtN(r.seBeta, 3)],
      ['Std Error of Estimate', fmtN(r.seEst, 3) + '%'],
      ['Beta t-Statistic', fmtN(r.tBeta, 2)],
      ['Alpha t-Statistic', fmtN(r.tAlpha, 2)],
      ['Up-Market Beta (基准>0)', M.regUp ? fmtN(M.regUp.beta, 3) : '—'],
      ['Down-Market Beta (基准<0)', M.regDn ? fmtN(M.regDn.beta, 3) : '—'],
      ['特质年化波动率', (r.seEst * Math.sqrt(M.ser.ppy)).toFixed(1) + '%'],
      ['有效观测期数 (N)', r.n + (state.freq === 'W' ? ' 周' : ' 月')]
    ];
    document.getElementById('statsBox').innerHTML =
      '<div class="beta-stats-hd">BBG BETA 回归统计表</div>' +
      rows.map(function (rw) {
        return '<div class="beta-stat-row"><span class="beta-stat-k">' + rw[0] + '</span><span class="beta-stat-v">' + rw[1] + '</span></div>';
      }).join('');
  }

  function renderScatterChart(M) {
    var nmS = toSimp(M.sec.n) + ' (' + M.sec.c + ')';
    var nmB = toSimp(M.bm.n) + ' (' + M.bm.c + ')';
    document.getElementById('heroSub').textContent = nmS + ' vs ' + nmB + ' · ' + M.ser.dates[0] + ' ~ ' + M.ser.dates[M.ser.dates.length - 1];

    var ch = getChart('chartScatter');
    if (!ch) return;
    var upPts = [], dnPts = [];
    var minX = Infinity, maxX = -Infinity;
    for (var i = 0; i < M.ser.xs.length; i++) {
      var x = +M.ser.xs[i].toFixed(2), y = +M.ser.ys[i].toFixed(2);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (x >= 0) upPts.push([x, y, M.ser.dates[i]]);
      else dnPts.push([x, y, M.ser.dates[i]]);
    }
    var r = M.reg;
    var fullLine = [[minX, +(r.alpha + r.beta * minX).toFixed(2)], [maxX, +(r.alpha + r.beta * maxX).toFixed(2)]];
    var upLine = M.regUp ? [[0, +(M.regUp.alpha).toFixed(2)], [maxX, +(M.regUp.alpha + M.regUp.beta * maxX).toFixed(2)]] : [];
    var dnLine = M.regDn ? [[minX, +(M.regDn.alpha + M.regDn.beta * minX).toFixed(2)], [0, +(M.regDn.alpha).toFixed(2)]] : [];

    ch.setOption({
      tooltip: {
        trigger: 'item', confine: true,
        formatter: function (p) {
          if (!p.data || p.data.length < 3) return p.seriesName;
          return p.data[2] + '<br>' + esc(toSimp(M.bm.n)) + ': ' + p.data[0] + '%<br>' + esc(toSimp(M.sec.n)) + ': ' + p.data[1] + '%';
        }
      },
      legend: { top: 0, type: 'scroll', data: ['基准上涨期', '基准下跌期', '全样本 OLS', '牛市斜率', '熊市斜率'] },
      grid: { top: 38, left: 48, right: 24, bottom: 34, containLabel: true },
      xAxis: { type: 'value', name: toSimp(M.bm.n) + ' 收益 (%)', nameLocation: 'middle', nameGap: 22 },
      yAxis: { type: 'value', name: toSimp(M.sec.n) + ' 收益 (%)' },
      series: [
        { name: '基准上涨期', type: 'scatter', symbolSize: 7, itemStyle: { color: upHex(), opacity: 0.72 }, data: upPts },
        { name: '基准下跌期', type: 'scatter', symbolSize: 7, itemStyle: { color: downHex(), opacity: 0.72 }, data: dnPts },
        { name: '全样本 OLS', type: 'line', showSymbol: false, lineStyle: { color: '#2563eb', width: 2.4 }, data: fullLine },
        { name: '牛市斜率', type: 'line', showSymbol: false, lineStyle: { color: upHex(), width: 1.8, type: 'dashed' }, data: upLine },
        { name: '熊市斜率', type: 'line', showSymbol: false, lineStyle: { color: downHex(), width: 1.8, type: 'dashed' }, data: dnLine }
      ]
    }, true);
  }

  function renderRollBetaChart(M) {
    var ch = getChart('chartRollBeta');
    if (!ch) return;
    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      legend: { top: 0, type: 'scroll', data: ['26W 滚动 β', '52W 滚动 β', '104W 滚动 β'] },
      grid: { top: 38, left: 44, right: 20, bottom: 48, containLabel: true },
      dataZoom: [{ type: 'slider', height: 18, bottom: 6, start: 0, end: 100 }],
      xAxis: { type: 'category', data: M.rollDates, axisLabel: { hideOverlap: true } },
      yAxis: { type: 'value', scale: true },
      series: [
        { name: '26W 滚动 β', type: 'line', data: M.b26, showSymbol: false, lineStyle: { width: 1.2, opacity: 0.55 }, itemStyle: { color: '#94a3b8' } },
        { name: '52W 滚动 β', type: 'line', data: M.b52, showSymbol: false, lineStyle: { width: 1.9 }, itemStyle: { color: '#3b82f6' } },
        {
          name: '104W 滚动 β', type: 'line', data: M.b104, showSymbol: false, lineStyle: { width: 2.4 }, itemStyle: { color: '#d97706' },
          markLine: { silent: true, symbol: 'none', data: [{ yAxis: 1.0, lineStyle: { color: '#64748b', type: 'dashed' }, label: { formatter: 'β=1.0' } }] }
        }
      ]
    }, true);
  }

  function renderAsymChart(M) {
    var ch = getChart('chartAsym');
    if (!ch) return;
    var vals = [
      +M.reg.beta.toFixed(3),
      +M.reg.adjBeta.toFixed(3),
      M.regUp ? +M.regUp.beta.toFixed(3) : 0,
      M.regDn ? +M.regDn.beta.toFixed(3) : 0
    ];
    var cols = ['#2563eb', '#6366f1', upHex(), downHex()];
    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      grid: { top: 26, left: 46, right: 20, bottom: 28, containLabel: true },
      xAxis: { type: 'category', data: ['Raw Beta', 'Adjusted Beta', '牛市 Up β', '熊市 Down β'] },
      yAxis: { type: 'value', scale: true },
      series: [{
        type: 'bar', barMaxWidth: 44,
        data: vals.map(function (v, i) { return { value: v, itemStyle: { color: cols[i], borderRadius: [4, 4, 0, 0] } }; }),
        label: { show: true, position: 'top', formatter: function (p) { return p.value.toFixed(2); }, fontSize: 11.5 },
        markLine: { silent: true, symbol: 'none', data: [{ yAxis: 1.0, lineStyle: { color: '#94a3b8', type: 'dashed' } }] }
      }]
    }, true);
  }

  function renderResidChart(M) {
    var ch = getChart('chartResid');
    if (!ch) return;
    var cum = [], run = 0;
    for (var i = 0; i < M.reg.resids.length; i++) {
      run += M.reg.alpha + M.reg.resids[i];
      cum.push(+run.toFixed(2));
    }
    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      legend: { top: 0, data: ['累计特质 Alpha (%)', '单期残差 (%)'] },
      grid: { top: 38, left: 48, right: 44, bottom: 26, containLabel: true },
      xAxis: { type: 'category', data: M.ser.dates, axisLabel: { hideOverlap: true } },
      yAxis: [
        { type: 'value', name: '累计%', scale: true },
        { type: 'value', name: '单期%', splitLine: { show: false } }
      ],
      series: [
        { name: '累计特质 Alpha (%)', type: 'line', data: cum, showSymbol: false, lineStyle: { width: 2.3, color: '#2563eb' }, areaStyle: { color: 'rgba(37,99,235,0.10)' } },
        { name: '单期残差 (%)', type: 'bar', yAxisIndex: 1, data: M.reg.resids.map(function (v) { return +v.toFixed(2); }), itemStyle: { color: 'rgba(217,119,6,0.42)' } }
      ]
    }, true);
  }

  function renderMultiBmChart(M) {
    var ch = getChart('chartMultiBm');
    if (!ch) return;
    var lbls = M.multiBm.map(function (x) { return toSimp(x.item.n); });
    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      legend: { top: 0, data: ['Raw Beta', 'Adjusted Beta', 'R² (%)'] },
      grid: { top: 38, left: 44, right: 44, bottom: 28, containLabel: true },
      xAxis: { type: 'category', data: lbls },
      yAxis: [
        { type: 'value', name: 'Beta' },
        { type: 'value', name: 'R²%', min: 0, max: 100, splitLine: { show: false } }
      ],
      series: [
        { name: 'Raw Beta', type: 'bar', barMaxWidth: 26, itemStyle: { color: '#2563eb', borderRadius: [3, 3, 0, 0] }, data: M.multiBm.map(function (x) { return +x.reg.beta.toFixed(2); }) },
        { name: 'Adjusted Beta', type: 'bar', barMaxWidth: 26, itemStyle: { color: '#6366f1', borderRadius: [3, 3, 0, 0] }, data: M.multiBm.map(function (x) { return +x.reg.adjBeta.toFixed(2); }) },
        { name: 'R² (%)', type: 'line', yAxisIndex: 1, symbolSize: 8, lineStyle: { width: 2.2, color: '#d97706' }, itemStyle: { color: '#d97706' }, data: M.multiBm.map(function (x) { return +(x.reg.r2 * 100).toFixed(1); }) }
      ]
    }, true);
  }

  function exportCsv() {
    var M = state.lastModel;
    if (!M) return;
    var lines = ['Date,BenchRet_Pct,StockRet_Pct,Residual_Pct'];
    for (var i = 0; i < M.ser.dates.length; i++) {
      lines.push([M.ser.dates[i], M.ser.xs[i].toFixed(4), M.ser.ys[i].toFixed(4), M.reg.resids[i].toFixed(4)].join(','));
    }
    var blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'BETA_' + M.sec.c + '_vs_' + M.bm.c + '.csv';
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

  function autoBmForMarket(mkt) {
    if (mkt === 'A') return findIdx('000300.SH');
    if (mkt === 'HK') return findIdx('^HSI');
    return findIdx('^GSPC');
  }

  function setSec(idx, autoBm) {
    if (idx < 0 || !state.meta) return;
    state.secIdx = idx;
    var it = state.meta.items[idx];
    document.getElementById('inpSec').value = it.c + ' · ' + toSimp(it.n) + ' (' + it.m + ')';
    if (autoBm) {
      var bi = autoBmForMarket(it.m);
      if (bi >= 0 && bi !== idx) {
        state.bmIdx = bi;
        var bit = state.meta.items[bi];
        document.getElementById('inpBm').value = bit.c + ' · ' + toSimp(bit.n) + ' (' + bit.m + ')';
      }
    }
    renderAll();
  }

  function setBm(idx) {
    if (idx < 0 || !state.meta) return;
    state.bmIdx = idx;
    var it = state.meta.items[idx];
    document.getElementById('inpBm').value = it.c + ' · ' + toSimp(it.n) + ' (' + it.m + ')';
    renderAll();
  }

  function bindSearch(inpId, ddId, onPick) {
    var inp = document.getElementById(inpId), dd = document.getElementById(ddId);
    function show() {
      var q = (inp.value || '').trim().toLowerCase();
      if (!q || !state.meta) { dd.classList.remove('open'); return; }
      var hits = [];
      for (var i = 0; i < state.meta.items.length && hits.length < 12; i++) {
        var it = state.meta.items[i], nm = toSimp(it.n);
        if ((it.c + ' ' + nm + ' ' + it.n).toLowerCase().indexOf(q) !== -1) hits.push({ idx: i, it: it, nm: nm });
      }
      if (!hits.length) { dd.classList.remove('open'); return; }
      dd.innerHTML = hits.map(function (h) {
        return '<div class="beta-dd-item" data-idx="' + h.idx + '"><span class="beta-dd-code">' + esc(h.it.c) + '</span><span class="beta-dd-mkt">' + esc(h.it.m) + '</span><span>' + esc(h.nm) + '</span></div>';
      }).join('');
      dd.classList.add('open');
    }
    inp.addEventListener('input', show);
    inp.addEventListener('focus', function () { inp.select(); });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        var i = findIdx(inp.value.split('·')[0].trim());
        if (i >= 0) { dd.classList.remove('open'); onPick(i); }
      }
    });
    dd.addEventListener('click', function (e) {
      var el = e.target.closest('.beta-dd-item');
      if (!el) return;
      dd.classList.remove('open');
      onPick(parseInt(el.dataset.idx, 10));
    });
  }

  function bindUI() {
    bindSearch('inpSec', 'ddSec', function (i) { setSec(i, true); });
    bindSearch('inpBm', 'ddBm', function (i) { setBm(i); });
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.beta-leg')) {
        document.getElementById('ddSec').classList.remove('open');
        document.getElementById('ddBm').classList.remove('open');
      }
    });
    document.getElementById('freqSel').addEventListener('change', function (e) { state.freq = e.target.value; renderAll(); });
    document.getElementById('winSel').addEventListener('change', function (e) { state.win = parseInt(e.target.value, 10); renderAll(); });
    document.getElementById('btnExportCsv').addEventListener('click', exportCsv);

    document.getElementById('bmChips').addEventListener('click', function (e) {
      var b = e.target.closest('[data-bm]');
      if (!b) return;
      var i = findIdx(b.dataset.bm);
      if (i >= 0) setBm(i);
    });
    document.getElementById('secChips').addEventListener('click', function (e) {
      var b = e.target.closest('[data-sec]');
      if (!b) return;
      var i = findIdx(b.dataset.sec);
      if (i >= 0) setSec(i, true);
    });
    window.addEventListener('desk-updown-change', renderAll);
    window.addEventListener('hkdesk:colormode', renderAll);
  }

  function init() {
    bindUI();
    var mUrls = ['../hs/data/hs_meta.json', '/tools/hs/data/hs_meta.json'];
    var bUrls = ['../hs/data/hs_prices.bin', '/tools/hs/data/hs_prices.bin'];
    var pMeta = (window.WBFetch && WBFetch.fetchJSON)
      ? WBFetch.fetchJSON(mUrls, { cacheKey: 'hs_meta_v1', timeoutMs: 15000 })
      : fetch(mUrls[0]).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });

    Promise.all([pMeta, fetchArrayBuffer(bUrls)])
      .then(function (res) {
        state.meta = res[0];
        state.prices = new Float32Array(res[1]);
        document.getElementById('asofTxt').textContent =
          '数据截至 ' + (state.meta.asof_date || '') + ' · ' + state.meta.n_items + ' 只标的 · 5Y 回归';
        var qs = new URLSearchParams(location.search);
        var si = findIdx(qs.get('code') || 'NVDA');
        setSec(si >= 0 ? si : 3, true);
        if (qs.get('bm')) {
          var bi = findIdx(qs.get('bm'));
          if (bi >= 0) setBm(bi);
        }
      })
      .catch(function (err) {
        document.getElementById('statsBox').innerHTML =
          '<div class="beta-err">BETA 数据加载失败：' + esc(err && err.message ? err.message : String(err)) + '</div>';
      });
  }

  init();
})();
