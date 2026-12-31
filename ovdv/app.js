(function () {
  'use strict';

  var state = {
    snap: null,
    itemMap: {},
    histShards: {},
    mkt: 'ALL',
    sector: '',
    view: 'sell_sc',
    sortKey: 'sell_sc',
    sortAsc: false,
    drillCode: null,
    drillMode: 'ivrv'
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
  function fmtOI(v) {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (v >= 1e3) return (v / 1e3).toFixed(1) + 'K';
    return String(v);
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
    var fn = 'ovdv_hist_' + mkt + '.json';
    return fetchJSONFallback(['./data/' + fn, 'data/' + fn, '../ovdv/data/' + fn]).then(function (d) {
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

  function med(arr) {
    var v = arr.filter(function (x) { return x !== null && x !== undefined && isFinite(x); }).sort(function (a, b) { return a - b; });
    return v.length ? v[Math.floor(v.length / 2)] : null;
  }

  function renderKPIs(items) {
    var medIv = med(items.map(function (x) { return x.iv; }));
    var medVrp = med(items.map(function (x) { return x.vrp; }));
    var hiIvCnt = items.filter(function (x) { return x.iv_p5y !== null && x.iv_p5y >= 80; }).length;
    var loIvCnt = items.filter(function (x) { return x.iv_p5y !== null && x.iv_p5y <= 20; }).length;
    var topPut = items.slice().sort(function (a, b) { return (b.sk || -99) - (a.sk || -99); })[0];
    var topCall = items.slice().sort(function (a, b) { return (a.sk === null ? 99 : a.sk) - (b.sk === null ? 99 : b.sk); })[0];

    var cards = [
      { l: '覆盖期权标的', v: String(items.length), s: 'US ' + items.filter(function (x) { return x.m === 'US'; }).length + ' · HK ' + items.filter(function (x) { return x.m === 'HK'; }).length },
      { l: '中位 30D ATM IV', v: fmt(medIv, 1, '%'), s: '数据截至 ' + (state.snap.asof || '—') },
      { l: '中位 VRP (IV−RV)', v: fmtSgn(medVrp, 1, 'pt'), s: medVrp !== null && medVrp > 0 ? '期权隐波整体溢价' : '期权隐波整体折价' },
      { l: '高隐波 / 低隐波极值', v: hiIvCnt + ' / ' + loIvCnt, s: '5Y分位 ≥80% vs ≤20%' },
      { l: '最陡看空偏度 (Put贵)', v: topPut ? (topPut.c + ' ' + fmtSgn(topPut.sk, 1, '')) : '—', s: topPut ? (topPut.n.slice(0, 12) + ' · IV ' + fmt(topPut.iv, 1, '%')) : '—' },
      { l: '最陡看多偏度 (Call贵)', v: topCall ? (topCall.c + ' ' + fmtSgn(topCall.sk, 1, '')) : '—', s: topCall ? (topCall.n.slice(0, 12) + ' · IV ' + fmt(topCall.iv, 1, '%')) : '—' }
    ];
    document.getElementById('kpiGrid').innerHTML = cards.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv">' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');
  }

  function renderVrpQuad(items) {
    var ch = getChart('chartVrpQuad');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

    var qSell = [], qBuy = [], qRichLow = [], qCheapHi = [];
    items.forEach(function (x) {
      if (x.iv_p5y === null || x.vrp === null) return;
      var yv = Math.max(-35, Math.min(45, x.vrp));
      var row = { value: [x.iv_p5y, yv, x.oi || 1000, x.sell_sc || 50], item: x, name: x.c };
      if (x.iv_p5y >= 60 && x.vrp >= 5) qSell.push(row);
      else if (x.iv_p5y <= 40 && x.vrp <= 0) qBuy.push(row);
      else if (x.vrp >= 0) qRichLow.push(row);
      else qCheapHi.push(row);
    });

    function symSize(val) {
      var oi = Math.max(100, val[2] || 1000);
      return Math.max(6, Math.min(22, 4 + Math.log10(oi) * 2.4));
    }

    ch.setOption({
      animationDuration: 300,
      tooltip: {
        trigger: 'item',
        formatter: function (p) {
          var it = p.data && p.data.item;
          if (!it) return '';
          return '<b>' + it.c + ' · ' + it.n + '</b> (' + it.m + ' · ' + (it.s || '—') + ')<br>' +
            '30D ATM IV：<b>' + fmt(it.iv, 2, '%') + '</b>（5Y分位 ' + fmt(it.iv_p5y, 0, '%') + ' / 1Y Rank ' + fmt(it.ivr_1y, 0, '%') + '）<br>' +
            'HV(13W)：' + fmt(it.rv, 2, '%') + ' ｜ VRP：<b>' + fmtSgn(it.vrp, 2, ' pt') + '</b><br>' +
            '期限结构(90D−30D)：<b>' + fmtSgn(it.ts, 2, ' pt') + '</b> ｜ 25D Skew：' + fmtSgn(it.sk25, 2, ' pt') + '<br>' +
            '90/110 Skew：<b>' + fmtSgn(it.sk, 2, ' pt') + '</b> ｜ 总OI：' + fmtOI(it.oi);
        }
      },
      legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
      grid: { left: 48, right: 24, top: 34, bottom: 38 },
      xAxis: {
        type: 'value', name: '5Y IV 历史分位 (%)', nameLocation: 'middle', nameGap: 22,
        min: 0, max: 100,
        nameTextStyle: { color: ink, fontSize: 11 },
        axisLabel: { color: ink, fontSize: 10.5 },
        splitLine: { lineStyle: { color: split } }
      },
      yAxis: {
        type: 'value', name: 'VRP (IV−RV)',
        nameTextStyle: { color: ink, fontSize: 10.5 },
        axisLabel: { color: ink, fontSize: 10.5 },
        splitLine: { lineStyle: { color: split } }
      },
      series: [
        {
          name: '卖波黄金区 (高分位+高VRP)',
          type: 'scatter', data: qSell, symbolSize: symSize,
          itemStyle: { color: '#e11d48', opacity: 0.82 },
          label: { show: true, position: 'top', fontSize: 10, color: ink, formatter: function (p) { return (p.data.item.sell_sc >= 82) ? p.data.item.c : ''; } },
          markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: dark ? '#64748b' : '#94a3b8' }, data: [{ xAxis: 50 }, { yAxis: 0 }] }
        },
        {
          name: '买波洼地区 (低分位+负VRP)',
          type: 'scatter', data: qBuy, symbolSize: symSize,
          itemStyle: { color: '#059669', opacity: 0.82 },
          label: { show: true, position: 'bottom', fontSize: 10, color: ink, formatter: function (p) { return (p.data.item.iv_p5y <= 10 && p.data.item.vrp <= -5) ? p.data.item.c : ''; } }
        },
        { name: '温和溢价区', type: 'scatter', data: qRichLow, symbolSize: symSize, itemStyle: { color: '#d97706', opacity: 0.48 } },
        { name: '高波折价区', type: 'scatter', data: qCheapHi, symbolSize: symSize, itemStyle: { color: '#2b5f8a', opacity: 0.48 } }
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
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

    var list = ((state.snap.sector_summary && state.snap.sector_summary[state.mkt]) || []).slice(0, 15).reverse();
    ch.setOption({
      animationDuration: 300,
      tooltip: {
        trigger: 'axis', axisPointer: { type: 'shadow' },
        formatter: function (arr) {
          var s = list[arr[0].dataIndex];
          return '<b>' + s.s + '</b>（' + s.n + ' 只）<br>中位 30D IV：<b>' + fmt(s.med_iv, 1, '%') + '</b><br>中位 VRP：<b>' + fmtSgn(s.med_vrp, 1, ' pt') + '</b><br>中位 90/110 Skew：<b>' + fmtSgn(s.med_sk, 1, ' pt') + '</b>';
        }
      },
      grid: { left: 96, right: 68, top: 12, bottom: 26 },
      xAxis: { type: 'value', axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}%' }, splitLine: { lineStyle: { color: split } } },
      yAxis: { type: 'category', data: list.map(function (s) { return s.s; }), axisLabel: { color: ink, fontSize: 11 } },
      series: [{
        type: 'bar', barMaxWidth: 16,
        data: list.map(function (s) {
          return { value: s.med_iv, itemStyle: { color: (state.sector === s.s) ? '#e11d48' : '#6355a8', borderRadius: [0, 4, 4, 0] } };
        }),
        label: {
          show: true, position: 'right', fontSize: 10.5, color: ink,
          formatter: function (p) {
            var s = list[p.dataIndex];
            return fmt(s.med_iv, 1, '%') + ' (Sk ' + fmtSgn(s.med_sk, 1, '') + ')';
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
    document.getElementById('drillTitle').textContent = it.c + ' · ' + it.n + ' (' + it.m + ')';
    var vrpCls = it.vrp !== null ? (it.vrp >= 8 ? ' rich' : (it.vrp <= -3 ? ' cheap' : '')) : '';
    document.getElementById('drillBadges').innerHTML =
      '<span class="dbadge">30D IV ' + fmt(it.iv, 1, '%') + '</span>' +
      (it.iv90 !== null && it.iv90 !== undefined ? '<span class="dbadge">90D IV ' + fmt(it.iv90, 1, '%') + ' (' + fmtSgn(it.ts, 1, 'pt') + ')</span>' : '') +
      '<span class="dbadge">5Y分位 ' + fmt(it.iv_p5y, 0, '%') + '</span>' +
      '<span class="dbadge' + vrpCls + '">VRP ' + fmtSgn(it.vrp, 1, 'pt') + '</span>' +
      '<span class="dbadge">90/110 Skew ' + fmtSgn(it.sk, 1, 'pt') + '</span>' +
      (it.sk25 !== null && it.sk25 !== undefined ? '<span class="dbadge">25D Skew ' + fmtSgn(it.sk25, 1, 'pt') + '</span>' : '') +
      '<span class="dbadge">总OI ' + fmtOI(it.oi) + '</span>' +
      (it.ern_d ? '<span class="dbadge">下次财报 ' + it.ern_d + '</span>' : '');

    document.getElementById('drillLinks').innerHTML =
      '<a class="slink" href="../hvg/?code=' + encodeURIComponent(it.c) + '">波动率锥 HVG →</a>' +
      '<a class="slink" href="../si/?code=' + encodeURIComponent(it.c) + '">空头监控 SI →</a>' +
      '<a class="slink" href="../ern/?code=' + encodeURIComponent(it.c) + '">财报 ERN →</a>' +
      '<a class="slink" href="../eeo/?code=' + encodeURIComponent(it.c) + '">一致预期 EEO →</a>';

    document.querySelectorAll('#drillModeBar .pill').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-dmode') === state.drillMode);
    });

    loadHistShard(it.m).then(function (shard) {
      var h = shard[it.c];
      if (!h) return;
      var dark = isDark();
      var ink = dark ? '#d8dee9' : '#3d4750';
      var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

      // Left chart: 5Y History
      var ch = getChart('chartHist');
      if (ch) {
        var series = [];
        var yName = '波动率 (%)';
        if (state.drillMode === 'skew') {
          yName = '90/110 Skew (pt)';
          document.getElementById('drillSub').textContent = '5 年 90/110 Put-Call Skew 走势（正值=Put更贵，负值=Call更贵）';
          series = [
            { name: '90/110 Skew (pt)', type: 'line', data: h.sk, smooth: true, connectNulls: true, lineStyle: { width: 2.2, color: '#e11d48' }, itemStyle: { color: '#e11d48' }, areaStyle: { color: 'rgba(225,29,72,.12)' }, markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: '#94a3b8' }, data: [{ yAxis: 0 }] } }
          ];
        } else if (state.drillMode === 'pcr') {
          yName = 'Put/Call OI';
          document.getElementById('drillSub').textContent = '5 年未平仓合约 Put/Call 比率走势';
          series = [
            { name: 'Put/Call OI 比率', type: 'line', data: h.pcr, smooth: true, connectNulls: true, lineStyle: { width: 2.2, color: '#7c3aed' }, itemStyle: { color: '#7c3aed' }, areaStyle: { color: 'rgba(124,58,237,.12)' }, markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: '#94a3b8' }, data: [{ yAxis: 1.0 }] } }
          ];
        } else {
          document.getElementById('drillSub').textContent = '5 年 30D ATM 隐含波动率 (IV) vs 13W 历史波动率 (HV13W)';
          var validIv = (h.iv || []).filter(function (v) { return v !== null && isFinite(v); });
          var avgIv = validIv.length ? validIv.reduce(function (a, b) { return a + b; }, 0) / validIv.length : null;
          series = [
            {
              name: '30D ATM IV (%)', type: 'line', data: h.iv, smooth: true, connectNulls: true,
              lineStyle: { width: 2.3, color: '#6355a8' }, itemStyle: { color: '#6355a8' },
              markLine: avgIv !== null ? { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: '#6355a8', opacity: 0.6 }, label: { formatter: '5Y均值 ' + avgIv.toFixed(1) + '%', color: '#6355a8', fontSize: 10 }, data: [{ yAxis: Number(avgIv.toFixed(1)) }] } : undefined
            },
            {
              name: '13W 历史波动率 HV13W (%)', type: 'line', data: h.rv, smooth: true, connectNulls: true,
              lineStyle: { width: 1.8, color: '#059669' }, itemStyle: { color: '#059669' }, areaStyle: { color: 'rgba(5,150,105,.10)' }
            }
          ];
        }
        ch.setOption({
          animationDuration: 300,
          tooltip: { trigger: 'axis' },
          legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
          grid: { left: 48, right: 20, top: 34, bottom: 44 },
          xAxis: { type: 'category', data: h.d, axisLabel: { color: ink, fontSize: 10.5 } },
          yAxis: { type: 'value', name: yName, scale: true, nameTextStyle: { color: ink, fontSize: 10 }, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
          dataZoom: [{ type: 'inside', start: 0, end: 100 }, { type: 'slider', height: 16, bottom: 6, borderColor: split, textStyle: { color: ink } }],
          series: series
        }, true);
      }

      // Right chart: 30D Volatility Smile (90% / 100% / 110%)
      var chSm = getChart('chartSmile');
      if (chSm) {
        chSm.setOption({
          animationDuration: 300,
          tooltip: { trigger: 'axis' },
          legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
          grid: { left: 44, right: 18, top: 34, bottom: 30 },
          xAxis: { type: 'category', data: ['90% OTM Put', '100% ATM', '110% OTM Call'], axisLabel: { color: ink, fontSize: 11 } },
          yAxis: { type: 'value', scale: true, axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}%' }, splitLine: { lineStyle: { color: split } } },
          series: [
            {
              name: '当前微笑', type: 'line', smooth: true, symbolSize: 9,
              data: h.smile,
              lineStyle: { width: 2.6, color: '#e11d48' }, itemStyle: { color: '#e11d48' },
              label: { show: true, position: 'top', formatter: '{c}%', color: '#e11d48', fontWeight: 'bold', fontSize: 11 }
            },
            {
              name: '5Y 历史中位', type: 'line', smooth: true, symbolSize: 6,
              data: h.med_smile,
              lineStyle: { width: 2, type: 'dashed', color: '#64748b' }, itemStyle: { color: '#64748b' }
            }
          ]
        }, true);
      }
    }).catch(function (err) {
      document.getElementById('drillSub').textContent = '加载 5Y 期权曲面失败：' + (err && err.message || err);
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

  function getSortedRows(items) {
    var arr = items.slice();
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
      { k: 'c', l: '代码' }, { k: 'n', l: '简称' }, { k: 'm', l: '市场' }, { k: 's', l: '行业' },
      { k: 'iv', l: '30D IV%' }, { k: 'rv', l: 'HV13W%' }, { k: 'vrp', l: 'VRP(pt)' },
      { k: 'ts', l: '90D−30D' }, { k: 'iv_p5y', l: '5Y分位' }, { k: 'ivr_1y', l: '1Y Rank' },
      { k: 'chg1m', l: '1M变动' }, { k: 'sk', l: '90/110 Skew' }, { k: 'sk25', l: '25D Skew' },
      { k: 'pcr_oi', l: 'P/C OI' }, { k: 'oi', l: '总OI' }
    ];
    var thead = document.querySelector('#rankTable thead');
    thead.innerHTML = '<tr>' + cols.map(function (c) {
      var arr = state.sortKey === c.k ? (state.sortAsc ? ' ▲' : ' ▼') : '';
      return '<th data-k="' + c.k + '">' + c.l + arr + '</th>';
    }).join('') + '</tr>';
    thead.querySelectorAll('th').forEach(function (th) {
      th.addEventListener('click', function () {
        var k = th.getAttribute('data-k');
        if (state.sortKey === k) state.sortAsc = !state.sortAsc;
        else { state.sortKey = k; state.sortAsc = (k === 'c' || k === 'n' || k === 'm' || k === 's'); }
        renderTable(filteredItems());
      });
    });

    var sorted = getSortedRows(items);
    document.getElementById('tblCount').textContent = '（显示前 ' + Math.min(120, sorted.length) + ' / 共 ' + sorted.length + ' 只，点击任意行查看 5Y 曲面与微笑）';

    var tbody = document.querySelector('#rankTable tbody');
    tbody.innerHTML = sorted.slice(0, 120).map(function (x) {
      var vCls = x.vrp !== null ? (x.vrp >= 10 ? 'v-rich' : (x.vrp <= -5 ? 'v-cheap' : '')) : '';
      var ernBadge = x.ern_d ? '<span class="ern-tag" title="下次财报日">财报 ' + x.ern_d.slice(5) + '</span>' : '';
      return '<tr data-code="' + x.c + '"' + (x.c === state.drillCode ? ' class="sel"' : '') + '>' +
        '<td><span class="code-link">' + x.c + '</span></td>' +
        '<td>' + x.n + ernBadge + '</td>' +
        '<td>' + x.m + '</td>' +
        '<td>' + (x.s || '—') + '</td>' +
        '<td><b>' + fmt(x.iv, 1, '%') + '</b></td>' +
        '<td>' + fmt(x.rv, 1, '%') + '</td>' +
        '<td><span class="vpill ' + vCls + '">' + fmtSgn(x.vrp, 1, '') + '</span></td>' +
        '<td>' + fmtSgn(x.ts, 1, '') + '</td>' +
        '<td>' + fmt(x.iv_p5y, 0, '%') + '</td>' +
        '<td>' + fmt(x.ivr_1y, 0, '%') + '</td>' +
        '<td>' + fmtSgn(x.chg1m, 1, 'pt') + '</td>' +
        '<td><b>' + fmtSgn(x.sk, 1, '') + '</b></td>' +
        '<td>' + fmtSgn(x.sk25, 1, '') + '</td>' +
        '<td>' + fmt(x.pcr_oi, 2, '') + '</td>' +
        '<td>' + fmtOI(x.oi) + '</td>' +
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
    renderVrpQuad(items);
    renderSectorChart();
    renderTable(items);

    if (!state.drillCode || !state.itemMap[state.drillCode] || (state.mkt !== 'ALL' && state.itemMap[state.drillCode].m !== state.mkt)) {
      var top = items[0];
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
        renderMarket();
      });
    });

    document.getElementById('sectorSel').addEventListener('change', function (e) {
      state.sector = e.target.value;
      renderMarket();
    });

    document.querySelectorAll('#drillModeBar .pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.drillMode = btn.getAttribute('data-dmode');
        if (state.drillCode) renderDrill(state.drillCode);
      });
    });

    document.querySelectorAll('#viewBar .pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var v = btn.getAttribute('data-view');
        state.view = v;
        document.querySelectorAll('#viewBar .pill').forEach(function (b) { b.classList.toggle('on', b === btn); });
        if (v === 'sell_sc') { state.sortKey = 'sell_sc'; state.sortAsc = false; }
        else if (v === 'buy_vol') { state.sortKey = 'iv_p5y'; state.sortAsc = true; }
        else if (v === 'iv') { state.sortKey = 'iv'; state.sortAsc = false; }
        else if (v === 'sk_hi') { state.sortKey = 'sk'; state.sortAsc = false; }
        else if (v === 'sk_lo') { state.sortKey = 'sk'; state.sortAsc = true; }
        else if (v === 'chg1m') { state.sortKey = 'chg1m'; state.sortAsc = false; }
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
        return '<div class="dd-item" data-code="' + x.c + '"><span class="dd-code">' + x.c + '</span><span>' + x.n + '</span><span class="dd-mkt">' + x.m + '</span><span class="dd-iv">IV ' + fmt(x.iv, 1, '%') + '</span></div>';
      }).join('') : '<div class="dd-item" style="color:var(--ink3)">未找到匹配期权标的</div>';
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
      var lines = ['Code,Name,Market,Sector,IV30D,IV60D,IV90D,TermSlope_90_30,HV13W,VRP,IV_5Y_PctRank,IV_1Y_Rank,IV_1M_Chg,Skew_90_110,Skew_25D,Butterfly,PCR_OI,TotalOI,NextEarnings'];
      rows.forEach(function (x) {
        lines.push([x.c, '"' + (x.n || '').replace(/"/g, '""') + '"', x.m, '"' + (x.s || '') + '"', x.iv, x.iv60, x.iv90, x.ts, x.rv, x.vrp, x.iv_p5y, x.ivr_1y, x.chg1m, x.sk, x.sk25, x.bfly, x.pcr_oi, x.oi, x.ern_d || ''].join(','));
      });
      var blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'bbg_ovdv_' + state.mkt + '.csv';
      a.click();
    });

    window.addEventListener('resize', function () {
      ['chartVrpQuad', 'chartSector', 'chartHist', 'chartSmile'].forEach(function (id) {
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
    fetchJSONFallback(['./data/ovdv_snapshot.json', 'data/ovdv_snapshot.json', '../ovdv/data/ovdv_snapshot.json'])
      .then(function (snap) {
        state.snap = snap;
        snap.items.forEach(function (it) { state.itemMap[it.c] = it; });
        document.getElementById('asof').textContent = '数据截至 ' + (snap.asof || snap.updated_at) + ' · ' + snap.count + ' 只期权标的';

        var params = new URLSearchParams(window.location.search);
        var reqCode = (params.get('code') || '').trim();
        if (reqCode) {
          var up = reqCode.toUpperCase();
          var found = state.itemMap[reqCode] || snap.items.find(function (x) { return x.c.toUpperCase() === up || x.c.toUpperCase().indexOf(up) === 0; });
          if (found) state.drillCode = found.c;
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
