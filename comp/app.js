(function () {
  'use strict';

  var COLORS = ['#2563eb', '#d97706', '#10b981', '#dc2626', '#7c3aed', '#0891b2', '#db2777', '#64748b'];

  var state = {
    meta: null,
    prices: null,
    basket: [],      // array of item indices (max 8)
    range: '52',     // '13'|'26'|'ytd'|'52'|'104'|'156'|'264'|'custom'
    startDate: '',
    endDate: '',
    mode: 'pct',     // 'pct' | 'idx' | 'rel'
    sortKey: 'tot',
    sortDir: -1,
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
  function fmtPct(v, plus) {
    if (v == null || !isFinite(v)) return '—';
    return (plus && v > 0 ? '+' : '') + v.toFixed(2) + '%';
  }
  function fmtN(v, d) {
    if (v == null || !isFinite(v)) return '—';
    return v.toFixed(d == null ? 2 : d);
  }
  function clsVal(v) {
    if (v == null || !isFinite(v)) return '';
    return v >= 0 ? 'val-up' : 'val-down';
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

  function resolveDateSlice() {
    var dates = state.meta.dates;
    var nD = dates.length;
    var i0 = 0, i1 = nD - 1;
    if (state.range === 'custom' && state.startDate && state.endDate) {
      for (var i = 0; i < nD; i++) {
        if (dates[i] >= state.startDate) { i0 = i; break; }
      }
      for (var j = nD - 1; j >= 0; j--) {
        if (dates[j] <= state.endDate) { i1 = j; break; }
      }
      if (i1 <= i0) i0 = Math.max(0, i1 - 12);
    } else if (state.range === 'ytd') {
      var yr = dates[nD - 1].slice(0, 4);
      i0 = Math.max(0, dates.findIndex(function (d) { return d.startsWith(yr); }) - 1);
    } else {
      var w = parseInt(state.range, 10) || 52;
      i0 = Math.max(0, nD - 1 - w);
    }
    return { i0: i0, i1: i1, dates: dates.slice(i0, i1 + 1) };
  }

  function buildModel() {
    if (!state.meta || !state.prices || !state.basket.length) return null;
    var sl = resolveDateSlice();
    var dates = sl.dates;
    var nD = state.meta.n_dates;
    var T = dates.length;

    var seriesList = state.basket.map(function (itemIdx, bPos) {
      var it = state.meta.items[itemIdx];
      var base = itemIdx * nD;
      var raw = [];
      var firstValid = NaN;
      for (var t = sl.i0; t <= sl.i1; t++) {
        var v = state.prices[base + t];
        if (!isFinite(firstValid) && isFinite(v) && v > 0) firstValid = v;
        raw.push(isFinite(v) && v > 0 ? v : NaN);
      }
      var pct = [], idx100 = [], dd = [], rets = [];
      var peak = -Infinity, maxDd = 0, curUw = 0, maxRec = 0, stillUw = false;
      var bestW = -Infinity, worstW = Infinity, posW = 0;

      for (var i = 0; i < T; i++) {
        var p = raw[i];
        if (isFinite(p) && isFinite(firstValid)) {
          pct.push(+(((p / firstValid) - 1) * 100).toFixed(2));
          idx100.push(+((p / firstValid) * 100).toFixed(2));
          if (p >= peak) {
            peak = p;
            if (curUw > maxRec) maxRec = curUw;
            curUw = 0;
            stillUw = false;
          } else {
            curUw++;
            stillUw = true;
            var d = (p / peak - 1) * 100;
            if (d < maxDd) maxDd = d;
          }
          dd.push(+((p / peak - 1) * 100).toFixed(2));
        } else {
          pct.push(null); idx100.push(null); dd.push(null);
        }
        if (i > 0 && isFinite(raw[i]) && isFinite(raw[i - 1])) {
          var r = raw[i] / raw[i - 1] - 1;
          rets.push(r);
          if (r > bestW) bestW = r;
          if (r < worstW) worstW = r;
          if (r > 0) posW++;
        } else {
          rets.push(NaN);
        }
      }
      if (curUw > maxRec) maxRec = curUw;

      var validR = rets.filter(function (x) { return isFinite(x); });
      var lastPct = null;
      for (var i = T - 1; i >= 0; i--) { if (pct[i] != null) { lastPct = pct[i]; break; } }
      var nW = validR.length;
      var cagr = (lastPct != null && nW >= 26) ? (Math.pow(1 + lastPct / 100, 52 / nW) - 1) * 100 : NaN;
      var mu = mean(validR), sd = std(validR);
      var vol = isFinite(sd) ? sd * Math.sqrt(52) * 100 : NaN;
      var sharpe = (isFinite(sd) && sd > 1e-9) ? (mu / sd) * Math.sqrt(52) : NaN;
      var downR = validR.filter(function (x) { return x < 0; });
      var dSd = downR.length >= 2 ? Math.sqrt(downR.reduce(function (a, b) { return a + b * b; }, 0) / downR.length) : NaN;
      var sortino = (isFinite(dSd) && dSd > 1e-9) ? (mu / dSd) * Math.sqrt(52) : NaN;
      var calmar = (isFinite(cagr) && maxDd < -0.5) ? cagr / Math.abs(maxDd) : NaN;

      return {
        idx: itemIdx,
        item: it,
        color: COLORS[bPos % COLORS.length],
        pct: pct, idx100: idx100, dd: dd, rets: rets,
        tot: lastPct, cagr: cagr, vol: vol, sharpe: sharpe, sortino: sortino,
        mdd: maxDd, calmar: calmar, maxRec: maxRec, stillUw: stillUw,
        winRate: nW ? (posW / nW) * 100 : NaN,
        bestW: isFinite(bestW) ? bestW * 100 : NaN,
        worstW: isFinite(worstW) ? worstW * 100 : NaN
      };
    });

    return { dates: dates, series: seriesList };
  }

  function renderBasketTags() {
    var html = state.basket.map(function (idx, pos) {
      var it = state.meta.items[idx];
      var col = COLORS[pos % COLORS.length];
      return '<span class="comp-tag" style="border-color:' + col + '">' +
        '<i class="comp-tag-dot" style="background:' + col + '"></i>' +
        '<span>' + esc(it.c) + ' ' + esc(toSimp(it.n)) + '</span>' +
        (state.basket.length > 1 ? '<button type="button" class="comp-tag-rm" data-rm="' + idx + '" title="移除">×</button>' : '') +
      '</span>';
    }).join('');
    document.getElementById('basketTags').innerHTML = html;
  }

  function renderAll() {
    if (!state.meta) return;
    renderBasketTags();
    var M = buildModel();
    state.lastModel = M;
    if (!M) return;

    document.getElementById('startDate').value = M.dates[0];
    document.getElementById('endDate').value = M.dates[M.dates.length - 1];
    document.getElementById('heroSub').textContent =
      M.dates[0] + ' 至 ' + M.dates[M.dates.length - 1] + ' (' + M.dates.length + ' 周) · ' + M.series.length + ' 只标的';

    renderMainChart(M);
    renderMetricsTable(M);
    renderDdChart(M);
    renderRiskRetChart(M);
    renderCorrChart(M);
  }

  function renderMainChart(M) {
    var ch = getChart('chartMain');
    if (!ch) return;
    var basePct = M.series[0].pct;
    var series = M.series.map(function (s, i) {
      var data;
      if (state.mode === 'idx') data = s.idx100;
      else if (state.mode === 'rel') data = s.pct.map(function (v, t) { return (v != null && basePct[t] != null) ? +(v - basePct[t]).toFixed(2) : null; });
      else data = s.pct;
      return {
        name: toSimp(s.item.n) + ' (' + s.item.c + ')',
        type: 'line',
        data: data,
        showSymbol: false,
        lineStyle: { width: i === 0 ? 2.6 : 2.0, color: s.color },
        itemStyle: { color: s.color }
      };
    });

    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      legend: { top: 0, type: 'scroll' },
      grid: { top: 38, left: 52, right: 24, bottom: 48, containLabel: true },
      dataZoom: [{ type: 'slider', height: 18, bottom: 6, start: 0, end: 100 }],
      xAxis: { type: 'category', data: M.dates, axisLabel: { hideOverlap: true } },
      yAxis: { type: 'value', scale: state.mode === 'idx', axisLabel: { formatter: state.mode === 'idx' ? '{value}' : '{value}%' } },
      series: series
    }, true);
  }

  function renderMetricsTable(M) {
    var cols = [
      { k: 'tot', lbl: '区间涨跌' },
      { k: 'cagr', lbl: '年化收益' },
      { k: 'vol', lbl: '年化波动' },
      { k: 'sharpe', lbl: 'Sharpe' },
      { k: 'sortino', lbl: 'Sortino' },
      { k: 'mdd', lbl: '最大回撤' },
      { k: 'calmar', lbl: 'Calmar' },
      { k: 'maxRec', lbl: '最长回撤(周)' },
      { k: 'winRate', lbl: '周胜率' }
    ];
    var sorted = M.series.slice().sort(function (a, b) {
      var va = a[state.sortKey], vb = b[state.sortKey];
      var na = (va == null || !isFinite(va)), nb = (vb == null || !isFinite(vb));
      if (na && nb) return 0;
      if (na) return 1;
      if (nb) return -1;
      return (va - vb) * state.sortDir;
    });

    var ths = '<th class="tl">标的</th>' + cols.map(function (c) {
      var arr = state.sortKey === c.k ? (state.sortDir < 0 ? ' ↓' : ' ↑') : '';
      return '<th data-sort="' + c.k + '">' + c.lbl + arr + '</th>';
    }).join('') + '<th>联动工具</th>';

    var body = sorted.map(function (s) {
      var cEnc = encodeURIComponent(s.item.c);
      return '<tr>' +
        '<td class="tl"><i class="comp-tag-dot" style="display:inline-block;margin-right:6px;background:' + s.color + '"></i><b>' + esc(s.item.c) + '</b> ' + esc(toSimp(s.item.n)) + ' <span style="font-size:10.5px;color:var(--ink3)">' + esc(s.item.m) + '</span></td>' +
        '<td class="' + clsVal(s.tot) + '">' + fmtPct(s.tot, true) + '</td>' +
        '<td class="' + clsVal(s.cagr) + '">' + fmtPct(s.cagr, true) + '</td>' +
        '<td>' + fmtPct(s.vol, false) + '</td>' +
        '<td class="' + clsVal(s.sharpe) + '">' + fmtN(s.sharpe, 2) + '</td>' +
        '<td>' + fmtN(s.sortino, 2) + '</td>' +
        '<td class="val-down">' + fmtPct(s.mdd, false) + '</td>' +
        '<td>' + fmtN(s.calmar, 2) + '</td>' +
        '<td>' + s.maxRec + (s.stillUw ? '*' : '') + '</td>' +
        '<td>' + (isFinite(s.winRate) ? s.winRate.toFixed(0) + '%' : '—') + '</td>' +
        '<td><a class="comp-jump" href="../cfnd/?code=' + cEnc + '">CFND</a><a class="comp-jump" href="../seag/?code=' + cEnc + '">SEAG</a><a class="comp-jump" href="../beta/?code=' + cEnc + '">BETA</a></td>' +
      '</tr>';
    }).join('');

    document.getElementById('metricsTableWrap').innerHTML =
      '<table class="comp-tbl"><thead><tr>' + ths + '</tr></thead><tbody>' + body + '</tbody></table>';
  }

  function renderDdChart(M) {
    var ch = getChart('chartDd');
    if (!ch) return;
    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      legend: { top: 0, type: 'scroll' },
      grid: { top: 38, left: 50, right: 20, bottom: 26, containLabel: true },
      xAxis: { type: 'category', data: M.dates, axisLabel: { hideOverlap: true } },
      yAxis: { type: 'value', max: 0, axisLabel: { formatter: '{value}%' } },
      series: M.series.map(function (s) {
        return {
          name: toSimp(s.item.n),
          type: 'line',
          data: s.dd,
          showSymbol: false,
          lineStyle: { width: 1.8, color: s.color },
          itemStyle: { color: s.color },
          areaStyle: { opacity: 0.06, color: s.color }
        };
      })
    }, true);
  }

  function renderRiskRetChart(M) {
    var ch = getChart('chartRiskRet');
    if (!ch) return;
    var pts = M.series.filter(function (s) { return isFinite(s.vol) && s.tot != null; }).map(function (s) {
      var yVal = isFinite(s.cagr) ? s.cagr : s.tot;
      return {
        name: toSimp(s.item.n),
        value: [+s.vol.toFixed(1), +yVal.toFixed(2), isFinite(s.sharpe) ? +s.sharpe.toFixed(2) : 0],
        symbolSize: Math.max(14, Math.min(34, 14 + Math.abs(s.sharpe || 0) * 14)),
        itemStyle: { color: s.color, opacity: 0.88 }
      };
    });
    ch.setOption({
      tooltip: {
        trigger: 'item', confine: true,
        formatter: function (p) {
          return '<b>' + esc(p.name) + '</b><br>年化波动率: ' + p.value[0] + '%<br>收益率: ' + fmtPct(p.value[1], true) + '<br>Sharpe: ' + fmtN(p.value[2], 2);
        }
      },
      grid: { top: 24, left: 48, right: 24, bottom: 34, containLabel: true },
      xAxis: { type: 'value', name: '年化波动率 (%)', nameLocation: 'middle', nameGap: 22 },
      yAxis: { type: 'value', name: '年化/区间收益 (%)' },
      series: [{
        type: 'scatter', data: pts,
        label: { show: true, position: 'top', formatter: '{b}', fontSize: 11 },
        markLine: { silent: true, symbol: 'none', data: [{ yAxis: 0, lineStyle: { color: '#94a3b8', type: 'dashed' } }] }
      }]
    }, true);
  }

  function renderCorrChart(M) {
    var ch = getChart('chartCorr');
    if (!ch) return;
    var n = M.series.length;
    var lbls = M.series.map(function (s) {
      var nm = toSimp(s.item.n);
      return nm.length > 6 ? nm.slice(0, 6) : nm;
    });
    function pairCorr(a, b) {
      var xs = [], ys = [];
      for (var i = 0; i < a.length && i < b.length; i++) {
        if (isFinite(a[i]) && isFinite(b[i])) { xs.push(a[i]); ys.push(b[i]); }
      }
      if (xs.length < 6) return 0;
      var mx = mean(xs), my = mean(ys), sxx = 0, syy = 0, sxy = 0;
      for (var i = 0; i < xs.length; i++) {
        var dx = xs[i] - mx, dy = ys[i] - my;
        sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
      }
      var d = Math.sqrt(sxx * syy);
      return d > 1e-12 ? sxy / d : 0;
    }
    var mat = [];
    for (var i = 0; i < n; i++) {
      for (var j = 0; j < n; j++) {
        var r = (i === j) ? 1.0 : pairCorr(M.series[i].rets, M.series[j].rets);
        mat.push([j, i, +r.toFixed(2)]);
      }
    }
    ch.setOption({
      tooltip: {
        position: 'top', confine: true,
        formatter: function (p) { return esc(lbls[p.data[1]]) + ' × ' + esc(lbls[p.data[0]]) + ': <b>' + p.data[2].toFixed(2) + '</b>'; }
      },
      grid: { top: 14, left: 74, right: 54, bottom: 56 },
      xAxis: { type: 'category', data: lbls, axisLabel: { rotate: 32, fontSize: 11 } },
      yAxis: { type: 'category', data: lbls, inverse: true, axisLabel: { fontSize: 11 } },
      visualMap: { min: -1, max: 1, orient: 'vertical', right: 4, top: 'center', inRange: { color: ['#b91c1c', '#f87171', '#f1f5f9', '#60a5fa', '#1e3a8a'] } },
      series: [{
        type: 'heatmap', data: mat,
        label: { show: true, fontSize: 10.5, formatter: function (p) { return p.data[2].toFixed(2); }, color: function (p) { return Math.abs(p.data[2]) > 0.52 ? '#fff' : '#1e293b'; } }
      }]
    }, true);
  }

  function exportCsv() {
    var M = state.lastModel;
    if (!M) return;
    var lines = ['Code,Name,Market,TotalRet%,CAGR%,AnnVol%,Sharpe,Sortino,MaxDD%,Calmar,MaxRecoveryWks,WinRate%'];
    M.series.forEach(function (s) {
      lines.push([
        s.item.c, '"' + toSimp(s.item.n) + '"', s.item.m,
        s.tot, isFinite(s.cagr) ? s.cagr.toFixed(2) : '', isFinite(s.vol) ? s.vol.toFixed(2) : '',
        isFinite(s.sharpe) ? s.sharpe.toFixed(2) : '', isFinite(s.sortino) ? s.sortino.toFixed(2) : '',
        s.mdd.toFixed(2), isFinite(s.calmar) ? s.calmar.toFixed(2) : '', s.maxRec,
        isFinite(s.winRate) ? s.winRate.toFixed(1) : ''
      ].join(','));
    });
    var blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'COMP_' + M.dates[0] + '_' + M.dates[M.dates.length - 1] + '.csv';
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

  function addToBasket(idx) {
    if (idx < 0 || state.basket.indexOf(idx) !== -1 || state.basket.length >= 8) return;
    state.basket.push(idx);
    renderAll();
  }

  function setBasketCodes(codes) {
    var arr = [];
    codes.forEach(function (c) {
      var idx = findIdx(c);
      if (idx >= 0 && arr.indexOf(idx) === -1 && arr.length < 8) arr.push(idx);
    });
    if (arr.length) {
      state.basket = arr;
      renderAll();
    }
  }

  function bindUI() {
    var inp = document.getElementById('addInput'), dd = document.getElementById('addDd');
    function showDd() {
      var q = (inp.value || '').trim().toLowerCase();
      if (!q || !state.meta) { dd.classList.remove('open'); return; }
      var hits = [];
      for (var i = 0; i < state.meta.items.length && hits.length < 12; i++) {
        var it = state.meta.items[i], nm = toSimp(it.n);
        if ((it.c + ' ' + nm + ' ' + it.n).toLowerCase().indexOf(q) !== -1) hits.push({ idx: i, it: it, nm: nm });
      }
      if (!hits.length) { dd.classList.remove('open'); return; }
      dd.innerHTML = hits.map(function (h) {
        return '<div class="comp-dd-item" data-idx="' + h.idx + '"><span class="comp-dd-code">' + esc(h.it.c) + '</span><span class="comp-dd-mkt">' + esc(h.it.m) + '</span><span>' + esc(h.nm) + '</span></div>';
      }).join('');
      dd.classList.add('open');
    }
    inp.addEventListener('input', showDd);
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        var i = findIdx(inp.value);
        if (i >= 0) { addToBasket(i); inp.value = ''; dd.classList.remove('open'); }
      }
    });
    dd.addEventListener('click', function (e) {
      var el = e.target.closest('.comp-dd-item');
      if (!el) return;
      addToBasket(parseInt(el.dataset.idx, 10));
      inp.value = ''; dd.classList.remove('open');
    });
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.comp-search')) dd.classList.remove('open');
    });

    document.getElementById('basketTags').addEventListener('click', function (e) {
      var b = e.target.closest('[data-rm]');
      if (!b || state.basket.length <= 1) return;
      var rm = parseInt(b.dataset.rm, 10);
      state.basket = state.basket.filter(function (x) { return x !== rm; });
      renderAll();
    });

    document.getElementById('rangeSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-rng]');
      if (!b) return;
      state.range = b.dataset.rng;
      this.querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x === b); });
      renderAll();
    });

    document.getElementById('modeSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-mode]');
      if (!b) return;
      state.mode = b.dataset.mode;
      this.querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x === b); });
      renderAll();
    });

    function onDateChange() {
      state.range = 'custom';
      state.startDate = document.getElementById('startDate').value;
      state.endDate = document.getElementById('endDate').value;
      document.querySelectorAll('#rangeSeg button').forEach(function (x) { x.classList.remove('on'); });
      renderAll();
    }
    document.getElementById('startDate').addEventListener('change', onDateChange);
    document.getElementById('endDate').addEventListener('change', onDateChange);

    document.getElementById('presetBar').addEventListener('click', function (e) {
      var b = e.target.closest('.comp-preset');
      if (!b) return;
      setBasketCodes(b.dataset.codes.split(','));
    });

    document.getElementById('metricsTableWrap').addEventListener('click', function (e) {
      var th = e.target.closest('th[data-sort]');
      if (!th) return;
      var k = th.dataset.sort;
      if (state.sortKey === k) state.sortDir = -state.sortDir;
      else { state.sortKey = k; state.sortDir = -1; }
      renderAll();
    });

    document.getElementById('btnExportCsv').addEventListener('click', exportCsv);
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
          '数据截至 ' + (state.meta.asof_date || '') + ' · ' + state.meta.n_items + ' 只标的 · 5Y 对比';
        var qs = new URLSearchParams(location.search);
        var rawCodes = qs.get('codes') || qs.get('code');
        if (rawCodes) setBasketCodes(rawCodes.split(','));
        else setBasketCodes(['NVDA', 'AVGO', 'AMD', 'ASML', '^GSPC']);
      })
      .catch(function (err) {
        document.getElementById('metricsTableWrap').innerHTML =
          '<div class="comp-err">COMP 数据加载失败：' + esc(err && err.message ? err.message : String(err)) + '</div>';
      });
  }

  init();
})();
