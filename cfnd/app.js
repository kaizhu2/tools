(function () {
  'use strict';

  var NAN_I16 = -32768;
  var SCALE = 10000;

  var state = {
    meta: null,
    weeklyRets: null,   // Float32Array [nStocks * nDates], NaN for missing
    dailyMeta: null,
    dailyRets: null,    // Float32Array [nStocks * nDailyDates], aligned to meta.stocks order
    monthlyRets: null,  // Float32Array [nStocks * nMonths], computed lazily
    monthlyDates: null,
    nStocks: 0,
    nDates: 0,
    targetIdx: 0,
    pairIdx: -1,
    mkt: 'ALL',
    sec: 'ALL',
    freq: 'W',          // 'W' | 'M'
    win: 52,            // weeks or months
    chartSpan: 52,      // sparkline span in weeks (or months in M mode)
    method: 'pearson',  // 'pearson' | 'spearman'
    viewMode: 'tiles',  // 'tiles' | 'table'
    lastResult: null
  };

  function toSimp(s) {
    return (window.WBUtils && WBUtils.toSimp) ? WBUtils.toSimp(s || '') : String(s || '');
  }
  function esc(s) {
    return (window.WBUtils && WBUtils.esc) ? WBUtils.esc(s || '') : String(s || '').replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmtRho(v) {
    if (v == null || !isFinite(v)) return '—';
    return (v >= 0 ? '+' : '') + v.toFixed(2);
  }
  function fmtPct(v, d) {
    if (v == null || !isFinite(v)) return '—';
    d = d == null ? 1 : d;
    return (v >= 0 ? '+' : '') + v.toFixed(d) + '%';
  }
  function isDark() {
    return document.documentElement.getAttribute('data-theme') === 'dark';
  }
  function getChart(id) {
    var el = document.getElementById(id);
    if (!el || !window.echarts) return null;
    return echarts.getInstanceByDom(el) || echarts.init(el);
  }

  /* ---- Fetch binary with multi-path trailing-slash fallback ---- */
  function fetchArrayBuffer(urls) {
    var i = 0;
    function next(lastErr) {
      if (i >= urls.length) return Promise.reject(lastErr || new Error('Binary load failed'));
      var u = urls[i++];
      return fetch(u, { cache: 'default' })
        .then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status + ' for ' + u);
          return r.arrayBuffer();
        })
        .catch(function (err) { return next(err); });
    }
    return next();
  }

  /* ---- Build monthly compounded returns lazily ---- */
  function ensureMonthly() {
    if (state.monthlyRets) return;
    var dates = state.meta.dates;
    var groups = [];
    var curYm = '', curIdxs = [];
    for (var t = 0; t < dates.length; t++) {
      var ym = dates[t].slice(0, 7);
      if (ym !== curYm) {
        if (curIdxs.length) groups.push({ ym: curYm, idxs: curIdxs });
        curYm = ym;
        curIdxs = [t];
      } else {
        curIdxs.push(t);
      }
    }
    if (curIdxs.length) groups.push({ ym: curYm, idxs: curIdxs });

    var nM = groups.length;
    var nS = state.nStocks;
    var nD = state.nDates;
    var w = state.weeklyRets;
    var out = new Float32Array(nS * nM);
    out.fill(NaN);

    for (var s = 0; s < nS; s++) {
      var wBase = s * nD;
      var mBase = s * nM;
      for (var g = 0; g < nM; g++) {
        var idxs = groups[g].idxs;
        var prod = 1.0, cnt = 0;
        for (var k = 0; k < idxs.length; k++) {
          var v = w[wBase + idxs[k]];
          if (v === v) { prod *= (1.0 + v); cnt++; }
        }
        if (cnt > 0) out[mBase + g] = prod - 1.0;
      }
    }
    state.monthlyRets = out;
    state.monthlyDates = groups.map(function (g) { return g.ym; });
  }

  function activeSeries() {
    if (state.freq === 'D' && state.dailyRets && state.dailyMeta) {
      return { data: state.dailyRets, dates: state.dailyMeta.dates, len: state.dailyMeta.n_dates };
    }
    if (state.freq === 'M') {
      ensureMonthly();
      return { data: state.monthlyRets, dates: state.monthlyDates, len: state.monthlyDates.length };
    }
    return { data: state.weeklyRets, dates: state.meta.dates, len: state.nDates };
  }

  /* ---- Math helpers ---- */
  function toRanks(arr) {
    var n = arr.length;
    var pairs = new Array(n);
    for (var i = 0; i < n; i++) pairs[i] = { v: arr[i], i: i };
    pairs.sort(function (a, b) { return a.v - b.v; });
    var ranks = new Float64Array(n);
    var i = 0;
    while (i < n) {
      var j = i;
      while (j + 1 < n && pairs[j + 1].v === pairs[i].v) j++;
      var avg = (i + j) / 2 + 1;
      for (var k = i; k <= j; k++) ranks[pairs[k].i] = avg;
      i = j + 1;
    }
    return ranks;
  }

  function calcCorrPair(data, len, idxA, idxB, start, end, method) {
    var baseA = idxA * len, baseB = idxB * len;
    var n = 0;
    if (method === 'spearman') {
      var xs = [], ys = [];
      for (var t = start; t < end; t++) {
        var a = data[baseA + t], b = data[baseB + t];
        if (a === a && b === b) { xs.push(a); ys.push(b); }
      }
      n = xs.length;
      if (n < 8) return { rho: NaN, n: n, beta: NaN, alpha: NaN, r2: NaN };
      var rx = toRanks(xs), ry = toRanks(ys);
      var sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
      for (var i = 0; i < n; i++) { sx += rx[i]; sy += ry[i]; }
      var mx = sx / n, my = sy / n;
      for (var i = 0; i < n; i++) {
        var dx = rx[i] - mx, dy = ry[i] - my;
        sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
      }
      var den = Math.sqrt(sxx * syy);
      var rho = den > 1e-12 ? sxy / den : NaN;
      // Also compute linear beta for display
      var l = calcLinearStats(xs, ys);
      return { rho: rho, n: n, beta: l.beta, alpha: l.alpha, r2: isFinite(rho) ? rho * rho : NaN };
    }
    var sa = 0, sb = 0;
    for (var t = start; t < end; t++) {
      var a = data[baseA + t], b = data[baseB + t];
      if (a === a && b === b) { sa += a; sb += b; n++; }
    }
    if (n < 8) return { rho: NaN, n: n, beta: NaN, alpha: NaN, r2: NaN };
    var ma = sa / n, mb = sb / n;
    var da2 = 0, db2 = 0, dab = 0;
    for (var t = start; t < end; t++) {
      var a = data[baseA + t], b = data[baseB + t];
      if (a === a && b === b) {
        var da = a - ma, db = b - mb;
        da2 += da * da; db2 += db * db; dab += da * db;
      }
    }
    var den = Math.sqrt(da2 * db2);
    if (den <= 1e-12) return { rho: NaN, n: n, beta: NaN, alpha: NaN, r2: NaN };
    var rho = Math.max(-1, Math.min(1, dab / den));
    var beta = db2 > 1e-12 ? dab / db2 : NaN;
    var alpha = ma - beta * mb;
    return { rho: rho, n: n, beta: beta, alpha: alpha, r2: rho * rho };
  }

  function calcLinearStats(xs, ys) {
    var n = xs.length;
    if (n < 8) return { beta: NaN, alpha: NaN };
    var sx = 0, sy = 0;
    for (var i = 0; i < n; i++) { sx += xs[i]; sy += ys[i]; }
    var mx = sx / n, my = sy / n, sxy = 0, syy = 0;
    for (var i = 0; i < n; i++) {
      var dx = xs[i] - mx, dy = ys[i] - my;
      sxy += dx * dy; syy += dy * dy;
    }
    var beta = syy > 1e-12 ? sxy / syy : NaN;
    return { beta: beta, alpha: mx - beta * my };
  }

  /* ---- Compute rolling correlation series for sparklines (H/L/Z) ---- */
  function computeRollingSeries(data, len, idxA, idxB, win, span, method) {
    var end = len;
    var actualSpan = Math.min(span, Math.max(1, len - win + 1));
    var firstEnd = Math.max(win, end - actualSpan + 1);
    var vals = [];
    var hi = -Infinity, lo = Infinity, sum = 0, cnt = 0;
    for (var e = firstEnd; e <= end; e++) {
      var r = calcCorrPair(data, len, idxA, idxB, Math.max(0, e - win), e, method).rho;
      vals.push(r);
      if (isFinite(r)) {
        if (r > hi) hi = r;
        if (r < lo) lo = r;
        sum += r;
        cnt++;
      }
    }
    var mean = cnt ? sum / cnt : NaN;
    var vSum = 0;
    for (var i = 0; i < vals.length; i++) {
      if (isFinite(vals[i])) {
        var d = vals[i] - mean;
        vSum += d * d;
      }
    }
    var sd = cnt > 2 ? Math.sqrt(vSum / (cnt - 1)) : NaN;
    var cur = vals.length ? vals[vals.length - 1] : NaN;
    var z = (isFinite(cur) && isFinite(mean) && isFinite(sd) && sd > 1e-4) ? (cur - mean) / sd : NaN;
    return {
      vals: vals,
      hi: isFinite(hi) ? hi : cur,
      lo: isFinite(lo) ? lo : cur,
      mean: mean,
      sd: sd,
      z: z
    };
  }

  /* ---- Build inline SVG sparkline like Bloomberg CFND ---- */
  function makeSparklineSvg(vals, strokeColor) {
    var pts = [];
    var minV = Infinity, maxV = -Infinity;
    for (var i = 0; i < vals.length; i++) {
      if (isFinite(vals[i])) {
        if (vals[i] < minV) minV = vals[i];
        if (vals[i] > maxV) maxV = vals[i];
      }
    }
    if (!isFinite(minV)) return '';
    var pad = Math.max(0.04, (maxV - minV) * 0.14);
    var lo = minV - pad, hi = maxV + pad;
    var W = 92, H = 30;
    var n = Math.max(1, vals.length - 1);
    for (var i = 0; i < vals.length; i++) {
      if (!isFinite(vals[i])) continue;
      var x = (i / n) * (W - 4) + 2;
      var y = H - 3 - ((vals[i] - lo) / (hi - lo)) * (H - 6);
      pts.push(x.toFixed(1) + ',' + y.toFixed(1));
    }
    var zeroLine = '';
    if (lo < 0 && hi > 0) {
      var zy = H - 3 - ((0 - lo) / (hi - lo)) * (H - 6);
      zeroLine = '<line x1="2" y1="' + zy.toFixed(1) + '" x2="' + (W - 2) + '" y2="' + zy.toFixed(1) + '" stroke="rgba(255,255,255,0.28)" stroke-dasharray="2,2" stroke-width="1"/>';
    }
    return '<svg class="cfnd-tile-spark" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none">' +
      zeroLine +
      '<polyline fill="none" stroke="' + strokeColor + '" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" points="' + pts.join(' ') + '"/>' +
      '</svg>';
  }

  /* ---- Tile heatmap background color (Bloomberg CFND aesthetic) ---- */
  function tileBgColor(rho, side) {
    var a = Math.max(0, Math.min(1, Math.abs(rho || 0)));
    if (side === 'pos') {
      // Deep Bloomberg royal navy -> rich sapphire blue
      var l = Math.round(20 + a * 18);
      var s = Math.round(52 + a * 26);
      return 'linear-gradient(135deg, hsl(214,' + s + '%,' + (l + 5) + '%) 0%, hsl(218,' + Math.min(82, s + 8) + '%,' + Math.max(15, l - 4) + '%) 100%)';
    } else {
      if (rho < 0) {
        // Negative correlation hedge: deep crimson-terracotta
        var l2 = Math.round(22 + a * 16);
        var s2 = Math.round(48 + a * 24);
        return 'linear-gradient(135deg, hsl(8,' + s2 + '%,' + (l2 + 5) + '%) 0%, hsl(2,' + Math.min(76, s2 + 6) + '%,' + Math.max(16, l2 - 4) + '%) 100%)';
      }
      // Low positive correlation: deep slate-teal
      var l3 = Math.round(24 + (1 - a) * 8);
      return 'linear-gradient(135deg, hsl(196,36%,' + (l3 + 3) + '%) 0%, hsl(204,40%,' + Math.max(16, l3 - 4) + '%) 100%)';
    }
  }

  /* ---- Main Calculation Pipeline ---- */
  function runCFND() {
    if (!state.meta || !state.weeklyRets) return;
    var ser = activeSeries();
    var data = ser.data, len = ser.len;
    var win = Math.min(state.win, len);
    var start = Math.max(0, len - win);
    var target = state.meta.stocks[state.targetIdx];
    var stocks = state.meta.stocks;

    var results = [];
    var allRhos = [];
    var secBuckets = {};
    var mktBuckets = { A: [], HK: [], US: [] };
    var sameSecRhos = [], diffSecRhos = [];
    var hiCnt = 0, negCnt = 0;

    for (var i = 0; i < stocks.length; i++) {
      if (i === state.targetIdx) continue;
      var st = stocks[i];
      if (state.mkt !== 'ALL' && st.m !== state.mkt) continue;
      var isSameSec = (st.s === target.s);
      if (state.sec === 'SAME' && !isSameSec) continue;
      if (state.sec === 'DIFF' && isSameSec) continue;

      var res = calcCorrPair(data, len, state.targetIdx, i, start, len, state.method);
      if (!isFinite(res.rho)) continue;

      results.push({
        idx: i,
        st: st,
        rho: res.rho,
        n: res.n,
        beta: res.beta,
        alpha: res.alpha,
        r2: res.r2
      });
      allRhos.push(res.rho);
      if (res.rho >= 0.50) hiCnt++;
      if (res.rho <= -0.20) negCnt++;
      if (isSameSec) sameSecRhos.push(res.rho); else diffSecRhos.push(res.rho);
      if (mktBuckets[st.m]) mktBuckets[st.m].push(res.rho);
      if (!secBuckets[st.s]) secBuckets[st.s] = [];
      secBuckets[st.s].push(res.rho);
    }

    results.sort(function (a, b) { return b.rho - a.rho; });
    var top20 = results.slice(0, 20);
    var bot20 = results.slice(Math.max(0, results.length - 20)).reverse();

    // Compute rolling sparklines ONLY for the 40 displayed tiles (super fast: <10ms!)
    var sparkWin = win;
    var sparkSpan = state.freq === 'D' ? Math.min(252, Math.max(21, Math.round(state.chartSpan * 4.8))) : (state.freq === 'M' ? Math.max(6, Math.round(state.chartSpan / 4.33)) : state.chartSpan);
    var enrich = function (item) {
      var roll = computeRollingSeries(data, len, state.targetIdx, item.idx, sparkWin, sparkSpan, state.method);
      item.spark = roll.vals;
      item.hi = roll.hi;
      item.lo = roll.lo;
      item.z = roll.z;
      item.rollMean = roll.mean;
    };
    top20.forEach(enrich);
    bot20.forEach(enrich);

    // Benchmarks correlation (weekly aligned)
    var bmCorrs = {};
    var bms = state.meta.benchmarks || {};
    var wData = state.weeklyRets, wLen = state.nDates;
    var wWin = state.freq === 'M' ? Math.min(state.win * 4, wLen) : Math.min(state.win, wLen);
    var wStart = Math.max(0, wLen - wWin);
    Object.keys(bms).forEach(function (mk) {
      var bRets = bms[mk].rets || [];
      var baseT = state.targetIdx * wLen;
      var xs = [], ys = [];
      for (var t = wStart; t < wLen; t++) {
        var a = wData[baseT + t], b = bRets[t];
        if (a === a && b != null && isFinite(b)) { xs.push(a); ys.push(b); }
      }
      if (xs.length >= 8) {
        var mx = 0, my = 0;
        for (var k = 0; k < xs.length; k++) { mx += xs[k]; my += ys[k]; }
        mx /= xs.length; my /= xs.length;
        var sxx = 0, syy = 0, sxy = 0;
        for (var k = 0; k < xs.length; k++) {
          var dx = xs[k] - mx, dy = ys[k] - my;
          sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
        }
        var d = Math.sqrt(sxx * syy);
        bmCorrs[mk] = { name: bms[mk].name, rho: d > 1e-12 ? sxy / d : NaN };
      }
    });

    // Cross-asset macro correlations (Gold, WTI Oil, Copper, DXY, US10Y, BTC)
    var macroCorrs = [];
    if (state.dailyMeta && state.dailyRets && state.dailyMeta.macros) {
      var dLen = state.dailyMeta.n_dates;
      var dWin = state.freq === 'D' ? Math.min(state.win, dLen) : 60;
      var dStart = Math.max(0, dLen - dWin);
      var tBase = state.targetIdx * dLen;
      Object.keys(state.dailyMeta.macros).forEach(function (mid) {
        var mc = state.dailyMeta.macros[mid];
        var mRets = mc.rets || [];
        var xs = [], ys = [];
        for (var t = dStart; t < dLen; t++) {
          var a = state.dailyRets[tBase + t], b = mRets[t];
          if (a === a && b != null && isFinite(b)) { xs.push(a); ys.push(b); }
        }
        if (xs.length >= 15) {
          var mx = meanArr(xs), my = meanArr(ys), sxx = 0, syy = 0, sxy = 0;
          for (var k = 0; k < xs.length; k++) {
            var dx = xs[k] - mx, dy = ys[k] - my;
            sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
          }
          var den = Math.sqrt(sxx * syy);
          if (den > 1e-12) macroCorrs.push({ name: mc.name, rho: sxy / den });
        }
      });
    }

    state.lastResult = {
      target: target,
      top20: top20,
      bot20: bot20,
      allRhos: allRhos,
      secBuckets: secBuckets,
      mktBuckets: mktBuckets,
      sameSecRhos: sameSecRhos,
      diffSecRhos: diffSecRhos,
      hiCnt: hiCnt,
      negCnt: negCnt,
      bmCorrs: bmCorrs,
      macroCorrs: macroCorrs,
      totalN: results.length
    };

    // Ensure selected pair is valid
    var inDisplayed = top20.concat(bot20).some(function (x) { return x.idx === state.pairIdx; });
    if (!inDisplayed) {
      state.pairIdx = top20.length ? top20[0].idx : (bot20.length ? bot20[0].idx : -1);
    }

    renderAll();
  }

  /* ---- Render KPIs, Dual Matrix, Pair Deep-Dive, Distribution, Sector & Heatmap ---- */
  function meanArr(a) {
    if (!a || !a.length) return NaN;
    var s = 0;
    for (var i = 0; i < a.length; i++) s += a[i];
    return s / a.length;
  }
  function medianArr(a) {
    if (!a || !a.length) return NaN;
    var b = a.slice().sort(function (x, y) { return x - y; });
    var m = Math.floor(b.length / 2);
    return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
  }

  function renderAll() {
    var R = state.lastResult;
    if (!R) return;
    renderKpis(R);
    renderMatrix(R);
    renderPairDeepDive(R);
    renderDistChart(R);
    renderSectorChart(R);
    renderHeatmapChart(R);
    syncQuickChips();
  }

  function renderKpis(R) {
    var t = R.target;
    var mu = meanArr(R.allRhos), med = medianArr(R.allRhos);
    var top1 = R.top20[0], bot1 = R.bot20[0];
    var sameMu = meanArr(R.sameSecRhos), diffMu = meanArr(R.diffSecRhos);
    var bmSelf = R.bmCorrs[t.m];
    var r1yCls = t.r1y != null ? (t.r1y >= 0 ? 'val-up' : 'val-down') : '';

    var html =
      '<div class="cfnd-kpi">' +
        '<div class="cfnd-kpi-lbl">目标标的 · ' + esc(t.m) + ' · ' + esc(t.s) + '</div>' +
        '<div class="cfnd-kpi-val">' + esc(toSimp(t.n)) + ' <span style="font-size:12.5px;color:var(--blue)">' + esc(t.c) + '</span></div>' +
        '<div class="cfnd-kpi-sub">最新价 ' + (t.px != null ? t.px : '—') + ' · 1Y <span class="' + r1yCls + '">' + fmtPct(t.r1y, 1) + '</span> · 年化波动 ' + (t.vol1y != null ? t.vol1y.toFixed(1) + '%' : '—') + '</div>' +
      '</div>' +
      '<div class="cfnd-kpi">' +
        '<div class="cfnd-kpi-lbl">全池相关性均值 / 中位数</div>' +
        '<div class="cfnd-kpi-val">' + fmtRho(mu) + ' <span style="font-size:13px;color:var(--ink3)">/ ' + fmtRho(med) + '</span></div>' +
        '<div class="cfnd-kpi-sub">有效样本 ' + R.totalN + ' 只 · ' + (state.freq === 'D' ? state.win + 'D' : (state.freq === 'W' ? state.win + 'W' : state.win + 'M')) + ' ' + (state.method === 'pearson' ? 'Pearson' : 'Spearman') + '</div>' +
      '</div>' +
      '<div class="cfnd-kpi">' +
        '<div class="cfnd-kpi-lbl">最高正相关 (Top 1)</div>' +
        '<div class="cfnd-kpi-val" style="color:#1d5fa7">' + (top1 ? fmtRho(top1.rho) : '—') + '</div>' +
        '<div class="cfnd-kpi-sub">' + (top1 ? esc(toSimp(top1.st.n)) + ' (' + esc(top1.st.c) + ' · ' + esc(top1.st.s) + ')' : '—') + '</div>' +
      '</div>' +
      '<div class="cfnd-kpi">' +
        '<div class="cfnd-kpi-lbl">最低 / 最强负相关 (Bottom 1)</div>' +
        '<div class="cfnd-kpi-val" style="color:#b45309">' + (bot1 ? fmtRho(bot1.rho) : '—') + '</div>' +
        '<div class="cfnd-kpi-sub">' + (bot1 ? esc(toSimp(bot1.st.n)) + ' (' + esc(bot1.st.c) + ' · ' + esc(bot1.st.s) + ')' : '—') + '</div>' +
      '</div>' +
      '<div class="cfnd-kpi">' +
        '<div class="cfnd-kpi-lbl">高度相关 vs 负相关对冲</div>' +
        '<div class="cfnd-kpi-val">' + R.hiCnt + ' <span style="font-size:13px;color:var(--ink3)">/ ' + R.negCnt + ' 只</span></div>' +
        '<div class="cfnd-kpi-sub">ρ ≥ +0.50 共 ' + R.hiCnt + ' 只 · ρ ≤ -0.20 共 ' + R.negCnt + ' 只</div>' +
      '</div>' +
      '<div class="cfnd-kpi">' +
        '<div class="cfnd-kpi-lbl">同业均值 vs 跨业均值 · 基准</div>' +
        '<div class="cfnd-kpi-val">' + fmtRho(sameMu) + ' <span style="font-size:13px;color:var(--ink3)">/ ' + fmtRho(diffMu) + '</span></div>' +
        '<div class="cfnd-kpi-sub">' + (bmSelf ? 'vs ' + esc(bmSelf.name) + ' ' + fmtRho(bmSelf.rho) : '基准未对齐') + '</div>' +
      '</div>';

    document.getElementById('kpiStrip').innerHTML = html;
  }

  function renderTileList(items, side) {
    if (!items.length) return '<div class="cfnd-err">当前筛选条件下无满足样本量的标的</div>';
    if (state.viewMode === 'table') return renderTableList(items, side);

    var sparkStroke = side === 'pos' ? '#93c5fd' : '#fcd34d';
    var html = '<div class="cfnd-tiles">';
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var st = it.st;
      var selCls = (it.idx === state.pairIdx) ? ' selected' : '';
      var bg = tileBgColor(it.rho, side);
      html +=
        '<div class="cfnd-tile' + selCls + '" data-idx="' + it.idx + '" style="background:' + bg + '">' +
          '<div class="cfnd-tile-top">' +
            '<span class="cfnd-tile-name">' + esc(toSimp(st.n)) + '</span>' +
            '<span class="cfnd-tile-code">' + esc(st.c) + ' · ' + esc(st.m) + '</span>' +
          '</div>' +
          '<div class="cfnd-tile-mid">' +
            '<div class="cfnd-tile-rho">' + fmtRho(it.rho) + '</div>' +
            makeSparklineSvg(it.spark, sparkStroke) +
          '</div>' +
          '<div class="cfnd-tile-bot">' +
            '<span>H ' + fmtRho(it.hi) + '</span>' +
            '<span>L ' + fmtRho(it.lo) + '</span>' +
            '<span>β ' + (isFinite(it.beta) ? it.beta.toFixed(2) : '—') + '</span>' +
            '<span>Z ' + (isFinite(it.z) ? (it.z >= 0 ? '+' : '') + it.z.toFixed(1) : '—') + '</span>' +
            '<button type="button" class="cfnd-tile-pivot" data-pivot="' + it.idx + '" title="切换为目标标的">⇄</button>' +
          '</div>' +
        '</div>';
    }
    html += '</div>';
    return html;
  }

  function renderTableList(items, side) {
    var rows = items.map(function (it, k) {
      var st = it.st;
      var selCls = (it.idx === state.pairIdx) ? ' class="selected"' : '';
      var r1yCls = st.r1y != null ? (st.r1y >= 0 ? 'val-up' : 'val-down') : '';
      return '<tr' + selCls + ' data-idx="' + it.idx + '">' +
        '<td>' + (k + 1) + '</td>' +
        '<td><b>' + esc(st.c) + '</b> ' + esc(toSimp(st.n)) + ' <span style="color:var(--ink3);font-size:10.5px">' + esc(st.m) + '</span></td>' +
        '<td style="font-weight:700;color:' + (side === 'pos' ? '#1d5fa7' : '#b45309') + '">' + fmtRho(it.rho) + '</td>' +
        '<td>' + fmtRho(it.hi) + '</td>' +
        '<td>' + fmtRho(it.lo) + '</td>' +
        '<td>' + (isFinite(it.beta) ? it.beta.toFixed(2) : '—') + '</td>' +
        '<td>' + (isFinite(it.r2) ? (it.r2 * 100).toFixed(0) + '%' : '—') + '</td>' +
        '<td>' + (isFinite(it.z) ? (it.z >= 0 ? '+' : '') + it.z.toFixed(2) : '—') + '</td>' +
        '<td class="' + r1yCls + '">' + fmtPct(st.r1y, 1) + '</td>' +
        '<td>' + esc(st.s) + '</td>' +
      '</tr>';
    }).join('');
    return '<div class="cfnd-tbl-wrap"><table class="cfnd-tbl">' +
      '<thead><tr><th>#</th><th>标的</th><th>ρ</th><th>H</th><th>L</th><th>β</th><th>R²</th><th>Z</th><th>1Y涨跌</th><th>行业</th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table></div>';
  }

  function renderMatrix(R) {
    var winLbl = state.freq === 'D' ? state.win + 'D' : (state.freq === 'W' ? state.win + 'W' : state.win + 'M');
    document.getElementById('matrixSub').textContent =
      '目标: ' + toSimp(R.target.n) + ' (' + R.target.c + ') · 窗口 ' + winLbl + ' · 样本池 ' + R.totalN + ' 只';
    document.getElementById('posMeta').textContent = R.top20.length
      ? '区间 ' + fmtRho(R.top20[R.top20.length - 1].rho) + ' ~ ' + fmtRho(R.top20[0].rho) : '—';
    document.getElementById('negMeta').textContent = R.bot20.length
      ? '区间 ' + fmtRho(R.bot20[0].rho) + ' ~ ' + fmtRho(R.bot20[R.bot20.length - 1].rho) : '—';

    document.getElementById('posContainer').innerHTML = renderTileList(R.top20, 'pos');
    document.getElementById('negContainer').innerHTML = renderTileList(R.bot20, 'neg');
  }

  /* ---- Pair Deep-Dive (4 ECharts) ---- */
  function renderPairDeepDive(R) {
    var pairBar = document.getElementById('pairBar');
    if (state.pairIdx < 0) {
      pairBar.innerHTML = '<span>无可用对比标的</span>';
      return;
    }
    var t = R.target;
    var p = state.meta.stocks[state.pairIdx];
    var ser = activeSeries();
    var win = Math.min(state.win, ser.len);
    var start = Math.max(0, ser.len - win);
    var curStats = calcCorrPair(ser.data, ser.len, state.targetIdx, state.pairIdx, start, ser.len, state.method);

    // Quick switch pills (Top 1..3 & Bottom 1..3)
    var pillList = [];
    R.top20.slice(0, 3).forEach(function (x, i) { pillList.push({ idx: x.idx, lbl: '正#' + (i + 1) + ' ' + toSimp(x.st.n) }); });
    R.bot20.slice(0, 3).forEach(function (x, i) { pillList.push({ idx: x.idx, lbl: '负#' + (i + 1) + ' ' + toSimp(x.st.n) }); });

    var pillsHtml = pillList.map(function (pl) {
      return '<button type="button" class="cfnd-pill' + (pl.idx === state.pairIdx ? ' on' : '') + '" data-pair="' + pl.idx + '">' + esc(pl.lbl) + '</button>';
    }).join('');

    var annAlpha = isFinite(curStats.alpha) ? curStats.alpha * (state.freq === 'W' ? 52 : 12) * 100 : NaN;
    pairBar.innerHTML =
      '<div class="cfnd-pair-title">' + esc(toSimp(t.n)) + ' (' + esc(t.c) + ') <span style="color:var(--ink3)">vs</span> ' + esc(toSimp(p.n)) + ' (' + esc(p.c) + ' · ' + esc(p.s) + ')</div>' +
      '<div class="cfnd-pair-stats">' +
        '<span>当前 ρ: <b>' + fmtRho(curStats.rho) + '</b></span>' +
        '<span>OLS β: <b>' + (isFinite(curStats.beta) ? curStats.beta.toFixed(2) : '—') + '</b></span>' +
        '<span>R²: <b>' + (isFinite(curStats.r2) ? (curStats.r2 * 100).toFixed(1) + '%' : '—') + '</b></span>' +
        '<span>年化 α: <b>' + fmtPct(annAlpha, 1) + '</b></span>' +
        '<span>重叠样本: <b>' + curStats.n + (state.freq === 'W' ? '周' : '月') + '</b></span>' +
      '</div>' +
      '<div class="cfnd-pair-pills">' + pillsHtml +
        '<button type="button" class="cfnd-pill" id="btnPivotPair" title="将对比标的设为目标">设为目标 ⇄</button>' +
        '<a class="cfnd-pill" style="text-decoration:none" href="../hs/?a=' + encodeURIComponent(t.c) + '&b=' + encodeURIComponent(p.c) + '">HS 价差分析 →</a>' +
      '</div>';

    var pvBtn = document.getElementById('btnPivotPair');
    if (pvBtn) pvBtn.onclick = function () { selectTarget(state.pairIdx); };

    renderRollingChart(t, p);
    renderSpreadChart(t, p);
    renderScatterChart(t, p);
    renderLeadLagChart(t, p);
  }

  function renderRollingChart(t, p) {
    var ch = getChart('chartRolling');
    if (!ch) return;
    var wData = state.weeklyRets, wLen = state.nDates, dates = state.meta.dates;
    var s13 = [], s26 = [], s52 = [];
    var vals52 = [];
    for (var e = 13; e <= wLen; e++) {
      var r13 = calcCorrPair(wData, wLen, state.targetIdx, state.pairIdx, e - 13, e, state.method).rho;
      var r26 = e >= 26 ? calcCorrPair(wData, wLen, state.targetIdx, state.pairIdx, e - 26, e, state.method).rho : NaN;
      var r52 = e >= 52 ? calcCorrPair(wData, wLen, state.targetIdx, state.pairIdx, e - 52, e, state.method).rho : NaN;
      s13.push(isFinite(r13) ? +r13.toFixed(3) : null);
      s26.push(isFinite(r26) ? +r26.toFixed(3) : null);
      s52.push(isFinite(r52) ? +r52.toFixed(3) : null);
      if (isFinite(r52)) vals52.push(r52);
    }
    var xDates = dates.slice(12);
    var mu52 = meanArr(vals52);

    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      legend: { top: 0, type: 'scroll', data: ['13W 滚动', '26W 滚动', '52W 滚动'] },
      grid: { top: 38, left: 46, right: 20, bottom: 48, containLabel: true },
      dataZoom: [{ type: 'slider', height: 18, bottom: 6, start: 25, end: 100 }],
      xAxis: { type: 'category', data: xDates, axisLabel: { hideOverlap: true } },
      yAxis: { type: 'value', min: -1, max: 1, splitNumber: 4 },
      series: [
        { name: '13W 滚动', type: 'line', data: s13, showSymbol: false, lineStyle: { width: 1.2, opacity: 0.55 }, itemStyle: { color: '#94a3b8' } },
        { name: '26W 滚动', type: 'line', data: s26, showSymbol: false, lineStyle: { width: 1.8 }, itemStyle: { color: '#3b82f6' } },
        {
          name: '52W 滚动', type: 'line', data: s52, showSymbol: false, lineStyle: { width: 2.4 }, itemStyle: { color: '#d97706' },
          markLine: isFinite(mu52) ? {
            silent: true, symbol: 'none',
            data: [
              { yAxis: 0, lineStyle: { color: '#64748b', type: 'dashed', width: 1 } },
              { yAxis: +mu52.toFixed(3), name: '52W均值', label: { formatter: '均值 ' + fmtRho(mu52) }, lineStyle: { color: '#d97706', type: 'dotted', width: 1.3 } }
            ]
          } : undefined
        }
      ]
    }, true);
  }

  function renderSpreadChart(t, p) {
    var ch = getChart('chartSpread');
    if (!ch) return;
    var wData = state.weeklyRets, wLen = state.nDates, dates = state.meta.dates;
    var win = state.freq === 'M' ? Math.min(state.win * 4, wLen) : Math.min(Math.max(state.win, 52), wLen);
    var start = Math.max(0, wLen - win);
    var baseA = state.targetIdx * wLen, baseB = state.pairIdx * wLen;

    var xDates = [], navA = [], navB = [], logRatios = [];
    var pA = 100, pB = 100;
    for (var i = start; i < wLen; i++) {
      var rA = wData[baseA + i], rB = wData[baseB + i];
      if (rA === rA) pA *= (1 + rA);
      if (rB === rB) pB *= (1 + rB);
      xDates.push(dates[i]);
      navA.push(+pA.toFixed(2));
      navB.push(+pB.toFixed(2));
      logRatios.push(Math.log(pA / pB));
    }
    var zArr = logRatios.map(function (v, idx) {
      var s = Math.max(0, idx - 51);
      var slice = logRatios.slice(s, idx + 1);
      if (slice.length < 10) return null;
      var mu = meanArr(slice);
      var vs = 0;
      for (var k = 0; k < slice.length; k++) vs += (slice[k] - mu) * (slice[k] - mu);
      var sd = Math.sqrt(vs / (slice.length - 1));
      return sd > 1e-6 ? +((v - mu) / sd).toFixed(2) : 0;
    });

    var nmA = toSimp(t.n), nmB = toSimp(p.n);
    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      legend: { top: 0, type: 'scroll', data: [nmA, nmB, '价差 Z-Score'] },
      grid: { top: 38, left: 48, right: 44, bottom: 26, containLabel: true },
      xAxis: { type: 'category', data: xDates, axisLabel: { hideOverlap: true } },
      yAxis: [
        { type: 'value', name: '净值(100)', scale: true },
        { type: 'value', name: 'Z', min: -3.5, max: 3.5, splitLine: { show: false } }
      ],
      series: [
        { name: nmA, type: 'line', data: navA, showSymbol: false, lineStyle: { width: 2.2 }, itemStyle: { color: '#2563eb' } },
        { name: nmB, type: 'line', data: navB, showSymbol: false, lineStyle: { width: 2.0 }, itemStyle: { color: '#10b981' } },
        { name: '价差 Z-Score', type: 'bar', yAxisIndex: 1, data: zArr, itemStyle: { color: 'rgba(217,119,6,0.38)' } }
      ]
    }, true);
  }

  function renderScatterChart(t, p) {
    var ch = getChart('chartScatter');
    if (!ch) return;
    var ser = activeSeries();
    var data = ser.data, len = ser.len;
    var win = Math.min(state.win, len);
    var start = Math.max(0, len - win);
    var baseA = state.targetIdx * len, baseB = state.pairIdx * len;
    var recentCut = Math.max(start, len - (state.freq === 'W' ? 26 : 6));

    var histPts = [], recPts = [], xs = [], ys = [];
    var minX = Infinity, maxX = -Infinity;
    for (var i = start; i < len; i++) {
      var rA = data[baseA + i], rB = data[baseB + i];
      if (rA === rA && rB === rB) {
        var x = +(rB * 100).toFixed(2), y = +(rA * 100).toFixed(2);
        xs.push(x); ys.push(y);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (i >= recentCut) recPts.push([x, y, ser.dates[i]]);
        else histPts.push([x, y, ser.dates[i]]);
      }
    }
    // OLS line: y = alpha + beta * x
    var lr = calcLinearStats(ys, xs);
    var regLine = (isFinite(lr.beta) && isFinite(minX))
      ? [[minX, +(lr.alpha + lr.beta * minX).toFixed(2)], [maxX, +(lr.alpha + lr.beta * maxX).toFixed(2)]]
      : [];

    ch.setOption({
      tooltip: {
        trigger: 'item', confine: true,
        formatter: function (pr) {
          if (!pr.data || pr.data.length < 3) return pr.seriesName;
          return pr.data[2] + '<br>' + esc(toSimp(p.n)) + ': ' + pr.data[0] + '%<br>' + esc(toSimp(t.n)) + ': ' + pr.data[1] + '%';
        }
      },
      legend: { top: 0, data: ['历史样本', '近期样本', 'OLS 回归'] },
      grid: { top: 38, left: 48, right: 24, bottom: 32, containLabel: true },
      xAxis: { type: 'value', name: toSimp(p.n) + ' (%)', nameLocation: 'middle', nameGap: 22 },
      yAxis: { type: 'value', name: toSimp(t.n) + ' (%)' },
      series: [
        { name: '历史样本', type: 'scatter', symbolSize: 6, itemStyle: { color: 'rgba(100,116,139,0.5)' }, data: histPts },
        { name: '近期样本', type: 'scatter', symbolSize: 8, itemStyle: { color: '#2563eb' }, data: recPts },
        { name: 'OLS 回归', type: 'line', showSymbol: false, lineStyle: { color: '#d97706', width: 2, type: 'dashed' }, data: regLine }
      ]
    }, true);
  }

  function renderLeadLagChart(t, p) {
    var ch = getChart('chartLeadLag');
    if (!ch) return;
    var wData = state.weeklyRets, wLen = state.nDates;
    var win = state.freq === 'M' ? Math.min(state.win * 4, wLen) : Math.min(state.win, wLen);
    var start = Math.max(4, wLen - win);
    var baseA = state.targetIdx * wLen, baseB = state.pairIdx * wLen;

    var lags = [-4, -3, -2, -1, 0, 1, 2, 3, 4];
    var vals = lags.map(function (k) {
      // corr(A_t, B_{t+k}): k>0 means A leads B by k weeks
      var xs = [], ys = [];
      for (var i = start; i < wLen; i++) {
        var j = i + k;
        if (j < 0 || j >= wLen) continue;
        var a = wData[baseA + i], b = wData[baseB + j];
        if (a === a && b === b) { xs.push(a); ys.push(b); }
      }
      if (xs.length < 8) return 0;
      var mx = meanArr(xs), my = meanArr(ys), sxx = 0, syy = 0, sxy = 0;
      for (var m = 0; m < xs.length; m++) {
        var dx = xs[m] - mx, dy = ys[m] - my;
        sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
      }
      var d = Math.sqrt(sxx * syy);
      return d > 1e-12 ? +(sxy / d).toFixed(3) : 0;
    });

    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      grid: { top: 26, left: 46, right: 20, bottom: 28, containLabel: true },
      xAxis: { type: 'category', data: lags.map(function (k) { return (k > 0 ? '+' : '') + k + 'W'; }) },
      yAxis: { type: 'value', min: -1, max: 1 },
      series: [{
        name: '交叉相关性',
        type: 'bar',
        barMaxWidth: 32,
        data: vals.map(function (v, idx) {
          return {
            value: v,
            itemStyle: { color: lags[idx] === 0 ? '#d97706' : (v >= 0 ? '#2563eb' : '#ef4444') }
          };
        }),
        label: { show: true, position: 'top', formatter: function (pr) { return fmtRho(pr.value); }, fontSize: 10.5 }
      }]
    }, true);
  }

  /* ---- Universe Distribution Histogram ---- */
  function renderDistChart(R) {
    var ch = getChart('chartDist');
    if (!ch) return;
    var bins = 20; // -1.0 to +1.0 step 0.1
    var counts = new Array(bins).fill(0);
    var labels = [];
    for (var b = 0; b < bins; b++) {
      var lo = -1 + b * 0.1;
      labels.push(lo.toFixed(1));
    }
    for (var i = 0; i < R.allRhos.length; i++) {
      var r = R.allRhos[i];
      var idx = Math.min(bins - 1, Math.max(0, Math.floor((r + 1) * 10)));
      counts[idx]++;
    }
    var mu = meanArr(R.allRhos);
    var topCut = R.top20.length ? R.top20[R.top20.length - 1].rho : NaN;
    var botCut = R.bot20.length ? R.bot20[R.bot20.length - 1].rho : NaN;
    document.getElementById('distNote').textContent =
      '均值 ' + fmtRho(mu) + ' · Top20 门槛 ' + fmtRho(topCut) + ' · Bottom20 门槛 ' + fmtRho(botCut);

    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      grid: { top: 28, left: 44, right: 20, bottom: 30, containLabel: true },
      xAxis: { type: 'category', data: labels, axisLabel: { hideOverlap: true } },
      yAxis: { type: 'value', name: '标的数' },
      series: [{
        name: '股票数量',
        type: 'bar',
        data: counts.map(function (c, b) {
          var mid = -0.95 + b * 0.1;
          var col = mid >= 0.4 ? '#1d5fa7' : (mid <= -0.1 ? '#c2410c' : '#64748b');
          return { value: c, itemStyle: { color: col, borderRadius: [3, 3, 0, 0] } };
        })
      }]
    }, true);
  }

  /* ---- Sector & Market Breakdown ---- */
  function renderSectorChart(R) {
    var ch = getChart('chartSector');
    if (!ch) return;
    var rows = Object.keys(R.secBuckets).map(function (s) {
      return { s: s, mu: meanArr(R.secBuckets[s]), n: R.secBuckets[s].length };
    }).filter(function (x) { return x.n >= 3 && isFinite(x.mu); });
    rows.sort(function (a, b) { return a.mu - b.mu; });

    var el = document.getElementById('chartSector');
    el.style.height = Math.max(280, Math.min(420, rows.length * 24 + 48)) + 'px';
    ch.resize();

    ch.setOption({
      tooltip: {
        trigger: 'axis', confine: true, axisPointer: { type: 'shadow' },
        formatter: function (arr) {
          var p = arr[0];
          var row = rows[p.dataIndex];
          return esc(row.s) + '<br>平均相关性: <b>' + fmtRho(row.mu) + '</b> (' + row.n + '只)';
        }
      },
      grid: { top: 14, left: 10, right: 52, bottom: 24, containLabel: true },
      xAxis: { type: 'value', min: function (v) { return Math.min(-0.1, +(v.min - 0.05).toFixed(2)); }, max: function (v) { return Math.max(0.2, +(v.max + 0.08).toFixed(2)); } },
      yAxis: { type: 'category', data: rows.map(function (r) { return r.s; }) },
      series: [{
        type: 'bar',
        barMaxWidth: 18,
        data: rows.map(function (r) {
          return {
            value: +r.mu.toFixed(3),
            itemStyle: { color: r.s === R.target.s ? '#d97706' : (r.mu >= 0 ? '#2563eb' : '#c2410c') }
          };
        }),
        label: { show: true, position: 'right', formatter: function (p) { return fmtRho(p.value); }, fontSize: 11 }
      }]
    }, true);

    // Market & Benchmark badges
    var mktHtml = ['A', 'HK', 'US'].map(function (mk) {
      var lbl = mk === 'A' ? 'A股均值' : (mk === 'HK' ? '港股均值' : '美股均值');
      var v = meanArr(R.mktBuckets[mk]);
      return '<span class="cfnd-bm-badge">' + lbl + ': <b>' + fmtRho(v) + '</b></span>';
    }).join('');
    var bmHtml = Object.keys(R.bmCorrs).map(function (mk) {
      var b = R.bmCorrs[mk];
      return '<span class="cfnd-bm-badge">vs ' + esc(b.name) + ': <b>' + fmtRho(b.rho) + '</b></span>';
    }).join('');
    var macHtml = (R.macroCorrs || []).map(function (mc) {
      return '<span class="cfnd-bm-badge">vs ' + esc(mc.name) + ': <b>' + fmtRho(mc.rho) + '</b></span>';
    }).join('');
    document.getElementById('bmStrip').innerHTML = mktHtml + bmHtml + macHtml;
  }

  /* ---- 16x16 Cluster Correlation Heatmap ---- */
  function renderHeatmapChart(R) {
    var ch = getChart('chartHeatmap');
    if (!ch) return;
    var nodes = [{ idx: state.targetIdx, st: R.target }]
      .concat(R.top20.slice(0, 10))
      .concat(R.bot20.slice(0, 5));
    var labels = nodes.map(function (n) {
      var nm = toSimp(n.st.n);
      return nm.length > 6 ? nm.slice(0, 6) : nm;
    });
    var ser = activeSeries();
    var win = Math.min(state.win, ser.len);
    var start = Math.max(0, ser.len - win);

    var matrix = [];
    for (var i = 0; i < nodes.length; i++) {
      for (var j = 0; j < nodes.length; j++) {
        var r = (i === j) ? 1.0 : calcCorrPair(ser.data, ser.len, nodes[i].idx, nodes[j].idx, start, ser.len, state.method).rho;
        matrix.push([j, i, isFinite(r) ? +r.toFixed(2) : 0]);
      }
    }

    ch.setOption({
      tooltip: {
        position: 'top', confine: true,
        formatter: function (pr) {
          var a = nodes[pr.data[1]].st, b = nodes[pr.data[0]].st;
          return esc(toSimp(a.n)) + ' (' + esc(a.c) + ') × ' + esc(toSimp(b.n)) + ' (' + esc(b.c) + ')<br>ρ = <b>' + fmtRho(pr.data[2]) + '</b>';
        }
      },
      grid: { top: 18, left: 96, right: 64, bottom: 72 },
      xAxis: { type: 'category', data: labels, axisLabel: { rotate: 38, fontSize: 11 } },
      yAxis: { type: 'category', data: labels, inverse: true, axisLabel: { fontSize: 11 } },
      visualMap: {
        min: -1, max: 1, calculable: true, orient: 'vertical', right: 8, top: 'center',
        inRange: { color: ['#b91c1c', '#f87171', '#f1f5f9', '#60a5fa', '#1e3a8a'] }
      },
      series: [{
        type: 'heatmap',
        data: matrix,
        label: {
          show: true,
          fontSize: 9.5,
          formatter: function (pr) { return pr.data[2].toFixed(2); },
          color: function (pr) { return Math.abs(pr.data[2]) > 0.52 ? '#ffffff' : '#1e293b'; }
        }
      }]
    }, true);
  }

  /* ---- Export CSV ---- */
  function exportCsv() {
    var R = state.lastResult;
    if (!R) return;
    var lines = ['Side,Rank,Code,Name,Market,Sector,Correlation,High,Low,Beta,R2,ZScore,Ret1Y_Pct'];
    var add = function (list, side) {
      list.forEach(function (it, idx) {
        lines.push([
          side, idx + 1, it.st.c, '"' + toSimp(it.st.n).replace(/"/g, '""') + '"',
          it.st.m, '"' + (it.st.s || '') + '"',
          it.rho.toFixed(4), it.hi.toFixed(4), it.lo.toFixed(4),
          isFinite(it.beta) ? it.beta.toFixed(3) : '',
          isFinite(it.r2) ? it.r2.toFixed(4) : '',
          isFinite(it.z) ? it.z.toFixed(3) : '',
          it.st.r1y != null ? it.st.r1y : ''
        ].join(','));
      });
    };
    add(R.top20, 'Top20_Positive');
    add(R.bot20, 'Bottom20_Lowest');
    var blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'CFND_' + R.target.c + '_' + state.freq + state.win + '.csv';
    a.click();
  }

  /* ---- Search & Target Selection ---- */
  function findStockIdx(query) {
    if (!query || !state.meta) return -1;
    var q = String(query).trim().toUpperCase();
    var stocks = state.meta.stocks;
    // Exact code match first
    for (var i = 0; i < stocks.length; i++) {
      var c = stocks[i].c.toUpperCase();
      if (c === q || c.split('.')[0] === q || c.replace(/^0+/, '') === q.replace(/^0+/, '')) return i;
    }
    // Name / partial match
    for (var i = 0; i < stocks.length; i++) {
      var hay = (stocks[i].c + ' ' + toSimp(stocks[i].n) + ' ' + stocks[i].n + ' ' + stocks[i].bbg).toUpperCase();
      if (hay.indexOf(q) !== -1) return i;
    }
    return -1;
  }

  function selectTarget(idx) {
    if (idx < 0 || idx >= state.nStocks) return;
    state.targetIdx = idx;
    var st = state.meta.stocks[idx];
    document.getElementById('tickerInput').value = st.c + ' · ' + toSimp(st.n) + ' (' + st.m + ')';
    try {
      var u = new URL(location.href);
      u.searchParams.set('code', st.c);
      history.replaceState(null, '', u.toString());
    } catch (e) {}
    runCFND();
  }

  function syncQuickChips() {
    var curCode = state.meta && state.meta.stocks[state.targetIdx] ? state.meta.stocks[state.targetIdx].c : '';
    document.querySelectorAll('#quickChips .cfnd-chip').forEach(function (btn) {
      btn.classList.toggle('on', btn.dataset.code === curCode);
    });
  }

  function bindUI() {
    var inp = document.getElementById('tickerInput');
    var dd = document.getElementById('tickerDd');
    var clr = document.getElementById('tickerClear');

    function renderDd() {
      var q = (inp.value || '').trim().toLowerCase();
      if (!q || !state.meta) { dd.classList.remove('open'); return; }
      var hits = [];
      var stocks = state.meta.stocks;
      for (var i = 0; i < stocks.length && hits.length < 14; i++) {
        var s = stocks[i];
        var nm = toSimp(s.n);
        if ((s.c + ' ' + nm + ' ' + s.n + ' ' + s.bbg).toLowerCase().indexOf(q) !== -1) {
          hits.push({ idx: i, s: s, nm: nm });
        }
      }
      if (!hits.length) { dd.classList.remove('open'); return; }
      dd.innerHTML = hits.map(function (h) {
        return '<div class="cfnd-dd-item" data-idx="' + h.idx + '">' +
          '<span class="cfnd-dd-code">' + esc(h.s.c) + '</span>' +
          '<span class="cfnd-dd-mkt">' + esc(h.s.m) + '</span>' +
          '<span>' + esc(h.nm) + '</span>' +
          '<span class="cfnd-dd-sec">' + esc(h.s.s) + '</span>' +
        '</div>';
      }).join('');
      dd.classList.add('open');
    }

    inp.addEventListener('input', renderDd);
    inp.addEventListener('focus', function () { inp.select(); });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        var idx = findStockIdx(inp.value.split('·')[0].trim());
        if (idx >= 0) { dd.classList.remove('open'); selectTarget(idx); }
      }
    });
    clr.addEventListener('click', function () { inp.value = ''; inp.focus(); dd.classList.remove('open'); });
    dd.addEventListener('click', function (e) {
      var it = e.target.closest('.cfnd-dd-item');
      if (!it) return;
      dd.classList.remove('open');
      selectTarget(parseInt(it.dataset.idx, 10));
    });
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.cfnd-search-box')) dd.classList.remove('open');
    });

    document.getElementById('quickChips').addEventListener('click', function (e) {
      var b = e.target.closest('.cfnd-chip');
      if (!b) return;
      var idx = findStockIdx(b.dataset.code);
      if (idx >= 0) selectTarget(idx);
    });

    document.getElementById('mktFilter').addEventListener('change', function (e) { state.mkt = e.target.value; runCFND(); });
    document.getElementById('secFilter').addEventListener('change', function (e) { state.sec = e.target.value; runCFND(); });
    document.getElementById('methodSel').addEventListener('change', function (e) { state.method = e.target.value; runCFND(); });
    document.getElementById('chartSpanSel').addEventListener('change', function (e) { state.chartSpan = parseInt(e.target.value, 10); runCFND(); });

    document.getElementById('freqSel').addEventListener('change', function (e) {
      state.freq = e.target.value;
      var winSel = document.getElementById('winSel');
      if (state.freq === 'D') {
        winSel.innerHTML =
          '<option value="30" selected>30D (BBG默认)</option>' +
          '<option value="60">60D (3M)</option>' +
          '<option value="90">90D (4.5M)</option>' +
          '<option value="120">120D (6M)</option>' +
          '<option value="252">252D (1Y)</option>';
        state.win = 30;
      } else if (state.freq === 'M') {
        winSel.innerHTML =
          '<option value="12">12M (1Y)</option>' +
          '<option value="24" selected>24M (2Y)</option>' +
          '<option value="36">36M (3Y)</option>' +
          '<option value="60">60M (5Y)</option>';
        state.win = 24;
      } else {
        winSel.innerHTML =
          '<option value="13">13W (3M)</option>' +
          '<option value="26">26W (6M)</option>' +
          '<option value="52" selected>52W (1Y)</option>' +
          '<option value="104">104W (2Y)</option>' +
          '<option value="156">156W (3Y)</option>' +
          '<option value="260">260W (5Y)</option>';
        state.win = 52;
      }
      runCFND();
    });
    document.getElementById('winSel').addEventListener('change', function (e) { state.win = parseInt(e.target.value, 10); runCFND(); });

    document.getElementById('legendBtn').addEventListener('click', function () {
      document.getElementById('legendBox').classList.toggle('open');
    });

    document.getElementById('btnViewTiles').addEventListener('click', function () {
      state.viewMode = 'tiles';
      this.classList.add('on');
      document.getElementById('btnViewTable').classList.remove('on');
      if (state.lastResult) renderMatrix(state.lastResult);
    });
    document.getElementById('btnViewTable').addEventListener('click', function () {
      state.viewMode = 'table';
      this.classList.add('on');
      document.getElementById('btnViewTiles').classList.remove('on');
      if (state.lastResult) renderMatrix(state.lastResult);
    });
    document.getElementById('btnExportCsv').addEventListener('click', exportCsv);

    // Tile / Table row click -> Pair Deep-Dive; Pivot button -> switch Target
    document.getElementById('dualWrap').addEventListener('click', function (e) {
      var piv = e.target.closest('[data-pivot]');
      if (piv) {
        e.stopPropagation();
        selectTarget(parseInt(piv.dataset.pivot, 10));
        return;
      }
      var el = e.target.closest('[data-idx]');
      if (!el) return;
      state.pairIdx = parseInt(el.dataset.idx, 10);
      if (state.lastResult) {
        renderMatrix(state.lastResult);
        renderPairDeepDive(state.lastResult);
      }
    });

    // Pair quick pills
    document.getElementById('pairBar').addEventListener('click', function (e) {
      var pl = e.target.closest('[data-pair]');
      if (!pl) return;
      state.pairIdx = parseInt(pl.dataset.pair, 10);
      if (state.lastResult) {
        renderMatrix(state.lastResult);
        renderPairDeepDive(state.lastResult);
      }
    });
  }

  /* ---- Bootstrap ---- */
  function init() {
    bindUI();
    var metaUrls = ['./data/cfnd_meta.json', '/tools/cfnd/data/cfnd_meta.json', '../cfnd/data/cfnd_meta.json'];
    var binUrls = ['./data/cfnd_returns.bin', '/tools/cfnd/data/cfnd_returns.bin', '../cfnd/data/cfnd_returns.bin'];

    var pMeta = (window.WBFetch && WBFetch.fetchJSON)
      ? WBFetch.fetchJSON(metaUrls, { cacheKey: 'cfnd_meta_v1', timeoutMs: 15000 })
      : fetch(metaUrls[0]).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });

    var pDM = (window.WBFetch && WBFetch.fetchJSON)
      ? WBFetch.fetchJSON(['./data/cfnd_daily_meta.json', '/tools/cfnd/data/cfnd_daily_meta.json'], { cacheKey: 'cfnd_dm1', timeoutMs: 12000 }).catch(function () { return null; })
      : fetch('./data/cfnd_daily_meta.json').then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
    var pDB = fetchArrayBuffer(['./data/cfnd_daily_returns.bin', '/tools/cfnd/data/cfnd_daily_returns.bin']).catch(function () { return null; });

    Promise.all([pMeta, fetchArrayBuffer(binUrls), pDM, pDB])
      .then(function (res) {
        var meta = res[0], buf = res[1], dm = res[2], db = res[3];
        if (dm && db) {
          var di16 = new Int16Array(db);
          var nD = dm.n_dates;
          var aligned = new Float32Array(meta.n_stocks * nD);
          aligned.fill(NaN);
          var c2r = dm.code_to_row || {};
          for (var si = 0; si < meta.stocks.length; si++) {
            var rIdx = c2r[meta.stocks[si].c];
            if (rIdx == null) continue;
            var srcOff = rIdx * nD, dstOff = si * nD;
            for (var t = 0; t < nD; t++) {
              var v = di16[srcOff + t];
              if (v !== NAN_I16) aligned[dstOff + t] = v / SCALE;
            }
          }
          state.dailyMeta = dm;
          state.dailyRets = aligned;
        }
        var i16 = new Int16Array(buf);
        var f32 = new Float32Array(i16.length);
        for (var i = 0; i < i16.length; i++) {
          f32[i] = (i16[i] === NAN_I16) ? NaN : (i16[i] / SCALE);
        }
        state.meta = meta;
        state.weeklyRets = f32;
        state.nStocks = meta.n_stocks;
        state.nDates = meta.n_dates;

        document.getElementById('asofTxt').textContent =
          '数据截至 ' + (meta.asof_date || '') + ' · ' + meta.n_stocks + ' 只标的 · 5Y 周频';

        var qsCode = new URLSearchParams(location.search).get('code');
        var startIdx = qsCode ? findStockIdx(qsCode) : findStockIdx('00700');
        if (startIdx < 0) startIdx = 0;
        selectTarget(startIdx);
      })
      .catch(function (err) {
        document.getElementById('dualWrap').innerHTML =
          '<div class="cfnd-err" style="grid-column:1/-1">CFND 数据加载失败：' + esc(err && err.message ? err.message : String(err)) + '。请刷新页面重试。</div>';
      });
  }

  init();
})();
