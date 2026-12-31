(function () {
  'use strict';

  var TEMPLATES = {
    all:       {},
    moat:      { mcMin: 10, roeMin: 15, peMax: 30, fcfMin: 2 },
    garp:      { peMax: 28, pegMax: 1.5, revMin: 10, roeMin: 12 },
    value_div: { peMax: 15, dyMin: 3.5, roeMin: 8 },
    fcf:       { mcMin: 5, fcfMin: 4.5, roeMin: 10 },
    davis:     { revMin: 12, r1yMin: 10, tpMin: 15 },
    oversold:  { roeMin: 12, peMax: 22, hiMax: -20 }
  };

  var state = {
    rows: [],
    filtered: [],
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
  function numVal(id) {
    var v = document.getElementById(id).value;
    if (v === '' || v == null) return null;
    var n = parseFloat(v);
    return isFinite(n) ? n : null;
  }
  function fmtN(v, d, sfx) {
    if (v == null || !isFinite(v)) return '—';
    return v.toFixed(d == null ? 1 : d) + (sfx || '');
  }
  function clsVal(v) {
    if (v == null || !isFinite(v)) return '';
    return v >= 0 ? 'val-up' : 'val-down';
  }

  function runScreen() {
    var mkt = document.getElementById('fMkt').value;
    var sec = document.getElementById('fSec').value;
    var rules = [
      { lbl: '全股票池', fn: function () { return true; }, active: true },
      { lbl: '市场=' + mkt, fn: function (x) { return x.m === mkt; }, active: mkt !== 'ALL' },
      { lbl: '行业=' + sec, fn: function (x) { return x.s === sec; }, active: sec !== 'ALL' },
      { lbl: '市值≥$' + numVal('fMcMin') + 'B', fn: function (x) { return x.mc != null && x.mc >= numVal('fMcMin'); }, active: numVal('fMcMin') != null },
      { lbl: 'NTM PE≤' + numVal('fPeMax'), fn: function (x) { return x.pe_ntm != null && x.pe_ntm <= numVal('fPeMax'); }, active: numVal('fPeMax') != null },
      { lbl: 'PEG≤' + numVal('fPegMax'), fn: function (x) { return x.peg != null && x.peg <= numVal('fPegMax'); }, active: numVal('fPegMax') != null },
      { lbl: 'ROE≥' + numVal('fRoeMin') + '%', fn: function (x) { return x.roe != null && x.roe >= numVal('fRoeMin'); }, active: numVal('fRoeMin') != null },
      { lbl: '营收增速≥' + numVal('fRevMin') + '%', fn: function (x) { return x.rev_g != null && x.rev_g >= numVal('fRevMin'); }, active: numVal('fRevMin') != null },
      { lbl: 'FCF≥' + numVal('fFcfMin') + '%', fn: function (x) { return x.fcf_y != null && x.fcf_y >= numVal('fFcfMin'); }, active: numVal('fFcfMin') != null },
      { lbl: '股息≥' + numVal('fDyMin') + '%', fn: function (x) { return x.dy != null && x.dy >= numVal('fDyMin'); }, active: numVal('fDyMin') != null },
      { lbl: '目标空间≥' + numVal('fTpMin') + '%', fn: function (x) { return x.tp_up != null && x.tp_up >= numVal('fTpMin'); }, active: numVal('fTpMin') != null },
      { lbl: '1Y涨跌≥' + numVal('fR1yMin') + '%', fn: function (x) { return x.r1y != null && x.r1y >= numVal('fR1yMin'); }, active: numVal('fR1yMin') != null },
      { lbl: '距52W高≤' + numVal('fHiMax') + '%', fn: function (x) { return x.hi52 != null && x.hi52 <= numVal('fHiMax'); }, active: numVal('fHiMax') != null }
    ];

    var cur = state.rows.slice();
    var steps = [];
    rules.forEach(function (r) {
      if (!r.active) return;
      cur = cur.filter(r.fn);
      steps.push({ lbl: r.lbl, n: cur.length });
    });
    state.filtered = cur;

    document.getElementById('funnelBar').innerHTML = steps.map(function (st, idx) {
      return (idx > 0 ? '<span class="eqs-farrow">→</span>' : '') +
        '<span class="eqs-fstep">' + esc(st.lbl) + ' <b>' + st.n + '</b></span>';
    }).join('');

    renderCharts();
    renderTable();
  }

  function renderCharts() {
    var list = state.filtered;
    // Sector bar
    var chSec = getChart('chartSecDist');
    if (chSec) {
      var byS = {};
      list.forEach(function (x) { byS[x.s] = (byS[x.s] || 0) + 1; });
      var rows = Object.keys(byS).map(function (s) { return { s: s, n: byS[s] }; })
        .sort(function (a, b) { return a.n - b.n; }).slice(-10);
      chSec.setOption({
        tooltip: { trigger: 'axis', confine: true },
        grid: { top: 12, left: 10, right: 42, bottom: 24, containLabel: true },
        xAxis: { type: 'value' },
        yAxis: { type: 'category', data: rows.map(function (r) { return r.s; }), axisLabel: { fontSize: 11 } },
        series: [{ type: 'bar', barMaxWidth: 18, itemStyle: { color: '#2563eb', borderRadius: [0, 3, 3, 0] }, data: rows.map(function (r) { return r.n; }), label: { show: true, position: 'right', fontSize: 10.5 } }]
      }, true);
    }

    // PE vs ROE scatter
    var chSc = getChart('chartScatter');
    if (chSc) {
      var pts = list.filter(function (x) { return x.pe_ntm != null && x.roe != null && x.pe_ntm <= 80; }).slice(0, 200).map(function (x) {
        return { name: toSimp(x.n) + ' (' + x.c + ')', value: [x.roe, x.pe_ntm, x.mc || 1] };
      });
      chSc.setOption({
        tooltip: {
          trigger: 'item', confine: true,
          formatter: function (p) { return '<b>' + esc(p.name) + '</b><br>ROE: ' + p.value[0] + '%<br>NTM P/E: ' + p.value[1] + 'x<br>市值: $' + p.value[2] + 'B'; }
        },
        grid: { top: 18, left: 44, right: 20, bottom: 32, containLabel: true },
        xAxis: { type: 'value', name: 'ROE (%)', nameLocation: 'middle', nameGap: 20 },
        yAxis: { type: 'value', name: 'NTM P/E' },
        series: [{ type: 'scatter', symbolSize: 7, itemStyle: { color: '#2563eb', opacity: 0.72 }, data: pts }]
      }, true);
    }
  }

  function renderTable() {
    var list = state.filtered.slice().sort(function (a, b) {
      var va = a[state.sortKey], vb = b[state.sortKey];
      var na = va == null, nb = vb == null;
      if (na && nb) return 0;
      if (na) return 1;
      if (nb) return -1;
      return (va - vb) * state.sortDir;
    });
    document.getElementById('resSub').textContent = '共筛出 ' + list.length + ' 只标的（表格展示前 150 只，导出 CSV 包含全部）';
    if (!list.length) {
      document.getElementById('tblWrap').innerHTML = '<div class="eqs-err">当前条件组合下无符合标的，请适当放宽筛选阈值。</div>';
      return;
    }

    var cols = [
      { k: 'mc', lbl: '市值($B)', d: 1 },
      { k: 'pe_ntm', lbl: 'NTM PE', d: 1 },
      { k: 'peg', lbl: 'PEG', d: 2 },
      { k: 'pb', lbl: 'P/B', d: 2 },
      { k: 'roe', lbl: 'ROE%', d: 1 },
      { k: 'rev_g', lbl: '营收增速%', d: 1 },
      { k: 'fcf_y', lbl: 'FCF%', d: 1 },
      { k: 'dy', lbl: '股息%', d: 2 },
      { k: 'tp_up', lbl: '目标空间%', d: 1 },
      { k: 'r1y', lbl: '1Y涨跌%', d: 1 },
      { k: 'hi52', lbl: '距52W高%', d: 1 }
    ];
    var ths = '<th class="tl">#</th><th class="tl">标的</th>' + cols.map(function (c) {
      var arr = state.sortKey === c.k ? (state.sortDir < 0 ? ' ↓' : ' ↑') : '';
      return '<th data-sort="' + c.k + '">' + c.lbl + arr + '</th>';
    }).join('') + '<th>联动</th>';

    var body = list.slice(0, 150).map(function (x, i) {
      var cEnc = encodeURIComponent(x.c);
      return '<tr>' +
        '<td class="tl">' + (i + 1) + '</td>' +
        '<td class="tl"><b>' + esc(x.c) + '</b> ' + esc(toSimp(x.n)) + ' <span style="font-size:10px;color:var(--ink3)">' + esc(x.m) + '·' + esc(x.s) + '</span></td>' +
        '<td>' + fmtN(x.mc, 1) + '</td>' +
        '<td>' + fmtN(x.pe_ntm, 1) + '</td>' +
        '<td>' + fmtN(x.peg, 2) + '</td>' +
        '<td>' + fmtN(x.pb, 2) + '</td>' +
        '<td>' + fmtN(x.roe, 1) + '</td>' +
        '<td class="' + clsVal(x.rev_g) + '">' + fmtN(x.rev_g, 1) + '</td>' +
        '<td>' + fmtN(x.fcf_y, 1) + '</td>' +
        '<td>' + fmtN(x.dy, 2) + '</td>' +
        '<td class="' + clsVal(x.tp_up) + '">' + fmtN(x.tp_up, 1) + '</td>' +
        '<td class="' + clsVal(x.r1y) + '">' + fmtN(x.r1y, 1) + '</td>' +
        '<td>' + fmtN(x.hi52, 1) + '</td>' +
        '<td><a class="eqs-jump" href="../cfnd/?code=' + cEnc + '">CFND</a><a class="eqs-jump" href="../rv/?code=' + cEnc + '">RV</a><a class="eqs-jump" href="../eeo/?code=' + cEnc + '">EEO</a></td>' +
      '</tr>';
    }).join('');

    document.getElementById('tblWrap').innerHTML =
      '<table class="eqs-tbl"><thead><tr>' + ths + '</tr></thead><tbody>' + body + '</tbody></table>';
  }

  function applyTemplate(k) {
    var t = TEMPLATES[k] || {};
    var map = {
      fMcMin: t.mcMin, fPeMax: t.peMax, fPegMax: t.pegMax, fRoeMin: t.roeMin,
      fRevMin: t.revMin, fFcfMin: t.fcfMin, fDyMin: t.dyMin, fTpMin: t.tpMin,
      fR1yMin: t.r1yMin, fHiMax: t.hiMax
    };
    Object.keys(map).forEach(function (id) {
      document.getElementById(id).value = map[id] != null ? map[id] : '';
    });
    document.getElementById('fMkt').value = 'ALL';
    document.getElementById('fSec').value = 'ALL';
    document.querySelectorAll('#tplBar .eqs-tpl').forEach(function (b) { b.classList.toggle('on', b.dataset.tpl === k); });
    runScreen();
  }

  function exportCsv() {
    var lines = ['Code,Name,Market,Sector,MktCap_USDB,NTM_PE,PEG,PB,ROE%,RevGrowth%,FCFYield%,DivYield%,TargetUpside%,Ret1Y%,From52WHi%'];
    state.filtered.forEach(function (x) {
      lines.push([x.c, '"' + toSimp(x.n) + '"', x.m, '"' + x.s + '"', x.mc, x.pe_ntm, x.peg, x.pb, x.roe, x.rev_g, x.fcf_y, x.dy, x.tp_up, x.r1y, x.hi52]
        .map(function (v) { return v == null ? '' : v; }).join(','));
    });
    var blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'EQS_Screen_' + state.filtered.length + '.csv';
    a.click();
  }

  function bindUI() {
    ['fMkt', 'fSec', 'fMcMin', 'fPeMax', 'fPegMax', 'fRoeMin', 'fRevMin', 'fFcfMin', 'fDyMin', 'fTpMin', 'fR1yMin', 'fHiMax'].forEach(function (id) {
      document.getElementById(id).addEventListener('input', runScreen);
      document.getElementById(id).addEventListener('change', runScreen);
    });
    document.getElementById('tplBar').addEventListener('click', function (e) {
      var b = e.target.closest('.eqs-tpl');
      if (b) applyTemplate(b.dataset.tpl);
    });
    document.getElementById('btnReset').addEventListener('click', function () { applyTemplate('all'); });
    document.getElementById('tblWrap').addEventListener('click', function (e) {
      var th = e.target.closest('th[data-sort]');
      if (!th) return;
      var k = th.dataset.sort;
      if (state.sortKey === k) state.sortDir = -state.sortDir;
      else { state.sortKey = k; state.sortDir = -1; }
      renderTable();
    });
    document.getElementById('btnExportCsv').addEventListener('click', exportCsv);
  }

  function init() {
    bindUI();
    var pRv = (window.WBFetch && WBFetch.fetchJSON)
      ? WBFetch.fetchJSON(['../rv/data/rv_snapshot.json', '/tools/rv/data/rv_snapshot.json'], { cacheKey: 'rv_snap_v1', timeoutMs: 12000 })
      : fetch('../rv/data/rv_snapshot.json').then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
    var pMrr = (window.WBFetch && WBFetch.fetchJSON)
      ? WBFetch.fetchJSON(['../mrr/data/mrr_snapshot.json', '/tools/mrr/data/mrr_snapshot.json'], { cacheKey: 'mrr_snap_v1', timeoutMs: 12000 })
      : fetch('../mrr/data/mrr_snapshot.json').then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });

    Promise.all([pRv, pMrr]).then(function (res) {
      var rv = res[0], mrr = res[1];
      var mMap = {};
      (mrr.items || []).forEach(function (x) { mMap[x.c] = x; });
      var secs = {};
      state.rows = (rv.items || []).map(function (x) {
        var m = mMap[x.c] || {};
        secs[x.s] = (secs[x.s] || 0) + 1;
        return Object.assign({}, x, {
          r1y: m.r ? m.r['1y'] : null,
          r3m: m.r ? m.r['3m'] : null,
          hi52: m.hi52 != null ? m.hi52 : null,
          ma20: m.ma20 != null ? m.ma20 : null
        });
      });
      var secList = Object.keys(secs).sort(function (a, b) { return secs[b] - secs[a]; });
      document.getElementById('fSec').innerHTML =
        '<option value="ALL">全部行业 (' + state.rows.length + ')</option>' +
        secList.map(function (s) { return '<option value="' + esc(s) + '">' + esc(s) + ' (' + secs[s] + ')</option>'; }).join('');
      document.getElementById('asofTxt').textContent =
        '数据截至 ' + (rv.asof_date || '') + ' · ' + state.rows.length + ' 只三地标的 · 多维选股';
      runScreen();
    }).catch(function (err) {
      document.getElementById('tblWrap').innerHTML =
        '<div class="eqs-err">EQS 数据加载失败：' + esc(err && err.message ? err.message : String(err)) + '</div>';
    });
  }

  init();
})();
