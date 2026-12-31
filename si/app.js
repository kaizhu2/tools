(function () {
  'use strict';

  var MKT_META = {
    US: {
      name: '美股 (FINRA)',
      siLabel: 'SI% (占流通股)',
      highTh: 5.0,
      dec: 2,
      cal: '<b>美股口径</b>：FINRA 双周官方空头数据（SI% = 空头占自由流通股比例，DTC = 回补天数）'
    },
    HK: {
      name: '港股 (SFC)',
      siLabel: 'SFC 淡仓占比%',
      highTh: 2.0,
      dec: 2,
      cal: '<b>港股口径</b>：香港证监会 SFC 每周官方淡仓申报（SI% = 淡仓金额 / 总市值，DTC = 淡仓 / 近4周日均成交额）'
    },
    A: {
      name: 'A股 (两融)',
      siLabel: '融券占比%',
      highTh: 0.2,
      dec: 3,
      cal: '<b>A股口径</b>：沪深交易所周频两融数据（SI% = 融券余额 / 总市值，同步提供融资余额占流通市值 RZYEZB%）'
    }
  };

  var state = {
    snap: null,
    itemMap: {},
    histShards: {},
    mkt: 'US',
    sector: '',
    quadX: 'si',
    view: 'sq',
    sortKey: 'sq',
    sortAsc: false,
    drillCode: null,
    drillMode: 'si'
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
  function loadHistShard(mkt) {
    if (state.histShards[mkt]) return Promise.resolve(state.histShards[mkt]);
    var fn = 'si_hist_' + mkt + '.json';
    return fetchJSONFallback(['./data/' + fn, 'data/' + fn, '../si/data/' + fn]).then(function (d) {
      state.histShards[mkt] = d;
      return d;
    });
  }

  function filteredItems() {
    if (!state.snap) return [];
    return state.snap.items.filter(function (x) {
      if (x.m !== state.mkt) return false;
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
    var meta = MKT_META[state.mkt];
    var sis = items.map(function (x) { return x.si; }).filter(function (v) { return v !== null && isFinite(v); }).sort(function (a, b) { return a - b; });
    var medSi = sis.length ? sis[Math.floor(sis.length / 2)] : null;
    var totB = items.reduce(function (acc, x) { return acc + (x.usd || 0); }, 0) / 1000.0;
    var hiCnt = items.filter(function (x) { return (x.si || 0) >= meta.highTh; }).length;
    var dtcs = items.map(function (x) { return x.dtc; }).filter(function (v) { return v !== null && isFinite(v); });
    var avgDtc = dtcs.length ? dtcs.reduce(function (a, b) { return a + b; }, 0) / dtcs.length : null;
    var topSq = items.slice().sort(function (a, b) { return (b.sq || 0) - (a.sq || 0); })[0];
    var topSi = items.slice().sort(function (a, b) { return (b.si || 0) - (a.si || 0); })[0];

    var cards = [
      { l: '覆盖标的数', v: String(items.length), s: meta.name + ' · 截至 ' + (state.snap.asof[state.mkt] || '—') },
      { l: '空头总名义金额', v: '$' + totB.toFixed(1) + 'B', s: '按 L1 汇率折算美元' },
      { l: '中位 ' + meta.siLabel, v: fmt(medSi, meta.dec, '%'), s: '高空头 (≥' + meta.highTh + '%): ' + hiCnt + ' 只' },
      { l: '平均回补天数 (DTC)', v: fmt(avgDtc, 2, ' 天'), s: '按近 4 周日均成交额' },
      { l: '最高逼空潜力分', v: topSq ? (topSq.c + ' (' + topSq.sq + ')') : '—', s: topSq ? (topSq.n.slice(0, 12) + ' · SI ' + fmt(topSq.si, meta.dec, '%')) : '—' },
      { l: '最高空头占比标的', v: topSi ? (topSi.c + ' ' + fmt(topSi.si, meta.dec, '%')) : '—', s: topSi ? (topSi.n.slice(0, 12) + ' · DTC ' + fmt(topSi.dtc, 1, 'd')) : '—' }
    ];
    document.getElementById('kpiGrid').innerHTML = cards.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv">' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');
  }

  function renderQuadChart(items) {
    var ch = getChart('chartQuad');
    if (!ch) return;
    var meta = MKT_META[state.mkt];
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';
    var upCol = cssVar('--up', '#16a34a');
    var dnCol = cssVar('--down', '#dc2626');

    var usePct = state.quadX === 'si_5y';
    var pts = items.filter(function (x) {
      var xv = usePct ? x.si_5y : x.si;
      return xv !== null && x.r1m !== null && isFinite(xv) && isFinite(x.r1m);
    });

    // Cap visual X outlier for clean scatter readability (98th percentile)
    var xs = pts.map(function (x) { return usePct ? x.si_5y : x.si; }).sort(function (a, b) { return a - b; });
    var xMid = usePct ? 70 : (xs.length ? xs[Math.floor(xs.length * 0.7)] : meta.highTh);
    var xMax = usePct ? 100 : (xs.length ? Math.max(meta.highTh * 2, xs[Math.min(xs.length - 1, Math.floor(xs.length * 0.99))]) * 1.05 : 20);

    var q1 = [], q2 = [], q3 = [], q4 = [];
    pts.forEach(function (x) {
      var xv = usePct ? x.si_5y : x.si;
      var yv = Math.max(-45, Math.min(60, x.r1m));
      var row = {
        value: [xv, yv, x.dtc || 1, x.sq || 0],
        item: x,
        name: x.c
      };
      if (xv >= xMid && x.r1m >= 0) q1.push(row);
      else if (xv >= xMid && x.r1m < 0) q2.push(row);
      else if (xv < xMid && x.r1m >= 0) q3.push(row);
      else q4.push(row);
    });

    function symSize(val) {
      var d = val[2] || 1;
      return Math.max(6, Math.min(24, 5 + Math.sqrt(d) * 3.2));
    }

    ch.setOption({
      animationDuration: 300,
      tooltip: {
        trigger: 'item',
        formatter: function (p) {
          var it = p.data && p.data.item;
          if (!it) return '';
          return '<b>' + it.c + ' · ' + it.n + '</b> (' + (it.s || '—') + ')<br>' +
            meta.siLabel + '：<b>' + fmt(it.si, meta.dec, '%') + '</b>（5Y分位 ' + fmt(it.si_5y, 0, '%') + '）<br>' +
            '回补天数 DTC：<b>' + fmt(it.dtc, 2, ' 天') + '</b> ｜ 空头金额：$' + fmt(it.usd, 1, 'M') + '<br>' +
            '近 1M 涨跌：<b>' + fmtSgn(it.r1m, 2, '%') + '</b> ｜ 逼空潜力分：<b>' + fmt(it.sq, 1, '') + '</b>';
        }
      },
      legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
      grid: { left: 48, right: 24, top: 34, bottom: 38 },
      xAxis: {
        type: 'value',
        name: usePct ? '5Y空头拥挤分位 (%)' : meta.siLabel,
        nameLocation: 'middle',
        nameGap: 22,
        min: 0,
        max: Number(xMax.toFixed(2)),
        nameTextStyle: { color: ink, fontSize: 11 },
        axisLabel: { color: ink, fontSize: 10.5 },
        splitLine: { lineStyle: { color: split } }
      },
      yAxis: {
        type: 'value',
        name: '近1M涨幅%',
        nameTextStyle: { color: ink, fontSize: 10.5 },
        axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}%' },
        splitLine: { lineStyle: { color: split } }
      },
      series: [
        {
          name: '逼空触发区 (高空头+上涨)',
          type: 'scatter',
          data: q1,
          symbolSize: symSize,
          itemStyle: { color: '#e11d48', opacity: 0.85 },
          label: {
            show: true,
            position: 'top',
            fontSize: 10,
            color: ink,
            formatter: function (p) { return (p.data.item.sq >= 85) ? p.data.item.c : ''; }
          },
          markLine: {
            silent: true,
            symbol: 'none',
            lineStyle: { type: 'dashed', color: dark ? '#64748b' : '#94a3b8' },
            data: [{ xAxis: xMid }, { yAxis: 0 }]
          }
        },
        { name: '空头压制区 (高空头+下跌)', type: 'scatter', data: q2, symbolSize: symSize, itemStyle: { color: '#d97706', opacity: 0.72 } },
        { name: '低空头强势区', type: 'scatter', data: q3, symbolSize: symSize, itemStyle: { color: upCol, opacity: 0.45 } },
        { name: '低空头弱势区', type: 'scatter', data: q4, symbolSize: symSize, itemStyle: { color: dnCol, opacity: 0.35 } }
      ]
    }, true);

    ch.off('click');
    ch.on('click', function (p) {
      if (p.data && p.data.item) selectDrill(p.data.item.c);
    });
  }

  function renderSectorChart() {
    var ch = getChart('chartSector');
    if (!ch) return;
    var meta = MKT_META[state.mkt];
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

    var list = ((state.snap.sector_summary && state.snap.sector_summary[state.mkt]) || []).slice(0, 15).reverse();
    ch.setOption({
      animationDuration: 300,
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: function (arr) {
          var p = arr[0];
          var s = list[p.dataIndex];
          return '<b>' + s.s + '</b>（' + s.n + ' 只）<br>' +
            '中位 ' + meta.siLabel + '：<b>' + fmt(s.med_si, meta.dec, '%') + '</b><br>' +
            '行业空头总金额：<b>$' + s.tot_b.toFixed(2) + 'B</b><br>' +
            '平均回补天数：<b>' + s.avg_dtc.toFixed(2) + ' 天</b>';
        }
      },
      grid: { left: 96, right: 64, top: 12, bottom: 26 },
      xAxis: {
        type: 'value',
        axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}%' },
        splitLine: { lineStyle: { color: split } }
      },
      yAxis: {
        type: 'category',
        data: list.map(function (s) { return s.s; }),
        axisLabel: { color: ink, fontSize: 11 }
      },
      series: [{
        type: 'bar',
        barMaxWidth: 16,
        data: list.map(function (s) {
          return {
            value: s.med_si,
            itemStyle: { color: (state.sector === s.s) ? '#e11d48' : '#2b5f8a', borderRadius: [0, 4, 4, 0] }
          };
        }),
        label: {
          show: true,
          position: 'right',
          fontSize: 10.5,
          color: ink,
          formatter: function (p) {
            var s = list[p.dataIndex];
            return fmt(s.med_si, meta.dec, '%') + ' ($' + s.tot_b.toFixed(1) + 'B)';
          }
        }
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
    var it = state.itemMap[code];
    if (!it) return;
    var meta = MKT_META[it.m];
    document.getElementById('drillTitle').textContent = it.c + ' · ' + it.n;
    document.getElementById('btnRzMode').style.display = (it.m === 'A') ? '' : 'none';
    if (it.m !== 'A' && state.drillMode === 'rz') state.drillMode = 'si';

    document.getElementById('drillBadges').innerHTML =
      '<span class="dbadge' + (it.sq >= 80 ? ' hot' : '') + '">逼空分 ' + fmt(it.sq, 1, '') + '</span>' +
      '<span class="dbadge">' + meta.siLabel + ' ' + fmt(it.si, meta.dec, '%') + '</span>' +
      '<span class="dbadge">5Y分位 ' + fmt(it.si_5y, 0, '%') + '</span>' +
      '<span class="dbadge">DTC ' + fmt(it.dtc, 2, '天') + '</span>' +
      '<span class="dbadge">空头 $' + fmt(it.usd, 1, 'M') + '</span>' +
      (it.m === 'A' ? '<span class="dbadge">融资占比 ' + fmt(it.rz, 2, '%') + '</span>' : '');

    document.getElementById('drillLinks').innerHTML =
      '<a class="slink" href="../gf/?code=' + encodeURIComponent(it.c) + '">基本面 GF →</a>' +
      '<a class="slink" href="../eeo/?code=' + encodeURIComponent(it.c) + '">一致预期 EEO →</a>' +
      '<a class="slink" href="../hvg/?code=' + encodeURIComponent(it.c) + '">波动率 HVG →</a>' +
      '<a class="slink" href="../ern/?code=' + encodeURIComponent(it.c) + '">财报 ERN →</a>';

    document.querySelectorAll('#drillModeBar .pill').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-dmode') === state.drillMode);
    });

    loadHistShard(it.m).then(function (shard) {
      var h = shard[it.c];
      if (!h) return;
      var ch = getChart('chartHist');
      if (!ch) return;
      var dark = isDark();
      var ink = dark ? '#d8dee9' : '#3d4750';
      var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

      var rightName, rightData, rightColor, rightAvg;
      if (state.drillMode === 'usd') {
        rightName = '空头名义金额 ($M)';
        rightData = h.usd;
        rightColor = '#d97706';
      } else if (state.drillMode === 'rz' && h.rz) {
        rightName = '融资占流通市值 (%)';
        rightData = h.rz;
        rightColor = '#7c3aed';
      } else {
        rightName = meta.siLabel;
        rightData = h.si;
        rightColor = '#e11d48';
      }
      var validR = (rightData || []).filter(function (v) { return v !== null && isFinite(v); });
      rightAvg = validR.length ? (validR.reduce(function (a, b) { return a + b; }, 0) / validR.length) : null;

      var series = [
        {
          name: '股价',
          type: 'line',
          yAxisIndex: 0,
          data: h.px,
          smooth: true,
          connectNulls: true,
          symbolSize: 3,
          itemStyle: { color: '#2b5f8a' },
          lineStyle: { width: 2.2, color: '#2b5f8a' }
        },
        {
          name: rightName,
          type: 'line',
          yAxisIndex: 1,
          data: rightData,
          smooth: true,
          connectNulls: true,
          symbolSize: 3,
          itemStyle: { color: rightColor },
          lineStyle: { width: 2.2, color: rightColor },
          areaStyle: { color: rightColor, opacity: 0.10 },
          markLine: rightAvg !== null ? {
            silent: true,
            symbol: 'none',
            lineStyle: { type: 'dashed', color: rightColor, opacity: 0.7 },
            label: { formatter: '5Y均值 ' + rightAvg.toFixed(meta.dec), color: rightColor, fontSize: 10.5 },
            data: [{ yAxis: Number(rightAvg.toFixed(3)) }]
          } : undefined
        }
      ];

      if (state.drillMode === 'si' && h.dtc) {
        series.push({
          name: '回补天数 DTC (天)',
          type: 'bar',
          yAxisIndex: 1,
          barMaxWidth: 8,
          data: h.dtc,
          itemStyle: { color: '#64748b', opacity: 0.28 }
        });
      }

      ch.setOption({
        animationDuration: 300,
        tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
        legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
        grid: { left: 52, right: 54, top: 34, bottom: 48 },
        xAxis: { type: 'category', data: h.d, axisLabel: { color: ink, fontSize: 10.5 } },
        yAxis: [
          { type: 'value', name: '股价', scale: true, nameTextStyle: { color: ink, fontSize: 10.5 }, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
          { type: 'value', name: rightName, scale: true, nameTextStyle: { color: ink, fontSize: 10.5 }, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { show: false } }
        ],
        dataZoom: [
          { type: 'inside', start: 0, end: 100 },
          { type: 'slider', height: 18, bottom: 6, borderColor: split, textStyle: { color: ink } }
        ],
        series: series
      }, true);
    }).catch(function (err) {
      document.getElementById('drillSub').textContent = '加载 5Y 历史失败：' + (err && err.message || err);
    });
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

  function getSortedTableRows(items) {
    var arr = items.slice();
    var k = state.sortKey;
    var asc = state.sortAsc;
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
    var meta = MKT_META[state.mkt];
    var isA = state.mkt === 'A';
    var cols = [
      { k: 'c', l: '代码' },
      { k: 'n', l: '简称' },
      { k: 's', l: '行业' },
      { k: 'sq', l: '逼空分' },
      { k: 'si', l: meta.siLabel },
      { k: 'si_5y', l: '5Y分位' },
      { k: 'chg1m', l: '1M变动' },
      { k: 'dtc', l: '回补天数' },
      { k: 'usd', l: '空头($M)' }
    ];
    if (isA) cols.push({ k: 'rz', l: '融资占比%' });
    cols.push({ k: 'r1m', l: '近1M涨跌' }, { k: 'r3m', l: '近3M涨跌' }, { k: 'mc', l: '市值($B)' });

    var thead = document.querySelector('#rankTable thead');
    thead.innerHTML = '<tr>' + cols.map(function (c) {
      var arr = (state.sortKey === c.k) ? (state.sortAsc ? ' ▲' : ' ▼') : '';
      return '<th data-k="' + c.k + '">' + c.l + arr + '</th>';
    }).join('') + '</tr>';
    thead.querySelectorAll('th').forEach(function (th) {
      th.addEventListener('click', function () {
        var k = th.getAttribute('data-k');
        if (state.sortKey === k) state.sortAsc = !state.sortAsc;
        else { state.sortKey = k; state.sortAsc = (k === 'c' || k === 'n' || k === 's'); }
        renderTable(filteredItems());
      });
    });

    var sorted = getSortedTableRows(items);
    document.getElementById('tblCount').textContent = '（显示前 ' + Math.min(120, sorted.length) + ' / 共 ' + sorted.length + ' 只，点击任意行查看 5Y 空头走势）';

    var tbody = document.querySelector('#rankTable tbody');
    tbody.innerHTML = sorted.slice(0, 120).map(function (x) {
      var sqCls = x.sq >= 80 ? 'sq-hi' : (x.sq >= 60 ? 'sq-md' : 'sq-lo');
      var r1Cls = x.r1m === null ? '' : (x.r1m >= 0 ? 'up' : 'dn');
      var r3Cls = x.r3m === null ? '' : (x.r3m >= 0 ? 'up' : 'dn');
      return '<tr data-code="' + x.c + '"' + (x.c === state.drillCode ? ' class="sel"' : '') + '>' +
        '<td><span class="code-link">' + x.c + '</span></td>' +
        '<td>' + x.n + '</td>' +
        '<td>' + (x.s || '—') + '</td>' +
        '<td><span class="sq-pill ' + sqCls + '">' + fmt(x.sq, 1, '') + '</span></td>' +
        '<td><b>' + fmt(x.si, meta.dec, '%') + '</b></td>' +
        '<td>' + fmt(x.si_5y, 0, '%') + '</td>' +
        '<td>' + fmtSgn(x.chg1m, meta.dec, 'pp') + '</td>' +
        '<td>' + fmt(x.dtc, 2, 'd') + '</td>' +
        '<td>$' + fmt(x.usd, 1, 'M') + '</td>' +
        (isA ? ('<td>' + fmt(x.rz, 2, '%') + '</td>') : '') +
        '<td class="' + r1Cls + '">' + fmtSgn(x.r1m, 2, '%') + '</td>' +
        '<td class="' + r3Cls + '">' + fmtSgn(x.r3m, 2, '%') + '</td>' +
        '<td>$' + fmt(x.mc, 1, 'B') + '</td>' +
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
    var meta = MKT_META[state.mkt];
    document.getElementById('calBar').innerHTML = meta.cal +
      ' ｜ <span>美股截至 <b>' + (state.snap.asof.US || '—') + '</b> · 港股截至 <b>' + (state.snap.asof.HK || '—') + '</b> · A股截至 <b>' + (state.snap.asof.A || '—') + '</b></span>';
    document.getElementById('btnRzView').style.display = (state.mkt === 'A') ? '' : 'none';

    populateSectors();
    var items = filteredItems();
    renderKPIs(items);
    renderQuadChart(items);
    renderSectorChart();
    renderTable(items);

    if (!state.drillCode || !state.itemMap[state.drillCode] || state.itemMap[state.drillCode].m !== state.mkt) {
      var top = items.slice().sort(function (a, b) { return (b.sq || 0) - (a.sq || 0); })[0];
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
        if (state.view === 'rz' && state.mkt !== 'A') {
          state.view = 'sq';
          state.sortKey = 'sq';
          state.sortAsc = false;
        }
        document.querySelectorAll('#mktTabs .mkt-btn').forEach(function (b) { b.classList.toggle('on', b === btn); });
        renderMarket();
      });
    });

    document.getElementById('sectorSel').addEventListener('change', function (e) {
      state.sector = e.target.value;
      renderMarket();
    });

    document.querySelectorAll('#quadAxisBar .pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.quadX = btn.getAttribute('data-x');
        document.querySelectorAll('#quadAxisBar .pill').forEach(function (b) { b.classList.toggle('on', b === btn); });
        renderQuadChart(filteredItems());
      });
    });

    document.querySelectorAll('#drillModeBar .pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.drillMode = btn.getAttribute('data-dmode');
        if (state.drillCode) renderDrill(state.drillCode);
      });
    });

    document.querySelectorAll('[data-view]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var v = btn.getAttribute('data-view');
        state.view = v;
        document.querySelectorAll('[data-view]').forEach(function (b) { b.classList.toggle('on', b === btn); });
        if (v === 'sq') { state.sortKey = 'sq'; state.sortAsc = false; }
        else if (v === 'si') { state.sortKey = 'si'; state.sortAsc = false; }
        else if (v === 'dtc') { state.sortKey = 'dtc'; state.sortAsc = false; }
        else if (v === 'add') { state.sortKey = 'chg1m'; state.sortAsc = false; }
        else if (v === 'cov') { state.sortKey = 'chg1m'; state.sortAsc = true; }
        else if (v === 'rz') { state.sortKey = 'rz'; state.sortAsc = false; }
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
        return '<div class="dd-item" data-code="' + x.c + '"><span class="dd-code">' + x.c + '</span><span>' + x.n + '</span><span class="dd-mkt">' + x.m + '</span><span class="dd-si">SI ' + fmt(x.si, MKT_META[x.m].dec, '%') + '</span></div>';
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
      var rows = getSortedTableRows(filteredItems());
      var hdr = ['Code', 'Name', 'Market', 'Sector', 'SqueezeScore', 'SI_Pct', 'SI_5Y_PctRank', 'SI_Chg_1M_pp', 'DTC_Days', 'Short_USD_M', 'Ret_1M_Pct', 'Ret_3M_Pct', 'MktCap_USD_B'];
      var lines = [hdr.join(',')];
      rows.forEach(function (x) {
        lines.push([x.c, '"' + (x.n || '').replace(/"/g, '""') + '"', x.m, '"' + (x.s || '') + '"', x.sq, x.si, x.si_5y, x.chg1m, x.dtc, x.usd, x.r1m, x.r3m, x.mc].join(','));
      });
      var blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'bbg_si_' + state.mkt + '.csv';
      a.click();
    });

    window.addEventListener('resize', function () {
      ['chartQuad', 'chartSector', 'chartHist'].forEach(function (id) {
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
    fetchJSONFallback(['./data/si_snapshot.json', 'data/si_snapshot.json', '../si/data/si_snapshot.json'])
      .then(function (snap) {
        state.snap = snap;
        snap.items.forEach(function (it) { state.itemMap[it.c] = it; });
        document.getElementById('asof').textContent = '三地 ' + snap.count + ' 只标的 · 更新 ' + snap.updated_at;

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
        document.getElementById('calBar').textContent = '加载失败：' + (err && err.message || err);
      });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
