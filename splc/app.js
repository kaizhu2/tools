(function () {
  'use strict';

  var state = { data: null, list: [], cur: null };

  function fmt(v, d, suf) {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    return Number(v).toFixed(d === undefined ? 1 : d) + (suf || '');
  }
  function fmtSgn(v, d, suf) {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    var n = Number(v);
    return (n > 0 ? '+' : '') + n.toFixed(d === undefined ? 1 : d) + (suf || '%');
  }
  function getChart(id) {
    var el = document.getElementById(id);
    if (!el || typeof echarts === 'undefined') return null;
    return echarts.getInstanceByDom(el) || echarts.init(el);
  }
  function avgOf(arr, key) {
    var vs = (arr || []).map(function (x) { return x[key]; }).filter(function (v) { return v !== null && v !== undefined && isFinite(v); });
    if (!vs.length) return null;
    return vs.reduce(function (a, b) { return a + Number(b); }, 0) / vs.length;
  }

  function renderPresets() {
    var presets = (state.data && state.data.presets) || [];
    var curCode = state.cur ? state.cur.c : '';
    document.getElementById('presetChips').innerHTML = '<span style="font-size:11.5px;color:var(--ink3);font-weight:700">龙头产业链：</span>' +
      presets.map(function (c) {
        var st = state.data.stocks[c];
        if (!st) return '';
        return '<button class="chip-btn' + (c === curCode ? ' on' : '') + '" data-code="' + c + '" type="button">' + c + ' ' + st.n + '</button>';
      }).join('');
    document.querySelectorAll('#presetChips .chip-btn').forEach(function (b) {
      b.onclick = function () { selectStock(b.getAttribute('data-code')); };
    });
  }

  function selectStock(code) {
    if (!state.data || !state.data.stocks) return;
    var st = state.data.stocks[code];
    if (!st) {
      var up = String(code || '').trim().toUpperCase();
      st = state.list.find(function (x) { return x.c.toUpperCase() === up || x.n === code || x.c.toUpperCase().indexOf(up) === 0; });
    }
    if (!st) return;
    state.cur = st;
    document.getElementById('splcInput').value = st.c + ' ' + st.n;
    document.getElementById('lnkDes').href = '../des/?code=' + encodeURIComponent(st.c);
    document.getElementById('lnkRv').href = '../rv/?code=' + encodeURIComponent(st.c);
    document.getElementById('lnkEeo').href = '../eeo/?code=' + encodeURIComponent(st.c);
    renderPresets();
    renderAll();
  }

  function renderAll() {
    var st = state.cur;
    if (!st) return;
    var sups = st.suppliers || [];
    var custs = st.customers || [];
    var supPe = avgOf(sups, 'pe'), cusPe = avgOf(custs, 'pe');
    var supRg = avgOf(sups, 'rev_g'), cusRg = avgOf(custs, 'rev_g');

    var kpis = [
      { l: '中心标的 (' + st.m + ' · ' + st.s + ')', v: st.n + ' (' + st.c + ')', s: '现价 ' + fmt(st.px, 2) + ' · 市值 $' + fmt(st.mc, 1, 'B') },
      { l: '估值与成长', v: fmt(st.pe, 1, 'x PE'), s: '营收增速 ' + fmtSgn(st.rev_g, 1) + ' · 净利 ' + fmtSgn(st.ni_g, 1) + ' · 目标空间 ' + fmtSgn(st.tp_up, 1) },
      { l: '上游供应商映射', v: sups.length + ' 家', s: '上市节点均 PE ' + fmt(supPe, 1, 'x') + ' · 均营收增速 ' + fmtSgn(supRg, 1) },
      { l: '下游客户 / 渠道', v: custs.length + ' 家', s: '上市节点均 PE ' + fmt(cusPe, 1, 'x') + ' · 均营收增速 ' + fmtSgn(cusRg, 1) },
      { l: '客户集中度 (Top1 / Top5)', v: st.top1_pct + ' / ' + st.top5_pct, s: st.basis || '年报 / 产业链口径' }
    ];
    document.getElementById('kpiStrip').innerHTML = kpis.map(function (c) {
      return '<div class="kpi-card"><div class="kl">' + c.l + '</div><div class="kv">' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    document.getElementById('graphTitle').textContent = '一、' + st.n + ' (' + st.c + ') 上下游供应链拓扑图谱（上游 ' + sups.length + ' · 下游 ' + custs.length + '）';
    var noteEl = document.getElementById('companyNote');
    if (st.note) { noteEl.style.display = 'block'; noteEl.innerHTML = '<b>产业链定位：</b>' + st.note; }
    else noteEl.style.display = 'none';

    renderGraph(st, sups, custs);
    renderTables(sups, custs);
    renderCompare(st, sups, custs);
  }

  function renderGraph(st, sups, custs) {
    var ch = getChart('chartGraph');
    if (!ch) return;
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    var ink = dark ? '#e2e8f0' : '#1e293b';
    var nodes = [{
      id: 'CENTER', name: st.n + '\n' + st.c + (st.pe != null ? ('\nPE ' + Number(st.pe).toFixed(1) + 'x') : ''),
      x: 500, y: 200, symbolSize: 64,
      itemStyle: { color: '#d97706', borderColor: '#fef3c7', borderWidth: 3 },
      label: { show: true, color: '#fff', fontWeight: 800, fontSize: 11.5 },
      stockCode: st.c
    }];
    var links = [];
    sups.forEach(function (s, i) {
      var id = 'S_' + i;
      var y = sups.length === 1 ? 200 : (36 + i * (328 / Math.max(1, sups.length - 1)));
      var listed = !!(s.code && state.data.stocks[s.code]);
      nodes.push({
        id: id,
        name: s.name + (s.code ? (' (' + s.code + ')') : ''),
        x: 130, y: y, symbolSize: listed ? 40 : 30,
        itemStyle: { color: listed ? '#2563eb' : '#64748b', borderColor: listed ? '#bfdbfe' : '#cbd5e1', borderWidth: 2 },
        label: { show: true, position: 'right', color: ink, fontSize: 11, fontWeight: listed ? 700 : 500 },
        stockCode: listed ? s.code : '',
        meta: s
      });
      links.push({
        source: id, target: 'CENTER',
        lineStyle: { color: '#3b82f6', width: listed ? 2.2 : 1.3, curveness: 0.14, opacity: 0.78 },
        label: { show: false }
      });
    });
    custs.forEach(function (c, i) {
      var id = 'C_' + i;
      var y = custs.length === 1 ? 200 : (36 + i * (328 / Math.max(1, custs.length - 1)));
      var listed = !!(c.code && state.data.stocks[c.code]);
      nodes.push({
        id: id,
        name: c.name + (c.code ? (' (' + c.code + ')') : ''),
        x: 870, y: y, symbolSize: listed ? 40 : 30,
        itemStyle: { color: listed ? '#12874a' : '#7c3aed', borderColor: listed ? '#bbf7d0' : '#ddd6fe', borderWidth: 2 },
        label: { show: true, position: 'left', color: ink, fontSize: 11, fontWeight: listed ? 700 : 500 },
        stockCode: listed ? c.code : '',
        meta: c
      });
      links.push({
        source: 'CENTER', target: id,
        lineStyle: { color: '#10b981', width: listed ? 2.2 : 1.3, curveness: 0.14, opacity: 0.78 },
        label: { show: false }
      });
    });

    ch.setOption({
      animation: false,
      tooltip: {
        trigger: 'item',
        formatter: function (p) {
          if (p.dataType === 'edge') return '供应链传导路径';
          var d = p.data || {}, m = d.meta;
          if (!m) return '<b>' + st.n + ' (' + st.c + ')</b><br/>PE: ' + fmt(st.pe, 1, 'x') + ' · 营收增速: ' + fmtSgn(st.rev_g, 1);
          return '<b>' + m.name + (m.code ? ' (' + m.code + ')' : '') + '</b><br/>关系：' + (m.share || '—') + (m.role ? '<br/>定位：' + m.role : '') +
            (m.pe != null ? '<br/>NTM PE：' + fmt(m.pe, 1, 'x') + ' · 营收增速：' + fmtSgn(m.rev_g, 1) : '') +
            (d.stockCode ? '<br/><span style="color:#3b82f6">点击节点穿透查看其供应链 →</span>' : '');
        }
      },
      series: [{
        type: 'graph', layout: 'none', roam: false,
        edgeSymbol: ['none', 'arrow'], edgeSymbolSize: [4, 9],
        data: nodes, links: links
      }]
    }, true);
    ch.off('click');
    ch.on('click', function (p) {
      if (p && p.data && p.data.stockCode && p.data.stockCode !== st.c) {
        selectStock(p.data.stockCode);
      }
    });
  }

  function renderTables(sups, custs) {
    function buildRows(arr, emptyTxt) {
      if (!arr.length) return '<tr><td colspan="5" style="color:var(--ink3);text-align:center;padding:16px">' + emptyTxt + '</td></tr>';
      return arr.map(function (x) {
        var canJump = !!(x.code && state.data.stocks[x.code]);
        return '<tr class="' + (canJump ? 'clickable' : '') + '" data-jump="' + (canJump ? x.code : '') + '">' +
          '<td><b>' + x.name + '</b>' + (x.code ? ' <span class="tag-sm">' + x.code + '</span>' : '') + '</td>' +
          '<td><div>' + (x.share || '—') + '</div><div style="font-size:10.5px;color:var(--ink3)">' + (x.role || '') + '</div></td>' +
          '<td>' + fmt(x.pe, 1, 'x') + '</td>' +
          '<td>' + fmtSgn(x.rev_g, 1) + '</td>' +
          '<td>' + fmtSgn(x.tp_up, 1) + '</td>' +
        '</tr>';
      }).join('');
    }
    document.getElementById('suppTbody').innerHTML = buildRows(sups, '暂无上游上市供应商反向映射（可点击右侧客户节点探索）');
    document.getElementById('custTbody').innerHTML = buildRows(custs, '暂无下游客户披露记录');
    document.querySelectorAll('tr.clickable[data-jump]').forEach(function (tr) {
      tr.onclick = function () { selectStock(tr.getAttribute('data-jump')); };
    });
  }

  function renderCompare(st, sups, custs) {
    var ch = getChart('chartCompare');
    if (!ch) return;
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    var ink = dark ? '#cbd5e1' : '#334155';
    var cats = ['上游供应商均值', st.n + ' (中心)', '下游客户均值'];
    ch.setOption({
      animation: false,
      tooltip: { trigger: 'axis' },
      legend: { top: 4, textStyle: { color: ink, fontSize: 11 } },
      grid: { left: 50, right: 20, top: 38, bottom: 28, containLabel: true },
      xAxis: { type: 'category', data: cats, axisLabel: { color: ink } },
      yAxis: { type: 'value', axisLabel: { color: ink } },
      series: [
        { name: 'NTM PE (x)', type: 'bar', data: [avgOf(sups, 'pe'), st.pe, avgOf(custs, 'pe')].map(function (v) { return v != null ? +Number(v).toFixed(1) : null; }), itemStyle: { color: '#2563eb' } },
        { name: '营收增速 (%)', type: 'bar', data: [avgOf(sups, 'rev_g'), st.rev_g, avgOf(custs, 'rev_g')].map(function (v) { return v != null ? +Number(v).toFixed(1) : null; }), itemStyle: { color: '#0d9488' } },
        { name: '目标价空间 (%)', type: 'bar', data: [avgOf(sups, 'tp_up'), st.tp_up, avgOf(custs, 'tp_up')].map(function (v) { return v != null ? +Number(v).toFixed(1) : null; }), itemStyle: { color: '#d97706' } }
      ]
    }, true);
  }

  function bindEvents() {
    var inp = document.getElementById('splcInput'), dd = document.getElementById('splcDd');
    inp.addEventListener('input', function () {
      var q = inp.value.trim().toUpperCase();
      if (!q || !state.list.length) { dd.classList.remove('open'); return; }
      var hits = state.list.filter(function (x) {
        return x.c.toUpperCase().indexOf(q) !== -1 || x.n.toUpperCase().indexOf(q) !== -1;
      }).slice(0, 12);
      dd.innerHTML = hits.map(function (x) {
        return '<div class="sp-dd-item" data-code="' + x.c + '"><span><b>' + x.c + '</b> ' + x.n + '</span><span class="tag-sm">' + x.s + ' · 上' + x.suppliers.length + '/下' + x.customers.length + '</span></div>';
      }).join('') || '<div class="sp-dd-item"><span>未匹配到供应链标的</span></div>';
      dd.querySelectorAll('.sp-dd-item[data-code]').forEach(function (el) {
        el.onclick = function () { dd.classList.remove('open'); selectStock(el.getAttribute('data-code')); };
      });
      dd.classList.add('open');
    });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { dd.classList.remove('open'); selectStock(inp.value.trim().split(' ')[0]); }
    });
    document.getElementById('btnGo').onclick = function () {
      dd.classList.remove('open'); selectStock(inp.value.trim().split(' ')[0]);
    };
    document.addEventListener('click', function (e) { if (e.target && e.target.closest && !e.target.closest('.sp-search')) dd.classList.remove('open'); });
    window.addEventListener('desk-theme-change', function () { if (state.cur) renderAll(); });
  }

  function init() {
    bindEvents();
    WBFetch.fetchJSON(['./data/splc_data.json', 'data/splc_data.json', '../splc/data/splc_data.json'], { timeoutMs: 20000 })
      .then(function (d) {
        state.data = d;
        state.list = Object.keys(d.stocks || {}).map(function (k) { return d.stocks[k]; });
        document.getElementById('asofTxt').textContent = '更新 ' + (d.updated_at || '') + ' · ' + (d.n_stocks || 0) + ' 标的 / ' + (d.n_edges || 0) + ' 供应链边';
        var params = new URLSearchParams(window.location.search);
        var req = params.get('code') || (d.presets && d.presets[0]) || 'NVDA';
        selectStock(req);
      })
      .catch(function (err) {
        document.getElementById('kpiStrip').innerHTML = '<div class="kpi-card"><div class="kl">加载失败</div><div class="ks">' + (err && err.message ? err.message : String(err)) + '</div></div>';
      });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
