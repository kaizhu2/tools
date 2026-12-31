(function () {
  'use strict';

  var SCENARIOS = {
    oil_up:  [0, 0, 15, 0, 0, 0],
    rate_up: [50, 0, 0, 0, 0, 0],
    fed_cut: [-50, -3, 0, 4, 0, -2],
    stag:    [30, 0, 20, 10, 0, 3],
    riskoff: [-40, 2, -15, 8, -10, 10],
    reflat:  [20, -3, 10, 4, 15, -2]
  };
  var UNITS = ['bp', '%', '%', '%', '%', 'pt'];
  var STEPS = [50, 3, 10, 10, 10, 5];

  var state = {
    data: null,
    stockMap: {},
    corrWin: '6m',
    ratioKey: 'cu_au',
    mkt: 'US',
    shocks: [0, 0, 15, 0, 0, 0],
    selCode: null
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

  function calcImpact(b) {
    var tot = 0;
    for (var i = 0; i < 6; i++) {
      tot += (b[i] || 0) * (state.shocks[i] / STEPS[i]);
    }
    return Number(tot.toFixed(2));
  }

  function calcContribs(b) {
    var out = [];
    for (var i = 0; i < 6; i++) {
      out.push(Number(((b[i] || 0) * (state.shocks[i] / STEPS[i])).toFixed(2)));
    }
    return out;
  }

  function renderKPIs(d) {
    var k = d.kpis;
    var sb = k.sb_corr[0];
    var sbTxt = sb === null ? '—' : (sb <= -0.15 ? '股债跷跷板有效' : (sb >= 0.2 ? '股债同向(对冲失效)' : '弱相关过渡期'));
    var cards = [
      { l: '美债 10Y 收益率', v: fmt(k.us10y[0], 2, '%'), s: '近 1M ' + fmtSgn(k.us10y[1], 0, 'bp') },
      { l: '美元指数 (DXY)', v: fmt(k.dxy[0], 2, ''), s: '近 1M ' + fmtSgn(k.dxy[1], 2, '%') },
      { l: 'WTI 原油 ($/bbl)', v: '$' + fmt(k.wti[0], 2, ''), s: '近 1M ' + fmtSgn(k.wti[1], 2, '%') },
      { l: 'COMEX 黄金 ($/oz)', v: '$' + fmt(k.gold[0], 0, ''), s: '近 1M ' + fmtSgn(k.gold[1], 2, '%') },
      { l: '铜金比 (Cu/Au×1000)', v: fmt(k.cu_au[0], 2, ''), s: '近 1M ' + fmtSgn(k.cu_au[1], 2, '') },
      { l: '26W 股债相关性 (SPX/TLT)', v: fmtSgn(sb, 2, ''), s: sbTxt }
    ];
    document.getElementById('kpiGrid').innerHTML = cards.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv">' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');
  }

  function renderCorrChart() {
    var d = state.data;
    if (!d) return;
    var ch = getChart('chartCorr');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';

    var labels = d.assets.map(function (a) { return a.n; });
    var mat = d.corr[state.corrWin] || [];
    var cells = [];
    for (var i = 0; i < mat.length; i++) {
      for (var j = 0; j < mat[i].length; j++) {
        var v = mat[i][j];
        if (v !== null && v !== undefined) cells.push([j, i, v]);
      }
    }

    ch.setOption({
      animationDuration: 250,
      tooltip: {
        position: 'top',
        formatter: function (p) {
          var v = p.value;
          return '<b>' + labels[v[1]] + ' × ' + labels[v[0]] + '</b><br>相关系数：<b>' + v[2].toFixed(2) + '</b>';
        }
      },
      grid: { left: 74, right: 16, top: 10, bottom: 72 },
      xAxis: { type: 'category', data: labels, axisLabel: { color: ink, fontSize: 10, rotate: 45 }, splitArea: { show: false } },
      yAxis: { type: 'category', data: labels, inverse: true, axisLabel: { color: ink, fontSize: 10 }, splitArea: { show: false } },
      visualMap: {
        min: -1, max: 1, calculable: false, orient: 'horizontal', left: 'center', bottom: 0, itemHeight: 140, itemWidth: 10,
        inRange: { color: ['#1d4ed8', '#60a5fa', dark ? '#1e293b' : '#f8fafc', '#f87171', '#b91c1c'] },
        textStyle: { color: ink, fontSize: 10 }
      },
      series: [{ type: 'heatmap', data: cells, emphasis: { itemStyle: { borderColor: '#fff', borderWidth: 1 } } }]
    }, true);
  }

  function renderRatioChart() {
    var d = state.data;
    if (!d) return;
    var ch = getChart('chartRatio');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';
    var r = d.ratios;
    var k = state.ratioKey;

    var yAxis, series;
    if (k === 'cu_au') {
      yAxis = [
        { type: 'value', name: '铜金比', scale: true, nameTextStyle: { color: ink, fontSize: 10 }, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
        { type: 'value', name: '美债10Y%', scale: true, nameTextStyle: { color: ink, fontSize: 10 }, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { show: false } }
      ];
      series = [
        { name: '铜金比 (Cu/Au×1000)', type: 'line', yAxisIndex: 0, data: r.cu_au, smooth: true, symbol: 'none', lineStyle: { width: 2.3, color: '#d97706' } },
        { name: '美债 10Y (%)', type: 'line', yAxisIndex: 1, data: r.us10y, smooth: true, symbol: 'none', lineStyle: { width: 2, color: '#2b5f8a' } }
      ];
    } else if (k === 'sb_corr') {
      yAxis = [{ type: 'value', min: -1, max: 1, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } }];
      series = [{
        name: '26W 股债相关性 (SPX vs TLT)', type: 'line', data: r.sb_corr, smooth: true, symbol: 'none',
        lineStyle: { width: 2.3, color: '#7c3aed' }, areaStyle: { color: 'rgba(124,58,237,.12)' },
        markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: '#e11d48' }, label: { formatter: '0 轴分界', color: '#e11d48', fontSize: 10 }, data: [{ yAxis: 0 }] }
      }];
    } else {
      var mapMeta = {
        au_ag: { n: '金银比 (Gold / Silver)', arr: r.au_ag, col: '#d97706' },
        au_oil: { n: '金油比 (Gold / WTI Oil)', arr: r.au_oil, col: '#059669' },
        spx_au: { n: '标普/黄金比 (SPX / Gold)', arr: r.spx_au, col: '#2b5f8a' }
      }[k];
      yAxis = [{ type: 'value', scale: true, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } }];
      series = [{ name: mapMeta.n, type: 'line', data: mapMeta.arr, smooth: true, symbol: 'none', lineStyle: { width: 2.3, color: mapMeta.col }, areaStyle: { color: mapMeta.col, opacity: 0.10 } }];
    }

    ch.setOption({
      animationDuration: 280,
      tooltip: { trigger: 'axis' },
      legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
      grid: { left: 48, right: k === 'cu_au' ? 46 : 20, top: 34, bottom: 44 },
      xAxis: { type: 'category', data: r.d, axisLabel: { color: ink, fontSize: 10.5 } },
      yAxis: yAxis,
      dataZoom: [{ type: 'inside', start: 0, end: 100 }, { type: 'slider', height: 16, bottom: 6, borderColor: split, textStyle: { color: ink } }],
      series: series
    }, true);
  }

  function renderSimulation() {
    var d = state.data;
    if (!d) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';
    var upCol = cssVar('--up', '#16a34a');
    var dnCol = cssVar('--down', '#dc2626');

    // 1. Sector impact bar chart
    var secList = (d.sector_betas[state.mkt] || []).map(function (s) {
      return { s: s.s, n: s.n, imp: calcImpact(s.b) };
    }).sort(function (a, b) { return a.imp - b.imp; });

    var chSec = getChart('chartSecShock');
    if (chSec) {
      chSec.setOption({
        animationDuration: 200,
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
        grid: { left: 96, right: 54, top: 10, bottom: 24 },
        xAxis: { type: 'value', axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}%' }, splitLine: { lineStyle: { color: split } } },
        yAxis: { type: 'category', data: secList.map(function (x) { return x.s; }), axisLabel: { color: ink, fontSize: 11 } },
        series: [{
          type: 'bar', barMaxWidth: 16,
          data: secList.map(function (x) {
            return { value: x.imp, itemStyle: { color: x.imp >= 0 ? upCol : dnCol, borderRadius: x.imp >= 0 ? [0, 4, 4, 0] : [4, 0, 0, 4] } };
          }),
          label: { show: true, position: 'right', fontSize: 10.5, color: ink, formatter: function (p) { return (p.value >= 0 ? '+' : '') + p.value + '%'; } }
        }]
      }, true);
    }

    // 2. Stock winners & losers
    var stocks = d.stocks.filter(function (x) { return state.mkt === 'ALL' || x.m === state.mkt; }).map(function (x) {
      return { c: x.c, n: x.n, m: x.m, s: x.s, r2: x.r2, b: x.b, imp: calcImpact(x.b) };
    });
    stocks.sort(function (a, b) { return b.imp - a.imp; });
    var winners = stocks.slice(0, 15);
    var losers = stocks.slice(-15).reverse();

    function fillTbl(id, rows) {
      var tb = document.querySelector('#' + id + ' tbody');
      tb.innerHTML = rows.map(function (x) {
        var cls = x.imp >= 0 ? 'up' : 'dn';
        return '<tr data-code="' + x.c + '"' + (x.c === state.selCode ? ' class="sel"' : '') + '>' +
          '<td><span class="code-link">' + x.c + '</span></td>' +
          '<td>' + x.n + '</td><td>' + (x.s || '—') + '</td>' +
          '<td class="' + cls + '"><b>' + fmtSgn(x.imp, 2, '%') + '</b></td>' +
          '<td>' + fmt(x.r2, 1, '%') + '</td></tr>';
      }).join('');
      tb.querySelectorAll('tr').forEach(function (tr) {
        tr.addEventListener('click', function () {
          state.selCode = tr.getAttribute('data-code');
          renderDecomp(state.selCode);
          document.querySelectorAll('#tblWinners tr, #tblLosers tr').forEach(function (r) {
            r.classList.toggle('sel', r.getAttribute('data-code') === state.selCode);
          });
        });
      });
    }
    fillTbl('tblWinners', winners);
    fillTbl('tblLosers', losers);

    if (!state.selCode || !state.stockMap[state.selCode] || (state.mkt !== 'ALL' && state.stockMap[state.selCode].m !== state.mkt)) {
      if (winners.length) state.selCode = winners[0].c;
    }
    if (state.selCode) renderDecomp(state.selCode);
  }

  function renderDecomp(code) {
    var st = state.stockMap[code];
    if (!st) return;
    var ch = getChart('chartDecomp');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';
    var upCol = cssVar('--up', '#16a34a');
    var dnCol = cssVar('--down', '#dc2626');

    var contribs = calcContribs(st.b);
    var tot = calcImpact(st.b);
    document.getElementById('decompTitle').textContent = st.c + ' · ' + st.n + ' 预期冲击 ' + fmtSgn(tot, 2, '%') + '（R² ' + st.r2 + '%）';
    document.getElementById('decompLinks').innerHTML =
      '<a class="slink" href="../cfnd/?code=' + encodeURIComponent(st.c) + '">CFND →</a>' +
      '<a class="slink" href="../beta/?code=' + encodeURIComponent(st.c) + '">BETA →</a>' +
      '<a class="slink" href="../wacc/?code=' + encodeURIComponent(st.c) + '">WACC →</a>';

    var names = state.data.factor_meta.map(function (f) { return f.l; }).concat(['合计冲击']);
    var vals = contribs.concat([tot]);
    ch.setOption({
      animationDuration: 200,
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
      grid: { left: 46, right: 18, top: 28, bottom: 32 },
      xAxis: { type: 'category', data: names, axisLabel: { color: ink, fontSize: 10.5 } },
      yAxis: { type: 'value', axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}%' }, splitLine: { lineStyle: { color: split } } },
      series: [{
        type: 'bar', barMaxWidth: 32,
        data: vals.map(function (v, idx) {
          var isTot = idx === vals.length - 1;
          var col = isTot ? '#2b5f8a' : (v >= 0 ? upCol : dnCol);
          return { value: v, itemStyle: { color: col, borderRadius: v >= 0 ? [4, 4, 0, 0] : [0, 0, 4, 4] } };
        }),
        label: { show: true, position: 'top', color: ink, fontSize: 10.5, fontWeight: 'bold', formatter: function (p) { return (p.value >= 0 ? '+' : '') + p.value + '%'; } }
      }]
    }, true);
  }

  function syncSliders() {
    for (var i = 0; i < 6; i++) {
      document.getElementById('s' + i).value = state.shocks[i];
      var v = state.shocks[i];
      document.getElementById('v' + i).textContent = (v > 0 ? '+' : '') + v + UNITS[i];
    }
  }

  function setupEvents() {
    document.querySelectorAll('#corrWinBar .pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.corrWin = btn.getAttribute('data-win');
        document.querySelectorAll('#corrWinBar .pill').forEach(function (b) { b.classList.toggle('on', b === btn); });
        renderCorrChart();
      });
    });

    document.querySelectorAll('#ratioBar .pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.ratioKey = btn.getAttribute('data-ratio');
        document.querySelectorAll('#ratioBar .pill').forEach(function (b) { b.classList.toggle('on', b === btn); });
        renderRatioChart();
      });
    });

    document.querySelectorAll('#mktTabs .mkt-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.mkt = btn.getAttribute('data-mkt');
        document.querySelectorAll('#mktTabs .mkt-btn').forEach(function (b) { b.classList.toggle('on', b === btn); });
        renderSimulation();
      });
    });

    document.querySelectorAll('#presetBar .pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var sc = btn.getAttribute('data-sc');
        if (SCENARIOS[sc]) {
          state.shocks = SCENARIOS[sc].slice();
          document.querySelectorAll('#presetBar .pill').forEach(function (b) { b.classList.toggle('on', b === btn); });
          syncSliders();
          renderSimulation();
        }
      });
    });

    for (var i = 0; i < 6; i++) {
      (function (idx) {
        document.getElementById('s' + idx).addEventListener('input', function (e) {
          state.shocks[idx] = parseFloat(e.target.value);
          document.querySelectorAll('#presetBar .pill').forEach(function (b) { b.classList.remove('on'); });
          syncSliders();
          renderSimulation();
        });
      })(i);
    }

    var inp = document.getElementById('stockSearch');
    var dd = document.getElementById('searchDd');
    inp.addEventListener('input', function () {
      var q = inp.value.trim().toUpperCase();
      if (!q || !state.data) { dd.classList.remove('open'); return; }
      var hits = state.data.stocks.filter(function (x) {
        return x.c.toUpperCase().indexOf(q) !== -1 || (x.n && x.n.toUpperCase().indexOf(q) !== -1);
      }).slice(0, 15);
      dd.innerHTML = hits.length ? hits.map(function (x) {
        return '<div class="dd-item" data-code="' + x.c + '"><span class="dd-code">' + x.c + '</span><span>' + x.n + ' (' + x.m + ')</span><span style="margin-left:auto;font-weight:700">' + fmtSgn(calcImpact(x.b), 1, '%') + '</span></div>';
      }).join('') : '<div class="dd-item" style="color:var(--ink3)">未找到匹配标的</div>';
      dd.querySelectorAll('.dd-item[data-code]').forEach(function (el) {
        el.addEventListener('click', function () {
          state.selCode = el.getAttribute('data-code');
          dd.classList.remove('open');
          inp.value = '';
          renderDecomp(state.selCode);
        });
      });
      dd.classList.add('open');
    });
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.search-wrap')) dd.classList.remove('open');
    });

    document.getElementById('exportCsvBtn').addEventListener('click', function () {
      if (!state.data) return;
      var rows = state.data.stocks.filter(function (x) { return state.mkt === 'ALL' || x.m === state.mkt; }).map(function (x) {
        return { x: x, imp: calcImpact(x.b) };
      }).sort(function (a, b) { return b.imp - a.imp; });
      var lines = ['Code,Name,Market,Sector,ScenarioImpactPct,MacroR2,B_US10Y_50bp,B_DXY_3pct,B_Oil_10pct,B_Gold_10pct,B_Copper_10pct,B_VIX_5pt'];
      rows.forEach(function (r) {
        var x = r.x;
        lines.push([x.c, '"' + (x.n || '').replace(/"/g, '""') + '"', x.m, '"' + (x.s || '') + '"', r.imp, x.r2].concat(x.b).join(','));
      });
      var blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'bbg_macro_shock_' + state.mkt + '.csv';
      a.click();
    });

    window.addEventListener('resize', function () {
      ['chartCorr', 'chartRatio', 'chartSecShock', 'chartDecomp'].forEach(function (id) {
        var el = document.getElementById(id);
        var inst = el && echarts.getInstanceByDom(el);
        if (inst) inst.resize();
      });
    });
    window.addEventListener('wb-theme-change', function () {
      renderCorrChart();
      renderRatioChart();
      renderSimulation();
    });
    window.addEventListener('wb-color-change', function () { renderSimulation(); });
  }

  function init() {
    setupEvents();
    syncSliders();
    fetchJSONFallback(['./data/macro_data.json', 'data/macro_data.json', '../macro/data/macro_data.json'])
      .then(function (d) {
        state.data = d;
        d.stocks.forEach(function (x) { state.stockMap[x.c] = x; });
        document.getElementById('asof').textContent = '19 跨资产 + ' + d.count + ' 只股票 · 截至 ' + d.asof;
        renderKPIs(d);
        renderCorrChart();
        renderRatioChart();
        renderSimulation();
      })
      .catch(function (err) {
        document.getElementById('asof').textContent = '数据加载失败：' + (err && err.message || err);
      });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
