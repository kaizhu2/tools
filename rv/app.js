(function () {
  'use strict';

  var REG_MODELS = {
    pb_roe:  { x: 'roe',   y: 'pb',     xl: 'ROE (%)',       yl: 'P/B (x)',        title: 'P/B vs ROE 估值回归' },
    pe_revg: { x: 'rev_g', y: 'pe_ntm', xl: '营收增速 (%)',  yl: 'NTM P/E (x)',    title: 'NTM P/E vs 营收增速 估值回归' },
    ev_opm:  { x: 'opm',   y: 'ev_eb',  xl: '营业利润率 (%)', yl: 'EV/EBITDA (x)',  title: 'EV/EBITDA vs 营业利润率 估值回归' },
    ps_gm:   { x: 'gm',    y: 'ps',     xl: '毛利率 (%)',    yl: 'P/S (x)',        title: 'P/S vs 毛利率 估值回归' },
    pe_fcf:  { x: 'fcf_y', y: 'pe_ntm', xl: 'TTM FCF Yield (%)', yl: 'NTM P/E (x)', title: 'NTM P/E vs 自由现金流收益率回归' }
  };

  var state = {
    data: null,
    peers: [],         // array of codes
    targetCode: '',
    regKey: 'pb_roe',
    barMetric: 'pe_ntm',
    sortKey: 'mc',
    sortDir: -1
  };

  function toSimp(s) {
    return (window.WBUtils && WBUtils.toSimp) ? WBUtils.toSimp(s || '') : String(s || '');
  }
  function esc(s) {
    return (window.WBUtils && WBUtils.esc) ? WBUtils.esc(s || '') : String(s || '').replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function getChart(id) {
    var el = document.getElementById(id);
    if (!el || !window.echarts) return null;
    return echarts.getInstanceByDom(el) || echarts.init(el);
  }
  function fmtN(v, d, sfx) {
    if (v == null || !isFinite(v)) return '—';
    return v.toFixed(d == null ? 1 : d) + (sfx || '');
  }
  function median(arr) {
    var a = arr.filter(function (v) { return v != null && isFinite(v); }).sort(function (x, y) { return x - y; });
    if (!a.length) return null;
    var m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }
  function mean(arr) {
    var a = arr.filter(function (v) { return v != null && isFinite(v); });
    if (!a.length) return null;
    return a.reduce(function (s, v) { return s + v; }, 0) / a.length;
  }
  function wmean(items, key) {
    var num = 0, den = 0;
    items.forEach(function (it) {
      var v = it[key], w = it.mc;
      if (v != null && isFinite(v) && w != null && w > 0) { num += v * w; den += w; }
    });
    return den > 0 ? num / den : null;
  }

  function findItem(q) {
    if (!q || !state.data) return null;
    var s = String(q).trim().toUpperCase();
    var items = state.data.items;
    for (var i = 0; i < items.length; i++) {
      var c = items[i].c.toUpperCase();
      if (c === s || c.split('.')[0] === s || c.replace(/^0+/, '') === s.replace(/^0+/, '')) return items[i];
    }
    for (var i = 0; i < items.length; i++) {
      if ((items[i].c + ' ' + toSimp(items[i].n) + ' ' + items[i].n).toUpperCase().indexOf(s) !== -1) return items[i];
    }
    return null;
  }

  function activeItems() {
    var map = {};
    state.data.items.forEach(function (it) { map[it.c] = it; });
    return state.peers.map(function (c) { return map[c]; }).filter(Boolean);
  }

  function calcRegression(items, xKey, yKey) {
    var pts = items.filter(function (it) { return it[xKey] != null && it[yKey] != null; });
    if (pts.length < 3) return null;
    var mx = mean(pts.map(function (p) { return p[xKey]; }));
    var my = mean(pts.map(function (p) { return p[yKey]; }));
    var sxx = 0, syy = 0, sxy = 0;
    pts.forEach(function (p) {
      var dx = p[xKey] - mx, dy = p[yKey] - my;
      sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
    });
    if (sxx <= 1e-9) return null;
    var slope = sxy / sxx;
    var intercept = my - slope * mx;
    var r = Math.sqrt(sxx * syy) > 1e-9 ? sxy / Math.sqrt(sxx * syy) : 0;
    var misprice = pts.map(function (p) {
      var fair = intercept + slope * p[xKey];
      var diffPct = fair > 0.05 ? ((p[yKey] / fair) - 1) * 100 : null;
      return { item: p, x: p[xKey], y: p[yKey], fair: fair, diffPct: diffPct };
    });
    return { slope: slope, intercept: intercept, r2: r * r, pts: misprice };
  }

  function renderPeerTags() {
    var items = activeItems();
    document.getElementById('peerTags').innerHTML = items.map(function (it) {
      var isT = it.c === state.targetCode;
      return '<span class="rv-tag' + (isT ? ' target' : '') + '" data-tgt="' + esc(it.c) + '" title="点击设为目标公司">' +
        (isT ? '★ ' : '') + esc(it.c) + ' ' + esc(toSimp(it.n)) +
        (items.length > 2 ? '<button type="button" class="rv-tag-rm" data-rm="' + esc(it.c) + '" title="移除">×</button>' : '') +
      '</span>';
    }).join('');
  }

  function renderAll() {
    if (!state.data) return;
    var items = activeItems();
    if (!items.length) return;
    if (!items.some(function (x) { return x.c === state.targetCode; })) state.targetCode = items[0].c;
    var tgt = items.find(function (x) { return x.c === state.targetCode; }) || items[0];

    renderPeerTags();
    var regCfg = REG_MODELS[state.regKey];
    var reg = calcRegression(items, regCfg.x, regCfg.y);

    renderKpis(items, tgt, reg, regCfg);
    renderTable(items, tgt);
    renderRegChart(items, tgt, reg, regCfg);
    renderMispriceChart(tgt, reg);
    renderBarChart(items, tgt);
    renderRadarChart(items, tgt);
  }

  function renderKpis(items, tgt, reg, regCfg) {
    var medPe = median(items.map(function (x) { return x.pe_ntm; }));
    var medPb = median(items.map(function (x) { return x.pb; }));
    var medEv = median(items.map(function (x) { return x.ev_eb; }));
    var medRoe = median(items.map(function (x) { return x.roe; }));
    var pePrem = (tgt.pe_ntm && medPe) ? ((tgt.pe_ntm / medPe) - 1) * 100 : null;
    var pbPrem = (tgt.pb && medPb) ? ((tgt.pb / medPb) - 1) * 100 : null;
    var tgtReg = reg ? reg.pts.find(function (p) { return p.item.c === tgt.c; }) : null;

    document.getElementById('kpiStrip').innerHTML =
      '<div class="rv-kpi">' +
        '<div class="rv-kpi-lbl">目标公司 · ' + esc(tgt.m) + ' · ' + esc(tgt.s) + '</div>' +
        '<div class="rv-kpi-val">' + esc(toSimp(tgt.n)) + ' <span style="font-size:12.5px;color:var(--blue)">' + esc(tgt.c) + '</span></div>' +
        '<div class="rv-kpi-sub">总市值 $' + fmtN(tgt.mc, 1, 'B') + ' · 可比组共 ' + items.length + ' 家</div>' +
      '</div>' +
      '<div class="rv-kpi">' +
        '<div class="rv-kpi-lbl">NTM P/E vs 同业中位数</div>' +
        '<div class="rv-kpi-val">' + fmtN(tgt.pe_ntm, 1, 'x') + ' <span style="font-size:13px;color:var(--ink3)">/ ' + fmtN(medPe, 1, 'x') + '</span></div>' +
        '<div class="rv-kpi-sub">较中位数 ' + (pePrem != null ? (pePrem >= 0 ? '+' : '') + pePrem.toFixed(1) + '%' : '—') + '</div>' +
      '</div>' +
      '<div class="rv-kpi">' +
        '<div class="rv-kpi-lbl">P/B vs 同业中位数</div>' +
        '<div class="rv-kpi-val">' + fmtN(tgt.pb, 2, 'x') + ' <span style="font-size:13px;color:var(--ink3)">/ ' + fmtN(medPb, 2, 'x') + '</span></div>' +
        '<div class="rv-kpi-sub">较中位数 ' + (pbPrem != null ? (pbPrem >= 0 ? '+' : '') + pbPrem.toFixed(1) + '%' : '—') + '</div>' +
      '</div>' +
      '<div class="rv-kpi">' +
        '<div class="rv-kpi-lbl">EV/EBITDA vs 同业中位数</div>' +
        '<div class="rv-kpi-val">' + fmtN(tgt.ev_eb, 1, 'x') + ' <span style="font-size:13px;color:var(--ink3)">/ ' + fmtN(medEv, 1, 'x') + '</span></div>' +
        '<div class="rv-kpi-sub">P/S ' + fmtN(tgt.ps, 2, 'x') + ' · 股息率 ' + fmtN(tgt.dy, 2, '%') + '</div>' +
      '</div>' +
      '<div class="rv-kpi">' +
        '<div class="rv-kpi-lbl">ROE vs 同业中位数</div>' +
        '<div class="rv-kpi-val">' + fmtN(tgt.roe, 1, '%') + ' <span style="font-size:13px;color:var(--ink3)">/ ' + fmtN(medRoe, 1, '%') + '</span></div>' +
        '<div class="rv-kpi-sub">毛利率 ' + fmtN(tgt.gm, 1, '%') + ' · 营业利润率 ' + fmtN(tgt.opm, 1, '%') + '</div>' +
      '</div>' +
      '<div class="rv-kpi">' +
        '<div class="rv-kpi-lbl">回归线隐含折/溢价 (' + regCfg.yl + ')</div>' +
        '<div class="rv-kpi-val ' + (tgtReg && tgtReg.diffPct != null ? (tgtReg.diffPct <= 0 ? 'val-up' : 'val-down') : '') + '">' +
          (tgtReg && tgtReg.diffPct != null ? (tgtReg.diffPct >= 0 ? '+' : '') + tgtReg.diffPct.toFixed(1) + '%' : '—') +
        '</div>' +
        '<div class="rv-kpi-sub">模型 R² = ' + (reg ? (reg.r2 * 100).toFixed(1) + '%' : '—') + ' · 隐含合理值 ' + (tgtReg ? fmtN(tgtReg.fair, 2) : '—') + '</div>' +
      '</div>';
  }

  function renderTable(items, tgt) {
    var cols = [
      { k: 'mc', lbl: '市值($B)', d: 1 },
      { k: 'pe_ntm', lbl: 'NTM P/E', d: 1 },
      { k: 'pe_ttm', lbl: 'TTM P/E', d: 1 },
      { k: 'pb', lbl: 'P/B', d: 2 },
      { k: 'ps', lbl: 'P/S', d: 2 },
      { k: 'ev_eb', lbl: 'EV/EBITDA', d: 1 },
      { k: 'roe', lbl: 'ROE%', d: 1 },
      { k: 'roic', lbl: 'ROIC%', d: 1 },
      { k: 'gm', lbl: '毛利率%', d: 1 },
      { k: 'opm', lbl: '营业利润%', d: 1 },
      { k: 'rev_g', lbl: '营收增速%', d: 1 },
      { k: 'peg', lbl: 'PEG', d: 2 },
      { k: 'fcf_y', lbl: 'FCF%', d: 1 },
      { k: 'dy', lbl: '股息%', d: 2 },
      { k: 'tp_up', lbl: '目标空间%', d: 1 },
      { k: 'n_est', lbl: '覆盖数', d: 0 }
    ];

    var ths = '<th class="tl">公司</th>' + cols.map(function (c) {
      var arr = state.sortKey === c.k ? (state.sortDir < 0 ? ' ↓' : ' ↑') : '';
      return '<th data-sort="' + c.k + '">' + c.lbl + arr + '</th>';
    }).join('');

    function sumRow(lbl, fn, sep) {
      return '<tr class="sum-row' + (sep ? ' sum-sep' : '') + '"><td class="tl">' + lbl + '</td>' +
        cols.map(function (c) { return '<td>' + fmtN(fn(c.k), c.d) + '</td>'; }).join('') + '</tr>';
    }

    var sums =
      sumRow('同业中位数 (Median)', function (k) { return median(items.map(function (x) { return x[k]; })); }, false) +
      sumRow('算术均值 (Mean)', function (k) { return mean(items.map(function (x) { return x[k]; })); }, false) +
      sumRow('市值加权 (MktCap-Wtd)', function (k) { return wmean(items, k); }, true);

    var sorted = items.slice().sort(function (a, b) {
      var va = a[state.sortKey], vb = b[state.sortKey];
      var na = va == null, nb = vb == null;
      if (na && nb) return 0;
      if (na) return 1;
      if (nb) return -1;
      return (va - vb) * state.sortDir;
    });

    var body = sorted.map(function (it) {
      var isT = it.c === tgt.c;
      return '<tr class="peer-row' + (isT ? ' tgt-row' : '') + '" data-tgt="' + esc(it.c) + '">' +
        '<td class="tl">' + (isT ? '★ ' : '') + '<b>' + esc(it.c) + '</b> ' + esc(toSimp(it.n)) + ' <span style="font-size:10.5px;color:var(--ink3)">' + esc(it.m) + '</span></td>' +
        cols.map(function (c) { return '<td>' + fmtN(it[c.k], c.d) + '</td>'; }).join('') +
      '</tr>';
    }).join('');

    document.getElementById('tblWrap').innerHTML =
      '<table class="rv-tbl"><thead><tr>' + ths + '</tr></thead><tbody>' + sums + body + '</tbody></table>';
  }

  function renderRegChart(items, tgt, reg, regCfg) {
    document.getElementById('regTitle').textContent = regCfg.title;
    document.getElementById('regNote').textContent = reg
      ? ('OLS: Y = ' + reg.intercept.toFixed(2) + ' + ' + reg.slope.toFixed(3) + '·X · R² = ' + (reg.r2 * 100).toFixed(1) + '%')
      : '有效样本不足 3 家，无法拟合回归线';
    var ch = getChart('chartReg');
    if (!ch) return;
    if (!reg) { ch.clear(); return; }

    var minX = Infinity, maxX = -Infinity;
    var peerPts = [], tgtPt = [];
    reg.pts.forEach(function (p) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      var obj = { name: toSimp(p.item.n), value: [p.x, p.y, p.fair, p.diffPct] };
      if (p.item.c === tgt.c) tgtPt.push(obj);
      else peerPts.push(obj);
    });
    var line = [[minX, +(reg.intercept + reg.slope * minX).toFixed(2)], [maxX, +(reg.intercept + reg.slope * maxX).toFixed(2)]];

    ch.setOption({
      tooltip: {
        trigger: 'item', confine: true,
        formatter: function (pr) {
          if (!pr.data || !pr.data.name) return pr.seriesName;
          var v = pr.data.value;
          return '<b>' + esc(pr.data.name) + '</b><br>' + regCfg.xl + ': ' + v[0] + '<br>' + regCfg.yl + ': ' + v[1] +
            '<br>回归隐含值: ' + (isFinite(v[2]) ? v[2].toFixed(2) : '—') +
            '<br>折/溢价: ' + (v[3] != null ? (v[3] >= 0 ? '+' : '') + v[3].toFixed(1) + '%' : '—');
        }
      },
      legend: { top: 0, data: ['可比同业', '目标公司', 'OLS 拟合线'] },
      grid: { top: 38, left: 50, right: 24, bottom: 34, containLabel: true },
      xAxis: { type: 'value', name: regCfg.xl, nameLocation: 'middle', nameGap: 22 },
      yAxis: { type: 'value', name: regCfg.yl },
      series: [
        { name: '可比同业', type: 'scatter', symbolSize: 11, itemStyle: { color: '#2563eb' }, label: { show: true, position: 'top', formatter: '{b}', fontSize: 10.5 }, data: peerPts },
        { name: '目标公司', type: 'scatter', symbol: 'diamond', symbolSize: 16, itemStyle: { color: '#d97706' }, label: { show: true, position: 'top', formatter: '★ {b}', fontSize: 11.5, fontWeight: 'bold' }, data: tgtPt, z: 5 },
        { name: 'OLS 拟合线', type: 'line', showSymbol: false, lineStyle: { color: '#64748b', width: 2, type: 'dashed' }, data: line }
      ]
    }, true);
  }

  function renderMispriceChart(tgt, reg) {
    var ch = getChart('chartMisprice');
    if (!ch) return;
    if (!reg) { ch.clear(); return; }
    var list = reg.pts.filter(function (p) { return p.diffPct != null && isFinite(p.diffPct); })
      .sort(function (a, b) { return a.diffPct - b.diffPct; });

    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      grid: { top: 14, left: 12, right: 54, bottom: 26, containLabel: true },
      xAxis: { type: 'value', axisLabel: { formatter: '{value}%' } },
      yAxis: { type: 'category', data: list.map(function (p) { return toSimp(p.item.n); }) },
      series: [{
        type: 'bar', barMaxWidth: 20,
        data: list.map(function (p) {
          var isT = p.item.c === tgt.c;
          return {
            value: +p.diffPct.toFixed(1),
            itemStyle: { color: isT ? '#d97706' : (p.diffPct <= 0 ? '#12874a' : '#c8362b'), borderRadius: [0, 3, 3, 0] }
          };
        }),
        label: { show: true, position: 'right', formatter: function (pr) { return (pr.value >= 0 ? '+' : '') + pr.value + '%'; }, fontSize: 10.5 }
      }]
    }, true);
  }

  function renderBarChart(items, tgt) {
    var ch = getChart('chartBar');
    if (!ch) return;
    var k = state.barMetric;
    var lblMap = { pe_ntm: 'NTM P/E (x)', pb: 'P/B (x)', ev_eb: 'EV/EBITDA (x)', ps: 'P/S (x)', roe: 'ROE (%)', fcf_y: 'TTM FCF Yield (%)', tp_up: '一致目标价空间 (%)' };
    document.getElementById('barTitle').textContent = '可比组横向对比 · ' + lblMap[k];
    var list = items.filter(function (x) { return x[k] != null; }).sort(function (a, b) { return b[k] - a[k]; });
    var med = median(list.map(function (x) { return x[k]; }));

    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      grid: { top: 28, left: 48, right: 20, bottom: 42, containLabel: true },
      xAxis: { type: 'category', data: list.map(function (x) { return toSimp(x.n); }), axisLabel: { rotate: 28, fontSize: 11 } },
      yAxis: { type: 'value' },
      series: [{
        type: 'bar', barMaxWidth: 30,
        data: list.map(function (x) {
          return { value: x[k], itemStyle: { color: x.c === tgt.c ? '#d97706' : '#2563eb', borderRadius: [4, 4, 0, 0] } };
        }),
        label: { show: true, position: 'top', formatter: '{c}', fontSize: 10.5 },
        markLine: med != null ? { silent: true, symbol: 'none', data: [{ yAxis: +med.toFixed(2), label: { formatter: '中位数 ' + med.toFixed(1) }, lineStyle: { color: '#dc2626', type: 'dashed' } }] } : undefined
      }]
    }, true);
  }

  function renderRadarChart(items, tgt) {
    var ch = getChart('chartRadar');
    if (!ch) return;
    var dims = [
      { k: 'roe', lbl: 'ROE盈利', inv: false },
      { k: 'rev_g', lbl: '营收成长', inv: false },
      { k: 'opm', lbl: '营业利润率', inv: false },
      { k: 'pe_ntm', lbl: '估值性价比', inv: true },
      { k: 'dy', lbl: '股息回报', inv: false },
      { k: 'lev', lbl: '财务稳健', inv: true }
    ];
    function normScore(val, arr, inv) {
      var valid = arr.filter(function (v) { return v != null && isFinite(v); });
      if (val == null || valid.length < 2) return 50;
      var lo = Math.min.apply(null, valid), hi = Math.max.apply(null, valid);
      if (hi - lo < 1e-6) return 50;
      var pct = ((val - lo) / (hi - lo)) * 100;
      return Math.round(inv ? (100 - pct) : pct);
    }
    var tgtScores = dims.map(function (d) { return normScore(tgt[d.k], items.map(function (x) { return x[d.k]; }), d.inv); });
    var medScores = dims.map(function (d) {
      var arr = items.map(function (x) { return x[d.k]; });
      return normScore(median(arr), arr, d.inv);
    });

    ch.setOption({
      tooltip: { confine: true },
      legend: { top: 0, data: [toSimp(tgt.n), '同业中位数'] },
      radar: { radius: '64%', center: ['50%', '55%'], indicator: dims.map(function (d) { return { name: d.lbl, max: 100 }; }) },
      series: [{
        type: 'radar',
        data: [
          { name: toSimp(tgt.n), value: tgtScores, lineStyle: { width: 2.3, color: '#d97706' }, itemStyle: { color: '#d97706' }, areaStyle: { color: 'rgba(217,119,6,0.18)' } },
          { name: '同业中位数', value: medScores, lineStyle: { width: 1.8, type: 'dashed', color: '#2563eb' }, itemStyle: { color: '#2563eb' }, areaStyle: { color: 'rgba(37,99,235,0.10)' } }
        ]
      }]
    }, true);
  }

  function exportCsv() {
    var items = activeItems();
    var lines = ['Code,Name,Market,Sector,MktCap_USDB,NTM_PE,TTM_PE,PB,PS,EV_EBITDA,ROE%,ROIC%,GM%,OPM%,RevGrowth%,DivYield%'];
    items.forEach(function (it) {
      lines.push([it.c, '"' + toSimp(it.n) + '"', it.m, '"' + it.s + '"', it.mc, it.pe_ntm, it.pe_ttm, it.pb, it.ps, it.ev_eb, it.roe, it.roic, it.gm, it.opm, it.rev_g, it.dy]
        .map(function (v) { return v == null ? '' : v; }).join(','));
    });
    var blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'RV_Comps_' + state.targetCode + '.csv';
    a.click();
  }

  function autoFillPeers() {
    var tgt = findItem(state.targetCode);
    if (!tgt || !state.data) return;
    var same = state.data.items.filter(function (x) { return x.s === tgt.s && x.c !== tgt.c && x.mc != null; })
      .sort(function (a, b) { return b.mc - a.mc; }).slice(0, 9);
    state.peers = [tgt.c].concat(same.map(function (x) { return x.c; }));
    renderAll();
  }

  function setPreset(codes) {
    var arr = [];
    codes.forEach(function (c) {
      var it = findItem(c);
      if (it && arr.indexOf(it.c) === -1) arr.push(it.c);
    });
    if (arr.length) {
      state.peers = arr;
      state.targetCode = arr[0];
      renderAll();
    }
  }

  function bindUI() {
    var inp = document.getElementById('addInput'), dd = document.getElementById('addDd');
    function showDd() {
      var q = (inp.value || '').trim().toLowerCase();
      if (!q || !state.data) { dd.classList.remove('open'); return; }
      var hits = [];
      for (var i = 0; i < state.data.items.length && hits.length < 12; i++) {
        var it = state.data.items[i], nm = toSimp(it.n);
        if ((it.c + ' ' + nm + ' ' + it.n).toLowerCase().indexOf(q) !== -1) hits.push({ it: it, nm: nm });
      }
      if (!hits.length) { dd.classList.remove('open'); return; }
      dd.innerHTML = hits.map(function (h) {
        return '<div class="rv-dd-item" data-code="' + esc(h.it.c) + '"><span class="rv-dd-code">' + esc(h.it.c) + '</span><span class="rv-dd-mkt">' + esc(h.it.m) + '</span><span>' + esc(h.nm) + '</span></div>';
      }).join('');
      dd.classList.add('open');
    }
    inp.addEventListener('input', showDd);
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        var it = findItem(inp.value);
        if (it && state.peers.indexOf(it.c) === -1 && state.peers.length < 20) {
          state.peers.push(it.c);
          inp.value = ''; dd.classList.remove('open');
          renderAll();
        }
      }
    });
    dd.addEventListener('click', function (e) {
      var el = e.target.closest('.rv-dd-item');
      if (!el) return;
      var c = el.dataset.code;
      if (state.peers.indexOf(c) === -1 && state.peers.length < 20) state.peers.push(c);
      inp.value = ''; dd.classList.remove('open');
      renderAll();
    });
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.rv-search')) dd.classList.remove('open');
    });

    document.getElementById('peerTags').addEventListener('click', function (e) {
      var rm = e.target.closest('[data-rm]');
      if (rm) {
        e.stopPropagation();
        if (state.peers.length > 2) {
          state.peers = state.peers.filter(function (c) { return c !== rm.dataset.rm; });
          renderAll();
        }
        return;
      }
      var tg = e.target.closest('[data-tgt]');
      if (tg) { state.targetCode = tg.dataset.tgt; renderAll(); }
    });

    document.getElementById('tblWrap').addEventListener('click', function (e) {
      var th = e.target.closest('th[data-sort]');
      if (th) {
        var k = th.dataset.sort;
        if (state.sortKey === k) state.sortDir = -state.sortDir;
        else { state.sortKey = k; state.sortDir = -1; }
        renderAll();
        return;
      }
      var tr = e.target.closest('tr[data-tgt]');
      if (tr) { state.targetCode = tr.dataset.tgt; renderAll(); }
    });

    document.getElementById('btnAutoPeers').addEventListener('click', autoFillPeers);
    document.getElementById('regAxisSel').addEventListener('change', function (e) { state.regKey = e.target.value; renderAll(); });
    document.getElementById('barMetricSel').addEventListener('change', function (e) { state.barMetric = e.target.value; renderAll(); });
    document.getElementById('btnExportCsv').addEventListener('click', exportCsv);
    document.getElementById('presetBar').addEventListener('click', function (e) {
      var b = e.target.closest('.rv-preset');
      if (b) setPreset(b.dataset.codes.split(','));
    });
  }

  function init() {
    bindUI();
    var urls = ['./data/rv_snapshot.json', '/tools/rv/data/rv_snapshot.json', '../rv/data/rv_snapshot.json'];
    var p = (window.WBFetch && WBFetch.fetchJSON)
      ? WBFetch.fetchJSON(urls, { cacheKey: 'rv_snap_v1', timeoutMs: 12000 })
      : fetch(urls[0]).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
    p.then(function (d) {
      state.data = d;
      document.getElementById('asofTxt').textContent =
        '数据截至 ' + (d.asof_date || '') + ' · ' + d.n_stocks + ' 只跨市场标的 · 统一美元市值';
      var qs = new URLSearchParams(location.search).get('code');
      if (qs && findItem(qs)) {
        state.targetCode = findItem(qs).c;
        autoFillPeers();
      } else {
        setPreset(['NVDA', 'AVGO', 'AMD', 'ASML', 'QCOM', 'INTC', '00981', '688981.SH']);
      }
    }).catch(function (err) {
      document.getElementById('tblWrap').innerHTML =
        '<div class="rv-err">RV 数据加载失败：' + esc(err && err.message ? err.message : String(err)) + '</div>';
    });
  }

  init();
})();
