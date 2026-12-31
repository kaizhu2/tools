(function () {
  'use strict';

  var SNAP_COLORS = {
    '1w': '#0891b2',
    '1m': '#d97706',
    '3m': '#7c3aed',
    '6m': '#059669',
    '1y': '#64748b',
    '2y': '#94a3b8',
    'inv': '#e11d48'
  };

  var state = {
    data: null,
    activeSnaps: ['1m', '3m', '1y'],
    spreadMode: 'rec',
    animIdx: 0,
    timer: null
  };

  function isDark() {
    return document.documentElement.getAttribute('data-theme') === 'dark';
  }
  function fmt(v, dec, suf) {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    return v.toFixed(dec) + (suf || '');
  }
  function fmtBp(v) {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    return (v >= 0 ? '+' : '') + v + 'bp';
  }
  function getChart(id) {
    var el = document.getElementById(id);
    if (!el || typeof echarts === 'undefined') return null;
    return echarts.getInstanceByDom(el) || echarts.init(el);
  }
  function fetchJSONFallback(paths) {
    var i = 0;
    function next() {
      if (i >= paths.length) return Promise.reject(new Error('All paths failed'));
      return WBFetch.fetchJSON(paths[i++]).catch(function () { return next(); });
    }
    return next();
  }

  function renderKPIs(d) {
    var tMap = {};
    d.tenor_table.forEach(function (x) { tMap[x.t] = x; });
    var t10 = tMap['10Y'] || {};
    var t2 = tMap['2Y'] || {};
    var s10_2 = d.hist.s10_2[d.hist.s10_2.length - 1];
    var s10_3m = d.hist.s10_3m[d.hist.s10_3m.length - 1];

    var cards = [
      { l: '美债 10Y 名义利率', v: fmt(t10.now, 2, '%'), s: '1M ' + fmtBp(t10.d1m) + ' · 10Y分位 ' + fmt(t10.pct10y, 0, '%') },
      { l: '美债 2Y / 联邦基金', v: fmt(t2.now, 2, '%') + ' / ' + fmt(d.dff, 2, '%'), s: '2Y 1M变动 ' + fmtBp(t2.d1m) },
      { l: '10Y − 2Y 期限利差', v: fmtBp(s10_2), s: s10_2 < 0 ? '处于倒挂区间' : '已解除倒挂（正斜率）' },
      { l: '10Y − 3M 期限利差', v: fmtBp(s10_3m), s: '衰退先行指标（3M ' + fmt((tMap['3M'] || {}).now, 2, '%') + '）' },
      { l: '10Y TIPS 实际 / 通胀预期', v: fmt(d.tips['10Y'], 2, '%') + ' / ' + fmt(d.breakeven['10Y'], 2, '%'), s: '5Y5Y 远期通胀 ' + fmt(d.breakeven['5Y5Y'], 2, '%') },
      { l: '近 1M 曲线形态诊断', v: '<span class="reg-pill reg-' + d.regime.m1_k + '">' + d.regime.m1 + '</span>', s: '近 3M：' + d.regime.m3 }
    ];
    document.getElementById('kpiGrid').innerHTML = cards.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv">' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');
  }

  function renderCurveChart() {
    var d = state.data;
    if (!d) return;
    var ch = getChart('chartCurve');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

    var isLatest = (state.animIdx === d.anim.d.length - 1);
    var curDate = d.anim.d[state.animIdx];
    var curVals = d.anim.c[state.animIdx];
    document.getElementById('animDate').textContent = curDate;

    var series = [{
      name: isLatest ? ('最新 (' + d.asof + ')') : ('回放 (' + curDate + ')'),
      type: 'line',
      data: curVals,
      smooth: 0.25,
      symbolSize: 8,
      lineStyle: { width: 3.2, color: '#2b5f8a' },
      itemStyle: { color: '#2b5f8a' },
      label: { show: true, position: 'top', fontSize: 10.5, fontWeight: 'bold', color: '#2b5f8a', formatter: '{c}%' }
    }];

    if (!isLatest) {
      series.push({
        name: '最新 (' + d.asof + ')',
        type: 'line',
        data: d.snapshots.now.vals,
        smooth: 0.25,
        symbolSize: 5,
        lineStyle: { width: 1.8, type: 'dotted', color: '#059669' },
        itemStyle: { color: '#059669' }
      });
    }

    state.activeSnaps.forEach(function (k) {
      var sn = d.snapshots[k];
      if (!sn) return;
      var col = SNAP_COLORS[k] || '#64748b';
      series.push({
        name: sn.label,
        type: 'line',
        data: sn.vals,
        smooth: 0.25,
        symbolSize: 4,
        lineStyle: { width: 1.8, type: k === 'inv' ? 'dashed' : 'solid', color: col, opacity: 0.85 },
        itemStyle: { color: col }
      });
    });

    ch.setOption({
      animationDuration: state.timer ? 120 : 300,
      tooltip: { trigger: 'axis' },
      legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
      grid: { left: 46, right: 24, top: 38, bottom: 30 },
      xAxis: { type: 'category', data: d.tenors, axisLabel: { color: ink, fontSize: 11.5, fontWeight: 'bold' } },
      yAxis: {
        type: 'value', scale: true, min: 0,
        axisLabel: { color: ink, fontSize: 11, formatter: '{value}%' },
        splitLine: { lineStyle: { color: split } }
      },
      series: series
    }, true);
  }

  function renderForwards(d) {
    document.getElementById('fwdStrip').innerHTML = (d.forwards || []).map(function (f) {
      return '<div class="fwd-box"><div class="fwd-lbl">' + f.lbl + '</div><div class="fwd-val">' + fmt(f.val, 2, '%') + '</div></div>';
    }).join('');
  }

  function renderSpreadsChart() {
    var d = state.data;
    if (!d) return;
    var ch = getChart('chartSpreads');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

    var series;
    if (state.spreadMode === 'bfly') {
      series = [
        { name: '30Y − 5Y (bp)', type: 'line', data: d.hist.s30_5, smooth: true, symbol: 'none', lineStyle: { width: 2, color: '#2b5f8a' } },
        { name: '2s5s10s 蝶式 (bp)', type: 'line', data: d.hist.bfly, smooth: true, symbol: 'none', lineStyle: { width: 2, color: '#7c3aed' }, markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: '#94a3b8' }, data: [{ yAxis: 0 }] } }
      ];
    } else {
      series = [
        {
          name: '10Y − 2Y (bp)', type: 'line', data: d.hist.s10_2, smooth: true, symbol: 'none',
          lineStyle: { width: 2.2, color: '#2b5f8a' },
          areaStyle: { color: 'rgba(43,95,138,.12)' },
          markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', width: 1.6, color: '#e11d48' }, label: { formatter: '0bp 倒挂线', color: '#e11d48', fontSize: 10 }, data: [{ yAxis: 0 }] }
        },
        { name: '10Y − 3M (bp)', type: 'line', data: d.hist.s10_3m, smooth: true, symbol: 'none', lineStyle: { width: 1.8, color: '#d97706' } }
      ];
    }

    ch.setOption({
      animationDuration: 300,
      tooltip: { trigger: 'axis' },
      legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
      grid: { left: 50, right: 20, top: 34, bottom: 44 },
      xAxis: { type: 'category', data: d.hist.d, axisLabel: { color: ink, fontSize: 10.5 } },
      yAxis: { type: 'value', axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}bp' }, splitLine: { lineStyle: { color: split } } },
      dataZoom: [{ type: 'inside', start: 0, end: 100 }, { type: 'slider', height: 16, bottom: 6, borderColor: split, textStyle: { color: ink } }],
      series: series
    }, true);
  }

  function renderRealChart() {
    var d = state.data;
    if (!d) return;
    var ch = getChart('chartReal');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

    ch.setOption({
      animationDuration: 300,
      tooltip: { trigger: 'axis' },
      legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
      grid: { left: 46, right: 20, top: 34, bottom: 44 },
      xAxis: { type: 'category', data: d.hist.d, axisLabel: { color: ink, fontSize: 10.5 } },
      yAxis: { type: 'value', axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}%' }, splitLine: { lineStyle: { color: split } } },
      dataZoom: [{ type: 'inside', start: 0, end: 100 }, { type: 'slider', height: 16, bottom: 6, borderColor: split, textStyle: { color: ink } }],
      series: [
        { name: '10Y 名义利率 (%)', type: 'line', data: d.hist.y10, smooth: true, symbol: 'none', lineStyle: { width: 2.3, color: '#2b5f8a' } },
        { name: '10Y TIPS 实际利率 (%)', type: 'line', data: d.hist.real10, smooth: true, symbol: 'none', lineStyle: { width: 2.1, color: '#059669' }, areaStyle: { color: 'rgba(5,150,105,.10)' } },
        { name: '10Y 通胀预期 Breakeven (%)', type: 'line', data: d.hist.be10, smooth: true, symbol: 'none', lineStyle: { width: 2, color: '#e11d48' } },
        { name: '5Y5Y 远期通胀预期 (%)', type: 'line', data: d.hist.fwd5y5y, smooth: true, symbol: 'none', lineStyle: { width: 1.6, type: 'dashed', color: '#d97706' } }
      ]
    }, true);
  }

  function renderTable(d) {
    function bpTd(v) {
      if (v === null || v === undefined) return '<td>—</td>';
      var cls = v > 0 ? 'bp-pos' : (v < 0 ? 'bp-neg' : '');
      return '<td class="' + cls + '">' + fmtBp(v) + '</td>';
    }
    document.querySelector('#tenorTable tbody').innerHTML = d.tenor_table.map(function (x) {
      return '<tr><td>' + x.t + '</td><td>' + x.sid + '</td><td><b>' + fmt(x.now, 2, '%') + '</b></td>' +
        bpTd(x.d1w) + bpTd(x.d1m) + bpTd(x.d3m) + bpTd(x.d1y) +
        '<td>' + fmt(x.lo10y, 2, '%') + '</td><td>' + fmt(x.hi10y, 2, '%') + '</td><td>' + fmt(x.pct10y, 1, '%') + '</td></tr>';
    }).join('');
  }

  function togglePlay() {
    var btn = document.getElementById('btnPlay');
    var sl = document.getElementById('animSlider');
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = null;
      btn.textContent = '▶ 播放 3Y 曲线演变';
      btn.classList.remove('playing');
      return;
    }
    if (state.animIdx >= state.data.anim.d.length - 1) state.animIdx = 0;
    btn.textContent = '⏸ 暂停回放';
    btn.classList.add('playing');
    state.timer = setInterval(function () {
      state.animIdx += 1;
      if (state.animIdx >= state.data.anim.d.length) {
        state.animIdx = state.data.anim.d.length - 1;
        togglePlay();
      }
      sl.value = state.animIdx;
      renderCurveChart();
    }, 110);
  }

  function setupEvents() {
    document.querySelectorAll('#snapBar .pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var k = btn.getAttribute('data-snap');
        var idx = state.activeSnaps.indexOf(k);
        if (idx !== -1) state.activeSnaps.splice(idx, 1);
        else state.activeSnaps.push(k);
        btn.classList.toggle('on', idx === -1);
        renderCurveChart();
      });
    });

    document.getElementById('animSlider').addEventListener('input', function (e) {
      if (state.timer) togglePlay();
      state.animIdx = parseInt(e.target.value, 10) || 0;
      renderCurveChart();
    });

    document.getElementById('btnPlay').addEventListener('click', togglePlay);

    document.querySelectorAll('#spreadModeBar .pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.spreadMode = btn.getAttribute('data-smode');
        document.querySelectorAll('#spreadModeBar .pill').forEach(function (b) { b.classList.toggle('on', b === btn); });
        renderSpreadsChart();
      });
    });

    document.getElementById('exportCsvBtn').addEventListener('click', function () {
      if (!state.data) return;
      var lines = ['Tenor,FRED_ID,Latest_Pct,Chg1W_bp,Chg1M_bp,Chg3M_bp,Chg1Y_bp,Low10Y,High10Y,Pct10Y'];
      state.data.tenor_table.forEach(function (x) {
        lines.push([x.t, x.sid, x.now, x.d1w, x.d1m, x.d3m, x.d1y, x.lo10y, x.hi10y, x.pct10y].join(','));
      });
      var blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'bbg_ycrv_' + state.data.asof + '.csv';
      a.click();
    });

    window.addEventListener('resize', function () {
      ['chartCurve', 'chartSpreads', 'chartReal'].forEach(function (id) {
        var el = document.getElementById(id);
        var inst = el && echarts.getInstanceByDom(el);
        if (inst) inst.resize();
      });
    });
    window.addEventListener('wb-theme-change', function () {
      renderCurveChart();
      renderSpreadsChart();
      renderRealChart();
    });
  }

  function init() {
    setupEvents();
    fetchJSONFallback(['./data/ycrv_data.json', 'data/ycrv_data.json', '../ycrv/data/ycrv_data.json'])
      .then(function (d) {
        state.data = d;
        document.getElementById('asof').textContent = 'FRED 官方数据 · 截至 ' + d.asof;
        var sl = document.getElementById('animSlider');
        sl.max = Math.max(0, d.anim.d.length - 1);
        state.animIdx = d.anim.d.length - 1;
        sl.value = state.animIdx;

        renderKPIs(d);
        renderCurveChart();
        renderForwards(d);
        renderSpreadsChart();
        renderRealChart();
        renderTable(d);
      })
      .catch(function (err) {
        document.getElementById('asof').textContent = '数据加载失败：' + (err && err.message || err);
      });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
