(function () {
  'use strict';

  var state = {
    index: null,
    shards: {},
    curItem: null,
    curRec: null,
    spagMode: 'eps'   // 'eps' | 'sales' | 'pe'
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
    return (plus && v > 0 ? '+' : '') + v.toFixed(1) + '%';
  }
  function clsVal(v) {
    if (v == null || !isFinite(v)) return '';
    return v >= 0 ? 'val-up' : 'val-down';
  }

  function lastValid(arr) {
    if (!arr) return { v: null, i: -1 };
    for (var i = arr.length - 1; i >= 0; i--) {
      if (arr[i] != null && isFinite(arr[i])) return { v: arr[i], i: i };
    }
    return { v: null, i: -1 };
  }
  function revPct(arr, monthsBack) {
    var cur = lastValid(arr);
    if (cur.i < monthsBack || cur.v == null) return null;
    var prev = null;
    for (var j = cur.i - monthsBack; j >= Math.max(0, cur.i - monthsBack - 2); j--) {
      if (arr[j] != null && isFinite(arr[j]) && Math.abs(arr[j]) > 0.02) { prev = arr[j]; break; }
    }
    if (prev == null) return null;
    return ((cur.v - prev) / Math.abs(prev)) * 100.0;
  }

  function loadShard(mk) {
    if (state.shards[mk]) return Promise.resolve(state.shards[mk]);
    var urls = ['./data/eeo_' + mk + '.json', '/tools/eeo/data/eeo_' + mk + '.json', '../eeo/data/eeo_' + mk + '.json'];
    var p = (window.WBFetch && WBFetch.fetchJSON)
      ? WBFetch.fetchJSON(urls, { cacheKey: 'eeo_shard_' + mk, timeoutMs: 15000 })
      : fetch(urls[0]).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
    return p.then(function (d) { state.shards[mk] = d; return d; });
  }

  function renderAll() {
    if (!state.curItem || !state.curRec) return;
    renderKpis();
    renderRevTable();
    renderSpagChart();
    renderJawsChart();
    renderDispChart();
    renderTpChart();
    renderAnrChart();
    syncChips();
  }

  function renderKpis() {
    var it = state.curItem, R = state.curRec;
    var epsL = lastValid(R.eps), sdL = lastValid(R.sd), neL = lastValid(R.ne);
    var pxL = lastValid(R.px), tpL = lastValid(R.tp), rtgL = lastValid(R.rtg);
    var buyL = lastValid(R.buy), sellL = lastValid(R.sell);
    var e26L = lastValid(R.e26), e27L = lastValid(R.e27), e28L = lastValid(R.e28);

    var rev3m = revPct(R.eps, 3), rev1y = revPct(R.eps, 12);
    var px3m = revPct(R.px, 3);
    var cv = (epsL.v != null && Math.abs(epsL.v) > 0.02 && sdL.v != null) ? (sdL.v / Math.abs(epsL.v)) * 100 : null;
    var tpUp = (tpL.v != null && pxL.v != null && pxL.v > 0) ? ((tpL.v / pxL.v) - 1) * 100 : null;
    var cagr2y = (e26L.v && e28L.v && e26L.v > 0 && e28L.v > 0) ? (Math.pow(e28L.v / e26L.v, 0.5) - 1) * 100 : null;

    var resSig = (rev3m != null && px3m != null)
      ? (rev3m > 2 && px3m < rev3m - 5 ? '盈利上修·股价滞涨' : (rev3m < -2 && px3m > 5 ? '盈利下修·拔估值警惕' : '量价预期基本同步'))
      : '—';

    document.getElementById('kpiStrip').innerHTML =
      '<div class="eeo-kpi">' +
        '<div class="eeo-kpi-lbl">下季 EPS (1FQ) &amp; 修正 (' + esc(it.c) + ')</div>' +
        '<div class="eeo-kpi-val">' + fmtN(epsL.v, 2) + ' <span class="' + clsVal(rev3m) + '" style="font-size:13px">3M ' + fmtPct(rev3m, true) + '</span></div>' +
        '<div class="eeo-kpi-sub">1M ' + fmtPct(revPct(R.eps, 1), true) + ' · 6M ' + fmtPct(revPct(R.eps, 6), true) + ' · 1Y ' + fmtPct(rev1y, true) + '</div>' +
      '</div>' +
      '<div class="eeo-kpi">' +
        '<div class="eeo-kpi-lbl">财年 EPS 路径 (FY26 → FY28)</div>' +
        '<div class="eeo-kpi-val">' + fmtN(e26L.v, 2) + ' → ' + fmtN(e27L.v, 2) + ' → ' + fmtN(e28L.v, 2) + '</div>' +
        '<div class="eeo-kpi-sub">FY26–28 隐含 2Y CAGR: ' + fmtPct(cagr2y, true) + '</div>' +
      '</div>' +
      '<div class="eeo-kpi">' +
        '<div class="eeo-kpi-lbl">分析师分歧度 (CV = StdDev/|EPS|)</div>' +
        '<div class="eeo-kpi-val">' + (cv != null ? cv.toFixed(1) + '%' : '—') + '</div>' +
        '<div class="eeo-kpi-sub">覆盖分析师 ' + (neL.v != null ? neL.v + ' 家' : '—') + (cv != null ? (cv < 8 ? ' · 高度一致' : (cv > 20 ? ' · 分歧显著' : ' · 分歧适中')) : '') + '</div>' +
      '</div>' +
      '<div class="eeo-kpi">' +
        '<div class="eeo-kpi-lbl">一致目标价与隐含空间 (TP Upside)</div>' +
        '<div class="eeo-kpi-val ' + clsVal(tpUp) + '">' + fmtPct(tpUp, true) + '</div>' +
        '<div class="eeo-kpi-sub">目标价 ' + fmtN(tpL.v, 2) + ' vs 现价 ' + fmtN(pxL.v, 2) + '</div>' +
      '</div>' +
      '<div class="eeo-kpi">' +
        '<div class="eeo-kpi-lbl">BBG 综合评级 (1–5) &amp; Buy/Sell</div>' +
        '<div class="eeo-kpi-val">' + fmtN(rtgL.v, 2) + ' <span style="font-size:12.5px;color:var(--ink3)">/ 5.0</span></div>' +
        '<div class="eeo-kpi-sub">Buy ' + (buyL.v != null ? buyL.v : '—') + ' 家 · Sell ' + (sellL.v != null ? sellL.v : '—') + ' 家</div>' +
      '</div>' +
      '<div class="eeo-kpi">' +
        '<div class="eeo-kpi-lbl">预期与股价共振诊断 (3M)</div>' +
        '<div class="eeo-kpi-val" style="font-size:15px">' + resSig + '</div>' +
        '<div class="eeo-kpi-sub">3M EPS ' + fmtPct(rev3m, true) + ' vs 3M 股价 ' + fmtPct(px3m, true) + '</div>' +
      '</div>';
  }

  function renderRevTable() {
    var it = state.curItem, R = state.curRec;
    document.getElementById('tblSub').textContent = toSimp(it.n) + ' (' + it.c + ' · ' + it.s + ') · 最新数据月 ' + R.ym[R.ym.length - 1];

    var rows = [
      { lbl: '下季一致预期 EPS (1FQ)', arr: R.eps, d: 3 },
      { lbl: '下季一致预期 Sales (1FQ)', arr: R.sal, d: 1 },
      { lbl: 'FY2026 一致预期 EPS', arr: R.e26, d: 3 },
      { lbl: 'FY2027 一致预期 EPS', arr: R.e27, d: 3 },
      { lbl: 'FY2028 一致预期 EPS', arr: R.e28, d: 3 },
      { lbl: 'FY2026 一致预期 Sales', arr: R.s26, d: 1 },
      { lbl: 'FY2027 一致预期 Sales', arr: R.s27, d: 1 },
      { lbl: '卖方一致目标价 (TP)', arr: R.tp, d: 2 }
    ];

    var body = rows.map(function (rw) {
      var cur = lastValid(rw.arr).v;
      var r1 = revPct(rw.arr, 1), r3 = revPct(rw.arr, 3), r6 = revPct(rw.arr, 6), r12 = revPct(rw.arr, 12);
      return '<tr>' +
        '<td class="tl">' + rw.lbl + '</td>' +
        '<td style="font-weight:700">' + fmtN(cur, rw.d) + '</td>' +
        '<td class="' + clsVal(r1) + '">' + fmtPct(r1, true) + '</td>' +
        '<td class="' + clsVal(r3) + '">' + fmtPct(r3, true) + '</td>' +
        '<td class="' + clsVal(r6) + '">' + fmtPct(r6, true) + '</td>' +
        '<td class="' + clsVal(r12) + '">' + fmtPct(r12, true) + '</td>' +
      '</tr>';
    }).join('');

    document.getElementById('revTableWrap').innerHTML =
      '<table class="eeo-tbl"><thead><tr><th class="tl">预期指标</th><th>最新值</th><th>近 1M 修正</th><th>近 3M 修正</th><th>近 6M 修正</th><th>近 1Y 修正</th></tr></thead><tbody>' + body + '</tbody></table>';
  }

  function renderSpagChart() {
    var ch = getChart('chartSpag');
    if (!ch) return;
    var R = state.curRec;
    var s26, s27, s28, title;
    if (state.spagMode === 'sales') {
      s26 = R.s26; s27 = R.s27; s28 = R.s28; title = '财年营收 Sales 一致预期意面图 (FY26 / FY27 / FY28)';
    } else if (state.spagMode === 'pe') {
      s26 = R.pe26; s27 = R.pe27; s28 = R.pe28; title = '财年远期 P/E 一致预期演变图 (FY26 / FY27 / FY28)';
    } else {
      s26 = R.e26; s27 = R.e27; s28 = R.e28; title = '财年 EPS 一致预期演变意面图 (FY26 / FY27 / FY28)';
    }
    document.getElementById('spagTitle').textContent = title;

    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      legend: { top: 0, data: ['FY2026', 'FY2027', 'FY2028'] },
      grid: { top: 38, left: 54, right: 20, bottom: 28, containLabel: true },
      xAxis: { type: 'category', data: R.ym, axisLabel: { hideOverlap: true } },
      yAxis: { type: 'value', scale: true },
      series: [
        { name: 'FY2026', type: 'line', data: s26, connectNulls: true, showSymbol: false, lineStyle: { width: 2.3, color: '#2563eb' }, itemStyle: { color: '#2563eb' } },
        { name: 'FY2027', type: 'line', data: s27, connectNulls: true, showSymbol: false, lineStyle: { width: 2.3, color: '#d97706' }, itemStyle: { color: '#d97706' } },
        { name: 'FY2028', type: 'line', data: s28, connectNulls: true, showSymbol: false, lineStyle: { width: 2.3, color: '#10b981' }, itemStyle: { color: '#10b981' } }
      ]
    }, true);
  }

  function renderJawsChart() {
    var ch = getChart('chartJaws');
    if (!ch) return;
    var R = state.curRec;
    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      legend: { top: 0, data: ['股价 (左轴)', (R.e26 && R.e26.some(function(v){return v!=null;}) ? 'FY26 全年 EPS (右轴)' : '1FQ EPS (右轴)')] },
      grid: { top: 38, left: 50, right: 48, bottom: 28, containLabel: true },
      xAxis: { type: 'category', data: R.ym, axisLabel: { hideOverlap: true } },
      yAxis: [
        { type: 'value', name: '股价', scale: true },
        { type: 'value', name: 'EPS', scale: true, splitLine: { show: false } }
      ],
      series: [
        { name: '股价 (左轴)', type: 'line', data: R.px, connectNulls: true, showSymbol: false, lineStyle: { width: 2.2, color: '#2563eb' }, itemStyle: { color: '#2563eb' } },
        { name: (R.e26 && R.e26.some(function(v){return v!=null;}) ? 'FY26 全年 EPS (右轴)' : '1FQ EPS (右轴)'), type: 'line', yAxisIndex: 1, data: (R.e26 && R.e26.some(function(v){return v!=null;}) ? R.e26 : R.eps), connectNulls: true, showSymbol: false, lineStyle: { width: 2.2, color: '#d97706' }, itemStyle: { color: '#d97706' } }
      ]
    }, true);
  }

  function renderDispChart() {
    var ch = getChart('chartDisp');
    if (!ch) return;
    var R = state.curRec;
    var cvArr = R.eps.map(function (e, i) {
      var sd = R.sd[i];
      if (e == null || sd == null || Math.abs(e) < 0.02) return null;
      return +Math.min(100, (sd / Math.abs(e)) * 100).toFixed(1);
    });
    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      legend: { top: 0, data: ['预期分歧度 CV%', '覆盖分析师家数'] },
      grid: { top: 38, left: 48, right: 44, bottom: 28, containLabel: true },
      xAxis: { type: 'category', data: R.ym, axisLabel: { hideOverlap: true } },
      yAxis: [
        { type: 'value', name: 'CV%', axisLabel: { formatter: '{value}%' } },
        { type: 'value', name: '家数', splitLine: { show: false } }
      ],
      series: [
        { name: '预期分歧度 CV%', type: 'line', data: cvArr, connectNulls: true, showSymbol: false, lineStyle: { width: 2.2, color: '#dc2626' }, areaStyle: { color: 'rgba(220,38,38,0.10)' } },
        { name: '覆盖分析师家数', type: 'bar', yAxisIndex: 1, data: R.ne, itemStyle: { color: 'rgba(37,99,235,0.35)' } }
      ]
    }, true);
  }

  function renderTpChart() {
    var ch = getChart('chartTp');
    if (!ch) return;
    var R = state.curRec;
    var upArr = R.px.map(function (p, i) {
      var tp = R.tp[i];
      if (p == null || tp == null || p <= 0) return null;
      return +(((tp / p) - 1) * 100).toFixed(1);
    });
    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      legend: { top: 0, data: ['实际股价', '一致目标价', '隐含空间%'] },
      grid: { top: 38, left: 50, right: 46, bottom: 28, containLabel: true },
      xAxis: { type: 'category', data: R.ym, axisLabel: { hideOverlap: true } },
      yAxis: [
        { type: 'value', name: '价格', scale: true },
        { type: 'value', name: '空间%', axisLabel: { formatter: '{value}%' }, splitLine: { show: false } }
      ],
      series: [
        { name: '实际股价', type: 'line', data: R.px, connectNulls: true, showSymbol: false, lineStyle: { width: 2.2, color: '#2563eb' }, itemStyle: { color: '#2563eb' } },
        { name: '一致目标价', type: 'line', data: R.tp, connectNulls: true, showSymbol: false, lineStyle: { width: 2.0, type: 'dashed', color: '#d97706' }, itemStyle: { color: '#d97706' } },
        { name: '隐含空间%', type: 'bar', yAxisIndex: 1, data: upArr, itemStyle: { color: 'rgba(16,185,129,0.32)' } }
      ]
    }, true);
  }

  function renderAnrChart() {
    var ch = getChart('chartAnr');
    if (!ch) return;
    var R = state.curRec;
    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      legend: { top: 0, data: ['BBG 评级 (1–5)', 'Buy 推荐数', 'Sell 推荐数'] },
      grid: { top: 38, left: 46, right: 46, bottom: 28, containLabel: true },
      xAxis: { type: 'category', data: R.ym, axisLabel: { hideOverlap: true } },
      yAxis: [
        { type: 'value', name: '评级', min: 1, max: 5 },
        { type: 'value', name: '家数', splitLine: { show: false } }
      ],
      series: [
        { name: 'BBG 评级 (1–5)', type: 'line', data: R.rtg, connectNulls: true, showSymbol: false, lineStyle: { width: 2.5, color: '#d97706' }, itemStyle: { color: '#d97706' } },
        { name: 'Buy 推荐数', type: 'bar', yAxisIndex: 1, data: R.buy, itemStyle: { color: upHex(), opacity: 0.45 } },
        { name: 'Sell 推荐数', type: 'bar', yAxisIndex: 1, data: R.sell, itemStyle: { color: downHex(), opacity: 0.65 } }
      ]
    }, true);
  }

  function exportCsv() {
    if (!state.curItem || !state.curRec) return;
    var R = state.curRec;
    var lines = ['Month,Price,NTM_EPS,EPS_StdDev,NumEst,TargetPrice,BBG_Rating,BuyRec,SellRec,FY26_EPS,FY27_EPS,FY28_EPS'];
    for (var i = 0; i < R.ym.length; i++) {
      lines.push([R.ym[i], R.px[i], R.eps[i], R.sd[i], R.ne[i], R.tp[i], R.rtg[i], R.buy[i], R.sell[i], R.e26[i], R.e27[i], R.e28[i]]
        .map(function (v) { return v == null ? '' : v; }).join(','));
    }
    var blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'EEO_' + state.curItem.c + '.csv';
    a.click();
  }

  function findItem(q) {
    if (!q || !state.index) return null;
    var s = String(q).trim().toUpperCase();
    var items = state.index.items;
    for (var i = 0; i < items.length; i++) {
      var c = items[i].c.toUpperCase();
      if (c === s || c.split('.')[0] === s || c.replace(/^0+/, '') === s.replace(/^0+/, '')) return items[i];
    }
    for (var i = 0; i < items.length; i++) {
      if ((items[i].c + ' ' + toSimp(items[i].n) + ' ' + items[i].n).toUpperCase().indexOf(s) !== -1) return items[i];
    }
    return null;
  }

  function selectStock(it) {
    if (!it) return;
    state.curItem = it;
    document.getElementById('tickerInput').value = it.c + ' · ' + toSimp(it.n) + ' (' + it.m + ')';
    try {
      var u = new URL(location.href);
      u.searchParams.set('code', it.c);
      history.replaceState(null, '', u.toString());
    } catch (e) {}
    loadShard(it.m).then(function (sh) {
      state.curRec = sh[it.c];
      renderAll();
    }).catch(function (err) {
      document.getElementById('revTableWrap').innerHTML = '<div class="eeo-err">加载分片失败: ' + esc(err.message) + '</div>';
    });
  }

  function syncChips() {
    var c = state.curItem ? state.curItem.c : '';
    document.querySelectorAll('#quickChips .eeo-chip').forEach(function (b) { b.classList.toggle('on', b.dataset.code === c); });
  }

  function bindUI() {
    var inp = document.getElementById('tickerInput'), dd = document.getElementById('tickerDd');
    function showDd() {
      var q = (inp.value || '').trim().toLowerCase();
      if (!q || !state.index) { dd.classList.remove('open'); return; }
      var hits = [];
      for (var i = 0; i < state.index.items.length && hits.length < 14; i++) {
        var it = state.index.items[i], nm = toSimp(it.n);
        if ((it.c + ' ' + nm + ' ' + it.n).toLowerCase().indexOf(q) !== -1) hits.push({ it: it, nm: nm });
      }
      if (!hits.length) { dd.classList.remove('open'); return; }
      dd.innerHTML = hits.map(function (h) {
        return '<div class="eeo-dd-item" data-code="' + esc(h.it.c) + '"><span class="eeo-dd-code">' + esc(h.it.c) + '</span><span class="eeo-dd-mkt">' + esc(h.it.m) + '</span><span>' + esc(h.nm) + '</span><span class="eeo-dd-sec">' + esc(h.it.s) + '</span></div>';
      }).join('');
      dd.classList.add('open');
    }
    inp.addEventListener('input', showDd);
    inp.addEventListener('focus', function () { inp.select(); });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        var it = findItem(inp.value.split('·')[0].trim());
        if (it) { dd.classList.remove('open'); selectStock(it); }
      }
    });
    document.getElementById('tickerClear').addEventListener('click', function () { inp.value = ''; inp.focus(); dd.classList.remove('open'); });
    dd.addEventListener('click', function (e) {
      var el = e.target.closest('.eeo-dd-item');
      if (!el) return;
      dd.classList.remove('open');
      selectStock(findItem(el.dataset.code));
    });
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.eeo-search')) dd.classList.remove('open');
    });
    document.getElementById('quickChips').addEventListener('click', function (e) {
      var b = e.target.closest('.eeo-chip');
      if (b) selectStock(findItem(b.dataset.code));
    });
    document.getElementById('spagSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-spag]');
      if (!b) return;
      state.spagMode = b.dataset.spag;
      this.querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x === b); });
      renderSpagChart();
    });
    document.getElementById('btnExportCsv').addEventListener('click', exportCsv);
    window.addEventListener('desk-updown-change', renderAll);
    window.addEventListener('hkdesk:colormode', renderAll);
  }

  function init() {
    bindUI();
    var urls = ['./data/eeo_index.json', '/tools/eeo/data/eeo_index.json', '../eeo/data/eeo_index.json'];
    var p = (window.WBFetch && WBFetch.fetchJSON)
      ? WBFetch.fetchJSON(urls, { cacheKey: 'eeo_idx_v1', timeoutMs: 12000 })
      : fetch(urls[0]).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
    p.then(function (idx) {
      state.index = idx;
      document.getElementById('asofTxt').textContent =
        '数据截至 ' + (idx.asof_date || '') + ' · ' + idx.n_stocks + ' 只标的 · 5Y 一致预期';
      var qs = new URLSearchParams(location.search).get('code');
      selectStock(findItem(qs || 'NVDA') || idx.items[0]);
    }).catch(function (err) {
      document.getElementById('revTableWrap').innerHTML =
        '<div class="eeo-err">EEO 数据加载失败：' + esc(err && err.message ? err.message : String(err)) + '</div>';
    });
  }

  init();
})();
