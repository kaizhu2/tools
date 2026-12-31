(function () {
  'use strict';

  var state = {
    index: null,
    shards: {},
    curItem: null,
    curRows: []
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
  function fmtPct(v, plus) {
    if (v == null || !isFinite(v)) return '—';
    return (plus && v > 0 ? '+' : '') + v.toFixed(2) + '%';
  }
  function clsVal(v) {
    if (v == null || !isFinite(v)) return '';
    return v >= 0 ? 'val-up' : 'val-down';
  }
  function mean(a) {
    if (!a.length) return NaN;
    var s = 0;
    for (var i = 0; i < a.length; i++) s += a[i];
    return s / a.length;
  }

  function loadShard(mk) {
    if (state.shards[mk]) return Promise.resolve(state.shards[mk]);
    var urls = ['./data/ern_' + mk + '.json', '/tools/ern/data/ern_' + mk + '.json', '../ern/data/ern_' + mk + '.json'];
    var p = (window.WBFetch && WBFetch.fetchJSON)
      ? WBFetch.fetchJSON(urls, { cacheKey: 'ern_shard_' + mk, timeoutMs: 15000 })
      : fetch(urls[0]).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
    return p.then(function (d) { state.shards[mk] = d; return d; });
  }

  function renderAll() {
    if (!state.curItem || !state.curRows.length) return;
    renderKpis();
    renderEpsChart();
    renderReactChart();
    renderQuadChart();
    renderEventChart();
    renderTable();
    syncChips();
  }

  function renderKpis() {
    var it = state.curItem;
    var rows = state.curRows;
    var latest = rows[rows.length - 1];
    var r1ws = rows.map(function (r) { return r.r1w; }).filter(function (v) { return v != null; });
    var pre1ws = rows.map(function (r) { return r.pre1w; }).filter(function (v) { return v != null; });
    var r1ms = rows.map(function (r) { return r.r1m; }).filter(function (v) { return v != null; });
    var abs1w = r1ws.map(Math.abs);
    var pos1w = r1ws.filter(function (v) { return v > 0; }).length;
    var win1w = r1ws.length ? (pos1w / r1ws.length) * 100 : NaN;

    var yoyPosR = rows.filter(function (r) { return r.yoy != null && r.yoy > 0 && r.r1w != null; }).map(function (r) { return r.r1w; });
    var yoyNegR = rows.filter(function (r) { return r.yoy != null && r.yoy <= 0 && r.r1w != null; }).map(function (r) { return r.r1w; });

    // Consecutive YoY > 0 streak from latest backwards
    var streak = 0;
    for (var i = rows.length - 1; i >= 0; i--) {
      if (rows[i].yoy != null && rows[i].yoy > 0) streak++;
      else break;
    }

    document.getElementById('kpiStrip').innerHTML =
      '<div class="ern-kpi">' +
        '<div class="ern-kpi-lbl">最新财报 · ' + esc(it.c) + ' · ' + esc(it.s) + '</div>' +
        '<div class="ern-kpi-val">' + esc(toSimp(it.n)) + ' <span style="font-size:12.5px;color:var(--blue)">' + esc(latest.p) + '</span></div>' +
        '<div class="ern-kpi-sub">公告日 ' + esc(latest.d) + ' · EPS ' + latest.eps.toFixed(2) + ' (YoY ' + (latest.yoy != null ? (latest.yoy >= 0 ? '+' : '') + latest.yoy.toFixed(1) + '%' : '—') + ')</div>' +
      '</div>' +
      '<div class="ern-kpi">' +
        '<div class="ern-kpi-lbl">财报后 1W 平均涨跌 &amp; 胜率</div>' +
        '<div class="ern-kpi-val ' + clsVal(mean(r1ws)) + '">' + fmtPct(mean(r1ws), true) + '</div>' +
        '<div class="ern-kpi-sub">上涨胜率 ' + (isFinite(win1w) ? win1w.toFixed(0) + '% (' + pos1w + '/' + r1ws.length + ')' : '—') + '</div>' +
      '</div>' +
      '<div class="ern-kpi">' +
        '<div class="ern-kpi-lbl">财报周平均振幅 (Avg |1W Move|)</div>' +
        '<div class="ern-kpi-val">' + (abs1w.length ? mean(abs1w).toFixed(2) + '%' : '—') + '</div>' +
        '<div class="ern-kpi-sub">最大单季周涨 ' + (r1ws.length ? fmtPct(Math.max.apply(null, r1ws), true) : '—') + ' / 跌 ' + (r1ws.length ? fmtPct(Math.min.apply(null, r1ws), true) : '—') + '</div>' +
      '</div>' +
      '<div class="ern-kpi">' +
        '<div class="ern-kpi-lbl">财报后 1M 漂移均值 (PEAD)</div>' +
        '<div class="ern-kpi-val ' + clsVal(mean(r1ms)) + '">' + fmtPct(mean(r1ms), true) + '</div>' +
        '<div class="ern-kpi-sub">统计近 ' + r1ms.length + ' 季 4 周漂移均值</div>' +
      '</div>' +
      '<div class="ern-kpi">' +
        '<div class="ern-kpi-lbl">业绩正增 vs 负增期 1W 反应</div>' +
        '<div class="ern-kpi-val">' + fmtPct(mean(yoyPosR), true) + ' <span style="font-size:12.5px;color:var(--ink3)">/ ' + fmtPct(mean(yoyNegR), true) + '</span></div>' +
        '<div class="ern-kpi-sub">正增 ' + yoyPosR.length + ' 季 vs 负增 ' + yoyNegR.length + ' 季</div>' +
      '</div>' +
      '<div class="ern-kpi">' +
        '<div class="ern-kpi-lbl">连续同比正增长季数 (Streak)</div>' +
        '<div class="ern-kpi-val">' + streak + ' 季</div>' +
        '<div class="ern-kpi-sub">财报前1W均值 ' + fmtPct(mean(pre1ws), true) + (it.next_d ? ' · 下次预计 ' + esc(it.next_d) : '') + '</div>' +
      '</div>';
  }

  function renderEpsChart() {
    var ch = getChart('chartEps');
    if (!ch) return;
    var rows = state.curRows;
    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      legend: { top: 0, data: ['可比 EPS', '同比增速 YoY (%)'] },
      grid: { top: 38, left: 48, right: 48, bottom: 32, containLabel: true },
      xAxis: { type: 'category', data: rows.map(function (r) { return r.p; }), axisLabel: { rotate: 35, fontSize: 10.5 } },
      yAxis: [
        { type: 'value', name: 'EPS' },
        { type: 'value', name: 'YoY%', axisLabel: { formatter: '{value}%' }, splitLine: { show: false } }
      ],
      series: [
        { name: '可比 EPS', type: 'bar', barMaxWidth: 22, itemStyle: { color: '#2563eb', borderRadius: [3, 3, 0, 0] }, data: rows.map(function (r) { return r.eps; }) },
        { name: '同比增速 YoY (%)', type: 'line', yAxisIndex: 1, symbolSize: 6, lineStyle: { width: 2.2, color: '#d97706' }, itemStyle: { color: '#d97706' }, data: rows.map(function (r) { return r.yoy; }) }
      ]
    }, true);
  }

  function renderReactChart() {
    var ch = getChart('chartReact');
    if (!ch) return;
    var rows = state.curRows.filter(function (r) { return r.r1w != null; });
    var up = upHex(), dn = downHex();
    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      legend: { top: 0, data: ['财报后 1W (%)', '财报后 1M (%)'] },
      grid: { top: 38, left: 46, right: 20, bottom: 32, containLabel: true },
      xAxis: { type: 'category', data: rows.map(function (r) { return r.p; }), axisLabel: { rotate: 35, fontSize: 10.5 } },
      yAxis: { type: 'value', axisLabel: { formatter: '{value}%' } },
      series: [
        {
          name: '财报后 1W (%)', type: 'bar', barMaxWidth: 18,
          data: rows.map(function (r) { return { value: r.r1w, itemStyle: { color: r.r1w >= 0 ? up : dn, borderRadius: [3, 3, 0, 0] } }; })
        },
        {
          name: '财报后 1M (%)', type: 'line', symbolSize: 6,
          lineStyle: { width: 2, color: '#6366f1' }, itemStyle: { color: '#6366f1' },
          data: rows.map(function (r) { return r.r1m; })
        }
      ]
    }, true);
  }

  function renderQuadChart() {
    var ch = getChart('chartQuad');
    if (!ch) return;
    var pts = state.curRows.filter(function (r) { return r.sue != null && r.r1w != null; }).map(function (r) {
      return {
        value: [r.sue, r.r1w, r.p, r.d],
        itemStyle: { color: r.r1w >= 0 ? upHex() : downHex(), opacity: 0.85 }
      };
    });
    ch.setOption({
      tooltip: {
        trigger: 'item', confine: true,
        formatter: function (p) {
          return '<b>' + esc(p.data.value[2]) + '</b> (' + p.data.value[3] + ')<br>SUE 惊喜度: ' + p.data.value[0] + '<br>财报后 1W: ' + fmtPct(p.data.value[1], true);
        }
      },
      grid: { top: 24, left: 48, right: 24, bottom: 34, containLabel: true },
      xAxis: { type: 'value', name: 'SUE 季节性惊喜度', nameLocation: 'middle', nameGap: 22 },
      yAxis: { type: 'value', name: '财报后 1W (%)' },
      series: [{
        type: 'scatter', symbolSize: 9, data: pts,
        label: { show: true, position: 'top', formatter: function (p) { return p.data.value[2].slice(2); }, fontSize: 10 },
        markLine: { silent: true, symbol: 'none', data: [{ xAxis: 0, lineStyle: { color: '#94a3b8', type: 'dashed' } }, { yAxis: 0, lineStyle: { color: '#94a3b8', type: 'dashed' } }] }
      }]
    }, true);
  }

  function renderEventChart() {
    var ch = getChart('chartEvent');
    if (!ch) return;
    var lbls = ['T−2W', 'T−1W', '公告前(0)', 'T+1W', 'T+2W', 'T+3W', 'T+4W'];
    function avgPath(list) {
      return lbls.map(function (_, idx) {
        var vs = list.map(function (r) { return r.path && r.path[idx] != null ? r.path[idx] : null; }).filter(function (v) { return v != null; });
        return vs.length ? +mean(vs).toFixed(2) : null;
      });
    }
    var withPath = state.curRows.filter(function (r) { return Array.isArray(r.path); });
    var posL = withPath.filter(function (r) { return r.yoy != null && r.yoy > 0; });
    var negL = withPath.filter(function (r) { return r.yoy != null && r.yoy <= 0; });

    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      legend: { top: 0, data: ['全部财报均值', 'EPS YoY>0 均值', 'EPS YoY≤0 均值'] },
      grid: { top: 38, left: 48, right: 20, bottom: 26, containLabel: true },
      xAxis: { type: 'category', data: lbls },
      yAxis: { type: 'value', axisLabel: { formatter: '{value}%' } },
      series: [
        { name: '全部财报均值', type: 'line', data: avgPath(withPath), symbolSize: 6, lineStyle: { width: 2.2, color: '#2563eb' }, itemStyle: { color: '#2563eb' } },
        { name: 'EPS YoY>0 均值', type: 'line', data: avgPath(posL), symbolSize: 5, lineStyle: { width: 2, type: 'dashed', color: upHex() }, itemStyle: { color: upHex() } },
        { name: 'EPS YoY≤0 均值', type: 'line', data: avgPath(negL), symbolSize: 5, lineStyle: { width: 2, type: 'dashed', color: downHex() }, itemStyle: { color: downHex() } }
      ]
    }, true);
  }

  function renderTable() {
    var it = state.curItem;
    document.getElementById('tblSub').textContent = toSimp(it.n) + ' (' + it.c + ') · 按公告日期倒序展示近 ' + state.curRows.length + ' 期';
    var rev = state.curRows.slice().reverse();
    var body = rev.map(function (r) {
      var sueHtml = r.sue == null ? '—' : '<span class="ern-badge ' + (r.sue >= 0 ? 'pos' : 'neg') + '">' + (r.sue >= 0 ? '+' : '') + r.sue.toFixed(2) + '</span>';
      return '<tr>' +
        '<td class="tl"><b>' + esc(r.p) + '</b></td>' +
        '<td class="tl">' + esc(r.d) + (r.tm ? ' <span style="color:var(--ink3);font-size:11px">' + esc(r.tm) + '</span>' : '') + '</td>' +
        '<td style="font-weight:700">' + r.eps.toFixed(3) + '</td>' +
        '<td>' + (r.act != null ? r.act.toFixed(3) : '—') + '</td>' +
        '<td class="' + clsVal(r.yoy) + '">' + (r.yoy != null ? (r.yoy >= 0 ? '+' : '') + r.yoy.toFixed(1) + '%' : '—') + '</td>' +
        '<td class="' + clsVal(r.qoq) + '">' + (r.qoq != null ? (r.qoq >= 0 ? '+' : '') + r.qoq.toFixed(1) + '%' : '—') + '</td>' +
        '<td>' + sueHtml + '</td>' +
        '<td class="' + clsVal(r.pre1w) + '">' + fmtPct(r.pre1w, true) + '</td>' +
        '<td class="' + clsVal(r.r1w) + '">' + fmtPct(r.r1w, true) + '</td>' +
        '<td class="' + clsVal(r.a1w) + '">' + fmtPct(r.a1w, true) + '</td>' +
        '<td class="' + clsVal(r.r1m) + '">' + fmtPct(r.r1m, true) + '</td>' +
      '</tr>';
    }).join('');
    document.getElementById('tblWrap').innerHTML =
      '<table class="ern-tbl"><thead><tr><th class="tl">财报期</th><th class="tl">公告日期</th><th>可比 EPS</th><th>报告 EPS</th><th>YoY %</th><th>QoQ %</th><th>SUE</th><th>前 1W 抢跑</th><th>后 1W 涨跌</th><th>后 1W 超额</th><th>后 1M 漂移</th></tr></thead><tbody>' + body + '</tbody></table>';
  }

  function exportCsv() {
    if (!state.curItem || !state.curRows.length) return;
    var lines = ['Period,AnnDate,AnnTime,CompEPS,ActualEPS,YoY%,QoQ%,SUE,Ret1W%,Excess1W%,Ret1M%'];
    state.curRows.slice().reverse().forEach(function (r) {
      lines.push([r.p, r.d, r.tm || '', r.eps, r.act == null ? '' : r.act, r.yoy == null ? '' : r.yoy, r.qoq == null ? '' : r.qoq, r.sue == null ? '' : r.sue, r.r1w == null ? '' : r.r1w, r.a1w == null ? '' : r.a1w, r.r1m == null ? '' : r.r1m].join(','));
    });
    var blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'ERN_' + state.curItem.c + '.csv';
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
      state.curRows = sh[it.c] || [];
      renderAll();
    }).catch(function (err) {
      document.getElementById('tblWrap').innerHTML = '<div class="ern-err">加载分片失败: ' + esc(err.message) + '</div>';
    });
  }

  function syncChips() {
    var c = state.curItem ? state.curItem.c : '';
    document.querySelectorAll('#quickChips .ern-chip').forEach(function (b) {
      b.classList.toggle('on', b.dataset.code === c);
    });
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
        return '<div class="ern-dd-item" data-code="' + esc(h.it.c) + '"><span class="ern-dd-code">' + esc(h.it.c) + '</span><span class="ern-dd-mkt">' + esc(h.it.m) + '</span><span>' + esc(h.nm) + '</span><span class="ern-dd-sec">' + esc(h.it.s) + '</span></div>';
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
      var el = e.target.closest('.ern-dd-item');
      if (!el) return;
      dd.classList.remove('open');
      selectStock(findItem(el.dataset.code));
    });
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.ern-search')) dd.classList.remove('open');
    });
    document.getElementById('quickChips').addEventListener('click', function (e) {
      var b = e.target.closest('.ern-chip');
      if (!b) return;
      selectStock(findItem(b.dataset.code));
    });
    document.getElementById('btnExportCsv').addEventListener('click', exportCsv);
    window.addEventListener('desk-updown-change', renderAll);
    window.addEventListener('hkdesk:colormode', renderAll);
  }

  function init() {
    bindUI();
    var urls = ['./data/ern_index.json', '/tools/ern/data/ern_index.json', '../ern/data/ern_index.json'];
    var p = (window.WBFetch && WBFetch.fetchJSON)
      ? WBFetch.fetchJSON(urls, { cacheKey: 'ern_idx_v1', timeoutMs: 12000 })
      : fetch(urls[0]).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
    p.then(function (idx) {
      state.index = idx;
      document.getElementById('asofTxt').textContent =
        '数据截至 ' + (idx.asof_date || '') + ' · ' + idx.n_stocks + ' 只标的 · 近 20 季财报';
      var qs = new URLSearchParams(location.search).get('code');
      selectStock(findItem(qs || 'NVDA') || idx.items[0]);
    }).catch(function (err) {
      document.getElementById('tblWrap').innerHTML =
        '<div class="ern-err">ERN 数据加载失败：' + esc(err && err.message ? err.message : String(err)) + '</div>';
    });
  }

  init();
})();
