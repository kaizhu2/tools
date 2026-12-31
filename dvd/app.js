(function () {
  'use strict';

  var state = {
    snap: null,
    itemMap: {},
    histShards: {},
    mkt: 'ALL',
    sector: '',
    view: 'tsy',
    sortKey: 'tsy',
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
    var fn = 'dvd_hist_' + mkt + '.json';
    return fetchJSONFallback(['./data/' + fn, 'data/' + fn, '../dvd/data/' + fn]).then(function (d) {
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
    var v = arr.filter(function (x) { return x !== null && isFinite(x); }).sort(function (a, b) { return a - b; });
    return v.length ? v[Math.floor(v.length / 2)] : null;
  }

  function renderKPIs(items) {
    var medTsy = med(items.map(function (x) { return x.tsy; }));
    var medDy = med(items.map(function (x) { return x.dy; }));
    var cowCnt = items.filter(function (x) { return x.tag === '现金奶牛'; }).length;
    var aristCnt = items.filter(function (x) { return x.stk >= 4 && x.dy >= 1.5; }).length;
    var trapCnt = items.filter(function (x) { return x.tag === '红利陷阱预警'; }).length;
    var topCow = items.filter(function (x) { return x.tag === '现金奶牛'; }).sort(function (a, b) { return (b.tsy || 0) - (a.tsy || 0); })[0];

    var cards = [
      { l: '覆盖标的数', v: String(items.length), s: '数据截至 ' + (state.snap.asof || '—') },
      { l: '中位股东总回报 TSY', v: fmt(medTsy, 2, '%'), s: '中位股息率 ' + fmt(medDy, 2, '%') },
      { l: '真现金奶牛家数', v: String(cowCnt), s: 'TSY≥3.5% 且 FCF 全覆盖' },
      { l: '股息连增贵族 (≥4Y)', v: String(aristCnt), s: 'DPS 连续 4 年以上稳增' },
      { l: '红利陷阱预警', v: String(trapCnt), s: '高息但FCF不足/高负债/削减' },
      { l: '最高安全 TSY 冠军', v: topCow ? (topCow.c + ' ' + topCow.tsy + '%') : '—', s: topCow ? (topCow.n.slice(0, 12) + ' · FCF ' + fmt(topCow.fcf_y, 1, '%')) : '—' }
    ];
    document.getElementById('kpiGrid').innerHTML = cards.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv">' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');
  }

  function renderSafetyChart(items) {
    var ch = getChart('chartSafety');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

    var cows = [], traps = [], others = [];
    items.forEach(function (x) {
      if (x.dy === null || x.fcf_y === null || x.dy <= 0 || x.dy > 14 || x.fcf_y < -8 || x.fcf_y > 22) return;
      var row = { value: [x.dy, x.fcf_y], item: x, name: x.c };
      if (x.tag === '红利陷阱预警') traps.push(row);
      else if (x.fcf_y >= x.dy && x.dy >= 2.0) cows.push(row);
      else others.push(row);
    });

    ch.setOption({
      animationDuration: 280,
      tooltip: {
        trigger: 'item',
        formatter: function (p) {
          var it = p.data && p.data.item;
          if (!it) return '';
          return '<b>' + it.c + ' · ' + it.n + '</b> (' + it.m + ' · ' + it.tag + ')<br>' +
            '股息率 DY：<b>' + fmt(it.dy, 2, '%') + '</b> ｜ 净回购：<b>' + fmtSgn(it.bb1, 2, '%') + '</b><br>' +
            '股东总回报 TSY：<b>' + fmt(it.tsy, 2, '%') + '</b><br>' +
            'TTM FCF 收益率：<b>' + fmt(it.fcf_y, 2, '%') + '</b>（覆盖倍数 ' + fmt(it.cov, 2, 'x') + '）';
        }
      },
      legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
      grid: { left: 48, right: 24, top: 34, bottom: 38 },
      xAxis: {
        type: 'value', name: '股息率 DY (%)', nameLocation: 'middle', nameGap: 22,
        min: 0, max: 12,
        nameTextStyle: { color: ink, fontSize: 11 },
        axisLabel: { color: ink, fontSize: 10.5 },
        splitLine: { lineStyle: { color: split } }
      },
      yAxis: {
        type: 'value', name: 'TTM FCF Yield %',
        min: -5, max: 20,
        nameTextStyle: { color: ink, fontSize: 10.5 },
        axisLabel: { color: ink, fontSize: 10.5 },
        splitLine: { lineStyle: { color: split } }
      },
      series: [
        {
          name: '现金奶牛安全区 (FCF≥DY)', type: 'scatter', data: cows, symbolSize: 8.5,
          itemStyle: { color: '#059669', opacity: 0.82 },
          label: { show: true, position: 'top', fontSize: 9.5, color: ink, formatter: function (p) { return (p.data.item.dy >= 4 && p.data.item.fcf_y >= 11) ? p.data.item.c : ''; } }
        },
        {
          name: '红利陷阱预警', type: 'scatter', data: traps, symbolSize: 9.5,
          itemStyle: { color: '#e11d48', opacity: 0.85 },
          label: { show: true, position: 'bottom', fontSize: 9.5, color: '#e11d48', formatter: function (p) { return p.data.item.dy >= 6 ? p.data.item.c : ''; } }
        },
        { name: '其余标的', type: 'scatter', data: others, symbolSize: 6.5, itemStyle: { color: '#64748b', opacity: 0.35 } },
        {
          name: '1.0x 现金覆盖线 (FCF=DY)', type: 'line', symbol: 'none', silent: true,
          data: [[0, 0], [12, 12]],
          lineStyle: { width: 1.8, type: 'dashed', color: '#d97706' }
        }
      ]
    }, true);

    ch.off('click');
    ch.on('click', function (p) {
      if (p.data && p.data.item) selectDrill(p.data.item.c);
    });
  }

  function renderSectorChart() {
    var ch = getChart('chartSecTsy');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

    var list = ((state.snap.sector_summary && state.snap.sector_summary[state.mkt]) || []).slice(0, 14).reverse();
    ch.setOption({
      animationDuration: 280,
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
      legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
      grid: { left: 96, right: 32, top: 34, bottom: 26 },
      xAxis: { type: 'value', axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}%' }, splitLine: { lineStyle: { color: split } } },
      yAxis: { type: 'category', data: list.map(function (s) { return s.s; }), axisLabel: { color: ink, fontSize: 11 } },
      series: [
        { name: '中位股息率 DY%', type: 'bar', stack: 'tot', barMaxWidth: 16, data: list.map(function (s) { return s.med_dy || 0; }), itemStyle: { color: '#2b5f8a' } },
        { name: '中位 1Y 净回购率%', type: 'bar', stack: 'tot', barMaxWidth: 16, data: list.map(function (s) { return s.med_bb || 0; }), itemStyle: { color: '#059669' } }
      ]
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
    var cls = it.tag === '现金奶牛' ? ' good' : (it.tag === '红利陷阱预警' ? ' warn' : '');
    document.getElementById('drillBadges').innerHTML =
      '<span class="dbadge' + cls + '">' + it.tag + '</span>' +
      '<span class="dbadge">TSY ' + fmt(it.tsy, 2, '%') + '</span>' +
      '<span class="dbadge">DY ' + fmt(it.dy, 2, '%') + '</span>' +
      '<span class="dbadge">1Y回购 ' + fmtSgn(it.bb1, 2, '%') + '</span>' +
      '<span class="dbadge">FCF ' + fmt(it.fcf_y, 2, '%') + '</span>' +
      '<span class="dbadge">5Y连增 ' + it.stk + ' 年</span>';

    document.getElementById('drillLinks').innerHTML =
      '<a class="slink" href="../des/?code=' + encodeURIComponent(it.c) + '">全景研报 DES →</a>' +
      '<a class="slink" href="../fa/?code=' + encodeURIComponent(it.c) + '">杜邦体检 FA →</a>' +
      '<a class="slink" href="../pebd/?code=' + encodeURIComponent(it.c) + '">估值河道 PEBD →</a>' +
      '<a class="slink" href="../wacc/?code=' + encodeURIComponent(it.c) + '">护城河 WACC →</a>';

    loadHistShard(it.m).then(function (shard) {
      var h = shard[it.c];
      if (!h) return;
      var dark = isDark();
      var ink = dark ? '#d8dee9' : '#3d4750';
      var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

      var ch1 = getChart('chartDps');
      if (ch1) {
        ch1.setOption({
          animationDuration: 260,
          tooltip: { trigger: 'axis' },
          legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
          grid: { left: 48, right: 44, top: 34, bottom: 26 },
          xAxis: { type: 'category', data: h.q, axisLabel: { color: ink, fontSize: 10 } },
          yAxis: [
            { type: 'value', name: '每股分红', nameTextStyle: { color: ink, fontSize: 10 }, axisLabel: { color: ink, fontSize: 10 }, splitLine: { lineStyle: { color: split } } },
            { type: 'value', name: '股息率%', scale: true, nameTextStyle: { color: ink, fontSize: 10 }, axisLabel: { color: ink, fontSize: 10 }, splitLine: { show: false } }
          ],
          series: [
            { name: '滚动12M DPS', type: 'bar', yAxisIndex: 0, barMaxWidth: 14, data: h.dps, itemStyle: { color: '#2b5f8a', opacity: 0.78 } },
            { name: '股息率 DY (%)', type: 'line', yAxisIndex: 1, data: h.dy, smooth: true, connectNulls: true, lineStyle: { width: 2.3, color: '#059669' }, itemStyle: { color: '#059669' } }
          ]
        }, true);
      }

      var ch2 = getChart('chartShares');
      if (ch2) {
        ch2.setOption({
          animationDuration: 260,
          tooltip: { trigger: 'axis' },
          grid: { left: 56, right: 20, top: 28, bottom: 26 },
          xAxis: { type: 'category', data: h.q, axisLabel: { color: ink, fontSize: 10 } },
          yAxis: { type: 'value', scale: true, name: '百万股', nameTextStyle: { color: ink, fontSize: 10 }, axisLabel: { color: ink, fontSize: 10 }, splitLine: { lineStyle: { color: split } } },
          series: [{
            name: '总股本 (百万股)', type: 'line', data: h.sh, smooth: true, connectNulls: true,
            lineStyle: { width: 2.5, color: '#6355a8' }, itemStyle: { color: '#6355a8' },
            areaStyle: { color: 'rgba(99,85,168,.12)' }
          }]
        }, true);
      }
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
    if (state.view === 'cow') arr = arr.filter(function (x) { return x.tag === '现金奶牛'; }).sort(function (a, b) { return (b.tsy || 0) - (a.tsy || 0); });
    else if (state.view === 'arist') arr = arr.filter(function (x) { return x.stk >= 4 && x.dy >= 2.0; }).sort(function (a, b) { return (b.cagr || -99) - (a.cagr || -99); });
    else if (state.view === 'bb') arr = arr.filter(function (x) { return x.bb1 !== null && x.bb1 >= 1.5; }).sort(function (a, b) { return (b.bb1 || 0) - (a.bb1 || 0); });
    else if (state.view === 'trap') arr = arr.filter(function (x) { return x.tag === '红利陷阱预警'; }).sort(function (a, b) { return (b.dy || 0) - (a.dy || 0); });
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

  function tagCls(t) {
    if (t === '现金奶牛') return 't-cow';
    if (t === '股息贵族') return 't-arist';
    if (t === '回购之王') return 't-bb';
    if (t === '红利陷阱预警') return 't-trap';
    return 't-norm';
  }

  function renderTable(items) {
    var cols = [
      { k: 'c', l: '代码' }, { k: 'n', l: '简称' }, { k: 'm', l: '市场' }, { k: 's', l: '行业' }, { k: 'tag', l: '排雷标签' },
      { k: 'tsy', l: '总回报TSY%' }, { k: 'dy', l: '股息率DY%' }, { k: 'bb1', l: '1Y净回购%' },
      { k: 'fcf_y', l: 'FCF收益%' }, { k: 'cov', l: 'FCF覆盖' }, { k: 'cagr', l: '5Y分红CAGR' },
      { k: 'stk', l: '连增年' }, { k: 'lev', l: '负债率%' }
    ];
    var thead = document.querySelector('#rankTable thead');
    thead.innerHTML = '<tr>' + cols.map(function (c) {
      var arr = (state.sortKey === c.k && (state.view === 'tsy' || state.view === 'dy' || state.view === 'custom')) ? (state.sortAsc ? ' ▲' : ' ▼') : '';
      return '<th data-k="' + c.k + '">' + c.l + arr + '</th>';
    }).join('') + '</tr>';
    thead.querySelectorAll('th').forEach(function (th) {
      th.addEventListener('click', function () {
        var k = th.getAttribute('data-k');
        state.view = 'custom';
        if (state.sortKey === k) state.sortAsc = !state.sortAsc;
        else { state.sortKey = k; state.sortAsc = (k === 'c' || k === 'n' || k === 'm' || k === 's' || k === 'lev'); }
        renderTable(filteredItems());
      });
    });

    var sorted = getSortedRows(items);
    document.getElementById('tblCount').textContent = '（显示前 ' + Math.min(120, sorted.length) + ' / 共 ' + sorted.length + ' 只，点击行查看 5Y 分红与回购）';
    document.querySelector('#rankTable tbody').innerHTML = sorted.slice(0, 120).map(function (x) {
      return '<tr data-code="' + x.c + '"' + (x.c === state.drillCode ? ' class="sel"' : '') + '>' +
        '<td><span class="code-link">' + x.c + '</span></td>' +
        '<td>' + x.n + '</td><td>' + x.m + '</td><td>' + (x.s || '—') + '</td>' +
        '<td><span class="tpill ' + tagCls(x.tag) + '">' + x.tag + '</span></td>' +
        '<td><b>' + fmt(x.tsy, 2, '%') + '</b></td>' +
        '<td>' + fmt(x.dy, 2, '%') + '</td>' +
        '<td>' + fmtSgn(x.bb1, 2, '%') + '</td>' +
        '<td>' + fmt(x.fcf_y, 2, '%') + '</td>' +
        '<td>' + fmt(x.cov, 2, 'x') + '</td>' +
        '<td>' + fmtSgn(x.cagr, 1, '%') + '</td>' +
        '<td>' + x.stk + 'y</td>' +
        '<td>' + fmt(x.lev, 1, '%') + '</td></tr>';
    }).join('');

    document.querySelectorAll('#rankTable tbody tr').forEach(function (tr) {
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
    renderSafetyChart(items);
    renderSectorChart();
    renderTable(items);
    if (!state.drillCode || !state.itemMap[state.drillCode] || (state.mkt !== 'ALL' && state.itemMap[state.drillCode].m !== state.mkt)) {
      var pick = items.find(function (x) { return x.c === '00941' || x.c === '600519.SH' || x.c === 'XOM'; }) || items[0];
      if (pick) selectDrill(pick.c);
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
    document.querySelectorAll('#viewBar .pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.view = btn.getAttribute('data-view');
        document.querySelectorAll('#viewBar .pill').forEach(function (b) { b.classList.toggle('on', b === btn); });
        if (state.view === 'tsy' || state.view === 'dy') { state.sortKey = state.view; state.sortAsc = false; }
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
        return '<div class="dd-item" data-code="' + x.c + '"><span class="dd-code">' + x.c + '</span><span>' + x.n + '</span><span class="dd-mkt">' + x.m + '</span><span class="dd-val">TSY ' + fmt(x.tsy, 1, '%') + '</span></div>';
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
      var lines = ['Code,Name,Market,Sector,Tag,TSY_Pct,DY_Pct,Buyback1Y_Pct,Buyback5Y_Pct,FCF_Yield_Pct,FCF_Cov,DPS_5Y_CAGR,StreakYrs,DebtToAssetPct'];
      rows.forEach(function (x) {
        lines.push([x.c, '"' + (x.n || '').replace(/"/g, '""') + '"', x.m, '"' + (x.s || '') + '"', x.tag, x.tsy, x.dy, x.bb1, x.bb5, x.fcf_y, x.cov, x.cagr, x.stk, x.lev].join(','));
      });
      var blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'bbg_dvd_' + state.mkt + '.csv';
      a.click();
    });

    window.addEventListener('resize', function () {
      ['chartSafety', 'chartSecTsy', 'chartDps', 'chartShares'].forEach(function (id) {
        var el = document.getElementById(id);
        var inst = el && echarts.getInstanceByDom(el);
        if (inst) inst.resize();
      });
    });
    window.addEventListener('wb-theme-change', renderMarket);
  }

  function init() {
    setupEvents();
    fetchJSONFallback(['./data/dvd_snapshot.json', 'data/dvd_snapshot.json', '../dvd/data/dvd_snapshot.json'])
      .then(function (snap) {
        state.snap = snap;
        snap.items.forEach(function (it) { state.itemMap[it.c] = it; });
        document.getElementById('asof').textContent = '三地 ' + snap.count + ' 只标的 · 截至 ' + (snap.asof || snap.updated_at);
        var params = new URLSearchParams(window.location.search);
        var req = (params.get('code') || '').trim();
        if (req) {
          var up = req.toUpperCase();
          var found = state.itemMap[req] || snap.items.find(function (x) { return x.c.toUpperCase() === up || x.c.toUpperCase().indexOf(up) === 0; });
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
