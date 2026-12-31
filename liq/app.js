(function () {
  'use strict';

  var state = {
    data: null,
    liqMode: 'spx',
    crMode: 'hyig',
    stMode: 'fsi'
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
    var l = d.latest;
    var cards = [
      { l: '美联储净流动性', v: '$' + fmt(l.net_liq, 2, 'T'), s: '4W ' + fmtSgn(l.nl_chg4w, 0, 'B') + ' · 13W ' + fmtSgn(l.nl_chg13w, 0, 'B') },
      { l: '银行准备金 / SOFR−IORB', v: '$' + fmt(l.res, 2, 'T'), s: 'Repo 利差 ' + fmtSgn(l.sofr_iorb, 1, 'bp') },
      { l: '财政部 TGA / ON RRP', v: '$' + fmt(l.tga * 1000, 0, 'B'), s: 'ON RRP 余额 $' + fmt(l.rrp * 1000, 1, 'B') },
      { l: 'HY 高收益债利差 (OAS)', v: (l.hy !== null ? l.hy + 'bp' : '—'), s: 'IG 投资级 ' + (l.ig !== null ? l.ig + 'bp' : '—') },
      { l: 'CCC 尾部信用 / VIX', v: (l.ccc !== null ? l.ccc + 'bp' : '—'), s: 'VIX ' + fmt(l.vix, 2, '') + ' · NFCI ' + fmt(l.nfci, 2, '') },
      { l: '宏观流动性温度计', v: fmt(d.gauge.score, 1, '') + ' / 100', s: d.gauge.label }
    ];
    document.getElementById('kpiGrid').innerHTML = cards.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv">' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');
  }

  function renderNetLiqChart() {
    var d = state.data;
    if (!d) return;
    var ch = getChart('chartNetLiq');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

    var h = d.hist;
    var series, yAxis;
    if (state.liqMode === 'decomp') {
      yAxis = [{ type: 'value', name: '万亿美元 ($T)', nameTextStyle: { color: ink, fontSize: 10.5 }, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } }];
      series = [
        { name: '美联储总资产 WALCL ($T)', type: 'line', data: h.walcl, smooth: true, symbol: 'none', lineStyle: { width: 2.2, color: '#2b5f8a' } },
        { name: '净流动性 Net Liq ($T)', type: 'line', data: h.net_liq, smooth: true, symbol: 'none', lineStyle: { width: 2.5, color: '#059669' }, areaStyle: { color: 'rgba(5,150,105,.12)' } },
        { name: '银行准备金 WRESBAL ($T)', type: 'line', data: h.res, smooth: true, symbol: 'none', lineStyle: { width: 1.8, type: 'dashed', color: '#7c3aed' } },
        { name: '财政部 TGA ($T)', type: 'line', data: h.tga, smooth: true, symbol: 'none', lineStyle: { width: 1.6, color: '#d97706' } },
        { name: '隔夜逆回购 ON RRP ($T)', type: 'line', data: h.rrp, smooth: true, symbol: 'none', lineStyle: { width: 1.6, color: '#e11d48' } }
      ];
    } else {
      var isNdx = state.liqMode === 'ndx';
      yAxis = [
        { type: 'value', name: '净流动性 ($T)', scale: true, nameTextStyle: { color: ink, fontSize: 10.5 }, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
        { type: 'value', name: isNdx ? '纳指100' : '标普500', scale: true, nameTextStyle: { color: ink, fontSize: 10.5 }, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { show: false } }
      ];
      series = [
        { name: '美联储净流动性 ($T)', type: 'line', yAxisIndex: 0, data: h.net_liq, smooth: true, symbol: 'none', lineStyle: { width: 2.5, color: '#2b5f8a' }, areaStyle: { color: 'rgba(43,95,138,.12)' } },
        { name: isNdx ? '纳斯达克 100' : '标普 500', type: 'line', yAxisIndex: 1, data: isNdx ? h.ndx : h.spx, smooth: true, symbol: 'none', lineStyle: { width: 2.2, color: '#d97706' } }
      ];
    }

    ch.setOption({
      animationDuration: 300,
      tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
      legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
      grid: { left: 50, right: state.liqMode === 'decomp' ? 22 : 56, top: 36, bottom: 46 },
      xAxis: { type: 'category', data: h.d, axisLabel: { color: ink, fontSize: 10.5 } },
      yAxis: yAxis,
      dataZoom: [{ type: 'inside', start: 40, end: 100 }, { type: 'slider', height: 16, bottom: 6, borderColor: split, textStyle: { color: ink } }],
      series: series
    }, true);
  }

  function renderGauge(d) {
    var ch = getChart('chartGauge');
    if (ch) {
      var dark = isDark();
      var ink = dark ? '#e2e8f0' : '#101418';
      var sc = d.gauge.score;
      ch.setOption({
        series: [{
          type: 'gauge',
          startAngle: 200, endAngle: -20,
          min: 0, max: 100,
          radius: '92%', center: ['50%', '62%'],
          axisLine: {
            lineStyle: {
              width: 14,
              color: [[0.25, '#e11d48'], [0.55, '#d97706'], [1, '#059669']]
            }
          },
          pointer: { length: '58%', width: 5, itemStyle: { color: ink } },
          axisTick: { show: false },
          splitLine: { length: 8, lineStyle: { color: 'auto', width: 2 } },
          axisLabel: { distance: 16, color: dark ? '#94a3b8' : '#64748b', fontSize: 10 },
          detail: {
            valueAnimation: true,
            offsetCenter: [0, '24%'],
            fontSize: 24, fontWeight: 800, color: ink,
            formatter: '{value}'
          },
          data: [{ value: sc, name: d.gauge.label }],
          title: { offsetCenter: [0, '48%'], fontSize: 11.5, color: dark ? '#cbd5e1' : '#3d4750', fontWeight: 600 }
        }]
      }, true);
    }

    document.getElementById('subBars').innerHTML = (d.gauge.subs || []).map(function (s) {
      var col = s.v >= 65 ? '#059669' : (s.v >= 35 ? '#d97706' : '#e11d48');
      return '<div class="sb-row"><span class="sb-k">' + s.k + '</span><div class="sb-track"><div class="sb-fill" style="width:' + s.v + '%;background:' + col + '"></div></div><span class="sb-v">' + s.v.toFixed(0) + '</span></div>';
    }).join('');
  }

  function renderCreditChart() {
    var d = state.data;
    if (!d) return;
    var ch = getChart('chartCredit');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';
    var h = d.hist;

    var series = state.crMode === 'ccc'
      ? [{ name: 'CCC 及以下尾部信用利差 (bp)', type: 'line', data: h.ccc, smooth: true, symbol: 'none', lineStyle: { width: 2.2, color: '#e11d48' }, areaStyle: { color: 'rgba(225,29,72,.12)' } }]
      : [
          { name: '高收益债 HY OAS (bp)', type: 'line', data: h.hy, smooth: true, symbol: 'none', lineStyle: { width: 2.2, color: '#e11d48' }, areaStyle: { color: 'rgba(225,29,72,.10)' } },
          { name: '投资级债 IG OAS (bp)', type: 'line', data: h.ig, smooth: true, symbol: 'none', lineStyle: { width: 2, color: '#2b5f8a' } }
        ];

    ch.setOption({
      animationDuration: 300,
      tooltip: { trigger: 'axis' },
      legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
      grid: { left: 54, right: 20, top: 34, bottom: 44 },
      xAxis: { type: 'category', data: h.d, axisLabel: { color: ink, fontSize: 10.5 } },
      yAxis: { type: 'value', axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}bp' }, splitLine: { lineStyle: { color: split } } },
      dataZoom: [{ type: 'inside', start: 0, end: 100 }, { type: 'slider', height: 16, bottom: 6, borderColor: split, textStyle: { color: ink } }],
      series: series
    }, true);
  }

  function renderStressChart() {
    var d = state.data;
    if (!d) return;
    var ch = getChart('chartStress');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';
    var h = d.hist;

    var yAxis, series;
    if (state.stMode === 'repo') {
      yAxis = [{ type: 'value', name: 'bp', nameTextStyle: { color: ink, fontSize: 10 }, axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}bp' }, splitLine: { lineStyle: { color: split } } }];
      series = [{
        name: 'SOFR − IORB 融资利差 (bp)', type: 'line', data: h.sofr_iorb, smooth: true, symbol: 'none',
        lineStyle: { width: 2.2, color: '#7c3aed' }, areaStyle: { color: 'rgba(124,58,237,.12)' },
        markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: '#e11d48' }, label: { formatter: '+10bp 警戒', color: '#e11d48', fontSize: 10 }, data: [{ yAxis: 10 }] }
      }];
    } else {
      yAxis = [
        { type: 'value', name: '压力指数', nameTextStyle: { color: ink, fontSize: 10 }, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
        { type: 'value', name: 'VIX', nameTextStyle: { color: ink, fontSize: 10 }, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { show: false } }
      ];
      series = [
        { name: 'STLFSI4 金融压力', type: 'line', yAxisIndex: 0, data: h.stlfsi, smooth: true, symbol: 'none', lineStyle: { width: 2, color: '#e11d48' }, markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: '#94a3b8' }, data: [{ yAxis: 0 }] } },
        { name: 'NFCI 金融条件', type: 'line', yAxisIndex: 0, data: h.nfci, smooth: true, symbol: 'none', lineStyle: { width: 2, color: '#2b5f8a' } },
        { name: 'VIX 恐慌指数', type: 'line', yAxisIndex: 1, data: h.vix, smooth: true, symbol: 'none', lineStyle: { width: 1.6, color: '#d97706', opacity: 0.8 } }
      ];
    }

    ch.setOption({
      animationDuration: 300,
      tooltip: { trigger: 'axis' },
      legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
      grid: { left: 48, right: state.stMode === 'repo' ? 20 : 44, top: 34, bottom: 44 },
      xAxis: { type: 'category', data: h.d, axisLabel: { color: ink, fontSize: 10.5 } },
      yAxis: yAxis,
      dataZoom: [{ type: 'inside', start: 0, end: 100 }, { type: 'slider', height: 16, bottom: 6, borderColor: split, textStyle: { color: ink } }],
      series: series
    }, true);
  }

  function renderMatrix(d) {
    document.querySelector('#matrixTable tbody').innerHTML = d.matrix.map(function (r) {
      var u = r.unit === 'idx' ? '' : r.unit;
      return '<tr><td>' + r.name + '</td><td>' + r.code + '</td><td><b>' + fmt(r.now, r.dec, u) + '</b></td>' +
        '<td>' + fmtSgn(r.d1w, r.dec, '') + '</td><td>' + fmtSgn(r.d1m, r.dec, '') + '</td>' +
        '<td>' + fmtSgn(r.d3m, r.dec, '') + '</td><td>' + fmtSgn(r.d1y, r.dec, '') + '</td>' +
        '<td>' + fmt(r.lo, r.dec, u) + '</td><td>' + fmt(r.hi, r.dec, u) + '</td><td>' + fmt(r.pct, 1, '%') + '</td></tr>';
    }).join('');
  }

  function setupEvents() {
    document.querySelectorAll('#liqModeBar .pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.liqMode = btn.getAttribute('data-lmode');
        document.querySelectorAll('#liqModeBar .pill').forEach(function (b) { b.classList.toggle('on', b === btn); });
        renderNetLiqChart();
      });
    });
    document.querySelectorAll('#crModeBar .pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.crMode = btn.getAttribute('data-cmode');
        document.querySelectorAll('#crModeBar .pill').forEach(function (b) { b.classList.toggle('on', b === btn); });
        renderCreditChart();
      });
    });
    document.querySelectorAll('#stModeBar .pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.stMode = btn.getAttribute('data-smode');
        document.querySelectorAll('#stModeBar .pill').forEach(function (b) { b.classList.toggle('on', b === btn); });
        renderStressChart();
      });
    });

    document.getElementById('exportCsvBtn').addEventListener('click', function () {
      if (!state.data) return;
      var lines = ['Metric,FRED_Code,Unit,Latest,Chg1W,Chg1M,Chg3M,Chg1Y,Low10Y,High10Y,Pct10Y'];
      state.data.matrix.forEach(function (r) {
        lines.push(['"' + r.name + '"', r.code, r.unit, r.now, r.d1w, r.d1m, r.d3m, r.d1y, r.lo, r.hi, r.pct].join(','));
      });
      var blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'bbg_liq_' + state.data.asof + '.csv';
      a.click();
    });

    window.addEventListener('resize', function () {
      ['chartNetLiq', 'chartGauge', 'chartCredit', 'chartStress'].forEach(function (id) {
        var el = document.getElementById(id);
        var inst = el && echarts.getInstanceByDom(el);
        if (inst) inst.resize();
      });
    });
    window.addEventListener('wb-theme-change', function () {
      renderNetLiqChart();
      renderGauge(state.data);
      renderCreditChart();
      renderStressChart();
    });
  }

  function init() {
    setupEvents();
    fetchJSONFallback(['./data/liq_data.json', 'data/liq_data.json', '../liq/data/liq_data.json'])
      .then(function (d) {
        state.data = d;
        document.getElementById('asof').textContent = 'FRED 官方数据 · 市场截至 ' + d.asof + ' / 美联储表截至 ' + d.fed_asof;
        renderKPIs(d);
        renderNetLiqChart();
        renderGauge(d);
        renderCreditChart();
        renderStressChart();
        renderMatrix(d);
      })
      .catch(function (err) {
        document.getElementById('asof').textContent = '数据加载失败：' + (err && err.message || err);
      });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
