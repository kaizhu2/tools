(function () {
  'use strict';

  var METRICS = [
    { key: 'px', label: '股价 (PX)', unit: '', axis: 'left', color: '#2b5f8a', type: 'line', width: 2.5 },
    { key: 'roe', label: 'ROE', unit: '%', axis: 'right', color: '#d97706', type: 'line', width: 2 },
    { key: 'roic', label: 'ROIC', unit: '%', axis: 'right', color: '#7c3aed', type: 'line', width: 2 },
    { key: 'gm', label: '毛利率', unit: '%', axis: 'right', color: '#059669', type: 'line', width: 2 },
    { key: 'opm', label: '营业利润率', unit: '%', axis: 'right', color: '#0891b2', type: 'line', width: 2 },
    { key: 'rev_g', label: '营收增速', unit: '%', axis: 'right', color: '#e11d48', type: 'bar', width: 1.5 },
    { key: 'ni_g', label: '净利增速', unit: '%', axis: 'right', color: '#9333ea', type: 'bar', width: 1.5 },
    { key: 'pe', label: 'P/E', unit: 'x', axis: 'right', color: '#c2410c', type: 'line', width: 2 },
    { key: 'pb', label: 'P/B', unit: 'x', axis: 'right', color: '#2563eb', type: 'line', width: 2 },
    { key: 'ps', label: 'P/S', unit: 'x', axis: 'right', color: '#4f46e5', type: 'line', width: 2 },
    { key: 'ev_eb', label: 'EV/EBITDA', unit: 'x', axis: 'right', color: '#0d9488', type: 'line', width: 2 },
    { key: 'lev', label: '资产负债率', unit: '%', axis: 'right', color: '#64748b', type: 'line', width: 1.8 },
    { key: 'dy', label: '股息率', unit: '%', axis: 'right', color: '#16a34a', type: 'line', width: 1.8 }
  ];
  var METRIC_MAP = {};
  METRICS.forEach(function (m) { METRIC_MAP[m.key] = m; });

  var PRESETS = {
    quality: ['px', 'roe', 'gm'],
    growth: ['px', 'rev_g', 'ni_g'],
    valuation: ['px', 'pe', 'pb'],
    profit: ['roe', 'roic', 'opm'],
    ev: ['px', 'ev_eb', 'lev']
  };

  var QUICK_CODES = ['NVDA', 'AAPL', 'META', '00700', '09988', '600519.SH', '300750.SZ'];

  var state = {
    index: null,
    itemMap: {},
    shards: {},
    curCode: 'NVDA',
    selected: ['px', 'roe', 'gm'],
    mode: 'raw',
    activePreset: 'quality'
  };

  function isDark() {
    return document.documentElement.getAttribute('data-theme') === 'dark';
  }
  function cssVar(name, fallback) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
  }
  function fmtVal(v, unit) {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    return v.toFixed(unit === '' && Math.abs(v) >= 100 ? 1 : 2) + (unit || '');
  }
  function median(arr) {
    var vals = arr.filter(function (v) { return v !== null && v !== undefined && isFinite(v); }).sort(function (a, b) { return a - b; });
    if (!vals.length) return null;
    var mid = Math.floor(vals.length / 2);
    return vals.length % 2 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2;
  }
  function percentileRank(arr, cur) {
    if (cur === null || cur === undefined || !isFinite(cur)) return null;
    var vals = arr.filter(function (v) { return v !== null && v !== undefined && isFinite(v); });
    if (vals.length < 3) return null;
    var below = vals.filter(function (v) { return v <= cur; }).length;
    return Math.round((below / vals.length) * 100);
  }
  function lastNonNull(arr) {
    if (!arr) return null;
    for (var i = arr.length - 1; i >= 0; i--) {
      if (arr[i] !== null && arr[i] !== undefined && isFinite(arr[i])) return arr[i];
    }
    return null;
  }
  function firstNonNull(arr) {
    if (!arr) return null;
    for (var i = 0; i < arr.length; i++) {
      if (arr[i] !== null && arr[i] !== undefined && isFinite(arr[i])) return arr[i];
    }
    return null;
  }

  function fetchJSONFallback(paths) {
    var i = 0;
    function next() {
      if (i >= paths.length) return Promise.reject(new Error('All paths failed'));
      var p = paths[i++];
      return WBFetch.fetchJSON(p).catch(function () { return next(); });
    }
    return next();
  }

  function loadShard(mkt) {
    if (state.shards[mkt]) return Promise.resolve(state.shards[mkt]);
    var fn = 'gf_' + mkt + '.json';
    return fetchJSONFallback(['./data/' + fn, 'data/' + fn, '../gf/data/' + fn]).then(function (data) {
      state.shards[mkt] = data;
      return data;
    });
  }

  function getChart(id) {
    var el = document.getElementById(id);
    if (!el || typeof echarts === 'undefined') return null;
    return echarts.getInstanceByDom(el) || echarts.init(el);
  }

  function buildQuickChips() {
    var box = document.getElementById('quickChips');
    box.innerHTML = QUICK_CODES.filter(function (c) { return !!state.itemMap[c]; }).map(function (c) {
      var it = state.itemMap[c];
      return '<button type="button" class="chip' + (c === state.curCode ? ' on' : '') + '" data-code="' + c + '">' + c + ' ' + it.n.slice(0, 4) + '</button>';
    }).join('');
    box.querySelectorAll('.chip').forEach(function (btn) {
      btn.addEventListener('click', function () {
        selectStock(btn.getAttribute('data-code'));
      });
    });
  }

  function buildMetricPills(rec) {
    var box = document.getElementById('metricPills');
    box.innerHTML = METRICS.map(function (m) {
      var hasData = rec && rec[m.key] && rec[m.key].some(function (v) { return v !== null && v !== undefined; });
      var on = state.selected.indexOf(m.key) !== -1 && hasData;
      return '<span class="mpill' + (on ? ' on' : '') + (!hasData ? ' dis' : '') + '" data-key="' + m.key + '" title="' + (hasData ? '点击切换显示' : '该标的暂无此指标数据') + '"><i class="dot" style="background:' + m.color + '"></i>' + m.label + '</span>';
    }).join('');
    box.querySelectorAll('.mpill:not(.dis)').forEach(function (el) {
      el.addEventListener('click', function () {
        var k = el.getAttribute('data-key');
        var idx = state.selected.indexOf(k);
        if (idx !== -1) {
          if (state.selected.length <= 1) return;
          state.selected.splice(idx, 1);
        } else {
          if (k !== 'px') {
            var nonPx = state.selected.filter(function (x) { return x !== 'px'; });
            if (nonPx.length >= 4) {
              var drop = nonPx[0];
              state.selected.splice(state.selected.indexOf(drop), 1);
            }
          }
          state.selected.push(k);
        }
        state.activePreset = '';
        updatePresetUI();
        renderAll();
      });
    });
  }

  function updatePresetUI() {
    document.querySelectorAll('#presetBar .chip').forEach(function (btn) {
      btn.classList.toggle('on', btn.getAttribute('data-preset') === state.activePreset);
    });
  }

  function renderKPIs(it, rec) {
    var pxLast = lastNonNull(rec.px);
    var pxFirst = firstNonNull(rec.px);
    var pxChg = (pxLast && pxFirst && pxFirst > 0) ? ((pxLast / pxFirst - 1) * 100) : null;
    var roeLast = lastNonNull(rec.roe);
    var roeMed = rec.roe ? median(rec.roe) : null;
    var gmLast = lastNonNull(rec.gm);
    var gmFirst = firstNonNull(rec.gm);
    var gmDiff = (gmLast !== null && gmFirst !== null) ? (gmLast - gmFirst) : null;
    var revLast = lastNonNull(rec.rev_g);
    var niLast = lastNonNull(rec.ni_g);
    var peLast = lastNonNull(rec.pe);
    var pePct = rec.pe ? percentileRank(rec.pe, peLast) : null;
    var pbLast = lastNonNull(rec.pb);
    var pbMed = rec.pb ? median(rec.pb) : null;

    var chgCls = pxChg === null ? '' : (pxChg >= 0 ? 'up' : 'dn');
    var revCls = revLast === null ? '' : (revLast >= 0 ? 'up' : 'dn');

    var cards = [
      { l: '最新股价 / 5Y 涨跌', v: fmtVal(pxLast, ''), s: pxChg === null ? '—' : ('5Y ' + (pxChg >= 0 ? '+' : '') + pxChg.toFixed(1) + '%'), cls: chgCls },
      { l: '最新 ROE / 5Y 中位', v: fmtVal(roeLast, '%'), s: '5Y中位 ' + fmtVal(roeMed, '%') },
      { l: '最新毛利率 / 5Y 变化', v: fmtVal(gmLast, '%'), s: gmDiff === null ? '—' : ('较5Y初 ' + (gmDiff >= 0 ? '+' : '') + gmDiff.toFixed(1) + 'pp') },
      { l: '最新营收 / 净利增速', v: fmtVal(revLast, '%'), s: '净利增速 ' + fmtVal(niLast, '%'), cls: revCls },
      { l: '最新 P/E / 5Y 分位', v: fmtVal(peLast, 'x'), s: pePct === null ? '—' : ('5Y历史 ' + pePct + '% 分位') },
      { l: '最新 P/B / 5Y 中位', v: fmtVal(pbLast, 'x'), s: '5Y中位 ' + fmtVal(pbMed, 'x') }
    ];

    document.getElementById('kpiGrid').innerHTML = cards.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv ' + (c.cls || '') + '">' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');
  }

  function renderMainChart(it, rec) {
    var ch = getChart('chartMain');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

    var activeKeys = state.selected.filter(function (k) {
      return rec[k] && rec[k].some(function (v) { return v !== null && v !== undefined; });
    });
    if (!activeKeys.length) activeKeys = ['px'];

    var hasPx = activeKeys.indexOf('px') !== -1;
    var hasRight = activeKeys.some(function (k) { return k !== 'px'; });
    var normMode = state.mode === 'norm';

    document.getElementById('mainSub').textContent = normMode
      ? '首期非空值归一化 = 100（便于跨单位对比斜率与拐点）'
      : (hasPx && hasRight ? '左轴：股价（原币） ｜ 右轴：所选基本面/估值指标' : '单轴原值视图');

    var series = activeKeys.map(function (k) {
      var m = METRIC_MAP[k];
      var raw = rec[k] || [];
      var data = raw;
      if (normMode) {
        var base = firstNonNull(raw);
        if (base !== null && Math.abs(base) > 1e-6) {
          data = raw.map(function (v) {
            return (v === null || v === undefined) ? null : Number(((v / Math.abs(base)) * 100).toFixed(2));
          });
        }
      }
      var isBar = !normMode && m.type === 'bar';
      return {
        name: m.label + (!normMode && m.unit ? ' (' + m.unit + ')' : ''),
        type: isBar ? 'bar' : 'line',
        yAxisIndex: (!normMode && hasPx && k !== 'px') ? 1 : 0,
        data: data,
        smooth: !isBar,
        connectNulls: !isBar,
        symbolSize: 5,
        barMaxWidth: 16,
        itemStyle: { color: m.color, opacity: isBar ? 0.55 : 1 },
        lineStyle: isBar ? undefined : { width: m.width, color: m.color }
      };
    });

    var yAxes = [];
    if (normMode || !hasPx || !hasRight) {
      yAxes.push({
        type: 'value',
        scale: true,
        axisLabel: { color: ink, fontSize: 11 },
        splitLine: { lineStyle: { color: split } }
      });
    } else {
      yAxes.push({
        type: 'value',
        name: '股价',
        scale: true,
        nameTextStyle: { color: ink, fontSize: 11 },
        axisLabel: { color: ink, fontSize: 11 },
        splitLine: { lineStyle: { color: split } }
      });
      yAxes.push({
        type: 'value',
        name: '基本面/估值',
        scale: true,
        nameTextStyle: { color: ink, fontSize: 11 },
        axisLabel: { color: ink, fontSize: 11 },
        splitLine: { show: false }
      });
    }

    ch.setOption({
      animationDuration: 350,
      tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
      legend: { top: 0, textStyle: { color: ink, fontSize: 11.5 } },
      grid: { left: 54, right: (!normMode && hasPx && hasRight) ? 54 : 24, top: 38, bottom: 52 },
      xAxis: {
        type: 'category',
        data: rec.q,
        axisLabel: { color: ink, fontSize: 11 }
      },
      yAxis: yAxes,
      dataZoom: [
        { type: 'inside', start: 0, end: 100 },
        { type: 'slider', height: 18, bottom: 6, borderColor: split, textStyle: { color: ink } }
      ],
      series: series
    }, true);
  }

  function renderProfitChart(rec) {
    var ch = getChart('chartProfit');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';
    var keys = ['roe', 'roic', 'gm', 'opm'].filter(function (k) { return rec[k]; });
    var series = keys.map(function (k) {
      var m = METRIC_MAP[k];
      return {
        name: m.label + ' (%)',
        type: 'line',
        smooth: true,
        connectNulls: true,
        symbolSize: 4,
        data: rec[k],
        itemStyle: { color: m.color },
        lineStyle: { width: 2, color: m.color }
      };
    });
    ch.setOption({
      animationDuration: 300,
      tooltip: { trigger: 'axis' },
      legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
      grid: { left: 46, right: 18, top: 34, bottom: 28 },
      xAxis: { type: 'category', data: rec.q, axisLabel: { color: ink, fontSize: 10.5 } },
      yAxis: { type: 'value', scale: true, axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}%' }, splitLine: { lineStyle: { color: split } } },
      series: series
    }, true);
  }

  function renderGrowthValChart(rec) {
    var ch = getChart('chartGrowthVal');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';
    var series = [];
    ['rev_g', 'ni_g'].forEach(function (k) {
      if (!rec[k]) return;
      var m = METRIC_MAP[k];
      series.push({
        name: m.label + ' (%)',
        type: 'bar',
        yAxisIndex: 0,
        barMaxWidth: 12,
        data: rec[k],
        itemStyle: { color: m.color, opacity: 0.6 }
      });
    });
    ['pe', 'pb'].forEach(function (k) {
      if (!rec[k]) return;
      var m = METRIC_MAP[k];
      series.push({
        name: m.label + ' (x)',
        type: 'line',
        yAxisIndex: 1,
        smooth: true,
        connectNulls: true,
        symbolSize: 4,
        data: rec[k],
        itemStyle: { color: m.color },
        lineStyle: { width: 2, color: m.color }
      });
    });
    ch.setOption({
      animationDuration: 300,
      tooltip: { trigger: 'axis' },
      legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
      grid: { left: 48, right: 44, top: 34, bottom: 28 },
      xAxis: { type: 'category', data: rec.q, axisLabel: { color: ink, fontSize: 10.5 } },
      yAxis: [
        { type: 'value', name: '增速%', nameTextStyle: { color: ink, fontSize: 10 }, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
        { type: 'value', name: '估值x', nameTextStyle: { color: ink, fontSize: 10 }, scale: true, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { show: false } }
      ],
      series: series
    }, true);
  }

  function renderTable(rec) {
    var cols = METRICS.filter(function (m) { return rec[m.key]; });
    var thead = document.querySelector('#dataTable thead');
    var tbody = document.querySelector('#dataTable tbody');
    thead.innerHTML = '<tr><th>季度</th>' + cols.map(function (m) { return '<th>' + m.label + (m.unit ? ' (' + m.unit + ')' : '') + '</th>'; }).join('') + '</tr>';
    var rows = [];
    for (var i = rec.q.length - 1; i >= 0; i--) {
      var tds = cols.map(function (m) {
        var v = rec[m.key][i];
        return '<td>' + fmtVal(v, m.unit) + '</td>';
      }).join('');
      rows.push('<tr><td>' + rec.q[i] + '</td>' + tds + '</tr>');
    }
    tbody.innerHTML = rows.join('');
  }

  function renderAll() {
    var it = state.itemMap[state.curCode];
    if (!it) return;
    var shard = state.shards[it.m];
    if (!shard || !shard[it.c]) return;
    var rec = shard[it.c];

    document.getElementById('stockTitle').textContent = it.c + ' · ' + it.n;
    document.getElementById('stockMeta').innerHTML =
      '<span>市场：<b>' + it.m + '</b></span>' +
      '<span>行业：<b>' + (it.s || '—') + '</b></span>' +
      '<span>季度样本：<b>' + rec.q.length + ' 期</b>（' + rec.q[0] + ' ~ ' + rec.q[rec.q.length - 1] + '）</span>';
    document.getElementById('stockLinks').innerHTML =
      '<a class="slink" href="../eeo/?code=' + encodeURIComponent(it.c) + '">一致预期 EEO →</a>' +
      '<a class="slink" href="../ern/?code=' + encodeURIComponent(it.c) + '">财报反应 ERN →</a>' +
      '<a class="slink" href="../rv/?code=' + encodeURIComponent(it.c) + '">可比估值 RV →</a>';

    buildQuickChips();
    buildMetricPills(rec);
    renderKPIs(it, rec);
    renderMainChart(it, rec);
    renderProfitChart(rec);
    renderGrowthValChart(rec);
    renderTable(rec);
  }

  function selectStock(code) {
    var it = state.itemMap[code];
    if (!it) return;
    state.curCode = it.c;
    document.getElementById('stockSearch').value = '';
    document.getElementById('searchDd').classList.remove('open');
    try {
      var u = new URL(window.location.href);
      u.searchParams.set('code', it.c);
      window.history.replaceState(null, '', u.toString());
    } catch (e) {}
    loadShard(it.m).then(function () {
      renderAll();
    }).catch(function (err) {
      document.getElementById('stockTitle').textContent = '加载分片失败：' + (err && err.message || err);
    });
  }

  function setupSearch() {
    var inp = document.getElementById('stockSearch');
    var dd = document.getElementById('searchDd');
    inp.addEventListener('input', function () {
      var q = inp.value.trim().toUpperCase();
      if (!q || !state.index) { dd.classList.remove('open'); return; }
      var hits = state.index.items.filter(function (it) {
        return it.c.toUpperCase().indexOf(q) !== -1 || (it.n && it.n.toUpperCase().indexOf(q) !== -1);
      }).slice(0, 18);
      if (!hits.length) {
        dd.innerHTML = '<div class="dd-item" style="color:var(--ink3)">未找到匹配标的</div>';
      } else {
        dd.innerHTML = hits.map(function (it) {
          return '<div class="dd-item" data-code="' + it.c + '"><span class="dd-code">' + it.c + '</span><span>' + it.n + '</span><span class="dd-mkt">' + it.m + '</span><span class="dd-sec">' + (it.s || '') + '</span></div>';
        }).join('');
        dd.querySelectorAll('.dd-item[data-code]').forEach(function (el) {
          el.addEventListener('click', function () { selectStock(el.getAttribute('data-code')); });
        });
      }
      dd.classList.add('open');
    });
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.search-wrap')) dd.classList.remove('open');
    });
  }

  function setupControls() {
    document.querySelectorAll('#presetBar .chip').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var p = btn.getAttribute('data-preset');
        if (PRESETS[p]) {
          state.activePreset = p;
          state.selected = PRESETS[p].slice();
          updatePresetUI();
          renderAll();
        }
      });
    });

    document.querySelectorAll('#modeGroup .mode-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.mode = btn.getAttribute('data-mode');
        document.querySelectorAll('#modeGroup .mode-btn').forEach(function (b) {
          b.classList.toggle('on', b === btn);
        });
        renderAll();
      });
    });

    document.getElementById('exportCsvBtn').addEventListener('click', function () {
      var it = state.itemMap[state.curCode];
      if (!it || !state.shards[it.m] || !state.shards[it.m][it.c]) return;
      var rec = state.shards[it.m][it.c];
      var cols = METRICS.filter(function (m) { return rec[m.key]; });
      var lines = [['Quarter'].concat(cols.map(function (m) { return m.key; })).join(',')];
      for (var i = rec.q.length - 1; i >= 0; i--) {
        lines.push([rec.q[i]].concat(cols.map(function (m) {
          var v = rec[m.key][i];
          return (v === null || v === undefined) ? '' : v;
        })).join(','));
      }
      var blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'gf_' + it.c.replace(/[^A-Za-z0-9_.-]/g, '_') + '.csv';
      a.click();
    });

    window.addEventListener('resize', function () {
      ['chartMain', 'chartProfit', 'chartGrowthVal'].forEach(function (id) {
        var el = document.getElementById(id);
        var inst = el && echarts.getInstanceByDom(el);
        if (inst) inst.resize();
      });
    });
    window.addEventListener('wb-theme-change', function () { renderAll(); });
    window.addEventListener('wb-color-change', function () { renderAll(); });
  }

  function init() {
    setupSearch();
    setupControls();
    fetchJSONFallback(['./data/gf_index.json', 'data/gf_index.json', '../gf/data/gf_index.json'])
      .then(function (idx) {
        state.index = idx;
        idx.items.forEach(function (it) { state.itemMap[it.c] = it; });
        document.getElementById('asof').textContent = '数据截至 ' + (idx.asof || idx.updated_at) + ' · ' + idx.count + ' 只标的';

        var params = new URLSearchParams(window.location.search);
        var reqCode = (params.get('code') || '').trim();
        var initCode = 'NVDA';
        if (reqCode) {
          if (state.itemMap[reqCode]) {
            initCode = reqCode;
          } else {
            var up = reqCode.toUpperCase();
            var found = idx.items.find(function (x) { return x.c.toUpperCase() === up || x.c.toUpperCase().indexOf(up) === 0; });
            if (found) initCode = found.c;
          }
        }
        if (!state.itemMap[initCode] && idx.items.length) initCode = idx.items[0].c;
        selectStock(initCode);
      })
      .catch(function (err) {
        document.getElementById('stockTitle').textContent = '索引加载失败：' + (err && err.message || err);
      });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
