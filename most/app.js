(function () {
  'use strict';

  var state = {
    snap: null,
    itemMap: {},
    histShards: {},
    mkt: 'US',
    sector: '',
    rightMode: 'conc',
    view: 'to',
    sortKey: 'to',
    sortAsc: false,
    drillCode: null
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
  function fmtUsdM(v) {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    if (v >= 1000) return '$' + (v / 1000).toFixed(2) + 'B';
    return '$' + v.toFixed(1) + 'M';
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
    var fn = 'most_hist_' + mkt + '.json';
    return fetchJSONFallback(['./data/' + fn, 'data/' + fn, '../most/data/' + fn]).then(function (d) {
      state.histShards[mkt] = d;
      return d;
    });
  }

  function filteredItems() {
    if (!state.snap) return [];
    return state.snap.items.filter(function (x) {
      if (state.mkt !== 'ALL' && x.m !== state.mkt) return false;
      if (state.sector && x.s !== state.sector) return false;
      return true;
    });
  }

  function populateSectors() {
    var sel = document.getElementById('sectorSel');
    var list = (state.snap.sector_summary && state.snap.sector_summary[state.mkt]) || [];
    sel.innerHTML = '<option value="">全部行业 (' + list.length + ')</option>' +
      list.map(function (s) { return '<option value="' + s.s + '">' + s.s + ' (' + s.n + ')</option>'; }).join('');
    sel.value = state.sector;
  }

  function renderKPIs(items) {
    var totB = items.reduce(function (s, x) { return s + (x.to || 0); }, 0) / 1000.0;
    var sortedTo = items.slice().sort(function (a, b) { return (b.to || 0) - (a.to || 0); });
    var top20B = sortedTo.slice(0, 20).reduce(function (s, x) { return s + (x.to || 0); }, 0) / 1000.0;
    var top20Pct = totB > 0 ? (top20B / totB * 100.0) : 0;
    var rvols = items.map(function (x) { return x.rvol; }).filter(function (v) { return v !== null && isFinite(v); }).sort(function (a, b) { return a - b; });
    var medRvol = rvols.length ? rvols[Math.floor(rvols.length / 2)] : null;
    var surgeCnt = items.filter(function (x) { return (x.rvol || 0) >= 2.0; }).length;
    var dryCnt = items.filter(function (x) { return x.rvol !== null && x.rvol <= 0.5; }).length;
    var top1 = sortedTo[0];

    var cards = [
      { l: '本周总成交额', v: '$' + totB.toFixed(1) + 'B', s: '覆盖 ' + items.length + ' 只标的 · 截至 ' + (state.snap.asof || '—') },
      { l: 'Top 20 龙头虹吸度', v: top20Pct.toFixed(1) + '%', s: '前 20 标的占全市场 $' + top20B.toFixed(1) + 'B' },
      { l: '中位放量倍数 (RVOL)', v: fmt(medRvol, 2, 'x'), s: '相对过去 52 周均量' },
      { l: '显著放量 / 地量冰点', v: surgeCnt + ' / ' + dryCnt, s: 'RVOL ≥2.0x vs ≤0.5x 家数' },
      { l: '放量突破 / 放量下杀', v: items.filter(function (x) { return x.vp === '放量突破'; }).length + ' / ' + items.filter(function (x) { return x.vp === '放量下杀'; }).length, s: 'RVOL ≥1.5x 且 |1W|≥3%' },
      { l: '本周成交额冠军', v: top1 ? (top1.c + ' ' + fmtUsdM(top1.to)) : '—', s: top1 ? (top1.n.slice(0, 12) + ' · RVOL ' + fmt(top1.rvol, 2, 'x')) : '—' }
    ];
    document.getElementById('kpiGrid').innerHTML = cards.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv">' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');
  }

  function renderTapeQuad(items) {
    var ch = getChart('chartTapeQuad');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

    var gBreak = [], gDump = [], gStall = [], gOther = [];
    items.forEach(function (x) {
      if (x.rvol === null || x.r1w === null) return;
      var xv = Math.min(5.0, x.rvol);
      var yv = Math.max(-25, Math.min(25, x.r1w));
      var row = { value: [xv, yv, x.to || 10], item: x, name: x.c };
      if (x.vp === '放量突破') gBreak.push(row);
      else if (x.vp === '放量下杀') gDump.push(row);
      else if (x.vp === '放量滞涨') gStall.push(row);
      else gOther.push(row);
    });

    function symSize(val) {
      var to = Math.max(1, val[2] || 10);
      return Math.max(5, Math.min(24, 3 + Math.log10(to) * 3.8));
    }

    ch.setOption({
      animationDuration: 300,
      tooltip: {
        trigger: 'item',
        formatter: function (p) {
          var it = p.data && p.data.item;
          if (!it) return '';
          return '<b>' + it.c + ' · ' + it.n + '</b> (' + it.m + ' · ' + (it.s || '—') + ')<br>' +
            '周成交额：<b>' + fmtUsdM(it.to) + '</b>（日均 ' + fmtUsdM(it.adt) + '）<br>' +
            '相对放量 RVOL：<b>' + fmt(it.rvol, 2, 'x') + '</b>（4W均 ' + fmt(it.rvol4, 2, 'x') + '）<br>' +
            '本周涨跌：<b>' + fmtSgn(it.r1w, 2, '%') + '</b> ｜ 形态：<b>' + it.vp + '</b>';
        }
      },
      legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
      grid: { left: 48, right: 24, top: 34, bottom: 38 },
      xAxis: {
        type: 'value', name: '相对放量倍数 RVOL (较52W均量)', nameLocation: 'middle', nameGap: 22,
        min: 0, max: 5,
        nameTextStyle: { color: ink, fontSize: 11 },
        axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}x' },
        splitLine: { lineStyle: { color: split } }
      },
      yAxis: {
        type: 'value', name: '本周涨跌%',
        min: -25, max: 25,
        nameTextStyle: { color: ink, fontSize: 10.5 },
        axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}%' },
        splitLine: { lineStyle: { color: split } }
      },
      series: [
        {
          name: '放量突破', type: 'scatter', data: gBreak, symbolSize: symSize,
          itemStyle: { color: '#059669', opacity: 0.86 },
          label: { show: true, position: 'top', fontSize: 9.5, color: ink, formatter: function (p) { return p.data.item.rvol >= 2.2 ? p.data.item.c : ''; } },
          markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: dark ? '#64748b' : '#94a3b8' }, data: [{ xAxis: 1.5 }, { yAxis: 0 }] }
        },
        {
          name: '放量下杀', type: 'scatter', data: gDump, symbolSize: symSize,
          itemStyle: { color: '#e11d48', opacity: 0.86 },
          label: { show: true, position: 'bottom', fontSize: 9.5, color: ink, formatter: function (p) { return p.data.item.rvol >= 2.2 ? p.data.item.c : ''; } }
        },
        { name: '放量滞涨(高分歧)', type: 'scatter', data: gStall, symbolSize: symSize, itemStyle: { color: '#d97706', opacity: 0.84 } },
        { name: '常态 / 缩量', type: 'scatter', data: gOther, symbolSize: symSize, itemStyle: { color: '#64748b', opacity: 0.30 } }
      ]
    }, true);

    ch.off('click');
    ch.on('click', function (p) {
      if (p.data && p.data.item) selectDrill(p.data.item.c);
    });
  }

  function renderRightChart() {
    var ch = getChart('chartRight');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

    if (state.rightMode === 'sec' || state.mkt === 'ALL') {
      document.getElementById('rightTitle').textContent = '行业周成交额占比与放量倍数';
      var list = ((state.snap.sector_summary && state.snap.sector_summary[state.mkt]) || []).slice(0, 15).reverse();
      ch.setOption({
        animationDuration: 300,
        tooltip: {
          trigger: 'axis', axisPointer: { type: 'shadow' },
          formatter: function (arr) {
            var s = list[arr[0].dataIndex];
            return '<b>' + s.s + '</b>（' + s.n + ' 只）<br>周成交额：<b>$' + s.to_b.toFixed(1) + 'B</b>（占比 ' + s.share + '%）<br>中位 RVOL：<b>' + s.med_rvol + 'x</b>';
          }
        },
        grid: { left: 96, right: 72, top: 12, bottom: 26 },
        xAxis: { type: 'value', axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}%' }, splitLine: { lineStyle: { color: split } } },
        yAxis: { type: 'category', data: list.map(function (s) { return s.s; }), axisLabel: { color: ink, fontSize: 11 } },
        series: [{
          type: 'bar', barMaxWidth: 16,
          data: list.map(function (s) {
            return { value: s.share, itemStyle: { color: (state.sector === s.s) ? '#e11d48' : '#2b5f8a', borderRadius: [0, 4, 4, 0] } };
          }),
          label: { show: true, position: 'right', fontSize: 10.5, color: ink, formatter: function (p) { var s = list[p.dataIndex]; return s.share + '% (' + s.med_rvol + 'x)'; } }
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
    } else {
      document.getElementById('rightTitle').textContent = state.mkt + ' 市场 5 年周成交额与 Top 20 龙头集中度';
      var c = state.snap.conc && state.snap.conc[state.mkt];
      if (!c) return;
      ch.setOption({
        animationDuration: 300,
        tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
        legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
        grid: { left: 52, right: 44, top: 34, bottom: 28 },
        xAxis: { type: 'category', data: c.d, axisLabel: { color: ink, fontSize: 10.5 } },
        yAxis: [
          { type: 'value', name: '周成交($B)', nameTextStyle: { color: ink, fontSize: 10 }, axisLabel: { color: ink, fontSize: 10 }, splitLine: { lineStyle: { color: split } } },
          { type: 'value', name: 'Top20占比%', scale: true, nameTextStyle: { color: ink, fontSize: 10 }, axisLabel: { color: ink, fontSize: 10, formatter: '{value}%' }, splitLine: { show: false } }
        ],
        series: [
          { name: '市场周总成交额 ($B)', type: 'bar', yAxisIndex: 0, barMaxWidth: 10, data: c.tot_b, itemStyle: { color: '#2b5f8a', opacity: 0.45 } },
          { name: 'Top 20 龙头占比 (%)', type: 'line', yAxisIndex: 1, data: c.top20, smooth: true, lineStyle: { width: 2.4, color: '#e11d48' }, itemStyle: { color: '#e11d48' } }
        ]
      }, true);
      ch.off('click');
    }
  }

  function renderDrill(code) {
    var it = state.itemMap[code];
    if (!it) return;
    document.getElementById('drillTitle').textContent = it.c + ' · ' + it.n + ' (' + it.m + ')';
    document.getElementById('drillBadges').innerHTML =
      '<span class="dbadge">周成交 ' + fmtUsdM(it.to) + '</span>' +
      '<span class="dbadge">RVOL ' + fmt(it.rvol, 2, 'x') + '</span>' +
      '<span class="dbadge">5Y分位 ' + fmt(it.p5y, 0, '%') + '</span>' +
      '<span class="dbadge">年化换手 ' + fmt(it.tr, 0, '%') + '</span>' +
      '<span class="dbadge">形态：' + it.vp + '</span>';

    document.getElementById('drillLinks').innerHTML =
      '<a class="slink" href="../mrr/?code=' + encodeURIComponent(it.c) + '">排行热力 MRR →</a>' +
      '<a class="slink" href="../si/?code=' + encodeURIComponent(it.c) + '">空头监控 SI →</a>' +
      '<a class="slink" href="../hvg/?code=' + encodeURIComponent(it.c) + '">波动率 HVG →</a>' +
      '<a class="slink" href="../cfnd/?code=' + encodeURIComponent(it.c) + '">相关性 CFND →</a>';

    loadHistShard(it.m).then(function (shard) {
      var h = shard[it.c];
      if (!h) return;
      var ch = getChart('chartStockVol');
      if (!ch) return;
      var dark = isDark();
      var ink = dark ? '#d8dee9' : '#3d4750';
      var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

      ch.setOption({
        animationDuration: 300,
        tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
        legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
        grid: { left: 52, right: 54, top: 34, bottom: 48 },
        xAxis: { type: 'category', data: h.d, axisLabel: { color: ink, fontSize: 10.5 } },
        yAxis: [
          { type: 'value', name: '股价', scale: true, nameTextStyle: { color: ink, fontSize: 10 }, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
          { type: 'value', name: '周成交($M)', nameTextStyle: { color: ink, fontSize: 10 }, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { show: false } }
        ],
        dataZoom: [{ type: 'inside', start: 0, end: 100 }, { type: 'slider', height: 18, bottom: 6, borderColor: split, textStyle: { color: ink } }],
        series: [
          { name: '股价', type: 'line', yAxisIndex: 0, data: h.px, smooth: true, connectNulls: true, lineStyle: { width: 2.3, color: '#2b5f8a' }, itemStyle: { color: '#2b5f8a' } },
          {
            name: '周成交额 ($M)', type: 'bar', yAxisIndex: 1, barMaxWidth: 10, data: h.to,
            itemStyle: { color: '#d97706', opacity: 0.45 },
            markLine: h.avg52 ? { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: '#d97706' }, label: { formatter: '52W均量 ' + fmtUsdM(h.avg52), color: '#d97706', fontSize: 10 }, data: [{ yAxis: h.avg52 }] } : undefined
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
    if (state.view === 'vp_up') arr = arr.filter(function (x) { return x.vp === '放量突破'; }).sort(function (a, b) { return (b.rvol || 0) - (a.rvol || 0); });
    else if (state.view === 'vp_dn') arr = arr.filter(function (x) { return x.vp === '放量下杀'; }).sort(function (a, b) { return (b.rvol || 0) - (a.rvol || 0); });
    else if (state.view === 'vp_stall') arr = arr.filter(function (x) { return x.vp === '放量滞涨'; }).sort(function (a, b) { return (b.rvol || 0) - (a.rvol || 0); });
    else {
      var k = state.sortKey, asc = state.sortAsc;
      arr.sort(function (a, b) {
        var va = a[k], vb = b[k];
        if (va === null || va === undefined) return 1;
        if (vb === null || vb === undefined) return -1;
        if (typeof va === 'string') return asc ? va.localeCompare(vb) : vb.localeCompare(va);
        return asc ? (va - vb) : (vb - va);
      });
    }
    return arr;
  }

  function vpClass(vp) {
    if (vp === '放量突破' || vp === '缩量上涨') return 'vp-up';
    if (vp === '放量下杀') return 'vp-dn';
    if (vp === '放量滞涨') return 'vp-stall';
    if (vp === '地量企稳') return 'vp-dry';
    return 'vp-norm';
  }

  function renderTable(items) {
    var cols = [
      { k: 'c', l: '代码' }, { k: 'n', l: '简称' }, { k: 'm', l: '市场' }, { k: 's', l: '行业' },
      { k: 'vp', l: '量价形态' }, { k: 'to', l: '周成交($M)' }, { k: 'adt', l: '日均($M)' },
      { k: 'rvol', l: 'RVOL' }, { k: 'rvol4', l: '4W均量比' }, { k: 'p5y', l: '5Y量能分位' },
      { k: 'tr', l: '年化换手%' }, { k: 'r1w', l: '本周涨跌' }, { k: 'r1m', l: '近1M涨跌' }, { k: 'ami', l: 'Amihud冲击' }
    ];
    var thead = document.querySelector('#rankTable thead');
    thead.innerHTML = '<tr>' + cols.map(function (c) {
      var arr = (state.sortKey === c.k && state.view.indexOf('vp_') !== 0) ? (state.sortAsc ? ' ▲' : ' ▼') : '';
      return '<th data-k="' + c.k + '">' + c.l + arr + '</th>';
    }).join('') + '</tr>';
    thead.querySelectorAll('th').forEach(function (th) {
      th.addEventListener('click', function () {
        var k = th.getAttribute('data-k');
        state.view = 'custom';
        if (state.sortKey === k) state.sortAsc = !state.sortAsc;
        else { state.sortKey = k; state.sortAsc = (k === 'c' || k === 'n' || k === 'm' || k === 's' || k === 'ami'); }
        renderTable(filteredItems());
      });
    });

    var sorted = getSortedRows(items);
    document.getElementById('tblCount').textContent = '（显示前 ' + Math.min(120, sorted.length) + ' / 共 ' + sorted.length + ' 只，点击行查看 5Y 量价）';

    var tbody = document.querySelector('#rankTable tbody');
    tbody.innerHTML = sorted.slice(0, 120).map(function (x) {
      var r1Cls = x.r1w === null ? '' : (x.r1w >= 0 ? 'up' : 'dn');
      var rmCls = x.r1m === null ? '' : (x.r1m >= 0 ? 'up' : 'dn');
      return '<tr data-code="' + x.c + '"' + (x.c === state.drillCode ? ' class="sel"' : '') + '>' +
        '<td><span class="code-link">' + x.c + '</span></td>' +
        '<td>' + x.n + '</td>' +
        '<td>' + x.m + '</td>' +
        '<td>' + (x.s || '—') + '</td>' +
        '<td><span class="vp-tag ' + vpClass(x.vp) + '">' + x.vp + '</span></td>' +
        '<td><b>' + fmtUsdM(x.to) + '</b></td>' +
        '<td>' + fmtUsdM(x.adt) + '</td>' +
        '<td><b>' + fmt(x.rvol, 2, 'x') + '</b></td>' +
        '<td>' + fmt(x.rvol4, 2, 'x') + '</td>' +
        '<td>' + fmt(x.p5y, 0, '%') + '</td>' +
        '<td>' + fmt(x.tr, 0, '%') + '</td>' +
        '<td class="' + r1Cls + '">' + fmtSgn(x.r1w, 2, '%') + '</td>' +
        '<td class="' + rmCls + '">' + fmtSgn(x.r1m, 2, '%') + '</td>' +
        '<td>' + fmt(x.ami, 2, '') + '</td>' +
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
    var items = filteredItems();
    renderKPIs(items);
    renderTapeQuad(items);
    renderRightChart();
    renderTable(items);

    if (!state.drillCode || !state.itemMap[state.drillCode] || (state.mkt !== 'ALL' && state.itemMap[state.drillCode].m !== state.mkt)) {
      if (items.length) selectDrill(items[0].c);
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
        renderMarket();
      });
    });

    document.getElementById('sectorSel').addEventListener('change', function (e) {
      state.sector = e.target.value;
      renderMarket();
    });

    document.querySelectorAll('#rightModeBar .pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.rightMode = btn.getAttribute('data-rmode');
        document.querySelectorAll('#rightModeBar .pill').forEach(function (b) { b.classList.toggle('on', b === btn); });
        renderRightChart();
      });
    });

    document.querySelectorAll('#viewBar .pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var v = btn.getAttribute('data-view');
        state.view = v;
        document.querySelectorAll('#viewBar .pill').forEach(function (b) { b.classList.toggle('on', b === btn); });
        if (v === 'to' || v === 'rvol' || v === 'tr') { state.sortKey = v; state.sortAsc = false; }
        renderTable(filteredItems());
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
        return '<div class="dd-item" data-code="' + x.c + '"><span class="dd-code">' + x.c + '</span><span>' + x.n + '</span><span class="dd-mkt">' + x.m + '</span><span class="dd-val">' + fmtUsdM(x.to) + '</span></div>';
      }).join('') : '<div class="dd-item" style="color:var(--ink3)">未找到匹配标的</div>';
      dd.querySelectorAll('.dd-item[data-code]').forEach(function (el) {
        el.addEventListener('click', function () {
          var c = el.getAttribute('data-code');
          dd.classList.remove('open');
          inp.value = '';
          selectDrill(c);
          document.getElementById('drillCard').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        });
      });
      dd.classList.add('open');
    });
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.search-wrap')) dd.classList.remove('open');
    });

    document.getElementById('exportCsvBtn').addEventListener('click', function () {
      var rows = getSortedRows(filteredItems());
      var lines = ['Code,Name,Market,Sector,VP_Tag,WeeklyTurnover_USD_M,ADT_USD_M,RVOL,RVOL4W,Vol5YPct,AnnTurnoverPct,Ret1W,Ret1M,Amihud'];
      rows.forEach(function (x) {
        lines.push([x.c, '"' + (x.n || '').replace(/"/g, '""') + '"', x.m, '"' + (x.s || '') + '"', x.vp, x.to, x.adt, x.rvol, x.rvol4, x.p5y, x.tr, x.r1w, x.r1m, x.ami].join(','));
      });
      var blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'bbg_most_' + state.mkt + '.csv';
      a.click();
    });

    window.addEventListener('resize', function () {
      ['chartTapeQuad', 'chartRight', 'chartStockVol'].forEach(function (id) {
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
    fetchJSONFallback(['./data/most_snapshot.json', 'data/most_snapshot.json', '../most/data/most_snapshot.json'])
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
