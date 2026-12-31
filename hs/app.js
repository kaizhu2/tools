(function () {
  'use strict';

  var state = {
    meta: null,
    prices: null,      // Float32Array [nItems * nDates]
    pes: null,         // Float32Array [nItems * nDates] PIT NTM P/E
    idxA: 0,
    idxB: 1,
    smode: 'ratio',    // 'ratio' | 'logratio' | 'diff' | 'beta'
    win: 156,
    rollZ: 52,
    entryZ: 1.5,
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
    return v.toFixed(d == null ? 3 : d);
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
  function median(a) {
    if (!a.length) return NaN;
    var b = a.slice().sort(function (x, y) { return x - y; });
    var m = Math.floor(b.length / 2);
    return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
  }

  /* ---- OU Half-Life & Dickey-Fuller t-stat: ΔS_t = a + b * S_{t-1} + e_t ---- */
  function calcMeanReversion(s) {
    var n = s.length - 1;
    if (n < 15) return { halfLife: NaN, adfT: NaN, lambda: NaN };
    var xs = [], ys = [];
    for (var t = 1; t < s.length; t++) {
      xs.push(s[t - 1]);
      ys.push(s[t] - s[t - 1]);
    }
    var mx = mean(xs), my = mean(ys);
    var sxx = 0, sxy = 0;
    for (var i = 0; i < n; i++) {
      var dx = xs[i] - mx;
      sxx += dx * dx;
      sxy += dx * (ys[i] - my);
    }
    if (sxx <= 1e-12) return { halfLife: NaN, adfT: NaN, lambda: NaN };
    var b = sxy / sxx;
    var a = my - b * mx;
    var sse = 0;
    for (var i = 0; i < n; i++) {
      var r = ys[i] - (a + b * xs[i]);
      sse += r * r;
    }
    var seB = Math.sqrt((sse / Math.max(1, n - 2)) / sxx);
    var adfT = seB > 1e-12 ? (b / seB) : NaN;
    var halfLife = (b < -1e-5 && (1 + b) > 0) ? (-Math.log(2) / Math.log(1 + b)) : NaN;
    return { halfLife: halfLife, adfT: adfT, lambda: b };
  }

  /* ---- Build Historical Spread Model ---- */
  function buildModel() {
    if (!state.meta || !state.prices) return null;
    var nD = state.meta.n_dates;
    var datesAll = state.meta.dates;
    var baseA = state.idxA * nD, baseB = state.idxB * nD;

    // Gather overlapping valid observations within selected window
    var startIdx = Math.max(0, nD - state.win);
    var dates = [], pA = [], pB = [];
    for (var t = startIdx; t < nD; t++) {
      var a = state.prices[baseA + t], b = state.prices[baseB + t];
      if (isFinite(a) && isFinite(b) && a > 0 && b > 0) {
        dates.push(datesAll[t]);
        pA.push(a);
        pB.push(b);
      }
    }
    if (dates.length < 12) return null;

    // Weekly returns & OLS Beta (rA on rB)
    var rA = [], rB = [];
    for (var i = 1; i < dates.length; i++) {
      rA.push(pA[i] / pA[i - 1] - 1);
      rB.push(pB[i] / pB[i - 1] - 1);
    }
    var mA = mean(rA), mB = mean(rB), saa = 0, sbb = 0, sab = 0;
    for (var i = 0; i < rA.length; i++) {
      var da = rA[i] - mA, db = rB[i] - mB;
      saa += da * da; sbb += db * db; sab += da * db;
    }
    var corr = Math.sqrt(saa * sbb) > 1e-12 ? sab / Math.sqrt(saa * sbb) : NaN;
    var beta = sbb > 1e-12 ? sab / sbb : 1.0;
    var r2 = isFinite(corr) ? corr * corr : NaN;

    // Construct Spread series
    var spread = [];
    var betaScale = beta * (pA[0] / pB[0]);
    for (var i = 0; i < dates.length; i++) {
      if (state.smode === 'ratio') spread.push(pA[i] / pB[i]);
      else if (state.smode === 'logratio') spread.push(Math.log(pA[i] / pB[i]));
      else if (state.smode === 'diff') spread.push(pA[i] - pB[i]);
      else spread.push(pA[i] - betaScale * pB[i]);
    }

    var mu = mean(spread), sd = std(spread), med = median(spread);
    var last = spread[spread.length - 1];
    var zCur = sd > 1e-12 ? (last - mu) / sd : NaN;

    var hi = -Infinity, lo = Infinity, hiDt = '', loDt = '';
    var leCnt = 0;
    for (var i = 0; i < spread.length; i++) {
      if (spread[i] > hi) { hi = spread[i]; hiDt = dates[i]; }
      if (spread[i] < lo) { lo = spread[i]; loDt = dates[i]; }
      if (spread[i] <= last) leCnt++;
    }
    var pctRank = (leCnt / spread.length) * 100.0;
    var mr = calcMeanReversion(spread);

    // Rolling Z-Score (strict PIT: window ending at t)
    var rzWin = Math.min(state.rollZ, Math.max(12, Math.floor(spread.length * 0.7)));
    var rollZ = spread.map(function (v, i) {
      if (i < rzWin - 1) return null;
      var sl = spread.slice(i - rzWin + 1, i + 1);
      var m = mean(sl), s = std(sl);
      return s > 1e-12 ? +((v - m) / s).toFixed(3) : 0;
    });

    // Strict PIT Mean-Reversion Pairs Backtest (signal at t -> position held t -> t+1)
    // Position: +1 = Long A / Short B (when Z <= -entryZ), -1 = Short A / Long B (when Z >= +entryZ), 0 = flat when crossing 0
    var pos = 0;
    var btNav = [100.0];
    var btRets = [];
    var trades = 0, wins = 0, curTrNav = 1.0;
    var hedgeW = Math.min(2.0, Math.max(0.5, Math.abs(beta)));

    for (var i = 1; i < dates.length; i++) {
      // Realize return from previous week's position
      var retPair = 0;
      if (pos !== 0) {
        // Notional-normalized pair return: (rA - beta*rB) / (1 + |beta|)
        retPair = pos * (rA[i - 1] - hedgeW * rB[i - 1]) / (1.0 + hedgeW);
      }
      btRets.push(retPair);
      var nextNav = btNav[btNav.length - 1] * (1 + retPair);
      btNav.push(+nextNav.toFixed(2));
      if (pos !== 0) curTrNav *= (1 + retPair);

      // Update signal at end of week i for week i+1
      var z = rollZ[i];
      if (z != null) {
        if (pos === 0) {
          if (z <= -state.entryZ) { pos = 1; curTrNav = 1.0; }
          else if (z >= state.entryZ) { pos = -1; curTrNav = 1.0; }
        } else if ((pos === 1 && z >= 0) || (pos === -1 && z <= 0)) {
          trades++;
          if (curTrNav > 1.0) wins++;
          pos = 0;
          curTrNav = 1.0;
        }
      }
    }
    var btTot = btNav[btNav.length - 1] - 100.0;
    var btMu = mean(btRets), btSd = std(btRets);
    var btSh = btSd > 1e-9 ? (btMu / btSd) * Math.sqrt(52) : NaN;
    var peak = 100, btMdd = 0;
    for (var i = 0; i < btNav.length; i++) {
      if (btNav[i] > peak) peak = btNav[i];
      var dd = (btNav[i] / peak - 1) * 100;
      if (dd < btMdd) btMdd = dd;
    }

    return {
      itemA: state.meta.items[state.idxA],
      itemB: state.meta.items[state.idxB],
      dates: dates, pA: pA, pB: pB, spread: spread,
      last: last, mu: mu, sd: sd, med: med, zCur: zCur,
      hi: hi, lo: lo, hiDt: hiDt, loDt: loDt, pctRank: pctRank,
      corr: corr, beta: beta, r2: r2, betaScale: betaScale,
      mr: mr, rollZ: rollZ, rzWin: rzWin,
      btNav: btNav, btTot: btTot, btSh: btSh, btMdd: btMdd,
      trades: trades, winRate: trades ? (wins / trades) * 100 : NaN
    };
  }

  function renderAll() {
    var M = buildModel();
    state.lastModel = M;
    if (!M) {
      document.getElementById('statsBox').innerHTML = '<div class="hs-err">两只标的重叠交易周不足 12 周，请更换标的或扩大区间。</div>';
      return;
    }
    renderKpis(M);
    renderStatsBox(M);
    renderMainChart(M);
    renderRollZChart(M);
    renderLegsChart(M);
    renderDistChart(M);
    renderValSpreadChart(M);
    renderBacktestChart(M);
  }

  function spreadLabel(M) {
    var a = toSimp(M.itemA.n), b = toSimp(M.itemB.n);
    if (state.smode === 'ratio') return a + ' / ' + b + ' (比值)';
    if (state.smode === 'logratio') return 'ln(' + a + ' / ' + b + ')';
    if (state.smode === 'diff') return a + ' − ' + b + ' (绝对价差)';
    return a + ' − ' + M.betaScale.toFixed(2) + '×' + b + ' (Beta中性)';
  }

  function renderKpis(M) {
    var zSig = !isFinite(M.zCur) ? '—' : (M.zCur >= 1.5 ? '显著偏高 (空A多B区间)' : (M.zCur <= -1.5 ? '显著偏低 (多A空B区间)' : '均衡通道内'));
    var zCls = !isFinite(M.zCur) ? '' : (Math.abs(M.zCur) >= 1.5 ? 'val-down' : '');
    var coint = isFinite(M.mr.adfT) && M.mr.adfT < -2.86 ? '统计显著协整 (95%)' : (isFinite(M.mr.adfT) && M.mr.adfT < -2.57 ? '弱协整 (90%)' : '非显著平稳');
    var retA = (M.pA[M.pA.length - 1] / M.pA[0] - 1) * 100;
    var retB = (M.pB[M.pB.length - 1] / M.pB[0] - 1) * 100;

    document.getElementById('kpiStrip').innerHTML =
      '<div class="hs-kpi">' +
        '<div class="hs-kpi-lbl">最新价差 / 比值 (Last)</div>' +
        '<div class="hs-kpi-val">' + fmtN(M.last, 4) + '</div>' +
        '<div class="hs-kpi-sub">均值 ' + fmtN(M.mu, 4) + ' · 中位数 ' + fmtN(M.med, 4) + '</div>' +
      '</div>' +
      '<div class="hs-kpi">' +
        '<div class="hs-kpi-lbl">区间 Z-Score &amp; 历史分位</div>' +
        '<div class="hs-kpi-val ' + zCls + '">' + (isFinite(M.zCur) ? (M.zCur >= 0 ? '+' : '') + M.zCur.toFixed(2) + 'σ' : '—') + ' <span style="font-size:13px;color:var(--ink3)">(' + M.pctRank.toFixed(0) + '%)</span></div>' +
        '<div class="hs-kpi-sub">' + zSig + '</div>' +
      '</div>' +
      '<div class="hs-kpi">' +
        '<div class="hs-kpi-lbl">OU 均值回归半衰期 (Half-Life)</div>' +
        '<div class="hs-kpi-val">' + (isFinite(M.mr.halfLife) && M.mr.halfLife < 500 ? M.mr.halfLife.toFixed(1) + ' 周' : '发散') + '</div>' +
        '<div class="hs-kpi-sub">ADF t = ' + fmtN(M.mr.adfT, 2) + ' · ' + coint + '</div>' +
      '</div>' +
      '<div class="hs-kpi">' +
        '<div class="hs-kpi-lbl">收益率相关性 ρ &amp; 对冲 Beta</div>' +
        '<div class="hs-kpi-val">' + (isFinite(M.corr) ? (M.corr >= 0 ? '+' : '') + M.corr.toFixed(2) : '—') + ' <span style="font-size:13px;color:var(--ink3)">/ β ' + fmtN(M.beta, 2) + '</span></div>' +
        '<div class="hs-kpi-sub">R² = ' + (isFinite(M.r2) ? (M.r2 * 100).toFixed(1) + '%' : '—') + ' · 重叠 ' + M.dates.length + ' 周</div>' +
      '</div>' +
      '<div class="hs-kpi">' +
        '<div class="hs-kpi-lbl">区间累计表现 (A vs B)</div>' +
        '<div class="hs-kpi-val">' + fmtPct(retA, true) + ' <span style="font-size:12.5px;color:var(--ink3)">vs ' + fmtPct(retB, true) + '</span></div>' +
        '<div class="hs-kpi-sub">相对超额 ' + fmtPct(retA - retB, true) + '</div>' +
      '</div>' +
      '<div class="hs-kpi">' +
        '<div class="hs-kpi-lbl">Z-Score 配对回测 (±' + state.entryZ.toFixed(1) + 'σ)</div>' +
        '<div class="hs-kpi-val ' + (M.btTot >= 0 ? 'val-up' : 'val-down') + '">' + fmtPct(M.btTot, true) + '</div>' +
        '<div class="hs-kpi-sub">Sharpe ' + fmtN(M.btSh, 2) + ' · ' + M.trades + ' 笔 · 胜率 ' + (isFinite(M.winRate) ? M.winRate.toFixed(0) + '%' : '—') + '</div>' +
      '</div>';
  }

  function renderStatsBox(M) {
    var rows = [
      ['最新值 (Last)', fmtN(M.last, 4)],
      ['均值 (Mean)', fmtN(M.mu, 4)],
      ['中位数 (Median)', fmtN(M.med, 4)],
      ['标准差 (Std Dev)', fmtN(M.sd, 4)],
      ['当前 Z-Score', isFinite(M.zCur) ? (M.zCur >= 0 ? '+' : '') + M.zCur.toFixed(2) + 'σ' : '—'],
      ['历史分位数', M.pctRank.toFixed(1) + '%'],
      ['+1σ / +2σ 上轨', fmtN(M.mu + M.sd, 3) + ' / ' + fmtN(M.mu + 2 * M.sd, 3)],
      ['−1σ / −2σ 下轨', fmtN(M.mu - M.sd, 3) + ' / ' + fmtN(M.mu - 2 * M.sd, 3)],
      ['区间最高 (High)', fmtN(M.hi, 4) + ' (' + M.hiDt.slice(2) + ')'],
      ['区间最低 (Low)', fmtN(M.lo, 4) + ' (' + M.loDt.slice(2) + ')'],
      ['回归半衰期', isFinite(M.mr.halfLife) && M.mr.halfLife < 500 ? M.mr.halfLife.toFixed(1) + ' 周' : '非均值回归'],
      ['ADF 检验 t 值', fmtN(M.mr.adfT, 2)],
      ['样本区间', M.dates[0] + ' ~ ' + M.dates[M.dates.length - 1]]
    ];
    document.getElementById('statsBox').innerHTML =
      '<div class="hs-stats-hd">BBG HS 统计摘要 (Statistics)</div>' +
      rows.map(function (r) {
        return '<div class="hs-stat-row"><span class="hs-stat-k">' + r[0] + '</span><span class="hs-stat-v">' + r[1] + '</span></div>';
      }).join('');
  }

  function renderMainChart(M) {
    document.getElementById('heroSub').textContent = spreadLabel(M) + ' · ' + M.dates[0] + ' 至 ' + M.dates[M.dates.length - 1];
    var ch = getChart('chartSpreadMain');
    if (!ch) return;
    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      legend: { top: 0, type: 'scroll', data: ['价差/比值', '均值 Mean', '+1σ', '−1σ', '+2σ', '−2σ'] },
      grid: { top: 38, left: 56, right: 24, bottom: 48, containLabel: true },
      dataZoom: [{ type: 'slider', height: 18, bottom: 6, start: 0, end: 100 }],
      xAxis: { type: 'category', data: M.dates, axisLabel: { hideOverlap: true } },
      yAxis: { type: 'value', scale: true },
      series: [
        { name: '价差/比值', type: 'line', data: M.spread.map(function (v) { return +v.toFixed(4); }), showSymbol: false, lineStyle: { width: 2.3, color: '#2563eb' }, itemStyle: { color: '#2563eb' }, z: 4 },
        { name: '均值 Mean', type: 'line', data: M.dates.map(function () { return +M.mu.toFixed(4); }), showSymbol: false, lineStyle: { width: 1.5, type: 'dashed', color: '#d97706' }, itemStyle: { color: '#d97706' } },
        { name: '+1σ', type: 'line', data: M.dates.map(function () { return +(M.mu + M.sd).toFixed(4); }), showSymbol: false, lineStyle: { width: 1.1, type: 'dotted', color: '#64748b' }, itemStyle: { color: '#64748b' } },
        { name: '−1σ', type: 'line', data: M.dates.map(function () { return +(M.mu - M.sd).toFixed(4); }), showSymbol: false, lineStyle: { width: 1.1, type: 'dotted', color: '#64748b' }, itemStyle: { color: '#64748b' } },
        { name: '+2σ', type: 'line', data: M.dates.map(function () { return +(M.mu + 2 * M.sd).toFixed(4); }), showSymbol: false, lineStyle: { width: 1.1, type: 'dashed', color: '#dc2626' }, itemStyle: { color: '#dc2626' } },
        { name: '−2σ', type: 'line', data: M.dates.map(function () { return +(M.mu - 2 * M.sd).toFixed(4); }), showSymbol: false, lineStyle: { width: 1.1, type: 'dashed', color: '#16a34a' }, itemStyle: { color: '#16a34a' } }
      ]
    }, true);
  }

  function renderRollZChart(M) {
    var ch = getChart('chartRollZ');
    if (!ch) return;
    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      grid: { top: 28, left: 44, right: 20, bottom: 28, containLabel: true },
      xAxis: { type: 'category', data: M.dates, axisLabel: { hideOverlap: true } },
      yAxis: { type: 'value', min: -3.5, max: 3.5 },
      series: [{
        name: M.rzWin + 'W 滚动 Z',
        type: 'line',
        data: M.rollZ,
        showSymbol: false,
        lineStyle: { width: 2, color: '#2563eb' },
        areaStyle: { color: 'rgba(37,99,235,0.10)' },
        markLine: {
          silent: true, symbol: 'none',
          data: [
            { yAxis: 0, lineStyle: { color: '#64748b', type: 'solid', width: 1 } },
            { yAxis: state.entryZ, lineStyle: { color: '#dc2626', type: 'dashed' } },
            { yAxis: -state.entryZ, lineStyle: { color: '#16a34a', type: 'dashed' } },
            { yAxis: 2.0, lineStyle: { color: '#991b1b', type: 'dotted' } },
            { yAxis: -2.0, lineStyle: { color: '#166534', type: 'dotted' } }
          ]
        }
      }]
    }, true);
  }

  function renderLegsChart(M) {
    var ch = getChart('chartLegs');
    if (!ch) return;
    var nA = M.pA.map(function (v) { return +((v / M.pA[0]) * 100).toFixed(2); });
    var nB = M.pB.map(function (v) { return +((v / M.pB[0]) * 100).toFixed(2); });
    var nmA = toSimp(M.itemA.n) + ' (' + M.itemA.c + ')';
    var nmB = toSimp(M.itemB.n) + ' (' + M.itemB.c + ')';
    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      legend: { top: 0, type: 'scroll', data: [nmA, nmB] },
      grid: { top: 38, left: 48, right: 20, bottom: 28, containLabel: true },
      xAxis: { type: 'category', data: M.dates, axisLabel: { hideOverlap: true } },
      yAxis: { type: 'value', scale: true },
      series: [
        { name: nmA, type: 'line', data: nA, showSymbol: false, lineStyle: { width: 2.2, color: '#2563eb' }, itemStyle: { color: '#2563eb' } },
        { name: nmB, type: 'line', data: nB, showSymbol: false, lineStyle: { width: 2.0, color: '#0d9488' }, itemStyle: { color: '#0d9488' } }
      ]
    }, true);
  }

  function renderDistChart(M) {
    var ch = getChart('chartDist');
    if (!ch) return;
    var bins = 18;
    var span = Math.max(1e-9, M.hi - M.lo);
    var step = span / bins;
    var counts = new Array(bins).fill(0);
    var labels = [];
    for (var b = 0; b < bins; b++) labels.push((M.lo + (b + 0.5) * step).toFixed(3));
    var curBin = Math.min(bins - 1, Math.max(0, Math.floor((M.last - M.lo) / step)));
    M.spread.forEach(function (v) {
      var idx = Math.min(bins - 1, Math.max(0, Math.floor((v - M.lo) / step)));
      counts[idx]++;
    });
    document.getElementById('distNote').textContent = '当前位于第 ' + M.pctRank.toFixed(0) + '% 分位（橙柱为当前所处区间）';

    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      grid: { top: 24, left: 42, right: 20, bottom: 32, containLabel: true },
      xAxis: { type: 'category', data: labels, axisLabel: { rotate: 30, hideOverlap: true, fontSize: 10.5 } },
      yAxis: { type: 'value', name: '周数' },
      series: [{
        name: '出现频次', type: 'bar',
        data: counts.map(function (c, b) {
          return { value: c, itemStyle: { color: b === curBin ? '#d97706' : '#3b82f6', borderRadius: [3, 3, 0, 0] } };
        })
      }]
    }, true);
  }


  function renderValSpreadChart(M) {
    var sub = document.getElementById('valSub');
    var el = document.getElementById('chartValSpread');
    if (!sub || !el || !state.pes) return;
    var ch = getChart('chartValSpread');
    var nD = state.meta.n_dates;
    var datesAll = state.meta.dates;
    var baseA = state.idxA * nD, baseB = state.idxB * nD;
    var startIdx = Math.max(0, nD - state.win);
    var dts = [], pxRat = [], peRat = [];
    for (var t = startIdx; t < nD; t++) {
      var pA = state.prices[baseA + t], pB = state.prices[baseB + t];
      var eA = state.pes[baseA + t], eB = state.pes[baseB + t];
      if (isFinite(pA) && isFinite(pB) && pB > 0 && isFinite(eA) && isFinite(eB) && eB > 0) {
        dts.push(datesAll[t]);
        pxRat.push(pA / pB);
        peRat.push(eA / eB);
      }
    }
    if (dts.length < 12) {
      sub.textContent = '当前配对缺少足够的 5Y PIT NTM P/E 重叠数据（指数或无一致预期标的）';
      if (ch) ch.clear();
      return;
    }
    var curPeR = peRat[peRat.length - 1];
    var muPe = mean(peRat), sdPe = std(peRat);
    var zPe = sdPe > 1e-6 ? (curPeR - muPe) / sdPe : NaN;
    sub.textContent =
      '当前 P/E 比值: ' + curPeR.toFixed(2) + 'x (均值 ' + muPe.toFixed(2) + 'x · Z = ' +
      (isFinite(zPe) ? (zPe >= 0 ? '+' : '') + zPe.toFixed(2) + 'σ' : '—') + ') · 起点归一化 = 100';

    var nPx = pxRat.map(function (v) { return +((v / pxRat[0]) * 100).toFixed(2); });
    var nPe = peRat.map(function (v) { return +((v / peRat[0]) * 100).toFixed(2); });
    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      legend: { top: 0, data: ['价格比值 (A/B 归一)', '相对估值比值 (PE_A/PE_B 归一)'] },
      grid: { top: 38, left: 48, right: 20, bottom: 26, containLabel: true },
      xAxis: { type: 'category', data: dts, axisLabel: { hideOverlap: true } },
      yAxis: { type: 'value', scale: true },
      series: [
        { name: '价格比值 (A/B 归一)', type: 'line', data: nPx, showSymbol: false, lineStyle: { width: 2.3, color: '#2563eb' }, itemStyle: { color: '#2563eb' } },
        { name: '相对估值比值 (PE_A/PE_B 归一)', type: 'line', data: nPe, showSymbol: false, lineStyle: { width: 2.2, type: 'dashed', color: '#d97706' }, itemStyle: { color: '#d97706' } }
      ]
    }, true);
  }

  function renderBacktestChart(M) {
    document.getElementById('btStrip').innerHTML =
      '<span>累计收益: <b class="' + (M.btTot >= 0 ? 'val-up' : 'val-down') + '">' + fmtPct(M.btTot, true) + '</b></span>' +
      '<span>年化 Sharpe: <b>' + fmtN(M.btSh, 2) + '</b></span>' +
      '<span>最大回撤: <b class="val-down">' + fmtPct(M.btMdd, false) + '</b></span>' +
      '<span>平仓笔数: <b>' + M.trades + '</b></span>' +
      '<span>胜率: <b>' + (isFinite(M.winRate) ? M.winRate.toFixed(0) + '%' : '—') + '</b></span>';

    var ch = getChart('chartBacktest');
    if (!ch) return;
    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      grid: { top: 20, left: 48, right: 20, bottom: 26, containLabel: true },
      xAxis: { type: 'category', data: M.dates, axisLabel: { hideOverlap: true } },
      yAxis: { type: 'value', scale: true },
      series: [{
        name: '配对策略净值',
        type: 'line',
        data: M.btNav,
        showSymbol: false,
        lineStyle: { width: 2.3, color: M.btTot >= 0 ? upHex() : downHex() },
        areaStyle: { color: M.btTot >= 0 ? 'rgba(18,135,74,0.10)' : 'rgba(200,54,43,0.10)' },
        markLine: { silent: true, symbol: 'none', data: [{ yAxis: 100, lineStyle: { color: '#94a3b8', type: 'dashed' } }] }
      }]
    }, true);
  }

  function exportCsv() {
    var M = state.lastModel;
    if (!M) return;
    var lines = ['Date,PriceA,PriceB,Spread,RollingZ,BacktestNAV'];
    for (var i = 0; i < M.dates.length; i++) {
      lines.push([M.dates[i], M.pA[i].toFixed(3), M.pB[i].toFixed(3), M.spread[i].toFixed(5), M.rollZ[i] == null ? '' : M.rollZ[i], M.btNav[i]].join(','));
    }
    var blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'HS_' + M.itemA.c + '_vs_' + M.itemB.c + '.csv';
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

  function setLeg(which, idx) {
    if (idx < 0 || !state.meta) return;
    if (which === 'A') state.idxA = idx; else state.idxB = idx;
    var it = state.meta.items[idx];
    document.getElementById(which === 'A' ? 'inpA' : 'inpB').value = it.c + ' · ' + toSimp(it.n) + ' (' + it.m + ')';
    try {
      var u = new URL(location.href);
      u.searchParams.set('a', state.meta.items[state.idxA].c);
      u.searchParams.set('b', state.meta.items[state.idxB].c);
      history.replaceState(null, '', u.toString());
    } catch (e) {}
    renderAll();
  }

  function bindLegSearch(which) {
    var inp = document.getElementById(which === 'A' ? 'inpA' : 'inpB');
    var dd = document.getElementById(which === 'A' ? 'ddA' : 'ddB');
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
        return '<div class="hs-dd-item" data-idx="' + h.idx + '"><span class="hs-dd-code">' + esc(h.it.c) + '</span><span class="hs-dd-mkt">' + esc(h.it.m) + '</span><span>' + esc(h.nm) + '</span></div>';
      }).join('');
      dd.classList.add('open');
    }
    inp.addEventListener('input', show);
    inp.addEventListener('focus', function () { inp.select(); });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        var i = findIdx(inp.value.split('·')[0].trim());
        if (i >= 0) { dd.classList.remove('open'); setLeg(which, i); }
      }
    });
    dd.addEventListener('click', function (e) {
      var el = e.target.closest('.hs-dd-item');
      if (!el) return;
      dd.classList.remove('open');
      setLeg(which, parseInt(el.dataset.idx, 10));
    });
  }

  function bindUI() {
    bindLegSearch('A');
    bindLegSearch('B');
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.hs-leg')) {
        document.getElementById('ddA').classList.remove('open');
        document.getElementById('ddB').classList.remove('open');
      }
    });
    document.getElementById('btnSwap').addEventListener('click', function () {
      var tmp = state.idxA;
      setLeg('A', state.idxB);
      setLeg('B', tmp);
    });
    document.getElementById('spreadModeSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-smode]');
      if (!b) return;
      state.smode = b.dataset.smode;
      this.querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x === b); });
      renderAll();
    });
    document.getElementById('winSel').addEventListener('change', function (e) { state.win = parseInt(e.target.value, 10); renderAll(); });
    document.getElementById('rollZSel').addEventListener('change', function (e) { state.rollZ = parseInt(e.target.value, 10); renderAll(); });
    document.getElementById('entryZSel').addEventListener('change', function (e) { state.entryZ = parseFloat(e.target.value); renderAll(); });
    document.getElementById('btnExportCsv').addEventListener('click', exportCsv);

    document.getElementById('presetChips').addEventListener('click', function (e) {
      var b = e.target.closest('.hs-chip');
      if (!b) return;
      var iA = findIdx(b.dataset.a), iB = findIdx(b.dataset.b);
      if (iA >= 0 && iB >= 0) {
        state.idxA = iA; state.idxB = iB;
        setLeg('A', iA); setLeg('B', iB);
      }
    });
    window.addEventListener('desk-updown-change', renderAll);
    window.addEventListener('hkdesk:colormode', renderAll);
  }

  function init() {
    bindUI();
    var mUrls = ['./data/hs_meta.json', '/tools/hs/data/hs_meta.json', '../hs/data/hs_meta.json'];
    var bUrls = ['./data/hs_prices.bin', '/tools/hs/data/hs_prices.bin', '../hs/data/hs_prices.bin'];
    var pMeta = (window.WBFetch && WBFetch.fetchJSON)
      ? WBFetch.fetchJSON(mUrls, { cacheKey: 'hs_meta_v1', timeoutMs: 15000 })
      : fetch(mUrls[0]).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });

    var pPe = fetchArrayBuffer(['./data/hs_pe.bin', '/tools/hs/data/hs_pe.bin', '../hs/data/hs_pe.bin']).catch(function () { return null; });
    Promise.all([pMeta, fetchArrayBuffer(bUrls), pPe])
      .then(function (res) {
        state.meta = res[0];
        state.prices = new Float32Array(res[1]);
        state.pes = res[2] ? new Float32Array(res[2]) : null;
        document.getElementById('asofTxt').textContent =
          '数据截至 ' + (state.meta.asof_date || '') + ' · ' + state.meta.n_items + ' 只标的 · 5Y 周频';
        var qs = new URLSearchParams(location.search);
        var iA = findIdx(qs.get('a') || '00700');
        var iB = findIdx(qs.get('b') || '09988');
        state.idxA = iA >= 0 ? iA : 0;
        state.idxB = iB >= 0 ? iB : 1;
        setLeg('A', state.idxA);
        setLeg('B', state.idxB);
      })
      .catch(function (err) {
        document.getElementById('statsBox').innerHTML =
          '<div class="hs-err">HS 数据加载失败：' + esc(err && err.message ? err.message : String(err)) + '</div>';
      });
  }

  init();
})();
