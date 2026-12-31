(function () {
  'use strict';

  var QUAD_META = {
    recovery:    { name: '复苏 (Recovery)',    best: '股票占优',      col: '#059669' },
    overheat:    { name: '过热 (Overheat)',    best: '大宗商品占优',  col: '#d97706' },
    stagflation: { name: '滞胀 (Stagflation)', best: '现金 / 黄金防御', col: '#e11d48' },
    reflation:   { name: '衰退 (Reflation)',   best: '长久期国债占优', col: '#2b5f8a' }
  };

  var state = {
    data: null,
    tail: 24,
    endIdx: 0,
    timer: null
  };

  function isDark() {
    return document.documentElement.getAttribute('data-theme') === 'dark';
  }
  function fmt(v, dec, suf) {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    return v.toFixed(dec) + (suf || '');
  }
  function fmtSgn(v, dec, suf) {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    return (v >= 0 ? '+' : '') + v.toFixed(dec) + (suf || '');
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
    var c = d.current;
    var qm = QUAD_META[c.q] || QUAD_META.recovery;
    var cards = [
      { l: '当前美林时钟象限', v: '<span class="qbadge qb-' + c.q + '">' + qm.name + '</span>', s: '理论占优：' + qm.best },
      { l: '增长动量 Z 分 (X轴)', v: fmtSgn(c.g, 2, 'σ'), s: c.g >= 0 ? '高于 12M 趋势（扩张）' : '低于 12M 趋势（放缓）' },
      { l: '通胀动量 Z 分 (Y轴)', v: fmtSgn(c.inf, 2, 'σ'), s: c.inf >= 0 ? '高于 12M 趋势（升温）' : '低于 12M 趋势（回落）' },
      { l: '美国 CPI / Core PCE', v: fmt(c.cpi, 2, '%') + ' / ' + fmt(c.pce, 2, '%'), s: '最新月度同比（' + c.ym + '）' },
      { l: '工业产出 / 非农就业', v: fmtSgn(c.ip, 2, '%') + ' / ' + fmtSgn(c.pay, 2, '%'), s: '同比增速 YoY' },
      { l: '美国失业率 (UNRATE)', v: fmt(c.unr, 1, '%'), s: '10Y 样本共 ' + d.pts.length + ' 个月' }
    ];
    document.getElementById('kpiGrid').innerHTML = cards.map(function (x) {
      return '<div class="kpi"><div class="kl">' + x.l + '</div><div class="kv">' + x.v + '</div><div class="ks">' + x.s + '</div></div>';
    }).join('');
  }

  function renderClockChart() {
    var d = state.data;
    if (!d) return;
    var ch = getChart('chartClock');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

    var end = state.endIdx;
    var start = Math.max(0, end - state.tail + 1);
    var seg = d.pts.slice(start, end + 1);
    var head = seg[seg.length - 1];
    document.getElementById('animYm').textContent = head.ym;

    var lineData = seg.map(function (p) { return { value: [p.g, p.inf], pt: p }; });
    var qm = QUAD_META[head.q];

    ch.setOption({
      animationDuration: state.timer ? 90 : 280,
      tooltip: {
        trigger: 'item',
        formatter: function (p) {
          var pt = p.data && p.data.pt;
          if (!pt) return '';
          return '<b>' + pt.ym + ' · ' + QUAD_META[pt.q].name + '</b><br>' +
            '增长 Z：<b>' + fmtSgn(pt.g, 2, 'σ') + '</b>（IP ' + fmtSgn(pt.ip, 2, '%') + '）<br>' +
            '通胀 Z：<b>' + fmtSgn(pt.inf, 2, 'σ') + '</b>（CPI ' + fmt(pt.cpi, 2, '%') + '）';
        }
      },
      grid: { left: 48, right: 24, top: 28, bottom: 38 },
      xAxis: {
        type: 'value', name: '增长动量 (Growth Z)', nameLocation: 'middle', nameGap: 22,
        min: -2.2, max: 2.2,
        nameTextStyle: { color: ink, fontSize: 11 },
        axisLabel: { color: ink, fontSize: 10.5 },
        splitLine: { lineStyle: { color: split } }
      },
      yAxis: {
        type: 'value', name: '通胀动量 (Inflation Z)',
        min: -2.2, max: 2.2,
        nameTextStyle: { color: ink, fontSize: 10.5 },
        axisLabel: { color: ink, fontSize: 10.5 },
        splitLine: { lineStyle: { color: split } }
      },
      graphic: [
        { type: 'text', left: '14%', top: '12%', style: { text: '滞胀 Stagflation\n现金 / 黄金', fill: '#e11d48', opacity: 0.65, font: '700 12px sans-serif' } },
        { type: 'text', right: '10%', top: '12%', style: { text: '过热 Overheat\n大宗商品', fill: '#d97706', opacity: 0.65, font: '700 12px sans-serif', textAlign: 'right' } },
        { type: 'text', left: '14%', bottom: '16%', style: { text: '衰退 Reflation\n长久期国债', fill: '#2b5f8a', opacity: 0.65, font: '700 12px sans-serif' } },
        { type: 'text', right: '10%', bottom: '16%', style: { text: '复苏 Recovery\n股票占优', fill: '#059669', opacity: 0.65, font: '700 12px sans-serif', textAlign: 'right' } }
      ],
      series: [
        {
          name: '周期尾迹', type: 'line', smooth: 0.25,
          data: lineData,
          symbolSize: function (_, params) { return params.dataIndex === seg.length - 1 ? 15 : 5; },
          lineStyle: { width: 2.6, color: qm.col },
          itemStyle: { color: qm.col },
          markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: dark ? '#64748b' : '#94a3b8' }, data: [{ xAxis: 0 }, { yAxis: 0 }] }
        },
        {
          name: '最新位置', type: 'effectScatter',
          data: [{ value: [head.g, head.inf], pt: head }],
          symbolSize: 15,
          itemStyle: { color: qm.col },
          label: { show: true, position: 'top', formatter: head.ym, color: ink, fontWeight: 'bold', fontSize: 11 }
        }
      ]
    }, true);
  }

  function renderQuadPerfChart() {
    var d = state.data;
    if (!d) return;
    var ch = getChart('chartQuadPerf');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

    var qOrder = ['recovery', 'overheat', 'stagflation', 'reflation'];
    var qNames = qOrder.map(function (q) { return QUAD_META[q].name.split(' ')[0] + '\n(' + d.quad_stats[q].n_months + 'm)'; });
    var assets = [
      { k: 'SPX',  n: '标普500', col: '#2b5f8a' },
      { k: 'TLT',  n: '长久期美债', col: '#059669' },
      { k: 'GOLD', n: 'COMEX黄金', col: '#d97706' },
      { k: 'OIL',  n: 'WTI原油', col: '#e11d48' },
      { k: 'CASH', n: '美元现金', col: '#64748b' }
    ];

    ch.setOption({
      animationDuration: 300,
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
      legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
      grid: { left: 48, right: 18, top: 36, bottom: 38 },
      xAxis: { type: 'category', data: qNames, axisLabel: { color: ink, fontSize: 11 } },
      yAxis: { type: 'value', axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}%' }, splitLine: { lineStyle: { color: split } } },
      series: assets.map(function (a) {
        return {
          name: a.n, type: 'bar', barMaxWidth: 14,
          itemStyle: { color: a.col, borderRadius: [3, 3, 0, 0] },
          data: qOrder.map(function (q) { return d.quad_stats[q].assets[a.k].ann; })
        };
      })
    }, true);
  }

  function renderMacroTs() {
    var d = state.data;
    if (!d) return;
    var ch = getChart('chartMacroTs');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

    ch.setOption({
      animationDuration: 300,
      tooltip: { trigger: 'axis' },
      legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
      grid: { left: 46, right: 20, top: 34, bottom: 44 },
      xAxis: { type: 'category', data: d.pts.map(function (p) { return p.ym; }), axisLabel: { color: ink, fontSize: 10.5 } },
      yAxis: { type: 'value', axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}%' }, splitLine: { lineStyle: { color: split } } },
      dataZoom: [{ type: 'inside', start: 0, end: 100 }, { type: 'slider', height: 16, bottom: 6, borderColor: split, textStyle: { color: ink } }],
      series: [
        { name: 'CPI 同比 (%)', type: 'line', data: d.pts.map(function (p) { return p.cpi; }), smooth: true, symbol: 'none', lineStyle: { width: 2.2, color: '#e11d48' } },
        { name: 'Core PCE 同比 (%)', type: 'line', data: d.pts.map(function (p) { return p.pce; }), smooth: true, symbol: 'none', lineStyle: { width: 2, type: 'dashed', color: '#d97706' } },
        { name: '工业产出同比 (%)', type: 'line', data: d.pts.map(function (p) { return p.ip; }), smooth: true, symbol: 'none', lineStyle: { width: 2, color: '#2b5f8a' } },
        { name: '非农就业同比 (%)', type: 'line', data: d.pts.map(function (p) { return p.pay; }), smooth: true, symbol: 'none', lineStyle: { width: 1.8, color: '#059669' } }
      ]
    }, true);
  }

  function renderTable(d) {
    var qOrder = ['recovery', 'overheat', 'stagflation', 'reflation'];
    function cell(obj) {
      if (!obj || obj.ann === null) return '<td>—</td>';
      var cls = obj.ann >= 0 ? 'up' : 'dn';
      return '<td class="' + cls + '"><b>' + fmtSgn(obj.ann, 1, '%') + '</b> <span style="color:var(--ink3);font-weight:500">(' + obj.win + '%)</span></td>';
    }
    document.querySelector('#quadTable tbody').innerHTML = qOrder.map(function (q) {
      var st = d.quad_stats[q];
      var m = QUAD_META[q];
      return '<tr><td><span class="qbadge qb-' + q + '">' + m.name + '</span></td><td>' + m.best + '</td><td>' + st.n_months + ' 个月</td>' +
        cell(st.assets.SPX) + cell(st.assets.TLT) + cell(st.assets.GOLD) + cell(st.assets.OIL) + cell(st.assets.CASH) + '</tr>';
    }).join('');
  }

  function togglePlay() {
    var btn = document.getElementById('btnPlay');
    var sl = document.getElementById('animSlider');
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = null;
      btn.textContent = '▶ 播放周期轮动';
      btn.classList.remove('playing');
      return;
    }
    if (state.endIdx >= state.data.pts.length - 1) state.endIdx = Math.min(12, state.data.pts.length - 1);
    btn.textContent = '⏸ 暂停回放';
    btn.classList.add('playing');
    state.timer = setInterval(function () {
      state.endIdx += 1;
      if (state.endIdx >= state.data.pts.length) {
        state.endIdx = state.data.pts.length - 1;
        togglePlay();
      }
      sl.value = state.endIdx;
      renderClockChart();
    }, 140);
  }

  function setupEvents() {
    document.querySelectorAll('#tailBar .pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.tail = parseInt(btn.getAttribute('data-tail'), 10);
        document.querySelectorAll('#tailBar .pill').forEach(function (b) { b.classList.toggle('on', b === btn); });
        renderClockChart();
      });
    });

    document.getElementById('animSlider').addEventListener('input', function (e) {
      if (state.timer) togglePlay();
      state.endIdx = parseInt(e.target.value, 10) || 0;
      renderClockChart();
    });
    document.getElementById('btnPlay').addEventListener('click', togglePlay);

    document.getElementById('exportCsvBtn').addEventListener('click', function () {
      if (!state.data) return;
      var lines = ['Month,Quadrant,GrowthZ,InflationZ,CPI_YoY,CorePCE_YoY,IndPro_YoY,Payrolls_YoY,Unrate'];
      state.data.pts.forEach(function (p) {
        lines.push([p.ym, p.q, p.g, p.inf, p.cpi, p.pce, p.ip, p.pay, p.unr].join(','));
      });
      var blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'bbg_investment_clock_' + state.data.asof + '.csv';
      a.click();
    });

    window.addEventListener('resize', function () {
      ['chartClock', 'chartQuadPerf', 'chartMacroTs'].forEach(function (id) {
        var el = document.getElementById(id);
        var inst = el && echarts.getInstanceByDom(el);
        if (inst) inst.resize();
      });
    });
    window.addEventListener('wb-theme-change', function () {
      renderClockChart();
      renderQuadPerfChart();
      renderMacroTs();
    });
  }

  function init() {
    setupEvents();
    fetchJSONFallback(['./data/clk_data.json', 'data/clk_data.json', '../clk/data/clk_data.json'])
      .then(function (d) {
        state.data = d;
        document.getElementById('asof').textContent = 'FRED 官方月度宏观 · 截至 ' + d.asof;
        var sl = document.getElementById('animSlider');
        sl.min = Math.min(12, d.pts.length - 1);
        sl.max = d.pts.length - 1;
        state.endIdx = d.pts.length - 1;
        sl.value = state.endIdx;

        renderKPIs(d);
        renderClockChart();
        renderQuadPerfChart();
        renderMacroTs();
        renderTable(d);
      })
      .catch(function (err) {
        document.getElementById('asof').textContent = '数据加载失败：' + (err && err.message || err);
      });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
