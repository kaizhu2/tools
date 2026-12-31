(function () {
  'use strict';

  var state = {
    data: null,
    idxId: 'SPX500',
    hor: '1y',
    sec: 'ALL',
    query: '',
    viewMode: 'dual',  // 'dual' | 'all'
    sortKey: 'ret',
    sortDir: -1,
    lastRows: []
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
  function fmtPct(v, d, plus) {
    if (v == null || !isFinite(v)) return '—';
    return (plus && v > 0 ? '+' : '') + v.toFixed(d == null ? 2 : d) + '%';
  }
  function clsVal(v) {
    if (v == null || !isFinite(v)) return '';
    return v >= 0 ? 'val-up' : 'val-down';
  }

  function heatColor(v, cap) {
    var isGreen = (updownMode() === 'hk') ? (v >= 0) : (v < 0);
    var mag = Math.min(1, Math.abs(v || 0) / Math.max(5, cap));
    var t = 0.22 + Math.pow(mag, 0.72) * 0.72;
    if (isGreen) {
      return 'rgb(' + Math.round(16 + (1 - t) * 28) + ',' + Math.round(62 + t * 124) + ',' + Math.round(34 + (1 - t) * 22) + ')';
    }
    return 'rgb(' + Math.round(98 + t * 132) + ',' + Math.round(24 + (1 - t) * 26) + ',' + Math.round(30 + (1 - t) * 26) + ')';
  }

  function populateSectors() {
    var base = state.data.items.filter(function (it) {
      return state.idxId === 'ALL' || (it.idx && it.idx.indexOf(state.idxId) !== -1);
    });
    var cnts = {};
    base.forEach(function (it) { cnts[it.s] = (cnts[it.s] || 0) + 1; });
    var secs = Object.keys(cnts).sort(function (a, b) { return cnts[b] - cnts[a]; });
    if (state.sec !== 'ALL' && !cnts[state.sec]) state.sec = 'ALL';
    document.getElementById('secSel').innerHTML =
      '<option value="ALL"' + (state.sec === 'ALL' ? ' selected' : '') + '>全部行业 (' + base.length + ')</option>' +
      secs.map(function (s) {
        return '<option value="' + esc(s) + '"' + (state.sec === s ? ' selected' : '') + '>' + esc(s) + ' (' + cnts[s] + ')</option>';
      }).join('');
  }

  function buildRows() {
    var q = state.query.trim().toLowerCase();
    var filtered = state.data.items.filter(function (it) {
      if (state.idxId !== 'ALL' && (!it.idx || it.idx.indexOf(state.idxId) === -1)) return false;
      if (state.sec !== 'ALL' && it.s !== state.sec) return false;
      return it.r && it.r[state.hor] != null;
    });

    var totMc = 0;
    filtered.forEach(function (it) { if (it.mc && it.mc > 0) totMc += it.mc; });

    var rows = filtered.map(function (it) {
      var ret = it.r[state.hor];
      var w = (totMc > 0 && it.mc && it.mc > 0) ? (it.mc / totMc) : (1 / Math.max(1, filtered.length));
      var contrib = w * ret; // percentage points contribution to cap-weighted index
      return {
        it: it,
        ret: ret,
        mc: it.mc || 0,
        wPct: w * 100,
        contrib: contrib,
        ma20: it.ma20,
        ma50: it.ma50,
        hi52: it.hi52,
        turn: it.turn
      };
    });

    var displayRows = q ? rows.filter(function (r) {
      return (r.it.c + ' ' + toSimp(r.it.n) + ' ' + r.it.n + ' ' + r.it.s).toLowerCase().indexOf(q) !== -1;
    }) : rows;

    return { all: rows, display: displayRows, totMc: totMc };
  }

  function renderAll() {
    if (!state.data) return;
    var res = buildRows();
    var rows = res.all;
    state.lastRows = res.display;
    if (!rows.length) {
      document.getElementById('rankContainer').innerHTML = '<div class="mrr-err">当前筛选条件下无可用成分股数据。</div>';
      return;
    }

    renderKpis(rows);
    renderTreemap(rows);
    renderRankTables(res.display);
    renderMovChart(rows);
    renderSecChart(rows);
    renderDispChart(rows);
  }

  function renderKpis(rows) {
    var n = rows.length;
    var capWtd = rows.reduce(function (s, r) { return s + r.contrib; }, 0);
    var ew = rows.reduce(function (s, r) { return s + r.ret; }, 0) / n;
    var adv = rows.filter(function (r) { return r.ret > 0; }).length;
    var advPct = (adv / n) * 100;

    var has20 = rows.filter(function (r) { return r.ma20 != null; });
    var abv20 = has20.length ? (has20.filter(function (r) { return r.ma20 > 0; }).length / has20.length) * 100 : NaN;
    var has50 = rows.filter(function (r) { return r.ma50 != null; });
    var abv50 = has50.length ? (has50.filter(function (r) { return r.ma50 > 0; }).length / has50.length) * 100 : NaN;

    var nearHi = rows.filter(function (r) { return r.hi52 != null && r.hi52 >= -5; }).length;
    var deepDd = rows.filter(function (r) { return r.hi52 != null && r.hi52 <= -30; }).length;

    var byMc = rows.slice().sort(function (a, b) { return b.mc - a.mc; });
    var top10W = byMc.slice(0, 10).reduce(function (s, r) { return s + r.wPct; }, 0);
    var byC = rows.slice().sort(function (a, b) { return b.contrib - a.contrib; });
    var top10C = byC.slice(0, 10).reduce(function (s, r) { return s + r.contrib; }, 0);

    var byR = rows.slice().sort(function (a, b) { return b.ret - a.ret; });
    var best = byR[0], worst = byR[byR.length - 1];

    document.getElementById('kpiStrip').innerHTML =
      '<div class="mrr-kpi">' +
        '<div class="mrr-kpi-lbl">市值加权 vs 等权收益 (' + state.hor.toUpperCase() + ')</div>' +
        '<div class="mrr-kpi-val ' + clsVal(capWtd) + '">' + fmtPct(capWtd, 1, true) + ' <span style="font-size:13px;color:var(--ink3)">/ ' + fmtPct(ew, 1, true) + '</span></div>' +
        '<div class="mrr-kpi-sub">权重超额 ' + fmtPct(capWtd - ew, 1, true) + (capWtd > ew + 1.5 ? ' (大盘权重领涨)' : (ew > capWtd + 1.5 ? ' (中小盘普涨)' : ' (大小盘均衡)')) + '</div>' +
      '</div>' +
      '<div class="mrr-kpi">' +
        '<div class="mrr-kpi-lbl">涨跌宽度 (上涨家数占比)</div>' +
        '<div class="mrr-kpi-val">' + advPct.toFixed(1) + '%</div>' +
        '<div class="mrr-kpi-sub">上涨 ' + adv + ' 家 / 下跌 ' + (n - adv) + ' 家 (共 ' + n + ' 只)</div>' +
      '</div>' +
      '<div class="mrr-kpi">' +
        '<div class="mrr-kpi-lbl">趋势宽度 (站上 20W / 50W 均线)</div>' +
        '<div class="mrr-kpi-val">' + (isFinite(abv20) ? abv20.toFixed(0) + '%' : '—') + ' <span style="font-size:13px;color:var(--ink3)">/ ' + (isFinite(abv50) ? abv50.toFixed(0) + '%' : '—') + '</span></div>' +
        '<div class="mrr-kpi-sub">中短期趋势多头占比诊断</div>' +
      '</div>' +
      '<div class="mrr-kpi">' +
        '<div class="mrr-kpi-lbl">52周新高附近 vs 深度回撤</div>' +
        '<div class="mrr-kpi-val">' + nearHi + ' <span style="font-size:13px;color:var(--ink3)">/ ' + deepDd + ' 只</span></div>' +
        '<div class="mrr-kpi-sub">距52W高点 ≤5%: ' + nearHi + ' 只 · ≥30%回撤: ' + deepDd + ' 只</div>' +
      '</div>' +
      '<div class="mrr-kpi">' +
        '<div class="mrr-kpi-lbl">头部集中度 (Top 10 权重 / 贡献)</div>' +
        '<div class="mrr-kpi-val">' + top10W.toFixed(1) + '%</div>' +
        '<div class="mrr-kpi-sub">前10大贡献股合计拉动 ' + fmtPct(top10C, 2, true) + '</div>' +
      '</div>' +
      '<div class="mrr-kpi">' +
        '<div class="mrr-kpi-lbl">区间领涨 vs 领跌成分股</div>' +
        '<div class="mrr-kpi-val ' + clsVal(best.ret) + '">' + esc(toSimp(best.it.n)) + ' ' + fmtPct(best.ret, 0, true) + '</div>' +
        '<div class="mrr-kpi-sub">最弱: ' + esc(toSimp(worst.it.n)) + ' ' + fmtPct(worst.ret, 1, true) + '</div>' +
      '</div>';
  }

  function renderTreemap(rows) {
    var ch = getChart('chartTreemap');
    if (!ch) return;
    var cap = state.hor === '1w' ? 8 : (state.hor === '1m' ? 15 : (state.hor === '3m' ? 25 : 45));
    var bySec = {};
    rows.forEach(function (r) {
      if (!bySec[r.it.s]) bySec[r.it.s] = [];
      bySec[r.it.s].push(r);
    });
    var treeData = Object.keys(bySec).map(function (sec) {
      var list = bySec[sec].sort(function (a, b) { return b.mc - a.mc; }).slice(0, 35);
      return {
        name: sec,
        children: list.map(function (r) {
          var nm = toSimp(r.it.n);
          return {
            name: nm,
            value: [+(Math.max(0.5, r.mc)).toFixed(2), r.ret, +r.wPct.toFixed(2), +r.contrib.toFixed(3), r.it.c],
            itemStyle: { color: heatColor(r.ret, cap), borderColor: 'rgba(15,23,42,0.45)', borderWidth: 1 }
          };
        })
      };
    });

    ch.setOption({
      tooltip: {
        confine: true,
        formatter: function (p) {
          if (!p.data || !Array.isArray(p.data.value)) return '<b>' + esc(p.name) + '</b>';
          var v = p.data.value;
          return '<b>' + esc(p.name) + ' (' + esc(v[4]) + ')</b><br>' +
            state.hor.toUpperCase() + ' 涨跌: <b>' + fmtPct(v[1], 2, true) + '</b><br>' +
            '总市值: $' + v[0] + 'B (权重 ' + v[2] + '%)<br>' +
            '指数贡献: ' + (v[3] >= 0 ? '+' : '') + v[3] + ' pp';
        }
      },
      series: [{
        type: 'treemap',
        roam: false,
        nodeClick: false,
        breadcrumb: { show: false },
        upperLabel: { show: true, height: 22, color: '#ffffff', fontSize: 11, fontWeight: 'bold', backgroundColor: 'rgba(15,23,42,0.68)', padding: [2, 6] },
        label: {
          show: true,
          formatter: function (p) {
            if (!p.data || !Array.isArray(p.data.value)) return p.name;
            var r = p.data.value[1];
            return p.name + '\n' + (r >= 0 ? '+' : '') + r.toFixed(1) + '%';
          },
          fontSize: 10.5,
          lineHeight: 14,
          color: '#ffffff'
        },
        levels: [
          { itemStyle: { borderColor: '#0f172a', borderWidth: 2, gapWidth: 2 } },
          { itemStyle: { borderColor: 'rgba(255,255,255,0.2)', borderWidth: 1, gapWidth: 1 } }
        ],
        data: treeData
      }]
    }, true);
  }

  function buildTableHtml(list, sortable) {
    var thSort = function (k, lbl, tl) {
      var arr = (sortable && state.sortKey === k) ? (state.sortDir < 0 ? ' ↓' : ' ↑') : '';
      return '<th' + (tl ? ' class="tl"' : '') + (sortable ? ' data-sort="' + k + '"' : '') + '>' + lbl + arr + '</th>';
    };
    var body = list.map(function (r, i) {
      var cEnc = encodeURIComponent(r.it.c);
      return '<tr>' +
        '<td class="tl">' + (i + 1) + '</td>' +
        '<td class="tl"><b>' + esc(r.it.c) + '</b> ' + esc(toSimp(r.it.n)) + ' <span style="font-size:10px;color:var(--ink3)">' + esc(r.it.s) + '</span></td>' +
        '<td class="' + clsVal(r.ret) + '">' + fmtPct(r.ret, 1, true) + '</td>' +
        '<td>' + r.wPct.toFixed(2) + '%</td>' +
        '<td class="' + clsVal(r.contrib) + '">' + (r.contrib >= 0 ? '+' : '') + r.contrib.toFixed(2) + '</td>' +
        '<td>' + (r.hi52 != null ? r.hi52.toFixed(1) + '%' : '—') + '</td>' +
        '<td class="' + clsVal(r.ma20) + '">' + (r.ma20 != null ? (r.ma20 >= 0 ? '+' : '') + r.ma20.toFixed(1) + '%' : '—') + '</td>' +
        '<td><a class="mrr-jump" href="../cfnd/?code=' + cEnc + '">CFND</a><a class="mrr-jump" href="../seag/?code=' + cEnc + '">SEAG</a><a class="mrr-jump" href="../beta/?code=' + cEnc + '">BETA</a></td>' +
      '</tr>';
    }).join('');
    return '<div class="mrr-tbl-wrap"><table class="mrr-tbl"><thead><tr>' +
      '<th class="tl">#</th><th class="tl">标的</th>' +
      thSort('ret', state.hor.toUpperCase() + '涨跌') +
      thSort('wPct', '权重') +
      thSort('contrib', '贡献pp') +
      thSort('hi52', '距52W高') +
      thSort('ma20', '偏20W线') +
      '<th>联动</th></tr></thead><tbody>' + body + '</tbody></table></div>';
  }

  function renderRankTables(rows) {
    document.getElementById('tblSub').textContent =
      state.idxId + ' · ' + (state.sec === 'ALL' ? '全部行业' : state.sec) + ' · 共 ' + rows.length + ' 只有效成分股';

    if (state.viewMode === 'all') {
      var sorted = rows.slice().sort(function (a, b) {
        var va = a[state.sortKey], vb = b[state.sortKey];
        var na = va == null, nb = vb == null;
        if (na && nb) return 0;
        if (na) return 1;
        if (nb) return -1;
        return (va - vb) * state.sortDir;
      });
      document.getElementById('rankContainer').innerHTML =
        '<div class="mrr-panel">' + buildTableHtml(sorted.slice(0, 150), true) + '</div>';
      return;
    }

    var desc = rows.slice().sort(function (a, b) { return b.ret - a.ret; });
    var top20 = desc.slice(0, 20);
    var bot20 = desc.slice(Math.max(0, desc.length - 20)).reverse();
    document.getElementById('rankContainer').innerHTML =
      '<div class="mrr-grid-2">' +
        '<div class="mrr-panel"><div class="mrr-panel-hd"><h3>涨幅榜 Top 20 (Leaders)</h3><span class="mrr-panel-note">区间最强成分股</span></div>' + buildTableHtml(top20, false) + '</div>' +
        '<div class="mrr-panel"><div class="mrr-panel-hd"><h3>跌幅榜 Bottom 20 (Laggards)</h3><span class="mrr-panel-note">区间最弱成分股</span></div>' + buildTableHtml(bot20, false) + '</div>' +
      '</div>';
  }

  function renderMovChart(rows) {
    var ch = getChart('chartMov');
    if (!ch) return;
    var byC = rows.slice().sort(function (a, b) { return b.contrib - a.contrib; });
    var top10 = byC.slice(0, 10);
    var bot10 = byC.slice(Math.max(10, byC.length - 10));
    var list = top10.concat(bot10).sort(function (a, b) { return a.contrib - b.contrib; });
    var up = upHex(), dn = downHex();

    ch.setOption({
      tooltip: {
        trigger: 'axis', confine: true,
        formatter: function (arr) {
          var p = arr[0], r = list[p.dataIndex];
          return '<b>' + esc(toSimp(r.it.n)) + ' (' + esc(r.it.c) + ')</b><br>指数贡献: <b>' + (r.contrib >= 0 ? '+' : '') + r.contrib.toFixed(3) + ' pp</b><br>权重 ' + r.wPct.toFixed(2) + '% × 涨跌 ' + fmtPct(r.ret, 1, true);
        }
      },
      grid: { top: 12, left: 10, right: 54, bottom: 24, containLabel: true },
      xAxis: { type: 'value', axisLabel: { formatter: '{value}pp' } },
      yAxis: { type: 'category', data: list.map(function (r) { return toSimp(r.it.n); }), axisLabel: { fontSize: 10.5 } },
      series: [{
        type: 'bar', barMaxWidth: 14,
        data: list.map(function (r) { return { value: +r.contrib.toFixed(3), itemStyle: { color: r.contrib >= 0 ? up : dn } }; }),
        label: { show: true, position: 'right', formatter: function (p) { return (p.value >= 0 ? '+' : '') + p.value.toFixed(2); }, fontSize: 10 }
      }]
    }, true);
  }

  function renderSecChart(rows) {
    var ch = getChart('chartSec');
    if (!ch) return;
    var map = {};
    rows.forEach(function (r) {
      if (!map[r.it.s]) map[r.it.s] = [];
      map[r.it.s].push(r);
    });
    var list = Object.keys(map).map(function (s) {
      var arr = map[s];
      var sMc = arr.reduce(function (a, b) { return a + b.mc; }, 0);
      var capR = sMc > 0
        ? arr.reduce(function (a, b) { return a + (b.mc / sMc) * b.ret; }, 0)
        : arr.reduce(function (a, b) { return a + b.ret; }, 0) / arr.length;
      var advP = (arr.filter(function (b) { return b.ret > 0; }).length / arr.length) * 100;
      return { s: s, capR: capR, advP: advP, n: arr.length };
    }).sort(function (a, b) { return a.capR - b.capR; });

    var up = upHex(), dn = downHex();
    ch.setOption({
      tooltip: {
        trigger: 'axis', confine: true,
        formatter: function (arr) {
          var r = list[arr[0].dataIndex];
          return '<b>' + esc(r.s) + ' (' + r.n + '只)</b><br>市值加权涨跌: <b>' + fmtPct(r.capR, 2, true) + '</b><br>行业内上涨占比: <b>' + r.advP.toFixed(0) + '%</b>';
        }
      },
      grid: { top: 14, left: 10, right: 54, bottom: 24, containLabel: true },
      xAxis: { type: 'value', axisLabel: { formatter: '{value}%' } },
      yAxis: { type: 'category', data: list.map(function (x) { return x.s; }), axisLabel: { fontSize: 11 } },
      series: [{
        type: 'bar', barMaxWidth: 18,
        data: list.map(function (x) { return { value: +x.capR.toFixed(1), itemStyle: { color: x.capR >= 0 ? up : dn } }; }),
        label: { show: true, position: 'right', formatter: function (p) { return (p.value >= 0 ? '+' : '') + p.value + '%'; }, fontSize: 10.5 }
      }]
    }, true);
  }

  function renderDispChart(rows) {
    var ch = getChart('chartDisp');
    if (!ch) return;
    var rets = rows.map(function (r) { return r.ret; }).sort(function (a, b) { return a - b; });
    var lo = Math.max(-80, Math.floor(rets[0] / 5) * 5);
    var hi = Math.min(150, Math.ceil(rets[rets.length - 1] / 5) * 5);
    var bins = 22;
    var step = Math.max(2, (hi - lo) / bins);
    var counts = new Array(bins).fill(0);
    var lbls = [];
    for (var b = 0; b < bins; b++) lbls.push((lo + (b + 0.5) * step).toFixed(0) + '%');
    rets.forEach(function (v) {
      var idx = Math.min(bins - 1, Math.max(0, Math.floor((v - lo) / step)));
      counts[idx]++;
    });
    var q25 = rets[Math.floor(rets.length * 0.25)], q75 = rets[Math.floor(rets.length * 0.75)];
    var med = rets[Math.floor(rets.length * 0.5)];
    document.getElementById('dispSub').textContent =
      '中位数 ' + fmtPct(med, 1, true) + ' · P25~P75 四分位距 IQR = ' + (q75 - q25).toFixed(1) + ' pp';

    var up = upHex(), dn = downHex();
    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      grid: { top: 24, left: 42, right: 20, bottom: 32, containLabel: true },
      xAxis: { type: 'category', data: lbls, axisLabel: { rotate: 30, hideOverlap: true, fontSize: 10.5 } },
      yAxis: { type: 'value', name: '成分股数' },
      series: [{
        name: '股票数', type: 'bar',
        data: counts.map(function (c, b) {
          var mid = lo + (b + 0.5) * step;
          return { value: c, itemStyle: { color: mid >= 0 ? up : dn, borderRadius: [3, 3, 0, 0] } };
        })
      }]
    }, true);
  }

  function exportCsv() {
    var lines = ['Code,Name,Market,Sector,MktCap_USDB,Weight%,Return%,Contrib_pp,From52WHi%,Vs20WMA%,Turn4W%'];
    state.lastRows.slice().sort(function (a, b) { return b.ret - a.ret; }).forEach(function (r) {
      lines.push([
        r.it.c, '"' + toSimp(r.it.n) + '"', r.it.m, '"' + r.it.s + '"',
        r.mc, r.wPct.toFixed(3), r.ret, r.contrib.toFixed(4),
        r.hi52 == null ? '' : r.hi52, r.ma20 == null ? '' : r.ma20, r.turn == null ? '' : r.turn
      ].join(','));
    });
    var blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'MRR_' + state.idxId + '_' + state.hor + '.csv';
    a.click();
  }

  function bindUI() {
    document.getElementById('idxSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-idx]');
      if (!b) return;
      state.idxId = b.dataset.idx;
      this.querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x === b); });
      populateSectors();
      renderAll();
    });
    document.getElementById('horSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-hor]');
      if (!b) return;
      state.hor = b.dataset.hor;
      this.querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x === b); });
      renderAll();
    });
    document.getElementById('secSel').addEventListener('change', function (e) { state.sec = e.target.value; renderAll(); });
    document.getElementById('filterInp').addEventListener('input', function (e) { state.query = e.target.value; renderAll(); });

    document.getElementById('btnViewDual').addEventListener('click', function () {
      state.viewMode = 'dual'; this.classList.add('on');
      document.getElementById('btnViewAll').classList.remove('on');
      renderAll();
    });
    document.getElementById('btnViewAll').addEventListener('click', function () {
      state.viewMode = 'all'; this.classList.add('on');
      document.getElementById('btnViewDual').classList.remove('on');
      renderAll();
    });
    document.getElementById('rankContainer').addEventListener('click', function (e) {
      var th = e.target.closest('th[data-sort]');
      if (!th) return;
      var k = th.dataset.sort;
      if (state.sortKey === k) state.sortDir = -state.sortDir;
      else { state.sortKey = k; state.sortDir = -1; }
      renderAll();
    });
    document.getElementById('btnExportCsv').addEventListener('click', exportCsv);
    window.addEventListener('desk-updown-change', renderAll);
    window.addEventListener('hkdesk:colormode', renderAll);
  }

  function init() {
    bindUI();
    var urls = ['./data/mrr_snapshot.json', '/tools/mrr/data/mrr_snapshot.json', '../mrr/data/mrr_snapshot.json'];
    var p = (window.WBFetch && WBFetch.fetchJSON)
      ? WBFetch.fetchJSON(urls, { cacheKey: 'mrr_snap_v1', timeoutMs: 12000 })
      : fetch(urls[0]).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
    p.then(function (d) {
      state.data = d;
      document.getElementById('asofTxt').textContent =
        '数据截至 ' + (d.asof_date || '') + ' · ' + d.n_stocks + ' 只成分股 · 7 大指数池';
      populateSectors();
      renderAll();
    }).catch(function (err) {
      document.getElementById('rankContainer').innerHTML =
        '<div class="mrr-err">MRR 数据加载失败：' + esc(err && err.message ? err.message : String(err)) + '</div>';
    });
  }

  init();
})();
