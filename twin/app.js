(function () {
  'use strict';

  var QUICK = ['NVDA', 'AAPL', '00700', '09988', '600519.SH', '300750.SZ', '^GSPC', '^HSI', '000300.SH'];
  var FWD = 13;
  var state = {
    meta: null,
    prices: null,
    nDates: 0,
    byCode: {},
    curCode: 'NVDA',
    win: 26,
    scope: 'ALL'
  };

  function isDark() { return document.documentElement.getAttribute('data-theme') === 'dark'; }
  function upDown() {
    var mode = (window.WB && WB.updownMode) ? WB.updownMode() : (localStorage.getItem('desk_updown') || 'hk');
    return mode === 'cn' ? { up: '#c8322b', dn: '#1f8a5f' } : { up: '#12874a', dn: '#c8362b' };
  }
  function getChart(id) {
    var el = document.getElementById(id);
    if (!el || typeof echarts === 'undefined') return null;
    return echarts.getInstanceByDom(el) || echarts.init(el);
  }
  function fmtSgn(v) {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    return (v >= 0 ? '+' : '') + v.toFixed(1) + '%';
  }
  function quantile(sorted, q) {
    if (!sorted.length) return null;
    var p = (sorted.length - 1) * q, lo = Math.floor(p), hi = Math.ceil(p);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (p - lo);
  }

  function renderChips() {
    var box = document.getElementById('quickChips');
    box.innerHTML = QUICK.filter(function (c) { return !!state.byCode[c]; }).map(function (c) {
      var it = state.byCode[c];
      return '<button type="button" class="chip' + (c === state.curCode ? ' on' : '') + '" data-c="' + c + '">' + c + ' ' + it.sn + '</button>';
    }).join('');
    box.querySelectorAll('.chip').forEach(function (b) {
      b.onclick = function () { selectStock(b.getAttribute('data-c')); };
    });
  }

  function selectStock(code) {
    if (!state.byCode[code]) return;
    state.curCode = code;
    renderChips();
    runSearch();
  }

  function zNormLog(arr) {
    var n = arr.length;
    var logs = new Float64Array(n);
    var sum = 0;
    for (var i = 0; i < n; i++) {
      if (!(arr[i] > 0)) return null;
      var lv = Math.log(arr[i]);
      logs[i] = lv;
      sum += lv;
    }
    var mean = sum / n;
    var ss = 0;
    for (var j = 0; j < n; j++) {
      logs[j] -= mean;
      ss += logs[j] * logs[j];
    }
    var sd = Math.sqrt(ss);
    if (sd < 1e-8) return null;
    for (var k = 0; k < n; k++) logs[k] /= sd;
    return logs;
  }

  function runSearch() {
    if (!state.meta || !state.prices) return;
    var target = state.byCode[state.curCode];
    if (!target) return;
    var W = state.win;
    var D = state.nDates;
    var baseT = target.i * D;

    // Find latest valid index for target
    var endIdx = D - 1;
    while (endIdx >= W && !(state.prices[baseT + endIdx] > 0)) endIdx--;
    var tSlice = [];
    for (var k = endIdx - W + 1; k <= endIdx; k++) tSlice.push(state.prices[baseT + k]);
    var tZ = zNormLog(tSlice);
    if (!tZ) {
      document.getElementById('stockTitle').textContent = target.sn + ' (' + target.c + ') 近期数据不足';
      return;
    }

    var t0Px = tSlice[W - 1];
    var tNorm = tSlice.map(function (v) { return +(v / t0Px * 100).toFixed(2); });

    // Scan universe for Top 12 non-overlapping historical twins
    var cands = [];
    var items = state.meta.items;
    var maxStart = D - W - FWD - 1;
    for (var idx = 0; idx < items.length; idx++) {
      var it = items[idx];
      if (state.scope === 'MKT' && it.m !== target.m) continue;
      if (state.scope === 'SELF' && it.i !== target.i) continue;
      var off = it.i * D;
      var bestForStock = null;
      for (var s = 0; s <= maxStart; s += 2) {
        if (it.i === target.i && s + W > endIdx - W) continue;
        // Quick validity check on endpoints + midpoint
        var p0 = state.prices[off + s], pm = state.prices[off + s + (W >> 1)], p1 = state.prices[off + s + W - 1], pf = state.prices[off + s + W - 1 + FWD];
        if (!(p0 > 0 && pm > 0 && p1 > 0 && pf > 0)) continue;
        var sum = 0, ok = true;
        for (var j = 0; j < W; j++) {
          var v = state.prices[off + s + j];
          if (!(v > 0)) { ok = false; break; }
          sum += Math.log(v);
        }
        if (!ok) continue;
        var mean = sum / W;
        var ss = 0, dot = 0;
        for (var j2 = 0; j2 < W; j2++) {
          var d = Math.log(state.prices[off + s + j2]) - mean;
          ss += d * d;
          dot += d * tZ[j2];
        }
        if (ss < 1e-10) continue;
        var r = dot / Math.sqrt(ss);
        if (r > 0.72 && (!bestForStock || r > bestForStock.r)) {
          bestForStock = { it: it, s: s, r: r };
        }
      }
      if (bestForStock) cands.push(bestForStock);
    }

    cands.sort(function (a, b) { return b.r - a.r; });
    var top12 = cands.slice(0, 12).map(function (c) {
      var off = c.it.i * D;
      var basePx = state.prices[off + c.s + W - 1];
      var path = [];
      for (var j = 0; j < W + FWD; j++) {
        var pv = state.prices[off + c.s + j];
        path.push(pv > 0 ? +(pv / basePx * 100).toFixed(2) : null);
      }
      var r4 = path[W - 1 + 4] !== null ? path[W - 1 + 4] - 100 : null;
      var r13 = path[W - 1 + FWD] !== null ? path[W - 1 + FWD] - 100 : null;
      return {
        c: c.it.c, n: c.it.sn, m: c.it.m,
        dt0: state.meta.dates[c.s], dt1: state.meta.dates[c.s + W - 1],
        r: c.r, path: path, r4: r4, r13: r13
      };
    });

    renderAll(target, endIdx, tNorm, top12);
  }

  function renderAll(target, endIdx, tNorm, top12) {
    var ud = upDown();
    var dark = isDark();
    var ink = dark ? '#cbd5e1' : '#334155';
    var split = dark ? 'rgba(148,163,184,0.16)' : '#eef2f7';
    var W = state.win;

    document.getElementById('stockTitle').textContent = target.sn + ' (' + target.c + ')';
    document.getElementById('stockMeta').innerHTML =
      '<span>市场: <b>' + target.m + '</b></span>' +
      '<span>匹配区间: <b>' + state.meta.dates[endIdx - W + 1] + ' ~ ' + state.meta.dates[endIdx] + '</b></span>' +
      '<span>匹配到高相似孪生: <b>' + top12.length + ' 组</b></span>';
    document.getElementById('stockLinks').innerHTML =
      '<a class="slink" href="../des/?code=' + encodeURIComponent(target.c) + '">DES 全景</a>' +
      '<a class="slink" href="../cfnd/?code=' + encodeURIComponent(target.c) + '">CFND 相关性</a>' +
      '<a class="slink" href="../whatif/?code=' + encodeURIComponent(target.c) + '">WHAT-IF 定投</a>';

    var r4s = top12.map(function (x) { return x.r4; }).filter(function (v) { return v !== null; }).sort(function (a, b) { return a - b; });
    var r13s = top12.map(function (x) { return x.r13; }).filter(function (v) { return v !== null; }).sort(function (a, b) { return a - b; });
    var w4 = r4s.length ? r4s.filter(function (v) { return v > 0; }).length / r4s.length * 100 : 0;
    var w13 = r13s.length ? r13s.filter(function (v) { return v > 0; }).length / r13s.length * 100 : 0;
    var med4 = quantile(r4s, 0.5), med13 = quantile(r13s, 0.5);
    var p25 = quantile(r13s, 0.25), p75 = quantile(r13s, 0.75);
    var best = top12[0];

    var kpis = [
      { l: '头号历史孪生', v: best ? best.c : '—', s: best ? (best.n + ' · r=' + best.r.toFixed(3)) : '无匹配' },
      { l: 'Top 12 后 1M (4W) 胜率', v: w4.toFixed(0) + '%', s: '中位收益 ' + fmtSgn(med4), col: (med4 || 0) >= 0 ? ud.up : ud.dn },
      { l: 'Top 12 后 3M (13W) 胜率', v: w13.toFixed(0) + '%', s: '中位收益 ' + fmtSgn(med13), col: (med13 || 0) >= 0 ? ud.up : ud.dn },
      { l: '3M 收益四分位带', v: fmtSgn(p25) + ' ~ ' + fmtSgn(p75), s: 'P25 至 P75 历史区间' },
      { l: '最乐观孪生 3M', v: r13s.length ? fmtSgn(r13s[r13s.length - 1]) : '—', s: 'Top 12 最高后续涨幅', col: ud.up },
      { l: '最悲观孪生 3M', v: r13s.length ? fmtSgn(r13s[0]) : '—', s: 'Top 12 最大后续跌幅', col: ud.dn }
    ];
    document.getElementById('kpiGrid').innerHTML = kpis.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    // Build X labels: T-(W-1) .. T0 .. T+13
    var xLbls = [];
    for (var i = 0; i < W; i++) xLbls.push(i === W - 1 ? 'T0 (当前)' : 'T-' + (W - 1 - i) + 'W');
    for (var f = 1; f <= FWD; f++) xLbls.push('T+' + f + 'W');

    var curSeriesData = tNorm.concat(new Array(FWD).fill(null));
    var medPath = [], p25Path = [], p75Path = [];
    for (var step = 0; step < W + FWD; step++) {
      if (step < W - 1) { medPath.push(null); p25Path.push(null); p75Path.push(null); continue; }
      var vals = top12.map(function (t) { return t.path[step]; }).filter(function (v) { return v !== null; }).sort(function (a, b) { return a - b; });
      medPath.push(vals.length ? +quantile(vals, 0.5).toFixed(2) : null);
      p25Path.push(vals.length ? +quantile(vals, 0.25).toFixed(2) : null);
      p75Path.push(vals.length ? +quantile(vals, 0.75).toFixed(2) : null);
    }

    var series = top12.map(function (t, idx) {
      return {
        name: t.c + ' (' + t.dt1 + ')',
        type: 'line',
        data: t.path,
        showSymbol: false,
        smooth: 0.12,
        lineStyle: { width: idx === 0 ? 1.5 : 1, color: dark ? 'rgba(148,163,184,0.32)' : 'rgba(100,116,139,0.28)' },
        itemStyle: { color: '#94a3b8' },
        emphasis: { lineStyle: { width: 2.2, color: '#3b82f6' } }
      };
    });
    series.push({ name: '历史 P75 上沿', type: 'line', data: p75Path, showSymbol: false, lineStyle: { width: 1.6, type: 'dashed', color: ud.up }, itemStyle: { color: ud.up } });
    series.push({ name: '历史中位路径', type: 'line', data: medPath, showSymbol: false, lineStyle: { width: 2.6, color: '#f59e0b' }, itemStyle: { color: '#f59e0b' } });
    series.push({ name: '历史 P25 下沿', type: 'line', data: p25Path, showSymbol: false, lineStyle: { width: 1.6, type: 'dashed', color: ud.dn }, itemStyle: { color: ud.dn } });
    series.push({
      name: '当前标的 ' + target.c,
      type: 'line',
      data: curSeriesData,
      showSymbol: false,
      z: 10,
      lineStyle: { width: 3.2, color: dark ? '#f8fafc' : '#0f172a' },
      itemStyle: { color: dark ? '#f8fafc' : '#0f172a' },
      markLine: {
        silent: true, symbol: 'none',
        lineStyle: { type: 'dashed', color: '#3b82f6', width: 1.4 },
        data: [{ xAxis: W - 1, label: { formatter: 'T0 当前节点', color: '#3b82f6', fontSize: 10.5 } }]
      }
    });

    var chFan = getChart('chartFan');
    if (chFan) {
      chFan.setOption({
        backgroundColor: 'transparent',
        legend: { top: 0, data: ['当前标的 ' + target.c, '历史中位路径', '历史 P75 上沿', '历史 P25 下沿'], textStyle: { color: ink, fontSize: 11 } },
        tooltip: { trigger: 'axis' },
        grid: { left: 50, right: 20, top: 40, bottom: 30 },
        xAxis: { type: 'category', data: xLbls, axisLabel: { color: ink, fontSize: 10.5 } },
        yAxis: { type: 'value', scale: true, name: 'T0=100 归一', axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
        series: series
      }, true);
    }

    var chDist = getChart('chartDist');
    if (chDist) {
      var sortedT = top12.slice().sort(function (a, b) { return (a.r13 || 0) - (b.r13 || 0); });
      chDist.setOption({
        backgroundColor: 'transparent',
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
        grid: { left: 10, right: 48, top: 10, bottom: 26, containLabel: true },
        xAxis: { type: 'value', axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}%' }, splitLine: { lineStyle: { color: split } } },
        yAxis: { type: 'category', data: sortedT.map(function (t) { return t.c + ' (' + t.dt1.slice(0, 7) + ')'; }), axisLabel: { color: ink, fontSize: 10.5 } },
        series: [{
          type: 'bar',
          barMaxWidth: 16,
          data: sortedT.map(function (t) {
            return { value: +(t.r13 || 0).toFixed(1), itemStyle: { color: (t.r13 || 0) >= 0 ? ud.up : ud.dn, borderRadius: 3 } };
          }),
          label: { show: true, position: 'right', fontSize: 10, color: ink, formatter: function (p) { return fmtSgn(p.value); } }
        }]
      }, true);
    }

    var tbody = document.querySelector('#twinTable tbody');
    if (tbody) {
      tbody.innerHTML = top12.map(function (t, i) {
        return '<tr onclick="window.open(\'../des/?code=' + encodeURIComponent(t.c) + '\',\'_blank\')">' +
          '<td>' + (i + 1) + '</td>' +
          '<td><b>' + t.c + '</b> <span style="color:var(--ink3)">' + t.n + '</span></td>' +
          '<td>' + t.dt0.slice(0, 7) + ' ~ ' + t.dt1.slice(0, 7) + '</td>' +
          '<td><b>' + t.r.toFixed(3) + '</b></td>' +
          '<td style="color:' + ((t.r4 || 0) >= 0 ? ud.up : ud.dn) + ';font-weight:700">' + fmtSgn(t.r4) + '</td>' +
          '<td style="color:' + ((t.r13 || 0) >= 0 ? ud.up : ud.dn) + ';font-weight:700">' + fmtSgn(t.r13) + '</td>' +
        '</tr>';
      }).join('');
    }
  }

  function bindEvents() {
    var inp = document.getElementById('stockSearch');
    var dd = document.getElementById('searchDd');
    inp.oninput = function () {
      var q = inp.value.trim().toLowerCase();
      if (!q || !state.meta) { dd.classList.remove('open'); return; }
      var hits = state.meta.items.filter(function (x) {
        return x.c.toLowerCase().indexOf(q) !== -1 || x.sn.toLowerCase().indexOf(q) !== -1;
      }).slice(0, 12);
      if (!hits.length) { dd.classList.remove('open'); return; }
      dd.innerHTML = hits.map(function (x) {
        return '<div class="dd-item" data-c="' + x.c + '"><span class="dd-code">' + x.c + '</span><span class="dd-mkt">' + x.m + '</span><span>' + x.sn + '</span><span class="dd-sec">' + (x.s || '') + '</span></div>';
      }).join('');
      dd.classList.add('open');
      dd.querySelectorAll('.dd-item').forEach(function (it) {
        it.onclick = function () { dd.classList.remove('open'); inp.value = ''; selectStock(it.getAttribute('data-c')); };
      });
    };
    document.addEventListener('click', function (e) { if (!e.target.closest('.search-wrap')) dd.classList.remove('open'); });

    document.querySelectorAll('#winBar .pill').forEach(function (b) {
      b.onclick = function () {
        document.querySelectorAll('#winBar .pill').forEach(function (x) { x.classList.toggle('on', x === b); });
        state.win = Number(b.getAttribute('data-w'));
        runSearch();
      };
    });
    document.querySelectorAll('#scopeBar .pill').forEach(function (b) {
      b.onclick = function () {
        document.querySelectorAll('#scopeBar .pill').forEach(function (x) { x.classList.toggle('on', x === b); });
        state.scope = b.getAttribute('data-sc');
        runSearch();
      };
    });
    window.addEventListener('desk-theme-change', runSearch);
    window.addEventListener('desk-updown-change', runSearch);
    window.addEventListener('hkdesk:colormode', runSearch);
  }

  function init() {
    bindEvents();
    Promise.all([
      WBFetch.fetchJSON(['../hs/data/hs_meta.json', '/tools/hs/data/hs_meta.json']),
      fetch('../hs/data/hs_prices.bin').then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); })
    ]).then(function (res) {
      state.meta = res[0];
      state.prices = new Float32Array(res[1]);
      state.nDates = state.meta.dates.length;
      state.meta.items.forEach(function (it) {
        it.sn = (window.WBUtils && WBUtils.toSimp) ? WBUtils.toSimp(it.n) : it.n;
        state.byCode[it.c] = it;
      });
      document.getElementById('asof').textContent = '截至 ' + state.meta.dates[state.nDates - 1] + ' · ' + state.meta.items.length + ' 标的';

      var qCode = new URLSearchParams(window.location.search).get('code');
      if (qCode && state.byCode[qCode.toUpperCase()]) state.curCode = qCode.toUpperCase();
      else if (qCode && state.byCode[qCode]) state.curCode = qCode;

      renderChips();
      runSearch();
    }).catch(function (err) {
      document.getElementById('stockTitle').textContent = '数据加载失败：' + (err && err.message ? err.message : String(err));
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
