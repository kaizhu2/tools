(function () {
  'use strict';

  var state = {
    snap: null,
    itemMap: {},
    histShards: {},
    mkt: 'US',
    sector: '',
    yAxis: 'pb',
    betaMode: 'adj',
    rf: 4.25,
    erp: 5.00,
    tax: 21.0,
    view: 'eva',
    sortKey: 'eva',
    sortAsc: false,
    drillCode: null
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
  function loadHistShard(mkt) {
    if (state.histShards[mkt]) return Promise.resolve(state.histShards[mkt]);
    var fn = 'wacc_hist_' + mkt + '.json';
    return fetchJSONFallback(['./data/' + fn, 'data/' + fn, '../wacc/data/' + fn]).then(function (d) {
      state.histShards[mkt] = d;
      return d;
    });
  }

  // Live WACC recalculation under current sandbox sliders
  function calcLive(x) {
    var beta = state.betaMode === 'raw' ? x.b_raw : x.b_adj;
    var ke = state.rf + beta * state.erp;
    var kd = (state.rf + x.cs) * (1.0 - state.tax / 100.0);
    var we = x.we / 100.0;
    var wd = x.wd / 100.0;
    var wacc = we * ke + wd * kd;
    var eva = x.roic - wacc;
    return {
      c: x.c, n: x.n, m: x.m, s: x.s,
      roic: x.roic, roic_med: x.roic_med, roic_chg: x.roic_chg, roe: x.roe,
      beta: beta, we: x.we, wd: x.wd, cs: x.cs,
      ke: Number(ke.toFixed(2)), kd: Number(kd.toFixed(2)),
      wacc: Number(wacc.toFixed(2)), eva: Number(eva.toFixed(2)),
      beat: x.beat, lev: x.lev, pb: x.pb, ev_eb: x.ev_eb, nd_eb: x.nd_eb
    };
  }

  function applyMarketDefaults(mkt) {
    var d = (state.snap && state.snap.defaults && state.snap.defaults[mkt]) || { rf: 4.25, erp: 5.0, tax: 21.0 };
    state.rf = d.rf;
    state.erp = d.erp;
    state.tax = d.tax;
    syncSliders();
  }

  function syncSliders() {
    document.getElementById('slRf').value = state.rf;
    document.getElementById('vRf').textContent = state.rf.toFixed(2) + '%';
    document.getElementById('slErp').value = state.erp;
    document.getElementById('vErp').textContent = state.erp.toFixed(2) + '%';
    document.getElementById('slTax').value = state.tax;
    document.getElementById('vTax').textContent = state.tax.toFixed(1) + '%';
  }

  function liveItems() {
    if (!state.snap) return [];
    return state.snap.items
      .filter(function (x) { return x.m === state.mkt && (!state.sector || x.s === state.sector); })
      .map(calcLive);
  }

  function med(arr) {
    var v = arr.filter(function (x) { return x !== null && isFinite(x); }).sort(function (a, b) { return a - b; });
    return v.length ? v[Math.floor(v.length / 2)] : null;
  }

  function populateSectors() {
    var sel = document.getElementById('sectorSel');
    var list = (state.snap.sector_summary && state.snap.sector_summary[state.mkt]) || [];
    sel.innerHTML = '<option value="">全部行业 (' + list.length + ')</option>' +
      list.map(function (s) { return '<option value="' + s.s + '">' + s.s + ' (' + s.n + ')</option>'; }).join('');
    sel.value = state.sector;
  }

  function renderKPIs(items) {
    var medWacc = med(items.map(function (x) { return x.wacc; }));
    var medRoic = med(items.map(function (x) { return x.roic; }));
    var medEva = med(items.map(function (x) { return x.eva; }));
    var posCnt = items.filter(function (x) { return x.eva > 0; }).length;
    var posPct = items.length ? (posCnt / items.length * 100).toFixed(1) : '0.0';
    var topEva = items.slice().sort(function (a, b) { return b.eva - a.eva; })[0];
    var lowWacc = items.slice().sort(function (a, b) { return a.wacc - b.wacc; })[0];

    var cards = [
      { l: '覆盖标的数', v: String(items.length), s: state.mkt + ' 市场 · Rf ' + state.rf.toFixed(2) + '% / ERP ' + state.erp.toFixed(2) + '%' },
      { l: '中位 WACC', v: fmt(medWacc, 2, '%'), s: '中位 ROIC ' + fmt(medRoic, 2, '%') },
      { l: '中位 EVA 利差', v: fmtSgn(medEva, 2, 'pp'), s: medEva >= 0 ? '整体创造超额价值' : '整体低于资本成本' },
      { l: '价值创造者占比', v: posPct + '%', s: posCnt + ' / ' + items.length + ' 只 (ROIC > WACC)' },
      { l: '最高 EVA 护城河', v: topEva ? (topEva.c + ' ' + fmtSgn(topEva.eva, 1, 'pp')) : '—', s: topEva ? (topEva.n.slice(0, 12) + ' · ROIC ' + topEva.roic + '%') : '—' },
      { l: '最低 WACC 优势', v: lowWacc ? (lowWacc.c + ' ' + lowWacc.wacc + '%') : '—', s: lowWacc ? (lowWacc.n.slice(0, 12) + ' · Beta ' + lowWacc.beta) : '—' }
    ];
    document.getElementById('kpiGrid').innerHTML = cards.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv">' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');
  }

  function renderMoatChart(items) {
    var ch = getChart('chartMoat');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';
    var yk = state.yAxis;
    var yCap = yk === 'pb' ? 25 : 45;

    var pts = items.filter(function (x) { return x[yk] !== null && x[yk] > 0 && x[yk] <= yCap && x.eva >= -25 && x.eva <= 60; });

    // Simple OLS y = a + b*x
    var slope = 0, intercept = 0;
    if (pts.length >= 6) {
      var mx = pts.reduce(function (s, p) { return s + p.eva; }, 0) / pts.length;
      var my = pts.reduce(function (s, p) { return s + p[yk]; }, 0) / pts.length;
      var vx = pts.reduce(function (s, p) { return s + (p.eva - mx) * (p.eva - mx); }, 0);
      if (vx > 1e-6) {
        slope = pts.reduce(function (s, p) { return s + (p.eva - mx) * (p[yk] - my); }, 0) / vx;
        intercept = my - slope * mx;
      }
    }

    var cheapMoat = [], richMoat = [], destroy = [];
    pts.forEach(function (x) {
      var fitY = intercept + slope * x.eva;
      var row = { value: [x.eva, x[yk]], item: x, name: x.c };
      if (x.eva <= 0) destroy.push(row);
      else if (x[yk] <= fitY) cheapMoat.push(row);
      else richMoat.push(row);
    });

    var xMin = -20, xMax = 55;
    var linePts = [[xMin, Math.max(0, intercept + slope * xMin)], [xMax, Math.min(yCap, Math.max(0, intercept + slope * xMax))]];

    ch.setOption({
      animationDuration: 300,
      tooltip: {
        trigger: 'item',
        formatter: function (p) {
          var it = p.data && p.data.item;
          if (!it) return '';
          return '<b>' + it.c + ' · ' + it.n + '</b> (' + (it.s || '—') + ')<br>' +
            'ROIC：<b>' + it.roic + '%</b> ｜ WACC：<b>' + it.wacc + '%</b><br>' +
            'EVA 利差：<b>' + fmtSgn(it.eva, 2, 'pp') + '</b> ｜ 5Y达标率 ' + it.beat + '%<br>' +
            (yk === 'pb' ? 'P/B：<b>' + it.pb + 'x</b>' : 'EV/EBITDA：<b>' + it.ev_eb + 'x</b>');
        }
      },
      legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
      grid: { left: 48, right: 24, top: 34, bottom: 38 },
      xAxis: {
        type: 'value', name: 'EVA 利差 = ROIC − WACC (pp)', nameLocation: 'middle', nameGap: 22,
        min: xMin, max: xMax,
        nameTextStyle: { color: ink, fontSize: 11 },
        axisLabel: { color: ink, fontSize: 10.5 },
        splitLine: { lineStyle: { color: split } }
      },
      yAxis: {
        type: 'value', name: yk === 'pb' ? 'P/B (x)' : 'EV/EBITDA (x)',
        min: 0, max: yCap,
        nameTextStyle: { color: ink, fontSize: 10.5 },
        axisLabel: { color: ink, fontSize: 10.5 },
        splitLine: { lineStyle: { color: split } }
      },
      series: [
        {
          name: '高护城河折价区 (EVA>0 & 低于拟合)', type: 'scatter', data: cheapMoat, symbolSize: 9,
          itemStyle: { color: '#059669', opacity: 0.85 },
          label: { show: true, position: 'top', fontSize: 9.5, color: ink, formatter: function (p) { return p.data.item.eva >= 18 ? p.data.item.c : ''; } },
          markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: dark ? '#64748b' : '#94a3b8' }, data: [{ xAxis: 0 }] }
        },
        { name: '高护城河溢价区', type: 'scatter', data: richMoat, symbolSize: 8, itemStyle: { color: '#2b5f8a', opacity: 0.68 } },
        { name: '价值毁灭区 (ROIC < WACC)', type: 'scatter', data: destroy, symbolSize: 8, itemStyle: { color: '#e11d48', opacity: 0.62 } },
        { name: 'OLS 估值拟合线', type: 'line', data: linePts, symbol: 'none', silent: true, lineStyle: { width: 1.8, type: 'dashed', color: '#d97706' } }
      ]
    }, true);

    ch.off('click');
    ch.on('click', function (p) {
      if (p.data && p.data.item) selectDrill(p.data.item.c);
    });
  }

  function renderSectorEva(allMktItems) {
    var ch = getChart('chartSecEva');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

    var smap = {};
    allMktItems.forEach(function (x) {
      if (!x.s) return;
      (smap[x.s] = smap[x.s] || []).push(x);
    });
    var list = Object.keys(smap).map(function (sn) {
      var arr = smap[sn];
      return { s: sn, n: arr.length, med_eva: med(arr.map(function (a) { return a.eva; })), med_roic: med(arr.map(function (a) { return a.roic; })), med_wacc: med(arr.map(function (a) { return a.wacc; })) };
    }).sort(function (a, b) { return b.med_eva - a.med_eva; }).slice(0, 15).reverse();

    ch.setOption({
      animationDuration: 300,
      tooltip: {
        trigger: 'axis', axisPointer: { type: 'shadow' },
        formatter: function (arr) {
          var s = list[arr[0].dataIndex];
          return '<b>' + s.s + '</b>（' + s.n + ' 只）<br>中位 ROIC：<b>' + fmt(s.med_roic, 2, '%') + '</b><br>中位 WACC：<b>' + fmt(s.med_wacc, 2, '%') + '</b><br>中位 EVA 利差：<b>' + fmtSgn(s.med_eva, 2, 'pp') + '</b>';
        }
      },
      grid: { left: 96, right: 56, top: 12, bottom: 26 },
      xAxis: { type: 'value', axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}pp' }, splitLine: { lineStyle: { color: split } } },
      yAxis: { type: 'category', data: list.map(function (s) { return s.s; }), axisLabel: { color: ink, fontSize: 11 } },
      series: [{
        type: 'bar', barMaxWidth: 16,
        data: list.map(function (s) {
          var col = (state.sector === s.s) ? '#d97706' : (s.med_eva >= 0 ? '#1f8a5f' : '#c8322b');
          return { value: Number(s.med_eva.toFixed(2)), itemStyle: { color: col, borderRadius: s.med_eva >= 0 ? [0, 4, 4, 0] : [4, 0, 0, 4] } };
        }),
        label: { show: true, position: 'right', fontSize: 10.5, color: ink, formatter: function (p) { return (p.value >= 0 ? '+' : '') + p.value + 'pp'; } }
      }]
    }, true);

    ch.off('click');
    ch.on('click', function (p) {
      var s = list[p.dataIndex];
      if (!s) return;
      state.sector = (state.sector === s.s) ? '' : s.s;
      document.getElementById('sectorSel').value = state.sector;
      renderMarket();
    });
  }

  function renderDrill(code) {
    var raw = state.itemMap[code];
    if (!raw) return;
    var it = calcLive(raw);
    document.getElementById('drillTitle').textContent = it.c + ' · ' + it.n + ' (' + it.m + ')';
    document.getElementById('drillBadges').innerHTML =
      '<span class="dbadge ' + (it.eva >= 0 ? 'pos' : 'neg') + '">EVA ' + fmtSgn(it.eva, 2, 'pp') + '</span>' +
      '<span class="dbadge">ROIC ' + it.roic + '%</span>' +
      '<span class="dbadge">WACC ' + it.wacc + '%</span>' +
      '<span class="dbadge">Ke ' + it.ke + '% (β=' + it.beta + ')</span>' +
      '<span class="dbadge">税后Kd ' + it.kd + '%</span>' +
      '<span class="dbadge">股/债 ' + it.we + '% / ' + it.wd + '%</span>';

    document.getElementById('drillLinks').innerHTML =
      '<a class="slink" href="../fa/?code=' + encodeURIComponent(it.c) + '">杜邦体检 FA →</a>' +
      '<a class="slink" href="../gf/?code=' + encodeURIComponent(it.c) + '">基本面 GF →</a>' +
      '<a class="slink" href="../rv/?code=' + encodeURIComponent(it.c) + '">可比估值 RV →</a>' +
      '<a class="slink" href="../beta/?code=' + encodeURIComponent(it.c) + '">Beta 回归 →</a>';

    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

    // Left chart: WACC vs ROIC & Components Bar
    var chCap = getChart('chartCapStack');
    if (chCap) {
      chCap.setOption({
        animationDuration: 300,
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
        grid: { left: 46, right: 20, top: 28, bottom: 30 },
        xAxis: { type: 'category', data: ['股权成本 Ke', '税后债务 Kd', '综合 WACC', '当前 ROIC', '5Y中位ROIC'], axisLabel: { color: ink, fontSize: 10.5 } },
        yAxis: { type: 'value', axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}%' }, splitLine: { lineStyle: { color: split } } },
        series: [{
          type: 'bar', barMaxWidth: 34,
          data: [
            { value: it.ke, itemStyle: { color: '#2b5f8a', borderRadius: [5, 5, 0, 0] } },
            { value: it.kd, itemStyle: { color: '#64748b', borderRadius: [5, 5, 0, 0] } },
            { value: it.wacc, itemStyle: { color: '#e11d48', borderRadius: [5, 5, 0, 0] } },
            { value: it.roic, itemStyle: { color: it.roic >= it.wacc ? '#059669' : '#d97706', borderRadius: [5, 5, 0, 0] } },
            { value: it.roic_med, itemStyle: { color: '#0891b2', borderRadius: [5, 5, 0, 0] } }
          ],
          label: { show: true, position: 'top', color: ink, fontSize: 11, fontWeight: 'bold', formatter: '{c}%' }
        }]
      }, true);
    }

    // Right chart: 5Y ROIC vs WACC Threshold
    loadHistShard(it.m).then(function (shard) {
      var h = shard[it.c];
      if (!h) return;
      var chH = getChart('chartRoicHist');
      if (!chH) return;
      chH.setOption({
        animationDuration: 300,
        tooltip: { trigger: 'axis' },
        legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
        grid: { left: 48, right: 44, top: 34, bottom: 28 },
        xAxis: { type: 'category', data: h.q, axisLabel: { color: ink, fontSize: 10.5 } },
        yAxis: [
          { type: 'value', name: 'ROIC / WACC %', scale: true, nameTextStyle: { color: ink, fontSize: 10 }, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
          { type: 'value', name: '负债率%', scale: true, nameTextStyle: { color: ink, fontSize: 10 }, axisLabel: { color: ink, fontSize: 10 }, splitLine: { show: false } }
        ],
        series: [
          {
            name: '季度 ROIC (%)', type: 'line', yAxisIndex: 0, data: h.roic, smooth: true, connectNulls: true,
            lineStyle: { width: 2.5, color: '#059669' }, itemStyle: { color: '#059669' },
            areaStyle: { color: 'rgba(5,150,105,.12)' },
            markLine: {
              silent: true, symbol: 'none',
              lineStyle: { type: 'dashed', width: 2, color: '#e11d48' },
              label: { formatter: 'WACC ' + it.wacc + '%', color: '#e11d48', fontWeight: 'bold', fontSize: 11 },
              data: [{ yAxis: it.wacc }]
            }
          },
          {
            name: '资产负债率 (%)', type: 'bar', yAxisIndex: 1, barMaxWidth: 10, data: h.lev,
            itemStyle: { color: '#64748b', opacity: 0.25 }
          }
        ]
      }, true);
    }).catch(function () {});
  }

  function selectDrill(code) {
    if (!state.itemMap[code]) return;
    state.drillCode = code;
    try {
      var u = new URL(window.location.href);
      u.searchParams.set('code', code);
      window.history.replaceState(null, '', u.toString());
    } catch (e) {}
    renderDrill(code);
    document.querySelectorAll('#rankTable tbody tr').forEach(function (tr) {
      tr.classList.toggle('sel', tr.getAttribute('data-code') === code);
    });
  }

  function getSortedRows(items) {
    var arr = items.slice();
    if (state.view === 'cheap_moat') {
      arr = arr.filter(function (x) { return x.eva >= 5 && x.pb !== null && x.pb <= 5; });
      arr.sort(function (a, b) { return (b.eva / Math.max(0.5, b.pb)) - (a.eva / Math.max(0.5, a.pb)); });
      return arr;
    }
    if (state.view === 'compounder') {
      arr = arr.filter(function (x) { return x.beat >= 80; });
      arr.sort(function (a, b) { return (b.roic_med - b.wacc) - (a.roic_med - a.wacc); });
      return arr;
    }
    var k = state.sortKey, asc = state.sortAsc;
    arr.sort(function (a, b) {
      var va = a[k], vb = b[k];
      if (va === null || va === undefined) return 1;
      if (vb === null || vb === undefined) return -1;
      if (typeof va === 'string') return asc ? va.localeCompare(vb) : vb.localeCompare(va);
      return asc ? (va - vb) : (vb - va);
    });
    return arr;
  }

  function renderTable(items) {
    var cols = [
      { k: 'c', l: '代码' }, { k: 'n', l: '简称' }, { k: 's', l: '行业' },
      { k: 'eva', l: 'EVA利差' }, { k: 'roic', l: 'ROIC%' }, { k: 'roic_med', l: '5Y中位ROIC' },
      { k: 'wacc', l: 'WACC%' }, { k: 'ke', l: 'Ke%' }, { k: 'kd', l: '税后Kd%' },
      { k: 'we', l: '股权权重' }, { k: 'beta', l: 'Beta' }, { k: 'beat', l: '5Y达标%' }, { k: 'pb', l: 'P/B' }
    ];
    var thead = document.querySelector('#rankTable thead');
    thead.innerHTML = '<tr>' + cols.map(function (c) {
      var arr = (state.sortKey === c.k && state.view !== 'cheap_moat' && state.view !== 'compounder') ? (state.sortAsc ? ' ▲' : ' ▼') : '';
      return '<th data-k="' + c.k + '">' + c.l + arr + '</th>';
    }).join('') + '</tr>';
    thead.querySelectorAll('th').forEach(function (th) {
      th.addEventListener('click', function () {
        var k = th.getAttribute('data-k');
        state.view = 'custom';
        if (state.sortKey === k) state.sortAsc = !state.sortAsc;
        else { state.sortKey = k; state.sortAsc = (k === 'c' || k === 'n' || k === 's' || k === 'wacc'); }
        renderTable(liveItems());
      });
    });

    var sorted = getSortedRows(items);
    document.getElementById('tblCount').textContent = '（显示前 ' + Math.min(120, sorted.length) + ' / 共 ' + sorted.length + ' 只，点击行拆解 WACC）';
    var tbody = document.querySelector('#rankTable tbody');
    tbody.innerHTML = sorted.slice(0, 120).map(function (x) {
      var eCls = x.eva >= 0 ? 'ep-pos' : 'ep-neg';
      return '<tr data-code="' + x.c + '"' + (x.c === state.drillCode ? ' class="sel"' : '') + '>' +
        '<td><span class="code-link">' + x.c + '</span></td>' +
        '<td>' + x.n + '</td>' +
        '<td>' + (x.s || '—') + '</td>' +
        '<td><span class="epill ' + eCls + '">' + fmtSgn(x.eva, 2, 'pp') + '</span></td>' +
        '<td><b>' + fmt(x.roic, 2, '%') + '</b></td>' +
        '<td>' + fmt(x.roic_med, 2, '%') + '</td>' +
        '<td>' + fmt(x.wacc, 2, '%') + '</td>' +
        '<td>' + fmt(x.ke, 2, '%') + '</td>' +
        '<td>' + fmt(x.kd, 2, '%') + '</td>' +
        '<td>' + fmt(x.we, 1, '%') + '</td>' +
        '<td>' + fmt(x.beta, 2, '') + '</td>' +
        '<td>' + fmt(x.beat, 0, '%') + '</td>' +
        '<td>' + fmt(x.pb, 2, 'x') + '</td>' +
        '</tr>';
    }).join('');

    tbody.querySelectorAll('tr').forEach(function (tr) {
      tr.addEventListener('click', function () {
        selectDrill(tr.getAttribute('data-code'));
        document.getElementById('drillCard').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    });
  }

  function renderMarket() {
    populateSectors();
    var allMkt = state.snap.items.filter(function (x) { return x.m === state.mkt; }).map(calcLive);
    var items = state.sector ? allMkt.filter(function (x) { return x.s === state.sector; }) : allMkt;
    renderKPIs(items);
    renderMoatChart(items);
    renderSectorEva(allMkt);
    renderTable(items);

    if (!state.drillCode || !state.itemMap[state.drillCode] || state.itemMap[state.drillCode].m !== state.mkt) {
      var top = items.slice().sort(function (a, b) { return b.eva - a.eva; })[0];
      if (top) selectDrill(top.c);
    } else {
      renderDrill(state.drillCode);
    }
  }

  function setupEvents() {
    document.querySelectorAll('#mktTabs .mkt-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.mkt = btn.getAttribute('data-mkt');
        state.sector = '';
        document.querySelectorAll('#mktTabs .mkt-btn').forEach(function (b) { b.classList.toggle('on', b === btn); });
        applyMarketDefaults(state.mkt);
        renderMarket();
      });
    });

    document.getElementById('sectorSel').addEventListener('change', function (e) {
      state.sector = e.target.value;
      renderMarket();
    });

    ['slRf', 'slErp', 'slTax'].forEach(function (id) {
      document.getElementById(id).addEventListener('input', function () {
        state.rf = parseFloat(document.getElementById('slRf').value);
        state.erp = parseFloat(document.getElementById('slErp').value);
        state.tax = parseFloat(document.getElementById('slTax').value);
        syncSliders();
        renderMarket();
      });
    });

    document.getElementById('betaMode').addEventListener('change', function (e) {
      state.betaMode = e.target.value;
      renderMarket();
    });

    document.getElementById('btnResetParams').addEventListener('click', function () {
      applyMarketDefaults(state.mkt);
      renderMarket();
    });

    document.querySelectorAll('#yAxisBar .pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.yAxis = btn.getAttribute('data-y');
        document.querySelectorAll('#yAxisBar .pill').forEach(function (b) { b.classList.toggle('on', b === btn); });
        renderMoatChart(liveItems());
      });
    });

    document.querySelectorAll('#viewBar .pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var v = btn.getAttribute('data-view');
        state.view = v;
        document.querySelectorAll('#viewBar .pill').forEach(function (b) { b.classList.toggle('on', b === btn); });
        if (v === 'eva') { state.sortKey = 'eva'; state.sortAsc = false; }
        else if (v === 'destroy') { state.sortKey = 'eva'; state.sortAsc = true; }
        else if (v === 'low_wacc') { state.sortKey = 'wacc'; state.sortAsc = true; }
        renderTable(liveItems());
      });
    });

    var inp = document.getElementById('stockSearch');
    var dd = document.getElementById('searchDd');
    inp.addEventListener('input', function () {
      var q = inp.value.trim().toUpperCase();
      if (!q || !state.snap) { dd.classList.remove('open'); return; }
      var hits = state.snap.items.filter(function (x) {
        return x.c.toUpperCase().indexOf(q) !== -1 || (x.n && x.n.toUpperCase().indexOf(q) !== -1);
      }).slice(0, 16);
      dd.innerHTML = hits.length ? hits.map(function (x) {
        return '<div class="dd-item" data-code="' + x.c + '"><span class="dd-code">' + x.c + '</span><span>' + x.n + '</span><span class="dd-mkt">' + x.m + '</span><span class="dd-val">EVA ' + fmtSgn(x.eva, 1, 'pp') + '</span></div>';
      }).join('') : '<div class="dd-item" style="color:var(--ink3)">未找到匹配标的</div>';
      dd.querySelectorAll('.dd-item[data-code]').forEach(function (el) {
        el.addEventListener('click', function () {
          var c = el.getAttribute('data-code');
          var it = state.itemMap[c];
          dd.classList.remove('open');
          inp.value = '';
          if (it && it.m !== state.mkt) {
            state.mkt = it.m;
            state.sector = '';
            document.querySelectorAll('#mktTabs .mkt-btn').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-mkt') === state.mkt); });
            applyMarketDefaults(state.mkt);
            state.drillCode = c;
            renderMarket();
          } else {
            selectDrill(c);
          }
          document.getElementById('drillCard').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        });
      });
      dd.classList.add('open');
    });
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.search-wrap')) dd.classList.remove('open');
    });

    document.getElementById('exportCsvBtn').addEventListener('click', function () {
      var rows = getSortedRows(liveItems());
      var lines = ['Code,Name,Market,Sector,EVA_Spread,ROIC,ROIC_5Y_Med,WACC,Ke,Kd_AfterTax,We_Pct,Wd_Pct,Beta,Beat5Y_Pct,PB'];
      rows.forEach(function (x) {
        lines.push([x.c, '"' + (x.n || '').replace(/"/g, '""') + '"', x.m, '"' + (x.s || '') + '"', x.eva, x.roic, x.roic_med, x.wacc, x.ke, x.kd, x.we, x.wd, x.beta, x.beat, x.pb].join(','));
      });
      var blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'bbg_wacc_' + state.mkt + '.csv';
      a.click();
    });

    window.addEventListener('resize', function () {
      ['chartMoat', 'chartSecEva', 'chartCapStack', 'chartRoicHist'].forEach(function (id) {
        var el = document.getElementById(id);
        var inst = el && echarts.getInstanceByDom(el);
        if (inst) inst.resize();
      });
    });
    window.addEventListener('wb-theme-change', function () { renderMarket(); });
    window.addEventListener('wb-color-change', function () { renderMarket(); });
  }

  function init() {
    setupEvents();
    fetchJSONFallback(['./data/wacc_snapshot.json', 'data/wacc_snapshot.json', '../wacc/data/wacc_snapshot.json'])
      .then(function (snap) {
        state.snap = snap;
        snap.items.forEach(function (it) { state.itemMap[it.c] = it; });
        document.getElementById('asof').textContent = '三地 ' + snap.count + ' 只标的 · 截至 ' + (snap.asof || snap.updated_at);

        var params = new URLSearchParams(window.location.search);
        var reqCode = (params.get('code') || '').trim();
        if (reqCode) {
          var up = reqCode.toUpperCase();
          var found = state.itemMap[reqCode] || snap.items.find(function (x) { return x.c.toUpperCase() === up || x.c.toUpperCase().indexOf(up) === 0; });
          if (found) {
            state.mkt = found.m;
            state.drillCode = found.c;
            document.querySelectorAll('#mktTabs .mkt-btn').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-mkt') === state.mkt); });
          }
        }
        applyMarketDefaults(state.mkt);
        renderMarket();
      })
      .catch(function (err) {
        document.getElementById('asof').textContent = '数据加载失败';
        document.getElementById('drillTitle').textContent = '加载失败：' + (err && err.message || err);
      });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
