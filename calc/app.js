(function () {
  'use strict';

  var state = {
    tab: 'opt',
    optStrat: 'call',
    greekMode: 'dg'
  };

  function isDark() {
    return document.documentElement.getAttribute('data-theme') === 'dark';
  }
  function getChart(id) {
    var el = document.getElementById(id);
    if (!el || typeof echarts === 'undefined') return null;
    return echarts.getInstanceByDom(el) || echarts.init(el);
  }
  function fmt(v, d, suf) {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    return v.toFixed(d) + (suf || '');
  }
  function fmtSgn(v, d, suf) {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    return (v >= 0 ? '+' : '') + v.toFixed(d) + (suf || '');
  }

  // Standard Normal PDF & CDF (Abramowitz & Stegun)
  function normPdf(x) {
    return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
  }
  function normCdf(x) {
    var t = 1 / (1 + 0.2316419 * Math.abs(x));
    var d = 0.3989422804014327 * Math.exp(-x * x / 2);
    var p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    return x > 0 ? 1 - p : p;
  }

  function bsm(S, K, T, r, sig, isCall) {
    if (T <= 1e-6) {
      var intr = isCall ? Math.max(0, S - K) : Math.max(0, K - S);
      return { px: intr, delta: isCall ? (S > K ? 1 : 0) : (S < K ? -1 : 0), gamma: 0, theta: 0, vega: 0, rho: 0 };
    }
    var sqT = Math.sqrt(T);
    var d1 = (Math.log(S / K) + (r + 0.5 * sig * sig) * T) / (sig * sqT);
    var d2 = d1 - sig * sqT;
    var nd1 = normPdf(d1);
    var px = isCall
      ? S * normCdf(d1) - K * Math.exp(-r * T) * normCdf(d2)
      : K * Math.exp(-r * T) * normCdf(-d2) - S * normCdf(-d1);
    var delta = isCall ? normCdf(d1) : normCdf(d1) - 1;
    var gamma = nd1 / (S * sig * sqT);
    var theta = (-(S * nd1 * sig) / (2 * sqT) + (isCall ? -r * K * Math.exp(-r * T) * normCdf(d2) : r * K * Math.exp(-r * T) * normCdf(-d2))) / 365.0;
    var vega = S * nd1 * sqT / 100.0;
    var rho = (isCall ? K * T * Math.exp(-r * T) * normCdf(d2) : -K * T * Math.exp(-r * T) * normCdf(-d2)) / 100.0;
    return { px: px, delta: delta, gamma: gamma, theta: theta, vega: vega, rho: rho };
  }

  function evalStrat(S, K, T, r, sig, strat) {
    var c1 = bsm(S, K, T, r, sig, true);
    var p1 = bsm(S, K, T, r, sig, false);
    if (strat === 'call') return c1;
    if (strat === 'put') return p1;
    if (strat === 'straddle') {
      return { px: c1.px + p1.px, delta: c1.delta + p1.delta, gamma: c1.gamma + p1.gamma, theta: c1.theta + p1.theta, vega: c1.vega + p1.vega, rho: c1.rho + p1.rho };
    }
    if (strat === 'bullcall') {
      var c2 = bsm(S, K * 1.15, T, r, sig, true);
      return { px: c1.px - c2.px, delta: c1.delta - c2.delta, gamma: c1.gamma - c2.gamma, theta: c1.theta - c2.theta, vega: c1.vega - c2.vega, rho: c1.rho - c2.rho };
    }
    // Covered Call: Long Stock (S) - Short Call (K)
    return { px: S - c1.px, delta: 1 - c1.delta, gamma: -c1.gamma, theta: -c1.theta, vega: -c1.vega, rho: -c1.rho };
  }

  function renderOpt() {
    var S = parseFloat(document.getElementById('optS').value);
    var K = parseFloat(document.getElementById('optK').value);
    var iv = parseFloat(document.getElementById('optIv').value) / 100.0;
    var days = parseFloat(document.getElementById('optT').value);
    var r = parseFloat(document.getElementById('optR').value) / 100.0;
    var T = days / 365.0;

    document.getElementById('vOptS').textContent = S;
    document.getElementById('vOptK').textContent = K;
    document.getElementById('vOptIv').textContent = (iv * 100).toFixed(0) + '%';
    document.getElementById('vOptT').textContent = days + ' 天';
    document.getElementById('vOptR').textContent = (r * 100).toFixed(2) + '%';

    var cur = evalStrat(S, K, T, r, iv, state.optStrat);
    var cards = [
      { l: '策略理论价格 / 成本', v: '$' + fmt(cur.px, 2, ''), s: '隐含 1σ 波动 ±' + fmt(S * iv * Math.sqrt(T), 1, '') },
      { l: 'Delta (Δ)', v: fmtSgn(cur.delta, 3, ''), s: '标的涨 $1 理论盈亏' },
      { l: 'Gamma (Γ)', v: fmt(cur.gamma, 4, ''), s: 'Delta 加速曲率' },
      { l: 'Theta (Θ / 日)', v: fmtSgn(cur.theta, 3, ''), s: '每日时间价值损耗' },
      { l: 'Vega (ν / 1%IV)', v: fmtSgn(cur.vega, 3, ''), s: 'IV 涨 1pt 理论盈亏' },
      { l: 'Rho (ρ / 1%r)', v: fmtSgn(cur.rho, 3, ''), s: '利率涨 1% 理论盈亏' }
    ];
    document.getElementById('optKpis').innerHTML = cards.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv">' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

    var xs = [], pnlNow = [], pnlExp = [], dArr = [], gArr = [], tArr = [], vArr = [];
    for (var i = 0; i <= 40; i++) {
      var sVal = Number((S * (0.6 + 0.8 * i / 40)).toFixed(1));
      xs.push(sVal);
      var stNow = evalStrat(sVal, K, T, r, iv, state.optStrat);
      var stExp = evalStrat(sVal, K, 0, r, iv, state.optStrat);
      pnlNow.push(Number((stNow.px - cur.px).toFixed(2)));
      pnlExp.push(Number((stExp.px - cur.px).toFixed(2)));
      dArr.push(Number(stNow.delta.toFixed(3)));
      gArr.push(Number(stNow.gamma.toFixed(4)));
      tArr.push(Number(stNow.theta.toFixed(3)));
      vArr.push(Number(stNow.vega.toFixed(3)));
    }

    var ch1 = getChart('chartOptPnl');
    if (ch1) {
      ch1.setOption({
        animationDuration: 180,
        tooltip: { trigger: 'axis' },
        legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
        grid: { left: 48, right: 20, top: 34, bottom: 28 },
        xAxis: { type: 'category', data: xs, axisLabel: { color: ink, fontSize: 10.5 } },
        yAxis: { type: 'value', axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
        series: [
          { name: '到期日 PnL', type: 'line', data: pnlExp, symbol: 'none', lineStyle: { width: 2.4, color: '#2b5f8a' }, markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: '#94a3b8' }, data: [{ yAxis: 0 }] } },
          { name: '当前理论 PnL (T=' + days + 'd)', type: 'line', data: pnlNow, smooth: true, symbol: 'none', lineStyle: { width: 2.2, color: '#059669' } }
        ]
      }, true);
    }

    var ch2 = getChart('chartOptGreeks');
    if (ch2) {
      var isDG = state.greekMode === 'dg';
      ch2.setOption({
        animationDuration: 180,
        tooltip: { trigger: 'axis' },
        legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
        grid: { left: 48, right: 48, top: 34, bottom: 28 },
        xAxis: { type: 'category', data: xs, axisLabel: { color: ink, fontSize: 10.5 } },
        yAxis: [
          { type: 'value', name: isDG ? 'Delta' : 'Theta', nameTextStyle: { color: ink, fontSize: 10 }, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
          { type: 'value', name: isDG ? 'Gamma' : 'Vega', nameTextStyle: { color: ink, fontSize: 10 }, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { show: false } }
        ],
        series: [
          { name: isDG ? 'Delta' : 'Theta (/日)', type: 'line', yAxisIndex: 0, data: isDG ? dArr : tArr, smooth: true, symbol: 'none', lineStyle: { width: 2.3, color: '#7c3aed' } },
          { name: isDG ? 'Gamma' : 'Vega (/1%IV)', type: 'line', yAxisIndex: 1, data: isDG ? gArr : vArr, smooth: true, symbol: 'none', lineStyle: { width: 2.3, color: '#d97706' } }
        ]
      }, true);
    }
  }

  // TAB 2: REVERSE DCF
  function dcfVal(fcf0, g, wacc, gTerm, N) {
    if (wacc <= gTerm + 0.002) return 1e9;
    var pvSum = 0, cf = fcf0;
    for (var t = 1; t <= N; t++) {
      cf *= (1 + g);
      pvSum += cf / Math.pow(1 + wacc, t);
    }
    var tv = (cf * (1 + gTerm)) / (wacc - gTerm);
    var pvTv = tv / Math.pow(1 + wacc, N);
    return { total: pvSum + pvTv, pvFlow: pvSum, pvTv: pvTv, fcfN: cf };
  }

  function renderDcf() {
    var ev = parseFloat(document.getElementById('dcfEv').value);
    var fcf0 = parseFloat(document.getElementById('dcfFcf').value);
    var wacc = parseFloat(document.getElementById('dcfWacc').value) / 100.0;
    var gT = parseFloat(document.getElementById('dcfG').value) / 100.0;
    var N = parseInt(document.getElementById('dcfN').value, 10);

    document.getElementById('vDcfEv').textContent = '$' + ev + 'B';
    document.getElementById('vDcfFcf').textContent = '$' + fcf0.toFixed(1) + 'B';
    document.getElementById('vDcfWacc').textContent = (wacc * 100).toFixed(2) + '%';
    document.getElementById('vDcfG').textContent = (gT * 100).toFixed(2) + '%';
    document.getElementById('vDcfN').textContent = N + ' 年';

    // Bisection solve for implied CAGR g* in [-0.30, 0.80]
    var lo = -0.30, hi = 0.80;
    for (var it = 0; it < 50; it++) {
      var mid = 0.5 * (lo + hi);
      if (dcfVal(fcf0, mid, wacc, gT, N).total < ev) lo = mid;
      else hi = mid;
    }
    var gImp = 0.5 * (lo + hi);
    var solved = dcfVal(fcf0, gImp, wacc, gT, N);
    var tvShare = solved.pvTv / solved.total * 100.0;
    var fcfYield = fcf0 / ev * 100.0;

    var cards = [
      { l: '市场隐含 FCF CAGR', v: (gImp * 100).toFixed(2) + '%', s: '需连续 ' + N + ' 年维持该增速' },
      { l: '当前 EV / FCF 倍数', v: (ev / fcf0).toFixed(1) + 'x', s: '对应 FCF 收益率 ' + fcfYield.toFixed(2) + '%' },
      { l: '第 ' + N + ' 年隐含 FCF', v: '$' + solved.fcfN.toFixed(1) + 'B', s: '为当前 FCF 的 ' + (solved.fcfN / fcf0).toFixed(1) + ' 倍' },
      { l: '终值占 EV 比重', v: tvShare.toFixed(1) + '%', s: '显性期现值占 ' + (100 - tvShare).toFixed(1) + '%' },
      { l: '若增速仅 10% 公允 EV', v: '$' + dcfVal(fcf0, 0.10, wacc, gT, N).total.toFixed(1) + 'B', s: '较现价 ' + fmtSgn((dcfVal(fcf0, 0.10, wacc, gT, N).total / ev - 1) * 100, 1, '%') },
      { l: '若 WACC +100bp 隐含增速', v: (function () {
        var a = -0.3, b = 0.8;
        for (var k = 0; k < 40; k++) { var m = 0.5 * (a + b); if (dcfVal(fcf0, m, wacc + 0.01, gT, N).total < ev) a = m; else b = m; }
        return ((a + b) * 50).toFixed(2) + '%';
      })(), s: '利率敏感度检验' }
    ];
    document.getElementById('dcfKpis').innerHTML = cards.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv">' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

    var yrs = [], cfs = [], pvs = [], cf = fcf0;
    for (var y = 1; y <= N; y++) {
      cf *= (1 + gImp);
      yrs.push('Y' + y);
      cfs.push(Number(cf.toFixed(2)));
      pvs.push(Number((cf / Math.pow(1 + wacc, y)).toFixed(2)));
    }
    var ch1 = getChart('chartDcfFlow');
    if (ch1) {
      ch1.setOption({
        animationDuration: 200,
        tooltip: { trigger: 'axis' },
        legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
        grid: { left: 48, right: 20, top: 34, bottom: 28 },
        xAxis: { type: 'category', data: yrs, axisLabel: { color: ink, fontSize: 10.5 } },
        yAxis: { type: 'value', axisLabel: { color: ink, fontSize: 10.5, formatter: '${value}B' }, splitLine: { lineStyle: { color: split } } },
        series: [
          { name: '隐含 FCF ($B)', type: 'bar', data: cfs, barMaxWidth: 20, itemStyle: { color: '#2b5f8a', opacity: 0.78 } },
          { name: '折现现值 PV ($B)', type: 'line', data: pvs, smooth: true, lineStyle: { width: 2.3, color: '#059669' }, itemStyle: { color: '#059669' } }
        ]
      }, true);
    }

    var gs = [], evs = [];
    for (var gi = -5; gi <= 35; gi += 2) {
      gs.push(gi + '%');
      evs.push(Number(dcfVal(fcf0, gi / 100.0, wacc, gT, N).total.toFixed(1)));
    }
    var ch2 = getChart('chartDcfSens');
    if (ch2) {
      ch2.setOption({
        animationDuration: 200,
        tooltip: { trigger: 'axis' },
        grid: { left: 54, right: 20, top: 26, bottom: 28 },
        xAxis: { type: 'category', data: gs, axisLabel: { color: ink, fontSize: 10.5 } },
        yAxis: { type: 'value', axisLabel: { color: ink, fontSize: 10.5, formatter: '${value}B' }, splitLine: { lineStyle: { color: split } } },
        series: [{
          name: '公允 EV ($B)', type: 'line', data: evs, smooth: true,
          lineStyle: { width: 2.5, color: '#7c3aed' }, itemStyle: { color: '#7c3aed' },
          markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: '#e11d48', width: 2 }, label: { formatter: '当前 EV $' + ev + 'B', color: '#e11d48', fontSize: 10.5 }, data: [{ yAxis: ev }] }
        }]
      }, true);
    }
  }

  // TAB 3: KELLY MONTE CARLO
  function renderKelly() {
    var p = parseFloat(document.getElementById('kelP').value) / 100.0;
    var b = parseFloat(document.getElementById('kelB').value);
    var N = parseInt(document.getElementById('kelN').value, 10);
    var mult = parseFloat(document.getElementById('kelMult').value);

    document.getElementById('vKelP').textContent = (p * 100).toFixed(0) + '%';
    document.getElementById('vKelB').textContent = b.toFixed(2) + 'x';
    document.getElementById('vKelN').textContent = N + ' 次';
    document.getElementById('vKelM').textContent = mult + '× 凯利';

    var fStar = Math.max(0, p - (1 - p) / b);
    var edge = p * b - (1 - p);
    var fUse = Math.min(0.95, fStar * mult);

    // Run 200 Monte Carlo paths
    var nPaths = 200;
    var stepMat = [];
    for (var s = 0; s <= N; s++) stepMat.push([]);
    var mdds = [], finals = [], samplePaths = [];

    for (var k = 0; k < nPaths; k++) {
      var eq = 1.0, peak = 1.0, maxDd = 0.0;
      var path = k < 12 ? [1.0] : null;
      stepMat[0].push(1.0);
      for (var t = 1; t <= N; t++) {
        var win = Math.random() < p;
        eq *= win ? (1 + fUse * b) : Math.max(0.0001, 1 - fUse);
        if (eq > peak) peak = eq;
        var dd = (1 - eq / peak) * 100.0;
        if (dd > maxDd) maxDd = dd;
        stepMat[t].push(eq);
        if (path) path.push(Number(eq.toFixed(3)));
      }
      finals.push(eq);
      mdds.push(maxDd);
      if (path) samplePaths.push(path);
    }

    finals.sort(function (a, c) { return a - c; });
    mdds.sort(function (a, c) { return a - c; });
    var medFin = finals[Math.floor(nPaths * 0.5)];
    var p10Fin = finals[Math.floor(nPaths * 0.1)];
    var medMdd = mdds[Math.floor(nPaths * 0.5)];
    var ruinPct = mdds.filter(function (x) { return x >= 50; }).length / nPaths * 100.0;

    var cards = [
      { l: '最优凯利仓位 f*', v: (fStar * 100).toFixed(1) + '%', s: '当前实盘仓位 ' + (fUse * 100).toFixed(1) + '%' },
      { l: '单次数学期望 Edge', v: fmtSgn(edge * 100, 1, '%'), s: edge > 0 ? '正期望优势系统' : '负期望（不应下注）' },
      { l: '终值净值中位数', v: medFin.toFixed(2) + 'x', s: '10% 最差悲观净值 ' + p10Fin.toFixed(2) + 'x' },
      { l: '中位最大回撤', v: '-' + medMdd.toFixed(1) + '%', s: '200 条路径中位 MDD' },
      { l: '腰斩风险 (MDD≥50%)', v: ruinPct.toFixed(1) + '%', s: '半凯利显著压低腰斩率' },
      { l: '理论单次对数复利', v: fmtSgn((fUse > 0 && fUse < 1 ? (p * Math.log(1 + fUse * b) + (1 - p) * Math.log(1 - fUse)) : 0) * 100, 2, '%'), s: '每笔几何增长率' }
    ];
    document.getElementById('kelKpis').innerHTML = cards.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv">' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

    var xs = [], q10 = [], q50 = [], q90 = [];
    for (var s2 = 0; s2 <= N; s2++) {
      xs.push(s2);
      var arr = stepMat[s2].slice().sort(function (a, c) { return a - c; });
      q10.push(Number(arr[Math.floor(nPaths * 0.1)].toFixed(3)));
      q50.push(Number(arr[Math.floor(nPaths * 0.5)].toFixed(3)));
      q90.push(Number(arr[Math.floor(nPaths * 0.9)].toFixed(3)));
    }
    var pSeries = [
      { name: '90% 乐观路径', type: 'line', data: q90, symbol: 'none', lineStyle: { width: 2, type: 'dashed', color: '#059669' } },
      { name: '50% 中位路径', type: 'line', data: q50, symbol: 'none', lineStyle: { width: 3, color: '#2b5f8a' } },
      { name: '10% 悲观路径', type: 'line', data: q10, symbol: 'none', lineStyle: { width: 2, type: 'dashed', color: '#e11d48' } }
    ];
    samplePaths.slice(0, 8).forEach(function (sp) {
      pSeries.push({ type: 'line', data: sp, symbol: 'none', silent: true, lineStyle: { width: 1, color: '#94a3b8', opacity: 0.35 } });
    });

    var ch1 = getChart('chartKellyPaths');
    if (ch1) {
      ch1.setOption({
        animationDuration: 220,
        tooltip: { trigger: 'axis' },
        legend: { top: 0, data: ['90% 乐观路径', '50% 中位路径', '10% 悲观路径'], textStyle: { color: ink, fontSize: 11 } },
        grid: { left: 52, right: 20, top: 34, bottom: 28 },
        xAxis: { type: 'category', data: xs, axisLabel: { color: ink, fontSize: 10 } },
        yAxis: { type: 'log', axisLabel: { color: ink, fontSize: 10, formatter: '{value}x' }, splitLine: { lineStyle: { color: split } } },
        series: pSeries
      }, true);
    }

    var fs = [], gs = [];
    var fMax = Math.min(0.95, Math.max(0.4, fStar * 2.4));
    for (var fi = 0; fi <= 40; fi++) {
      var fv = fMax * fi / 40;
      fs.push((fv * 100).toFixed(0) + '%');
      var gv = (p * Math.log(1 + fv * b) + (1 - p) * Math.log(Math.max(0.0001, 1 - fv))) * 100.0;
      gs.push(Number(gv.toFixed(3)));
    }
    var ch2 = getChart('chartKellyCurve');
    if (ch2) {
      ch2.setOption({
        animationDuration: 220,
        tooltip: { trigger: 'axis' },
        grid: { left: 48, right: 20, top: 26, bottom: 28 },
        xAxis: { type: 'category', data: fs, axisLabel: { color: ink, fontSize: 10.5 } },
        yAxis: { type: 'value', axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}%' }, splitLine: { lineStyle: { color: split } } },
        series: [{
          name: '单笔复利增速 G(f)', type: 'line', data: gs, smooth: true,
          lineStyle: { width: 2.5, color: '#d97706' }, itemStyle: { color: '#d97706' },
          areaStyle: { color: 'rgba(217,119,6,.12)' },
          markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: '#e11d48' }, data: [{ yAxis: 0 }] }
        }]
      }, true);
    }
  }

  // TAB 4: BOND YAS
  function bondPrice(cRate, mat, ytm, freq) {
    var n = mat * freq;
    var c = (cRate * 100.0) / freq;
    var y = ytm / freq;
    var px = 0, macNum = 0, convNum = 0;
    for (var t = 1; t <= n; t++) {
      var cf = (t === n) ? (c + 100.0) : c;
      var disc = Math.pow(1 + y, t);
      var pv = cf / disc;
      px += pv;
      macNum += (t / freq) * pv;
      convNum += (t * (t + 1) / (freq * freq)) * pv / Math.pow(1 + y, 2);
    }
    var macD = macNum / px;
    var modD = macD / (1 + y);
    var conv = convNum / px;
    return { px: px, macD: macD, modD: modD, conv: conv };
  }

  function renderBond() {
    var cRate = parseFloat(document.getElementById('bndC').value) / 100.0;
    var mat = parseInt(document.getElementById('bndT').value, 10);
    var ytm = parseFloat(document.getElementById('bndY').value) / 100.0;
    var freq = parseInt(document.getElementById('bndF').value, 10);
    var dyBp = parseFloat(document.getElementById('bndDy').value);
    var dy = dyBp / 10000.0;

    document.getElementById('vBndC').textContent = (cRate * 100).toFixed(2) + '%';
    document.getElementById('vBndT').textContent = mat + ' 年';
    document.getElementById('vBndY').textContent = (ytm * 100).toFixed(2) + '%';
    document.getElementById('vBndF').textContent = freq === 2 ? '半年付息' : '每年付息';
    document.getElementById('vBndDy').textContent = (dyBp >= 0 ? '+' : '') + dyBp + 'bp';

    var b0 = bondPrice(cRate, mat, ytm, freq);
    var b1 = bondPrice(cRate, mat, Math.max(0.001, ytm + dy), freq);
    var exactChg = (b1.px / b0.px - 1) * 100.0;
    var linChg = (-b0.modD * dy) * 100.0;
    var convGain = exactChg - linChg;
    var dv01 = b0.px * b0.modD * 0.0001 * 10000; // per $1M face

    var cards = [
      { l: '理论净价 (面值100)', v: b0.px.toFixed(2), s: '冲击后净价 ' + b1.px.toFixed(2) },
      { l: '修正久期 (Mod Dur)', v: b0.modD.toFixed(2) + ' 年', s: '麦考利久期 ' + b0.macD.toFixed(2) + ' 年' },
      { l: '凸性 (Convexity)', v: b0.conv.toFixed(1), s: '每百万面值 DV01: $' + dv01.toFixed(0) },
      { l: '精确债价变动', v: fmtSgn(exactChg, 2, '%'), s: '利率冲击 ' + fmtSgn(dyBp, 0, 'bp') },
      { l: '线性久期近似变动', v: fmtSgn(linChg, 2, '%'), s: '忽略凸性时的估计' },
      { l: '正凸性超额红利', v: fmtSgn(convGain, 2, 'pp'), s: '精确重定价 − 线性久期' }
    ];
    document.getElementById('bndKpis').innerHTML = cards.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv">' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

    var ys = [], exactPx = [], linPx = [];
    for (var bp = -250; bp <= 250; bp += 25) {
      var yv = Math.max(0.002, ytm + bp / 10000.0);
      ys.push((yv * 100).toFixed(2) + '%');
      exactPx.push(Number(bondPrice(cRate, mat, yv, freq).px.toFixed(2)));
      linPx.push(Number((b0.px * (1 - b0.modD * (yv - ytm))).toFixed(2)));
    }
    var ch = getChart('chartBond');
    if (ch) {
      ch.setOption({
        animationDuration: 200,
        tooltip: { trigger: 'axis' },
        legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
        grid: { left: 50, right: 22, top: 34, bottom: 28 },
        xAxis: { type: 'category', data: ys, axisLabel: { color: ink, fontSize: 10.5 } },
        yAxis: { type: 'value', scale: true, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
        series: [
          { name: '精确债券价格 (含凸性)', type: 'line', data: exactPx, smooth: true, lineStyle: { width: 2.6, color: '#2b5f8a' }, itemStyle: { color: '#2b5f8a' } },
          { name: '线性久期切线', type: 'line', data: linPx, symbol: 'none', lineStyle: { width: 2, type: 'dashed', color: '#e11d48' } }
        ]
      }, true);
    }
  }

  function renderActive() {
    if (state.tab === 'opt') renderOpt();
    else if (state.tab === 'dcf') renderDcf();
    else if (state.tab === 'kelly') renderKelly();
    else renderBond();
  }

  function setupEvents() {
    document.querySelectorAll('#tabBar .tab-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.tab = btn.getAttribute('data-tab');
        document.querySelectorAll('#tabBar .tab-btn').forEach(function (b) { b.classList.toggle('on', b === btn); });
        document.querySelectorAll('.pane').forEach(function (p) { p.classList.toggle('on', p.id === 'pane-' + state.tab); });
        setTimeout(renderActive, 20);
      });
    });

    document.querySelectorAll('#optStratBar .pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.optStrat = btn.getAttribute('data-st');
        document.querySelectorAll('#optStratBar .pill').forEach(function (b) { b.classList.toggle('on', b === btn); });
        renderOpt();
      });
    });
    document.querySelectorAll('#greekModeBar .pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.greekMode = btn.getAttribute('data-gm');
        document.querySelectorAll('#greekModeBar .pill').forEach(function (b) { b.classList.toggle('on', b === btn); });
        renderOpt();
      });
    });

    ['optS', 'optK', 'optIv', 'optT', 'optR'].forEach(function (id) { document.getElementById(id).addEventListener('input', renderOpt); });
    ['dcfEv', 'dcfFcf', 'dcfWacc', 'dcfG', 'dcfN'].forEach(function (id) { document.getElementById(id).addEventListener('input', renderDcf); });
    ['kelP', 'kelB', 'kelN', 'kelMult'].forEach(function (id) { document.getElementById(id).addEventListener('input', renderKelly); });
    document.getElementById('kelMult').addEventListener('change', renderKelly);
    document.getElementById('btnRerunMc').addEventListener('click', renderKelly);
    ['bndC', 'bndT', 'bndY', 'bndDy'].forEach(function (id) { document.getElementById(id).addEventListener('input', renderBond); });
    document.getElementById('bndF').addEventListener('change', renderBond);

    window.addEventListener('resize', function () {
      ['chartOptPnl', 'chartOptGreeks', 'chartDcfFlow', 'chartDcfSens', 'chartKellyPaths', 'chartKellyCurve', 'chartBond'].forEach(function (id) {
        var el = document.getElementById(id);
        var inst = el && echarts.getInstanceByDom(el);
        if (inst) inst.resize();
      });
    });
    window.addEventListener('wb-theme-change', renderActive);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setupEvents(); renderActive(); });
  else { setupEvents(); renderActive(); }
})();
