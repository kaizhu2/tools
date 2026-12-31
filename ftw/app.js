(function () {
  'use strict';

  var HOR_COLS = [
    { key: '1w', lbl: '1Wk' },
    { key: '1m', lbl: '1M' },
    { key: '3m', lbl: '3M' },
    { key: 'ytd', lbl: 'YTD' },
    { key: '1y', lbl: '1Yr' },
    { key: '3y', lbl: '3Yr' },
    { key: '5y', lbl: '5Yr' },
    { key: 'sharpe', lbl: 'Sharpe' },
    { key: 'mdd', lbl: 'MaxDD' }
  ];

  var state = {
    index: null,
    shards: {},
    rvMap: null,
    mkt: 'ALL',
    sec: 'ALL',
    mode: 'lo',        // 'lo' | 'ls'
    retType: 'tot',    // 'tot' | 'act' (for lo)
    qIdx: 0,           // 0..4 (Q1..Q5)
    sortKey: '1y',
    sortDir: -1,       // -1 desc, +1 asc
    selFac: 'multifactor',
    monoHor: '1y'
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
  function fmtNum(v) {
    if (v == null || !isFinite(v)) return '—';
    return v.toFixed(2);
  }
  function clsVal(v) {
    if (v == null || !isFinite(v)) return '';
    return v >= 0 ? 'val-up' : 'val-down';
  }

  function loadShard(mkt) {
    if (state.shards[mkt]) return Promise.resolve(state.shards[mkt]);
    var urls = [
      './data/ftw_' + mkt + '.json',
      '/tools/ftw/data/ftw_' + mkt + '.json',
      '../ftw/data/ftw_' + mkt + '.json'
    ];
    var p = (window.WBFetch && WBFetch.fetchJSON)
      ? WBFetch.fetchJSON(urls, { cacheKey: 'ftw_shard_' + mkt, timeoutMs: 15000 })
      : fetch(urls[0]).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
    return p.then(function (d) { state.shards[mkt] = d; return d; });
  }

  function getActiveMetrics(facObj) {
    if (state.mode === 'ls') return facObj.ls;
    return state.retType === 'act' ? facObj.q_act[state.qIdx] : facObj.q_tot[state.qIdx];
  }

  function getSparkValues(facObj) {
    var arr = (state.mode === 'ls') ? facObj.nav_ls : (facObj.nav_q[state.qIdx] || facObj.nav_q[0]);
    if (!arr || !arr.length) return [];
    return arr.slice(Math.max(0, arr.length - 52));
  }

  function makeSparkSvg(vals) {
    if (!vals || vals.length < 2) return '';
    var lo = Infinity, hi = -Infinity;
    for (var i = 0; i < vals.length; i++) {
      if (vals[i] < lo) lo = vals[i];
      if (vals[i] > hi) hi = vals[i];
    }
    var span = Math.max(1e-4, hi - lo);
    var W = 76, H = 22;
    var pts = vals.map(function (v, idx) {
      var x = (idx / (vals.length - 1)) * (W - 2) + 1;
      var y = H - 2 - ((v - lo) / span) * (H - 4);
      return x.toFixed(1) + ',' + y.toFixed(1);
    }).join(' ');
    var col = vals[vals.length - 1] >= vals[0] ? upHex() : downHex();
    return '<svg class="ftw-spark" viewBox="0 0 ' + W + ' ' + H + '"><polyline fill="none" stroke="' + col + '" stroke-width="1.6" points="' + pts + '"/></svg>';
  }

  function populateSectors(shard) {
    var secs = Object.keys(shard.sectors);
    if (secs.indexOf(state.sec) === -1) state.sec = 'ALL';
    var sel = document.getElementById('secSel');
    sel.innerHTML = secs.map(function (s) {
      var n = shard.sectors[s].n;
      var lbl = (s === 'ALL') ? ('全部行业 All Sectors (' + n + ')') : (s + ' (' + n + ')');
      return '<option value="' + esc(s) + '"' + (s === state.sec ? ' selected' : '') + '>' + esc(lbl) + '</option>';
    }).join('');
  }

  function syncControlStates() {
    var isLS = state.mode === 'ls';
    document.getElementById('retTypeWrap').classList.toggle('disabled', isLS);
    document.getElementById('qSelWrap').classList.toggle('disabled', isLS);
  }

  function renderAll() {
    var shard = state.shards[state.mkt];
    if (!shard || !state.index) return;
    syncControlStates();
    var slice = shard.sectors[state.sec] || shard.sectors.ALL;
    if (!slice) return;

    var rows = state.index.factors.map(function (fc) {
      var fobj = slice.factors[fc.id];
      return { fc: fc, fobj: fobj, m: getActiveMetrics(fobj) };
    });

    rows.sort(function (a, b) {
      var va = a.m[state.sortKey], vb = b.m[state.sortKey];
      var na = (va == null || !isFinite(va)), nb = (vb == null || !isFinite(vb));
      if (na && nb) return 0;
      if (na) return 1;
      if (nb) return -1;
      return (va - vb) * state.sortDir;
    });

    renderKpis(slice, rows);
    renderTable(slice, rows);
    renderFactorDeepDive(shard, slice);
    renderRotHeatmap(rows);
    renderRiskReturn(rows);
    renderFactorCorrHeatmap(shard);
    renderConstituents(shard);
  }

  function renderKpis(slice, rows) {
    var ew = slice.ew;
    var by1m = rows.filter(function (r) { return r.m['1m'] != null; }).sort(function (a, b) { return b.m['1m'] - a.m['1m']; });
    var by1y = rows.filter(function (r) { return r.m['1y'] != null; }).sort(function (a, b) { return b.m['1y'] - a.m['1y']; });
    var bySh = rows.filter(function (r) { return r.m.sharpe != null; }).sort(function (a, b) { return b.m.sharpe - a.m.sharpe; });

    var top1m = by1m[0], bot1m = by1m[by1m.length - 1];
    var top1y = by1y[0], bot1y = by1y[by1y.length - 1];
    var topSh = bySh[0];
    var spread1y = (top1y && bot1y) ? (top1y.m['1y'] - bot1y.m['1y']) : null;

    var modeLbl = state.mode === 'ls'
      ? 'Long-Short (Q1−Q5)'
      : ('Long-Only · Q' + (state.qIdx + 1) + ' · ' + (state.retType === 'act' ? '超额' : '绝对'));

    document.getElementById('kpiStrip').innerHTML =
      '<div class="ftw-kpi">' +
        '<div class="ftw-kpi-lbl">等权基准 · ' + esc(state.mkt) + ' · ' + esc(state.sec === 'ALL' ? '全行业' : state.sec) + '</div>' +
        '<div class="ftw-kpi-val ' + clsVal(ew['1y']) + '">' + fmtPct(ew['1y'], true) + ' <span style="font-size:12px;color:var(--ink3)">1Yr</span></div>' +
        '<div class="ftw-kpi-sub">样本 ' + slice.n + ' 只 · YTD ' + fmtPct(ew.ytd, true) + ' · 5Yr ' + fmtPct(ew['5y'], true) + '</div>' +
      '</div>' +
      '<div class="ftw-kpi">' +
        '<div class="ftw-kpi-lbl">近 1 月领涨因子 (' + modeLbl + ')</div>' +
        '<div class="ftw-kpi-val ' + (top1m ? clsVal(top1m.m['1m']) : '') + '">' + (top1m ? esc(top1m.fc.zh) + ' ' + fmtPct(top1m.m['1m'], true) : '—') + '</div>' +
        '<div class="ftw-kpi-sub">' + (top1m ? esc(top1m.fc.style) + ' · 1Wk ' + fmtPct(top1m.m['1w'], true) : '—') + '</div>' +
      '</div>' +
      '<div class="ftw-kpi">' +
        '<div class="ftw-kpi-lbl">近 1 年领涨因子 (1Yr Leader)</div>' +
        '<div class="ftw-kpi-val ' + (top1y ? clsVal(top1y.m['1y']) : '') + '">' + (top1y ? esc(top1y.fc.zh) + ' ' + fmtPct(top1y.m['1y'], true) : '—') + '</div>' +
        '<div class="ftw-kpi-sub">' + (top1y ? 'YTD ' + fmtPct(top1y.m.ytd, true) + ' · 5Yr ' + fmtPct(top1y.m['5y'], true) : '—') + '</div>' +
      '</div>' +
      '<div class="ftw-kpi">' +
        '<div class="ftw-kpi-lbl">5 年最高夏普因子 (5Y Sharpe)</div>' +
        '<div class="ftw-kpi-val">' + (topSh ? esc(topSh.fc.zh) + ' ' + fmtNum(topSh.m.sharpe) : '—') + '</div>' +
        '<div class="ftw-kpi-sub">' + (topSh ? '5Yr ' + fmtPct(topSh.m['5y'], true) + ' · MaxDD ' + fmtPct(topSh.m.mdd, false) : '—') + '</div>' +
      '</div>' +
      '<div class="ftw-kpi">' +
        '<div class="ftw-kpi-lbl">近 1 月最弱因子 (1M Laggard)</div>' +
        '<div class="ftw-kpi-val ' + (bot1m ? clsVal(bot1m.m['1m']) : '') + '">' + (bot1m ? esc(bot1m.fc.zh) + ' ' + fmtPct(bot1m.m['1m'], true) : '—') + '</div>' +
        '<div class="ftw-kpi-sub">' + (bot1m ? esc(bot1m.fc.style) + ' · 1Yr ' + fmtPct(bot1m.m['1y'], true) : '—') + '</div>' +
      '</div>' +
      '<div class="ftw-kpi">' +
        '<div class="ftw-kpi-lbl">风格分化度 (1Yr 首尾极差)</div>' +
        '<div class="ftw-kpi-val">' + (spread1y != null ? spread1y.toFixed(1) + ' pp' : '—') + '</div>' +
        '<div class="ftw-kpi-sub">13 大风格 1Yr 收益离散宽度</div>' +
      '</div>';
  }

  function renderTable(slice, rows) {
    var modeTxt = state.mode === 'ls'
      ? 'Long-Short (做多 Q1 · 做空 Q5)'
      : ('Long-Only · Q' + (state.qIdx + 1) + ' · ' + (state.retType === 'act' ? 'Active 超额收益' : 'Total 绝对收益'));
    document.getElementById('tblSub').textContent =
      state.mkt + ' · ' + (state.sec === 'ALL' ? '全部行业' : state.sec) + ' (' + slice.n + '只) · ' + modeTxt + ' · 点击列头排序 / 点击行查看五分位详情';

    var ths = '<th class="tl" style="width:32px">#</th><th class="tl">风格 Style</th><th class="tl">因子 / 驱动指标</th><th>1Y 走势</th>';
    HOR_COLS.forEach(function (c) {
      var arrow = (state.sortKey === c.key) ? (state.sortDir < 0 ? ' ↓' : ' ↑') : '';
      ths += '<th data-sort="' + c.key + '" class="' + (state.sortKey === c.key ? 'sorted' : '') + '">' + c.lbl + arrow + '</th>';
    });

    // Benchmark Row
    var ew = slice.ew;
    var ewTds = HOR_COLS.map(function (c) {
      var v = ew[c.key];
      if (c.key === 'sharpe') return '<td>' + fmtNum(v) + '</td>';
      return '<td class="ftw-ret ' + clsVal(v) + '">' + fmtPct(v, c.key !== 'mdd') + '</td>';
    }).join('');
    var body = '<tr class="ew-row"><td class="tl">—</td><td class="tl">Benchmark</td><td class="tl">Equally Weighted Universe Return (全池等权基准)</td><td>—</td>' + ewTds + '</tr>';

    rows.forEach(function (r, idx) {
      var sel = (r.fc.id === state.selFac) ? ' selected' : '';
      var tds = HOR_COLS.map(function (c) {
        var v = r.m[c.key];
        if (c.key === 'sharpe') return '<td class="ftw-ret ' + clsVal(v) + '">' + fmtNum(v) + '</td>';
        return '<td class="ftw-ret ' + clsVal(v) + '">' + fmtPct(v, c.key !== 'mdd') + '</td>';
      }).join('');
      body += '<tr class="fac-row' + sel + '" data-fac="' + r.fc.id + '">' +
        '<td class="tl">' + (idx + 1) + '</td>' +
        '<td class="tl"><span class="ftw-style-tag">' + esc(r.fc.zh) + '</span> <span style="font-size:11px;color:var(--ink3)">' + esc(r.fc.style) + '</span></td>' +
        '<td class="tl"><span class="ftw-driver">' + esc(r.fc.driver) + '</span></td>' +
        '<td>' + makeSparkSvg(getSparkValues(r.fobj)) + '</td>' +
        tds +
      '</tr>';
    });

    document.getElementById('tblContainer').innerHTML =
      '<table class="ftw-tbl"><thead><tr>' + ths + '</tr></thead><tbody>' + body + '</tbody></table>';
  }

  /* ---- Chart 1 & 2: Selected Factor Equity Curves + Quintile Monotonicity ---- */
  function renderFactorDeepDive(shard, slice) {
    var fc = state.index.factors.find(function (x) { return x.id === state.selFac; }) || state.index.factors[0];
    var fobj = slice.factors[fc.id];
    document.getElementById('facDetailTitle').textContent = '单因子深度分析 · ' + fc.zh + ' (' + fc.style + ')';
    document.getElementById('facDetailSub').textContent = fc.desc;

    // Chart 1: Equity Curves
    var chNav = getChart('chartNav');
    if (chNav) {
      var dates = shard.dates;
      var qCols = ['#1d4ed8', '#60a5fa', '#94a3b8', '#f59e0b', '#dc2626'];
      var series = [];
      var leg = [];
      for (var q = 0; q < 5; q++) {
        var nav = fobj.nav_q[q];
        if (!nav || !nav.length) continue;
        var nm = 'Q' + (q + 1) + (q === 0 ? ' (最高)' : (q === 4 ? ' (最低)' : ''));
        leg.push(nm);
        series.push({
          name: nm, type: 'line', data: nav, showSymbol: false,
          lineStyle: { width: (q === 0 || q === 4) ? 2.2 : 1.3, opacity: (q === 0 || q === 4) ? 1 : 0.65, color: qCols[q] },
          itemStyle: { color: qCols[q] }
        });
      }
      leg.push('等权基准 EW', '多空 Q1−Q5');
      series.push({
        name: '等权基准 EW', type: 'line', data: fobj.nav_ew, showSymbol: false,
        lineStyle: { width: 1.5, type: 'dashed', color: '#64748b' }, itemStyle: { color: '#64748b' }
      });
      series.push({
        name: '多空 Q1−Q5', type: 'line', data: fobj.nav_ls, showSymbol: false,
        lineStyle: { width: 2.6, color: '#d97706' }, itemStyle: { color: '#d97706' }
      });

      chNav.setOption({
        tooltip: { trigger: 'axis', confine: true },
        legend: { top: 0, type: 'scroll', data: leg },
        grid: { top: 38, left: 48, right: 20, bottom: 48, containLabel: true },
        dataZoom: [{ type: 'slider', height: 18, bottom: 6, start: 0, end: 100 }],
        xAxis: { type: 'category', data: dates, axisLabel: { hideOverlap: true } },
        yAxis: { type: 'value', scale: true },
        series: series
      }, true);
    }

    // Chart 2: Quintile Monotonicity
    var chMono = getChart('chartMono');
    if (chMono) {
      var hk = state.monoHor;
      var qSrc = (state.mode === 'lo' && state.retType === 'act') ? fobj.q_act : fobj.q_tot;
      var qVals = [0, 1, 2, 3, 4].map(function (q) { return qSrc[q][hk]; });
      var lsVal = fobj.ls[hk];
      var up = upHex(), dn = downHex();

      chMono.setOption({
        tooltip: { trigger: 'axis', confine: true },
        grid: { top: 28, left: 48, right: 20, bottom: 28, containLabel: true },
        xAxis: { type: 'category', data: ['Q1 最高', 'Q2', 'Q3', 'Q4', 'Q5 最低', 'Q1−Q5 多空'] },
        yAxis: { type: 'value', axisLabel: { formatter: '{value}%' } },
        series: [{
          name: hk.toUpperCase() + ' 收益',
          type: 'bar',
          barMaxWidth: 38,
          data: qVals.concat([lsVal]).map(function (v, idx) {
            var isLS = idx === 5;
            return {
              value: v,
              itemStyle: {
                color: isLS ? '#d97706' : (v >= 0 ? up : dn),
                borderRadius: [4, 4, 0, 0]
              }
            };
          }),
          label: { show: true, position: 'top', formatter: function (p) { return fmtPct(p.value, true); }, fontSize: 11 }
        }]
      }, true);
    }
  }

  /* ---- Chart 3: 13 Factors x 7 Horizons Rotation Heatmap ---- */
  function renderRotHeatmap(rows) {
    var ch = getChart('chartRotHm');
    if (!ch) return;
    var hors = HOR_COLS.slice(0, 7);
    var yLbls = rows.map(function (r) { return r.fc.zh; });
    var data = [];
    for (var i = 0; i < rows.length; i++) {
      for (var j = 0; j < hors.length; j++) {
        var v = rows[i].m[hors[j].key];
        // Normalize per column visually by capping at [-30, +30] for color while displaying true value
        data.push([j, i, v != null ? +v.toFixed(1) : 0]);
      }
    }
    var isCN = updownMode() === 'cn';
    var palette = isCN
      ? ['#15803d', '#86efac', '#f8fafc', '#fca5a5', '#b91c1c']
      : ['#b91c1c', '#fca5a5', '#f8fafc', '#86efac', '#15803d'];

    ch.setOption({
      tooltip: {
        position: 'top', confine: true,
        formatter: function (p) {
          return esc(yLbls[p.data[1]]) + ' · ' + hors[p.data[0]].lbl + ': <b>' + fmtPct(p.data[2], true) + '</b>';
        }
      },
      grid: { top: 12, left: 76, right: 16, bottom: 26 },
      xAxis: { type: 'category', data: hors.map(function (h) { return h.lbl; }) },
      yAxis: { type: 'category', data: yLbls, inverse: true, axisLabel: { fontSize: 11 } },
      visualMap: { min: -35, max: 35, show: false, inRange: { color: palette } },
      series: [{
        type: 'heatmap',
        data: data,
        label: {
          show: true, fontSize: 10,
          formatter: function (p) { return (p.data[2] >= 0 ? '+' : '') + p.data[2].toFixed(1); },
          color: function (p) { return Math.abs(p.data[2]) > 22 ? '#ffffff' : '#1e293b'; }
        }
      }]
    }, true);
  }

  /* ---- Chart 4: 5Y Risk-Return Quadrant ---- */
  function renderRiskReturn(rows) {
    var ch = getChart('chartRiskRet');
    if (!ch) return;
    var up = upHex(), dn = downHex();
    var pts = rows.filter(function (r) { return r.m['5y'] != null && r.m.mdd != null; }).map(function (r) {
      var ann = (Math.pow(1 + r.m['5y'] / 100, 1 / 5) - 1) * 100;
      var mddAbs = Math.abs(r.m.mdd);
      var sh = r.m.sharpe || 0;
      return {
        name: r.fc.zh,
        value: [+mddAbs.toFixed(1), +ann.toFixed(2), +sh.toFixed(2)],
        symbolSize: Math.max(12, Math.min(34, 12 + Math.abs(sh) * 18)),
        itemStyle: { color: ann >= 0 ? up : dn, opacity: 0.85 }
      };
    });

    ch.setOption({
      tooltip: {
        trigger: 'item', confine: true,
        formatter: function (p) {
          return '<b>' + esc(p.name) + '</b><br>5Y 年化收益: ' + fmtPct(p.value[1], true) +
            '<br>5Y 最大回撤: -' + p.value[0] + '%<br>5Y Sharpe: ' + fmtNum(p.value[2]);
        }
      },
      grid: { top: 24, left: 48, right: 24, bottom: 36, containLabel: true },
      xAxis: { type: 'value', name: '5Y 最大回撤幅度 (%)', nameLocation: 'middle', nameGap: 24 },
      yAxis: { type: 'value', name: '5Y 年化收益 (%)' },
      series: [{
        type: 'scatter',
        data: pts,
        label: { show: true, position: 'top', formatter: '{b}', fontSize: 11 },
        markLine: { silent: true, symbol: 'none', data: [{ yAxis: 0, lineStyle: { color: '#94a3b8', type: 'dashed' } }] }
      }]
    }, true);
  }

  /* ---- Chart 5: 13x13 Factor L/S Correlation Heatmap ---- */
  function renderFactorCorrHeatmap(shard) {
    var ch = getChart('chartFacCorr');
    if (!ch) return;
    var allSec = shard.sectors.ALL;
    var facs = state.index.factors;
    var lbls = facs.map(function (f) { return f.zh; });

    function corrArr(a, b) {
      var xs = [], ys = [];
      for (var i = 0; i < a.length && i < b.length; i++) {
        if (a[i] != null && b[i] != null) { xs.push(a[i]); ys.push(b[i]); }
      }
      var n = xs.length;
      if (n < 12) return 0;
      var mx = 0, my = 0;
      for (var i = 0; i < n; i++) { mx += xs[i]; my += ys[i]; }
      mx /= n; my /= n;
      var sxx = 0, syy = 0, sxy = 0;
      for (var i = 0; i < n; i++) {
        var dx = xs[i] - mx, dy = ys[i] - my;
        sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
      }
      var d = Math.sqrt(sxx * syy);
      return d > 1e-9 ? sxy / d : 0;
    }

    var mat = [];
    for (var i = 0; i < facs.length; i++) {
      var wi = allSec.factors[facs[i].id].ls_w || [];
      for (var j = 0; j < facs.length; j++) {
        var r = (i === j) ? 1.0 : corrArr(wi, allSec.factors[facs[j].id].ls_w || []);
        mat.push([j, i, +r.toFixed(2)]);
      }
    }

    ch.setOption({
      tooltip: {
        position: 'top', confine: true,
        formatter: function (p) {
          return esc(lbls[p.data[1]]) + ' × ' + esc(lbls[p.data[0]]) + '<br>多空收益相关性 ρ = <b>' + (p.data[2] >= 0 ? '+' : '') + p.data[2].toFixed(2) + '</b>';
        }
      },
      grid: { top: 14, left: 82, right: 62, bottom: 64 },
      xAxis: { type: 'category', data: lbls, axisLabel: { rotate: 35, fontSize: 11 } },
      yAxis: { type: 'category', data: lbls, inverse: true, axisLabel: { fontSize: 11 } },
      visualMap: {
        min: -1, max: 1, calculable: true, orient: 'vertical', right: 8, top: 'center',
        inRange: { color: ['#b91c1c', '#f87171', '#f1f5f9', '#60a5fa', '#1e3a8a'] }
      },
      series: [{
        type: 'heatmap',
        data: mat,
        label: {
          show: true, fontSize: 10,
          formatter: function (p) { return p.data[2].toFixed(2); },
          color: function (p) { return Math.abs(p.data[2]) > 0.52 ? '#ffffff' : '#1e293b'; }
        }
      }]
    }, true);
  }

  /* ---- Constituents Q1 / Q5 tables with cross-tool links to CFND & SEAG ---- */
  function renderConstituents(shard) {
    var fc = state.index.factors.find(function (x) { return x.id === state.selFac; }) || state.index.factors[0];
    var crowdTxt = '';
    if (state.rvMap) {
      var medPe = function (arr) {
        var vs = arr.map(function (x) { var r = state.rvMap[x.c]; return r && r.pe_ntm ? r.pe_ntm : null; }).filter(Boolean).sort(function (a, b) { return a - b; });
        return vs.length ? vs[Math.floor(vs.length / 2)] : null;
      };
      var rec0 = (shard.constituents && shard.constituents[fc.id]) || { q1: [], q5: [] };
      var pe1 = medPe(rec0.q1), pe5 = medPe(rec0.q5);
      if (pe1 && pe5) crowdTxt = ' · 估值拥挤度 Q1/Q5 NTM P/E: ' + pe1.toFixed(1) + 'x vs ' + pe5.toFixed(1) + 'x (' + (pe1 / pe5).toFixed(2) + 'x)';
    }
    document.getElementById('constTitle').textContent = '当前最新 Q1 / Q5 代表成分股 · ' + fc.zh + ' (' + state.mkt + ')' + crowdTxt;
    var rec = (shard.constituents && shard.constituents[fc.id]) || { q1: [], q5: [] };

    function buildTbl(list) {
      if (!list.length) return '<div class="ftw-err">当前市场该因子暂无最新有效成分股数据</div>';
      var rows = list.map(function (st, i) {
        var cEnc = encodeURIComponent(st.c);
        return '<tr>' +
          '<td>' + (i + 1) + '</td>' +
          '<td><b>' + esc(st.c) + '</b> ' + esc(toSimp(st.n)) + ' <span style="font-size:10.5px;color:var(--ink3)">' + esc(st.m) + '</span></td>' +
          '<td>' + esc(st.s) + '</td>' +
          '<td style="font-weight:700">' + fmtNum(st.v) + '</td>' +
          '<td class="' + clsVal(st.r1y) + '">' + (st.r1y != null ? (st.r1y >= 0 ? '+' : '') + st.r1y.toFixed(1) + '%' : '—') + '</td>' +
          '<td><a class="ftw-jump" href="../cfnd/?code=' + cEnc + '">CFND</a><a class="ftw-jump" href="../seag/?code=' + cEnc + '">SEAG</a></td>' +
        '</tr>';
      }).join('');
      return '<table class="ftw-const-tbl"><thead><tr><th>#</th><th>标的</th><th>行业</th><th>因子值</th><th>1Y涨跌</th><th>联动工具</th></tr></thead><tbody>' + rows + '</tbody></table>';
    }

    document.getElementById('q1TableWrap').innerHTML = buildTbl(rec.q1);
    document.getElementById('q5TableWrap').innerHTML = buildTbl(rec.q5);
  }

  /* ---- Export CSV ---- */
  function exportCsv() {
    var shard = state.shards[state.mkt];
    if (!shard) return;
    var slice = shard.sectors[state.sec] || shard.sectors.ALL;
    var hdr = ['Style', 'Factor', '1Wk%', '1M%', '3M%', 'YTD%', '1Yr%', '3Yr%', '5Yr%', 'Sharpe5Y', 'MaxDD5Y%'];
    var lines = [hdr.join(',')];
    state.index.factors.forEach(function (fc) {
      var m = getActiveMetrics(slice.factors[fc.id]);
      lines.push([
        fc.style, '"' + fc.zh + '"',
        m['1w'], m['1m'], m['3m'], m.ytd, m['1y'], m['3y'], m['5y'], m.sharpe, m.mdd
      ].map(function (x) { return x == null ? '' : x; }).join(','));
    });
    var blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'FTW_' + state.mkt + '_' + state.sec + '_' + state.mode + '.csv';
    a.click();
  }

  function bindUI() {
    document.getElementById('modeSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-mode]');
      if (!b) return;
      state.mode = b.dataset.mode;
      this.querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x === b); });
      renderAll();
    });

    document.getElementById('mktSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-mkt]');
      if (!b) return;
      var nextMkt = b.dataset.mkt;
      this.querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x === b); });
      state.mkt = nextMkt;
      loadShard(nextMkt).then(function (sh) {
        populateSectors(sh);
        renderAll();
      }).catch(function (err) {
        document.getElementById('tblContainer').innerHTML = '<div class="ftw-err">加载 ' + esc(nextMkt) + ' 分片失败: ' + esc(err.message) + '</div>';
      });
    });

    document.getElementById('secSel').addEventListener('change', function (e) { state.sec = e.target.value; renderAll(); });
    document.getElementById('retTypeSel').addEventListener('change', function (e) { state.retType = e.target.value; renderAll(); });
    document.getElementById('qSel').addEventListener('change', function (e) { state.qIdx = parseInt(e.target.value, 10); renderAll(); });
    document.getElementById('monoHorSel').addEventListener('change', function (e) { state.monoHor = e.target.value; renderAll(); });
    document.getElementById('btnExportCsv').addEventListener('click', exportCsv);

    document.getElementById('tblContainer').addEventListener('click', function (e) {
      var th = e.target.closest('th[data-sort]');
      if (th) {
        var k = th.dataset.sort;
        if (state.sortKey === k) state.sortDir = -state.sortDir;
        else { state.sortKey = k; state.sortDir = -1; }
        renderAll();
        return;
      }
      var tr = e.target.closest('tr.fac-row');
      if (tr) {
        state.selFac = tr.dataset.fac;
        renderAll();
      }
    });

    window.addEventListener('desk-updown-change', renderAll);
    window.addEventListener('hkdesk:colormode', renderAll);
  }

  function init() {
    bindUI();
    var idxUrls = ['./data/ftw_index.json', '/tools/ftw/data/ftw_index.json', '../ftw/data/ftw_index.json'];
    var pIdx = (window.WBFetch && WBFetch.fetchJSON)
      ? WBFetch.fetchJSON(idxUrls, { cacheKey: 'ftw_idx_v1', timeoutMs: 12000 })
      : fetch(idxUrls[0]).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });

    if (window.WBFetch && WBFetch.fetchJSON) {
      WBFetch.fetchJSON(['../rv/data/rv_snapshot.json', '/tools/rv/data/rv_snapshot.json'], { cacheKey: 'rv_snap_v1', timeoutMs: 12000 })
        .then(function (rv) {
          if (rv && rv.items) {
            state.rvMap = {};
            rv.items.forEach(function (x) { state.rvMap[x.c] = x; });
            if (state.shards[state.mkt]) renderConstituents(state.shards[state.mkt]);
          }
        }).catch(function () {});
    }
    pIdx.then(function (idx) {
      state.index = idx;
      document.getElementById('asofTxt').textContent =
        '数据截至 ' + (idx.asof_date || '') + ' · ' + idx.n_stocks + ' 只标的 · 13 因子 5Y PIT';
      return loadShard(state.mkt);
    }).then(function (shard) {
      populateSectors(shard);
      renderAll();
    }).catch(function (err) {
      document.getElementById('tblContainer').innerHTML =
        '<div class="ftw-err">FTW 数据加载失败：' + esc(err && err.message ? err.message : String(err)) + '。请刷新页面重试。</div>';
    });
  }

  init();
})();
