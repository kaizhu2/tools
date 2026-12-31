(function () {
  'use strict';

  var state = {
    data: null,
    win: '1m',
    base: 'USD',
    quote: 'JPY'
  };

  function isDark() {
    return document.documentElement.getAttribute('data-theme') === 'dark';
  }
  function cssVar(name, fb) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fb;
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

  function cellBg(chg) {
    var dark = isDark();
    var a = Math.min(0.32, Math.abs(chg) / 10.0 * 0.28 + 0.04);
    if (Math.abs(chg) < 0.05) return 'transparent';
    var upIsGreen = document.documentElement.getAttribute('data-updown') !== 'cn';
    var isUp = chg > 0;
    var green = (isUp && upIsGreen) || (!isUp && !upIsGreen);
    if (green) return dark ? 'rgba(52,211,153,' + a.toFixed(2) + ')' : 'rgba(31,138,95,' + a.toFixed(2) + ')';
    return dark ? 'rgba(248,113,113,' + a.toFixed(2) + ')' : 'rgba(200,50,43,' + a.toFixed(2) + ')';
  }

  function renderMatrix() {
    var d = state.data;
    if (!d) return;
    var ccys = d.ccys;
    var spot = d.spot;
    var chg = d.chg[state.win];

    var html = '<thead><tr><th>基准 \\ 计价</th>' + ccys.map(function (c) { return '<th>' + c.c + '<br><span style="font-size:10px;font-weight:500;color:var(--ink3)">' + c.n + '</span></th>'; }).join('') + '</tr></thead><tbody>';
    for (var i = 0; i < ccys.length; i++) {
      html += '<tr><th>' + ccys[i].c + ' <span style="font-size:10.5px;font-weight:500;color:var(--ink3)">' + ccys[i].n + '</span></th>';
      for (var j = 0; j < ccys.length; j++) {
        if (i === j) {
          html += '<td class="fx-diag">—</td>';
        } else {
          var v = spot[i][j];
          var c = chg[i][j];
          var dec = ccys[j].c === 'JPY' ? 2 : 4;
          var cls = (ccys[i].c === state.base && ccys[j].c === state.quote) ? ' sel' : '';
          var cCls = c > 0 ? 'up' : (c < 0 ? 'dn' : '');
          html += '<td class="fx-cell' + cls + '" data-b="' + ccys[i].c + '" data-q="' + ccys[j].c + '" style="background:' + cellBg(c) + '">' +
            '<span class="fx-rate">' + v.toFixed(dec) + '</span>' +
            '<span class="fx-chg ' + cCls + '">' + fmtSgn(c, 2, '%') + '</span></td>';
        }
      }
      html += '</tr>';
    }
    html += '</tbody>';
    var tbl = document.getElementById('fxMatrix');
    tbl.innerHTML = html;
    tbl.querySelectorAll('.fx-cell').forEach(function (td) {
      td.addEventListener('click', function () {
        state.base = td.getAttribute('data-b');
        state.quote = td.getAttribute('data-q');
        renderMatrix();
        renderPairChart();
      });
    });
  }

  function renderPairChart() {
    var d = state.data;
    if (!d) return;
    var ch = getChart('chartPair');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

    var ub = d.hist.u[state.base];
    var uq = d.hist.u[state.quote];
    var dec = state.quote === 'JPY' ? 2 : 4;
    var series = ub.map(function (v, idx) {
      return (v && uq[idx]) ? Number((v / uq[idx]).toFixed(dec)) : null;
    });
    var ma52 = series.map(function (_, idx) {
      if (idx < 20) return null;
      var win = series.slice(Math.max(0, idx - 51), idx + 1).filter(function (x) { return x !== null; });
      return win.length ? Number((win.reduce(function (a, b) { return a + b; }, 0) / win.length).toFixed(dec)) : null;
    });
    var valid = series.filter(function (x) { return x !== null; });
    var cur = valid[valid.length - 1];
    var lo = Math.min.apply(null, valid), hi = Math.max.apply(null, valid);
    var pct = valid.length ? Math.round(valid.filter(function (x) { return x <= cur; }).length / valid.length * 100) : 50;

    document.getElementById('pairTitle').textContent = '5 年交叉汇率走势：' + state.base + ' / ' + state.quote + '（最新 ' + cur.toFixed(dec) + '）';
    document.getElementById('pairSub').textContent = '5Y 区间：' + lo.toFixed(dec) + ' ~ ' + hi.toFixed(dec) + ' ｜ 当前 5Y 分位 ' + pct + '%';

    ch.setOption({
      animationDuration: 280,
      tooltip: { trigger: 'axis' },
      legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
      grid: { left: 56, right: 22, top: 34, bottom: 44 },
      xAxis: { type: 'category', data: d.hist.d, axisLabel: { color: ink, fontSize: 10.5 } },
      yAxis: { type: 'value', scale: true, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
      dataZoom: [{ type: 'inside', start: 0, end: 100 }, { type: 'slider', height: 16, bottom: 6, borderColor: split, textStyle: { color: ink } }],
      series: [
        { name: state.base + '/' + state.quote, type: 'line', data: series, smooth: true, symbol: 'none', lineStyle: { width: 2.4, color: '#2b5f8a' }, areaStyle: { color: 'rgba(43,95,138,.10)' } },
        { name: '52W 均线', type: 'line', data: ma52, smooth: true, symbol: 'none', lineStyle: { width: 1.6, type: 'dashed', color: '#d97706' } }
      ]
    }, true);
  }

  function renderStrengthAndCarry() {
    var d = state.data;
    if (!d) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';
    var upCol = cssVar('--up', '#16a34a');
    var dnCol = cssVar('--down', '#dc2626');

    document.getElementById('strSub').textContent = '当前周期：' + state.win.toUpperCase();
    var sorted = d.strength.slice().sort(function (a, b) { return a[state.win] - b[state.win]; });

    var chS = getChart('chartStrength');
    if (chS) {
      chS.setOption({
        animationDuration: 260,
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
        grid: { left: 74, right: 54, top: 14, bottom: 26 },
        xAxis: { type: 'value', axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}%' }, splitLine: { lineStyle: { color: split } } },
        yAxis: { type: 'category', data: sorted.map(function (x) { return x.c + ' ' + x.n; }), axisLabel: { color: ink, fontSize: 11 } },
        series: [{
          type: 'bar', barMaxWidth: 20,
          data: sorted.map(function (x) {
            var v = x[state.win];
            return { value: v, itemStyle: { color: v >= 0 ? upCol : dnCol, borderRadius: v >= 0 ? [0, 4, 4, 0] : [4, 0, 0, 4] } };
          }),
          label: { show: true, position: 'right', fontSize: 11, fontWeight: 'bold', color: ink, formatter: function (p) { return (p.value >= 0 ? '+' : '') + p.value + '%'; } }
        }]
      }, true);
    }

    var chC = getChart('chartCarry');
    if (chC) {
      var pts = d.strength.filter(function (x) { return x.vol30 !== null; });
      chC.setOption({
        animationDuration: 260,
        tooltip: {
          trigger: 'item',
          formatter: function (p) {
            var x = p.data.item;
            return '<b>' + x.c + ' · ' + x.n + '</b><br>参考利率：' + x.rate + '%（对JPY利差 ' + fmtSgn(x.carry_jpy, 2, '%') + '）<br>30D 波动率：' + x.vol30 + '%<br>Carry/Vol：<b>' + x.c2v + '</b>';
          }
        },
        grid: { left: 48, right: 26, top: 24, bottom: 38 },
        xAxis: { type: 'value', name: '30D 年化波动率 (%)', nameLocation: 'middle', nameGap: 22, nameTextStyle: { color: ink, fontSize: 11 }, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
        yAxis: { type: 'value', name: '对JPY利差 (%)', nameTextStyle: { color: ink, fontSize: 10.5 }, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
        series: [{
          type: 'scatter',
          symbolSize: 16,
          data: pts.map(function (x) {
            return { value: [x.vol30, x.carry_jpy], item: x, itemStyle: { color: x.carry_jpy >= 2 ? '#059669' : (x.carry_jpy >= 0 ? '#2b5f8a' : '#e11d48') } };
          }),
          label: { show: true, position: 'top', fontSize: 11, fontWeight: 'bold', color: ink, formatter: function (p) { return p.data.item.c; } }
        }]
      }, true);
    }
  }

  function renderTable(d) {
    function cTd(v) {
      var cls = v > 0 ? 'up' : (v < 0 ? 'dn' : '');
      return '<td class="' + cls + '">' + fmtSgn(v, 2, '%') + '</td>';
    }
    document.querySelector('#strTable tbody').innerHTML = d.strength.slice().sort(function (a, b) { return b[state.win] - a[state.win]; }).map(function (x) {
      return '<tr><td><b>' + x.c + '</b></td><td>' + x.n + '</td><td>' + fmt(x.rate, 2, '%') + '</td>' +
        cTd(x['1d']) + cTd(x['1w']) + cTd(x['1m']) + cTd(x['3m']) + cTd(x.ytd) + cTd(x['1y']) +
        '<td>' + fmt(x.vol30, 2, '%') + '</td><td>' + fmtSgn(x.carry_jpy, 2, '%') + '</td><td><b>' + fmt(x.c2v, 2, '') + '</b></td></tr>';
    }).join('');
  }

  function setupEvents() {
    document.querySelectorAll('#winBar .pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.win = btn.getAttribute('data-w');
        document.querySelectorAll('#winBar .pill').forEach(function (b) { b.classList.toggle('on', b === btn); });
        renderMatrix();
        renderStrengthAndCarry();
        renderTable(state.data);
      });
    });

    document.getElementById('exportCsvBtn').addEventListener('click', function () {
      if (!state.data) return;
      var lines = ['CCY,Name,PolicyRate,1D,1W,1M,3M,YTD,1Y,Vol30D,CarryVsJPY,CarryToVol'];
      state.data.strength.forEach(function (x) {
        lines.push([x.c, x.n, x.rate, x['1d'], x['1w'], x['1m'], x['3m'], x.ytd, x['1y'], x.vol30, x.carry_jpy, x.c2v].join(','));
      });
      var blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'bbg_fxc_' + state.data.asof + '.csv';
      a.click();
    });

    window.addEventListener('resize', function () {
      ['chartPair', 'chartStrength', 'chartCarry'].forEach(function (id) {
        var el = document.getElementById(id);
        var inst = el && echarts.getInstanceByDom(el);
        if (inst) inst.resize();
      });
    });
    window.addEventListener('wb-theme-change', function () {
      renderMatrix();
      renderPairChart();
      renderStrengthAndCarry();
    });
    window.addEventListener('wb-color-change', function () {
      renderMatrix();
      renderStrengthAndCarry();
    });
  }

  function init() {
    setupEvents();
    fetchJSONFallback(['./data/fxc_data.json', 'data/fxc_data.json', '../fxc/data/fxc_data.json'])
      .then(function (d) {
        state.data = d;
        document.getElementById('asof').textContent = '全球 9 大主权货币 · 截至 ' + d.asof;
        renderMatrix();
        renderPairChart();
        renderStrengthAndCarry();
        renderTable(d);
      })
      .catch(function (err) {
        document.getElementById('asof').textContent = '数据加载失败：' + (err && err.message || err);
      });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
