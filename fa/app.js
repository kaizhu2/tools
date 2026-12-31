(function () {
  'use strict';

  var QUICK_CODES = ['NVDA', 'AAPL', 'MSFT', '00700', '09988', '600519.SH', '300750.SZ'];

  var state = {
    index: null,
    itemMap: {},
    shards: {},
    curCode: 'AAPL',
    mktFilter: 'ALL',
    secFilter: '',
    view: 'qs',
    sortKey: 'qs',
    sortAsc: false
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
  function firstNonNull(arr) {
    if (!arr) return null;
    for (var i = 0; i < arr.length; i++) {
      if (arr[i] !== null && arr[i] !== undefined && isFinite(arr[i])) return arr[i];
    }
    return null;
  }
  function lastNonNull(arr) {
    if (!arr) return null;
    for (var i = arr.length - 1; i >= 0; i--) {
      if (arr[i] !== null && arr[i] !== undefined && isFinite(arr[i])) return arr[i];
    }
    return null;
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
  function loadShard(mkt) {
    if (state.shards[mkt]) return Promise.resolve(state.shards[mkt]);
    var fn = 'fa_' + mkt + '.json';
    return fetchJSONFallback(['./data/' + fn, 'data/' + fn, '../fa/data/' + fn]).then(function (d) {
      state.shards[mkt] = d;
      return d;
    });
  }

  function buildQuickChips() {
    var box = document.getElementById('quickChips');
    box.innerHTML = QUICK_CODES.filter(function (c) { return !!state.itemMap[c]; }).map(function (c) {
      var it = state.itemMap[c];
      return '<button type="button" class="chip' + (c === state.curCode ? ' on' : '') + '" data-code="' + c + '">' + c + ' ' + it.n.slice(0, 4) + '</button>';
    }).join('');
    box.querySelectorAll('.chip').forEach(function (btn) {
      btn.addEventListener('click', function () { selectStock(btn.getAttribute('data-code')); });
    });
  }

  function renderFlags(it) {
    var flags = [];
    if (it.ocf_ni !== null) {
      if (it.ocf_ni >= 1.05) flags.push({ cls: 'good', txt: '现金流充沛 (OCF/NI ' + it.ocf_ni.toFixed(2) + 'x)' });
      else if (it.ocf_ni < 0.75) flags.push({ cls: 'warn', txt: '净现比偏低 (OCF/NI ' + it.ocf_ni.toFixed(2) + 'x)' });
    }
    if (it.accrual !== null) {
      if (it.accrual <= -2.0) flags.push({ cls: 'good', txt: '负应计高质量 (' + it.accrual.toFixed(1) + '%)' });
      else if (it.accrual >= 6.0) flags.push({ cls: 'warn', txt: '高应计预警 (+' + it.accrual.toFixed(1) + '%)' });
    }
    if (it.sh_yoy !== null) {
      if (it.sh_yoy <= -0.8) flags.push({ cls: 'good', txt: '持续净回购 (股本 ' + it.sh_yoy.toFixed(2) + '%/yr)' });
      else if (it.sh_yoy >= 3.0) flags.push({ cls: 'warn', txt: '股本明显稀释 (+' + it.sh_yoy.toFixed(1) + '%/yr)' });
    }
    if (it.rd_rev !== null && it.rd_rev >= 10.0) {
      flags.push({ cls: 'info', txt: '高研发护城河 (RD/Rev ' + it.rd_rev.toFixed(1) + '%)' });
    }
    if (it.lev !== null) {
      if (it.lev <= 15.0) flags.push({ cls: 'good', txt: '低杠杆堡垒 (负债率 ' + it.lev.toFixed(1) + '%)' });
      else if (it.lev >= 60.0) flags.push({ cls: 'warn', txt: '高杠杆关注 (负债率 ' + it.lev.toFixed(1) + '%)' });
    }
    if (it.capex_ocf !== null && it.capex_ocf >= 65.0) {
      flags.push({ cls: 'warn', txt: '重资本开支 (CapEx/OCF ' + it.capex_ocf.toFixed(0) + '%)' });
    }
    if (!flags.length) flags.push({ cls: 'info', txt: '各项财报质量指标总体均衡' });

    document.getElementById('flagBar').innerHTML = flags.map(function (f) {
      return '<span class="flag ' + f.cls + '">' + f.txt + '</span>';
    }).join('');
  }

  function renderDuPontStrip(it, rec) {
    function deltaStr(arr, dec, unit) {
      var f = firstNonNull(arr), l = lastNonNull(arr);
      if (f === null || l === null) return '—';
      var d = l - f;
      return '5Y初 ' + f.toFixed(dec) + unit + ' → ' + (d >= 0 ? '+' : '') + d.toFixed(dec) + unit;
    }

    document.getElementById('dupontStrip').innerHTML =
      '<div class="dp-box"><div class="dp-lbl">ROE（净资产收益率）</div><div class="dp-val">' + fmt(it.roe, 2, '%') + '</div><div class="dp-sub">' + deltaStr(rec.roe, 1, 'pp') + '</div></div>' +
      '<div class="dp-op">=</div>' +
      '<div class="dp-box npm"><div class="dp-lbl">净利率（NPM = 净利/营收）</div><div class="dp-val">' + fmt(it.npm, 2, '%') + '</div><div class="dp-sub">' + deltaStr(rec.npm, 1, 'pp') + '</div></div>' +
      '<div class="dp-op">×</div>' +
      '<div class="dp-box ato"><div class="dp-lbl">总资产周转率（ATO）</div><div class="dp-val">' + fmt(it.ato, 2, 'x') + '</div><div class="dp-sub">' + deltaStr(rec.ato, 2, 'x') + '</div></div>' +
      '<div class="dp-op">×</div>' +
      '<div class="dp-box em"><div class="dp-lbl">权益乘数（杠杆 EM）</div><div class="dp-val">' + fmt(it.em, 2, 'x') + '</div><div class="dp-sub">' + deltaStr(rec.em, 2, 'x') + '</div></div>';
  }

  function renderDupontChart(rec) {
    var ch = getChart('chartDupont');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

    ch.setOption({
      animationDuration: 300,
      tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
      legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
      grid: { left: 48, right: 48, top: 36, bottom: 28 },
      xAxis: { type: 'category', data: rec.q, axisLabel: { color: ink, fontSize: 10.5 } },
      yAxis: [
        { type: 'value', name: 'ROE / 净利率%', scale: true, nameTextStyle: { color: ink, fontSize: 10 }, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
        { type: 'value', name: '周转 / 乘数(x)', scale: true, nameTextStyle: { color: ink, fontSize: 10 }, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { show: false } }
      ],
      series: [
        { name: 'ROE (%)', type: 'line', yAxisIndex: 0, data: rec.roe, smooth: true, connectNulls: true, lineStyle: { width: 2.5, color: '#2b5f8a' }, itemStyle: { color: '#2b5f8a' } },
        { name: '净利率 NPM (%)', type: 'line', yAxisIndex: 0, data: rec.npm, smooth: true, connectNulls: true, lineStyle: { width: 2, color: '#059669' }, itemStyle: { color: '#059669' } },
        { name: '总资产周转率 (x)', type: 'line', yAxisIndex: 1, data: rec.ato, smooth: true, connectNulls: true, lineStyle: { width: 2, type: 'dashed', color: '#d97706' }, itemStyle: { color: '#d97706' } },
        { name: '权益乘数 EM (x)', type: 'line', yAxisIndex: 1, data: rec.em, smooth: true, connectNulls: true, lineStyle: { width: 2, type: 'dotted', color: '#7c3aed' }, itemStyle: { color: '#7c3aed' } }
      ]
    }, true);
  }

  function renderRadarChart(it) {
    var ch = getChart('chartRadar');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.12)' : 'rgba(16,20,24,.08)';
    document.getElementById('radarSub').textContent = '综合质量分 ' + fmt(it.qs, 1, '') + ' / 100（全市场中枢 50）';

    ch.setOption({
      animationDuration: 300,
      tooltip: { trigger: 'item' },
      legend: { bottom: 0, textStyle: { color: ink, fontSize: 11 } },
      radar: {
        radius: '64%',
        center: ['50%', '46%'],
        indicator: [
          { name: '盈利质量\n(ROE/ROIC)', max: 100 },
          { name: '现金含金量\n(OCF/应计)', max: 100 },
          { name: '营运效率\n(周转/DSO)', max: 100 },
          { name: '资产安全\n(杠杆/FCF)', max: 100 },
          { name: '股东回报\n(回购/股息)', max: 100 }
        ],
        axisName: { color: ink, fontSize: 11 },
        splitLine: { lineStyle: { color: split } },
        splitArea: { areaStyle: { color: [dark ? 'rgba(255,255,255,.02)' : 'rgba(43,95,138,.02)', 'transparent'] } }
      },
      series: [{
        type: 'radar',
        data: [
          {
            value: it.sub || [50, 50, 50, 50, 50],
            name: it.c + ' 质量画像',
            lineStyle: { width: 2.2, color: '#2b5f8a' },
            itemStyle: { color: '#2b5f8a' },
            areaStyle: { color: 'rgba(43,95,138,.22)' }
          },
          {
            value: [50, 50, 50, 50, 50],
            name: '全市场中枢 (50)',
            lineStyle: { width: 1.5, type: 'dashed', color: '#94a3b8' },
            itemStyle: { color: '#94a3b8' }
          }
        ]
      }]
    }, true);
  }

  function renderCashChart(rec) {
    var ch = getChart('chartCash');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

    ch.setOption({
      animationDuration: 300,
      tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
      legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
      grid: { left: 58, right: 44, top: 36, bottom: 28 },
      xAxis: { type: 'category', data: rec.q, axisLabel: { color: ink, fontSize: 10.5 } },
      yAxis: [
        { type: 'value', name: '原币百万', nameTextStyle: { color: ink, fontSize: 10 }, axisLabel: { color: ink, fontSize: 10 }, splitLine: { lineStyle: { color: split } } },
        { type: 'value', name: '净现比(x)', scale: true, nameTextStyle: { color: ink, fontSize: 10 }, axisLabel: { color: ink, fontSize: 10 }, splitLine: { show: false } }
      ],
      series: [
        { name: 'TTM 净利润', type: 'bar', yAxisIndex: 0, barMaxWidth: 11, data: rec.ni_ttm, itemStyle: { color: '#2b5f8a', opacity: 0.78 } },
        { name: 'TTM 经营现金流', type: 'bar', yAxisIndex: 0, barMaxWidth: 11, data: rec.ocf_ttm, itemStyle: { color: '#059669', opacity: 0.78 } },
        { name: 'TTM 自由现金流', type: 'bar', yAxisIndex: 0, barMaxWidth: 11, data: rec.fcf_ttm, itemStyle: { color: '#0891b2', opacity: 0.72 } },
        {
          name: '净现比 OCF/NI (x)',
          type: 'line',
          yAxisIndex: 1,
          data: rec.ocf_ni,
          smooth: true,
          connectNulls: true,
          lineStyle: { width: 2.2, color: '#e11d48' },
          itemStyle: { color: '#e11d48' },
          markLine: {
            silent: true,
            symbol: 'none',
            lineStyle: { type: 'dashed', color: '#e11d48', opacity: 0.6 },
            label: { formatter: '1.0x', color: '#e11d48', fontSize: 10 },
            data: [{ yAxis: 1.0 }]
          }
        }
      ]
    }, true);
  }

  function renderWCChart(rec) {
    var ch = getChart('chartWC');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';

    var series = [
      { name: '应收天数 DSO (天)', type: 'line', yAxisIndex: 0, data: rec.dso, smooth: true, connectNulls: true, lineStyle: { width: 2, color: '#2563eb' }, itemStyle: { color: '#2563eb' } },
      { name: '存货天数 DIO (天)', type: 'line', yAxisIndex: 0, data: rec.dio, smooth: true, connectNulls: true, lineStyle: { width: 2, color: '#d97706' }, itemStyle: { color: '#d97706' } },
      { name: '研发强度 RD/Rev (%)', type: 'line', yAxisIndex: 1, data: rec.rd_rev, smooth: true, connectNulls: true, lineStyle: { width: 2, color: '#7c3aed' }, itemStyle: { color: '#7c3aed' } },
      { name: 'CapEx/OCF (%)', type: 'bar', yAxisIndex: 1, barMaxWidth: 10, data: rec.capex_ocf, itemStyle: { color: '#64748b', opacity: 0.32 } },
      { name: '股本 YoY (%)', type: 'line', yAxisIndex: 1, data: rec.sh_yoy, smooth: true, connectNulls: true, lineStyle: { width: 1.8, type: 'dashed', color: '#059669' }, itemStyle: { color: '#059669' } }
    ];

    ch.setOption({
      animationDuration: 300,
      tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
      legend: { top: 0, type: 'scroll', textStyle: { color: ink, fontSize: 10.5 } },
      grid: { left: 46, right: 46, top: 38, bottom: 28 },
      xAxis: { type: 'category', data: rec.q, axisLabel: { color: ink, fontSize: 10.5 } },
      yAxis: [
        { type: 'value', name: '天数', scale: true, nameTextStyle: { color: ink, fontSize: 10 }, axisLabel: { color: ink, fontSize: 10 }, splitLine: { lineStyle: { color: split } } },
        { type: 'value', name: '比例%', scale: true, nameTextStyle: { color: ink, fontSize: 10 }, axisLabel: { color: ink, fontSize: 10 }, splitLine: { show: false } }
      ],
      series: series
    }, true);
  }

  function filteredItems() {
    if (!state.index) return [];
    return state.index.items.filter(function (x) {
      if (state.mktFilter !== 'ALL' && x.m !== state.mktFilter) return false;
      if (state.secFilter && x.s !== state.secFilter) return false;
      return true;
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

  function renderTable() {
    var items = filteredItems();
    var sorted = getSortedRows(items);
    document.getElementById('tblCount').textContent = '（显示前 ' + Math.min(100, sorted.length) + ' / 共 ' + sorted.length + ' 只，点击任意行切换上方 X 光体检）';

    var cols = [
      { k: 'c', l: '代码' }, { k: 'n', l: '简称' }, { k: 'm', l: '市场' }, { k: 's', l: '行业' },
      { k: 'qs', l: '质量分' }, { k: 'roe', l: 'ROE%' }, { k: 'npm', l: '净利率%' },
      { k: 'ato', l: '周转率' }, { k: 'em', l: '权益乘数' }, { k: 'ocf_ni', l: '净现比' },
      { k: 'accrual', l: '应计率%' }, { k: 'rd_rev', l: '研发%' }, { k: 'sh_yoy', l: '股本YoY%' }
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
        else { state.sortKey = k; state.sortAsc = (k === 'c' || k === 'n' || k === 'm' || k === 's' || k === 'accrual' || k === 'sh_yoy'); }
        renderTable();
      });
    });

    var tbody = document.querySelector('#rankTable tbody');
    tbody.innerHTML = sorted.slice(0, 100).map(function (x) {
      var qCls = x.qs >= 70 ? 'qs-hi' : (x.qs >= 45 ? 'qs-md' : 'qs-lo');
      return '<tr data-code="' + x.c + '"' + (x.c === state.curCode ? ' class="sel"' : '') + '>' +
        '<td><span class="code-link">' + x.c + '</span></td>' +
        '<td>' + x.n + '</td>' +
        '<td>' + x.m + '</td>' +
        '<td>' + (x.s || '—') + '</td>' +
        '<td><span class="qs-pill ' + qCls + '">' + fmt(x.qs, 1, '') + '</span></td>' +
        '<td><b>' + fmt(x.roe, 1, '%') + '</b></td>' +
        '<td>' + fmt(x.npm, 1, '%') + '</td>' +
        '<td>' + fmt(x.ato, 2, 'x') + '</td>' +
        '<td>' + fmt(x.em, 2, 'x') + '</td>' +
        '<td>' + fmt(x.ocf_ni, 2, 'x') + '</td>' +
        '<td>' + fmtSgn(x.accrual, 1, '%') + '</td>' +
        '<td>' + fmt(x.rd_rev, 1, '%') + '</td>' +
        '<td>' + fmtSgn(x.sh_yoy, 2, '%') + '</td>' +
        '</tr>';
    }).join('');

    tbody.querySelectorAll('tr').forEach(function (tr) {
      tr.addEventListener('click', function () {
        selectStock(tr.getAttribute('data-code'));
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });
  }

  function renderCurrentStock() {
    var it = state.itemMap[state.curCode];
    if (!it) return;
    var shard = state.shards[it.m];
    if (!shard || !shard[it.c]) return;
    var rec = shard[it.c];

    document.getElementById('stockTitle').textContent = it.c + ' · ' + it.n;
    document.getElementById('stockMeta').innerHTML =
      '<span>市场：<b>' + it.m + '</b></span>' +
      '<span>行业：<b>' + (it.s || '—') + '</b></span>' +
      '<span>综合质量分：<b>' + fmt(it.qs, 1, '') + ' / 100</b></span>' +
      '<span>滚动 TTM 财季：<b>' + rec.q.length + ' 期</b>（' + rec.q[0] + ' ~ ' + rec.q[rec.q.length - 1] + '）</span>';

    document.getElementById('stockLinks').innerHTML =
      '<a class="slink" href="../gf/?code=' + encodeURIComponent(it.c) + '">基本面叠图 GF →</a>' +
      '<a class="slink" href="../eeo/?code=' + encodeURIComponent(it.c) + '">一致预期 EEO →</a>' +
      '<a class="slink" href="../rv/?code=' + encodeURIComponent(it.c) + '">可比估值 RV →</a>' +
      '<a class="slink" href="../si/?code=' + encodeURIComponent(it.c) + '">空头监控 SI →</a>';

    buildQuickChips();
    renderFlags(it);
    renderDuPontStrip(it, rec);
    renderDupontChart(rec);
    renderRadarChart(it);
    renderCashChart(rec);
    renderWCChart(rec);
    renderTable();
  }

  function selectStock(code) {
    var it = state.itemMap[code];
    if (!it) return;
    state.curCode = it.c;
    document.getElementById('stockSearch').value = '';
    document.getElementById('searchDd').classList.remove('open');
    try {
      var u = new URL(window.location.href);
      u.searchParams.set('code', it.c);
      window.history.replaceState(null, '', u.toString());
    } catch (e) {}
    loadShard(it.m).then(function () {
      renderCurrentStock();
    }).catch(function (err) {
      document.getElementById('stockTitle').textContent = '加载分片失败：' + (err && err.message || err);
    });
  }

  function setupControls() {
    var inp = document.getElementById('stockSearch');
    var dd = document.getElementById('searchDd');
    inp.addEventListener('input', function () {
      var q = inp.value.trim().toUpperCase();
      if (!q || !state.index) { dd.classList.remove('open'); return; }
      var hits = state.index.items.filter(function (x) {
        return x.c.toUpperCase().indexOf(q) !== -1 || (x.n && x.n.toUpperCase().indexOf(q) !== -1);
      }).slice(0, 16);
      dd.innerHTML = hits.length ? hits.map(function (x) {
        return '<div class="dd-item" data-code="' + x.c + '"><span class="dd-code">' + x.c + '</span><span>' + x.n + '</span><span class="dd-mkt">' + x.m + '</span><span class="dd-qs">质量 ' + fmt(x.qs, 1, '') + '</span></div>';
      }).join('') : '<div class="dd-item" style="color:var(--ink3)">未找到匹配标的</div>';
      dd.querySelectorAll('.dd-item[data-code]').forEach(function (el) {
        el.addEventListener('click', function () { selectStock(el.getAttribute('data-code')); });
      });
      dd.classList.add('open');
    });
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.search-wrap')) dd.classList.remove('open');
    });

    document.querySelectorAll('#viewBar .chip').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var v = btn.getAttribute('data-view');
        state.view = v;
        document.querySelectorAll('#viewBar .chip').forEach(function (b) { b.classList.toggle('on', b === btn); });
        state.sortKey = v;
        state.sortAsc = (v === 'accrual' || v === 'sh_yoy');
        renderTable();
      });
    });

    document.getElementById('mktFilter').addEventListener('change', function (e) {
      state.mktFilter = e.target.value;
      renderTable();
    });
    document.getElementById('secFilter').addEventListener('change', function (e) {
      state.secFilter = e.target.value;
      renderTable();
    });

    document.getElementById('exportCsvBtn').addEventListener('click', function () {
      var rows = getSortedRows(filteredItems());
      var lines = ['Code,Name,Market,Sector,QualityScore,ROE,ROIC,NPM,ATO,EM,OCF_NI,FCF_NI,AccrualPct,RD_RevPct,DSO,LevPct,ShareYoYPct'];
      rows.forEach(function (x) {
        lines.push([x.c, '"' + (x.n || '').replace(/"/g, '""') + '"', x.m, '"' + (x.s || '') + '"', x.qs, x.roe, x.roic, x.npm, x.ato, x.em, x.ocf_ni, x.fcf_ni, x.accrual, x.rd_rev, x.dso, x.lev, x.sh_yoy].join(','));
      });
      var blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'bbg_fa_quality_' + state.mktFilter + '.csv';
      a.click();
    });

    window.addEventListener('resize', function () {
      ['chartDupont', 'chartRadar', 'chartCash', 'chartWC'].forEach(function (id) {
        var el = document.getElementById(id);
        var inst = el && echarts.getInstanceByDom(el);
        if (inst) inst.resize();
      });
    });
    window.addEventListener('wb-theme-change', function () { renderCurrentStock(); });
    window.addEventListener('wb-color-change', function () { renderCurrentStock(); });
  }

  function init() {
    setupControls();
    fetchJSONFallback(['./data/fa_index.json', 'data/fa_index.json', '../fa/data/fa_index.json'])
      .then(function (idx) {
        state.index = idx;
        var secs = {};
        idx.items.forEach(function (it) {
          state.itemMap[it.c] = it;
          if (it.s) secs[it.s] = (secs[it.s] || 0) + 1;
        });
        document.getElementById('asof').textContent = '数据截至 ' + (idx.asof || idx.updated_at) + ' · ' + idx.count + ' 只标的';
        var secSel = document.getElementById('secFilter');
        secSel.innerHTML = '<option value="">全部行业 (' + Object.keys(secs).length + ')</option>' +
          Object.keys(secs).sort().map(function (s) { return '<option value="' + s + '">' + s + ' (' + secs[s] + ')</option>'; }).join('');

        var params = new URLSearchParams(window.location.search);
        var reqCode = (params.get('code') || '').trim();
        var initCode = 'AAPL';
        if (reqCode) {
          var up = reqCode.toUpperCase();
          var found = state.itemMap[reqCode] || idx.items.find(function (x) { return x.c.toUpperCase() === up || x.c.toUpperCase().indexOf(up) === 0; });
          if (found) initCode = found.c;
        }
        if (!state.itemMap[initCode] && idx.items.length) initCode = idx.items[0].c;
        selectStock(initCode);
      })
      .catch(function (err) {
        document.getElementById('stockTitle').textContent = '索引加载失败：' + (err && err.message || err);
      });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
