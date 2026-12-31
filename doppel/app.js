(function () {
  'use strict';

  var QUICK = ['NVDA', 'AAPL', 'MSFT', 'COST', '00700', '09988', '600519.SH', '300750.SZ'];
  var state = {
    all: [],
    byCode: {},
    curCode: 'NVDA',
    compareCode: null,
    mktMode: 'CROSS',
    secMode: 'ALL'
  };

  function isDark() { return document.documentElement.getAttribute('data-theme') === 'dark'; }
  function getChart(id) {
    var el = document.getElementById(id);
    if (!el || typeof echarts === 'undefined') return null;
    return echarts.getInstanceByDom(el) || echarts.init(el);
  }
  function fmt(v, d) {
    return (v === null || v === undefined || !isFinite(v)) ? '—' : Number(v).toFixed(d === undefined ? 1 : d);
  }

  function renderChips() {
    var box = document.getElementById('quickChips');
    box.innerHTML = QUICK.filter(function (c) { return !!state.byCode[c]; }).map(function (c) {
      var x = state.byCode[c];
      return '<button type="button" class="chip' + (c === state.curCode ? ' on' : '') + '" data-c="' + c + '">' + c + ' ' + x.sn + '</button>';
    }).join('');
    box.querySelectorAll('.chip').forEach(function (b) {
      b.onclick = function () { selectTarget(b.getAttribute('data-c')); };
    });
  }

  function selectTarget(code) {
    if (!state.byCode[code]) return;
    state.curCode = code;
    state.compareCode = null;
    renderChips();
    renderAll();
  }

  function cosineSim(a, b) {
    var dot = 0, na = 0, nb = 0, cnt = 0;
    for (var i = 0; i < a.length; i++) {
      if (a[i] !== null && b[i] !== null) {
        dot += a[i] * b[i];
        na += a[i] * a[i];
        nb += b[i] * b[i];
        cnt++;
      }
    }
    if (cnt < 4 || na < 1e-8 || nb < 1e-8) return null;
    return (dot / (Math.sqrt(na) * Math.sqrt(nb)) + 1) * 50; // map [-1,1] -> [0,100]%
  }

  function computeTwins(target) {
    var list = [];
    state.all.forEach(function (cand) {
      if (cand.c === target.c) return;
      if (state.mktMode === 'CROSS' && cand.m === target.m) return;
      if (state.mktMode !== 'CROSS' && state.mktMode !== 'ALL' && cand.m !== state.mktMode) return;
      var sim = cosineSim(target.vec, cand.vec);
      if (sim === null) return;
      if (state.secMode === 'SAME' && target.s && cand.s && target.s === cand.s) sim = Math.min(99.9, sim + 6);
      var peDisc = (target.pe && cand.pe) ? ((cand.pe / target.pe - 1) * 100) : null;
      list.push({ cand: cand, sim: sim, peDisc: peDisc });
    });
    list.sort(function (a, b) { return b.sim - a.sim; });
    return list.slice(0, 20);
  }

  function renderAll() {
    var target = state.byCode[state.curCode];
    if (!target) return;
    var twins = computeTwins(target);
    if (!twins.length) return;
    var cmp = twins.find(function (t) { return t.cand.c === state.compareCode; }) || twins[0];
    state.compareCode = cmp.cand.c;

    var dark = isDark();
    var ink = dark ? '#cbd5e1' : '#334155';
    var split = dark ? 'rgba(148,163,184,0.16)' : '#eef2f7';

    document.getElementById('stockTitle').textContent = target.sn + ' (' + target.c + ')';
    document.getElementById('stockMeta').innerHTML =
      '<span>市场: <b>' + target.m + '</b></span>' +
      '<span>行业: <b>' + (target.s || '—') + '</b></span>' +
      '<span>P/E: <b>' + fmt(target.pe, 1) + 'x</b></span>' +
      '<span>ROE: <b>' + fmt(target.roe, 1) + '%</b></span>' +
      '<span>毛利率: <b>' + fmt(target.gm, 1) + '%</b></span>';
    document.getElementById('stockLinks').innerHTML =
      '<a class="slink" href="../des/?code=' + encodeURIComponent(target.c) + '">DES 全景</a>' +
      '<a class="slink" href="../rv/?code=' + encodeURIComponent(target.c) + '">RV 可比估值</a>' +
      '<a class="slink" href="../twin/?code=' + encodeURIComponent(target.c) + '">TWIN K线孪生</a>';

    var cheapBest = twins.filter(function (t) { return t.peDisc !== null && t.peDisc < -15; })[0];
    var kpis = [
      { l: '头号灵魂替身', v: twins[0].cand.c, s: twins[0].cand.sn + ' [' + twins[0].cand.m + ']' },
      { l: '头号 DNA 相似度', v: twins[0].sim.toFixed(1) + '%', s: '8 维财务+宏观余弦匹配', col: '#2b5f8a' },
      { l: '当前对比替身', v: cmp.cand.c, s: cmp.cand.sn + ' · 相似 ' + cmp.sim.toFixed(1) + '%' },
      { l: '对比替身 PE 折溢价', v: cmp.peDisc !== null ? ((cmp.peDisc >= 0 ? '+' : '') + cmp.peDisc.toFixed(1) + '%') : '—', s: '替身 ' + fmt(cmp.cand.pe, 1) + 'x vs 目标 ' + fmt(target.pe, 1) + 'x', col: (cmp.peDisc || 0) < 0 ? '#1f8a5f' : '#c8322b' },
      { l: '最具性价比折价平替', v: cheapBest ? cheapBest.cand.c : '—', s: cheapBest ? (cheapBest.cand.sn + ' (' + cheapBest.peDisc.toFixed(0) + '%折价)') : '暂无 >15% 折价平替', col: '#1f8a5f' },
      { l: '有效候选池', v: state.all.length + ' 股', s: 'A / HK / US 跨市场库' }
    ];
    document.getElementById('kpiGrid').innerHTML = kpis.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    // Chart 1: 6-dim percentile radar
    document.getElementById('radarTitle').textContent = target.sn + ' (' + target.c + ') vs ' + cmp.cand.sn + ' (' + cmp.cand.c + ') · 6 维分位对比';
    var chR = getChart('chartRadar');
    if (chR) {
      chR.setOption({
        backgroundColor: 'transparent',
        legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
        tooltip: { trigger: 'item' },
        radar: {
          radius: '66%',
          center: ['50%', '54%'],
          indicator: [
            { name: 'P/E 分位', max: 100 },
            { name: 'P/B 分位', max: 100 },
            { name: 'ROE 分位', max: 100 },
            { name: '毛利率分位', max: 100 },
            { name: '营收增速分位', max: 100 },
            { name: '股息率分位', max: 100 }
          ],
          axisName: { color: ink, fontSize: 11 },
          splitLine: { lineStyle: { color: split } },
          axisLine: { lineStyle: { color: split } }
        },
        series: [{
          type: 'radar',
          data: [
            { value: target.pct6, name: target.c + ' ' + target.sn, lineStyle: { width: 2.4, color: '#2b5f8a' }, itemStyle: { color: '#2b5f8a' }, areaStyle: { color: 'rgba(43,95,138,0.18)' } },
            { value: cmp.cand.pct6, name: cmp.cand.c + ' ' + cmp.cand.sn, lineStyle: { width: 2.4, color: '#1f8a5f' }, itemStyle: { color: '#1f8a5f' }, areaStyle: { color: 'rgba(31,138,95,0.18)' } }
          ]
        }]
      }, true);
    }

    // Chart 2: Similarity vs PE Discount scatter
    var chB = getChart('chartBubble');
    if (chB) {
      var pts = twins.slice(0, 15).filter(function (t) { return t.peDisc !== null && t.peDisc > -95 && t.peDisc < 250; });
      var mktCol = { US: '#2b5f8a', HK: '#1f8a5f', A: '#c8322b' };
      chB.setOption({
        backgroundColor: 'transparent',
        tooltip: {
          trigger: 'item',
          formatter: function (p) {
            var t = p.data && p.data.twin;
            if (!t) return '';
            return '<b>' + t.cand.sn + ' (' + t.cand.c + ')</b> [' + t.cand.m + ']<br/>' +
              'DNA 相似度: <b>' + t.sim.toFixed(1) + '%</b><br/>' +
              'P/E: <b>' + fmt(t.cand.pe, 1) + 'x</b>（较目标 ' + (t.peDisc >= 0 ? '+' : '') + t.peDisc.toFixed(1) + '%）<br/>' +
              'ROE: ' + fmt(t.cand.roe, 1) + '% · 毛利率: ' + fmt(t.cand.gm, 1) + '%';
          }
        },
        grid: { left: 50, right: 24, top: 24, bottom: 38 },
        xAxis: { type: 'value', name: '相对目标 P/E 折溢价 (%)', nameLocation: 'middle', nameGap: 22, axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}%' }, splitLine: { lineStyle: { color: split } } },
        yAxis: { type: 'value', name: 'DNA 相似度 (%)', scale: true, axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}%' }, splitLine: { lineStyle: { color: split } } },
        series: [{
          type: 'scatter',
          data: pts.map(function (t) {
            var isSel = t.cand.c === state.compareCode;
            return {
              value: [+t.peDisc.toFixed(1), +t.sim.toFixed(1)],
              twin: t,
              symbolSize: isSel ? 18 : 12,
              itemStyle: { color: mktCol[t.cand.m] || '#64748b', borderColor: isSel ? (dark ? '#fff' : '#0f172a') : 'transparent', borderWidth: isSel ? 2.2 : 0 }
            };
          }),
          labelLayout: { hideOverlap: true },
          label: { show: true, position: 'top', fontSize: 10, color: ink, formatter: function (p) { return p.data.twin.cand.c; } },
          markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: '#94a3b8' }, data: [{ xAxis: 0, label: { formatter: '等估值线', fontSize: 10 } }] }
        }]
      }, true);
      chB.off('click');
      chB.on('click', function (p) {
        if (p.data && p.data.twin) { state.compareCode = p.data.twin.cand.c; renderAll(); }
      });
    }

    // Table
    var tbody = document.querySelector('#dopTable tbody');
    if (tbody) {
      tbody.innerHTML = twins.map(function (t, i) {
        var c = t.cand;
        var discTxt = t.peDisc !== null ? ((t.peDisc >= 0 ? '+' : '') + t.peDisc.toFixed(1) + '%') : '—';
        var discCol = t.peDisc !== null ? (t.peDisc < 0 ? '#1f8a5f' : '#c8322b') : 'var(--ink3)';
        return '<tr data-c="' + c.c + '" class="' + (c.c === state.compareCode ? 'act-row' : '') + '">' +
          '<td>' + (i + 1) + '</td>' +
          '<td><b>' + c.c + '</b> <span style="color:var(--ink3)">' + c.sn + '</span></td>' +
          '<td>' + c.m + '</td>' +
          '<td>' + (c.s || '—') + '</td>' +
          '<td><b>' + t.sim.toFixed(1) + '%</b></td>' +
          '<td>' + fmt(c.pe, 1) + 'x</td>' +
          '<td style="color:' + discCol + ';font-weight:700">' + discTxt + '</td>' +
          '<td>' + fmt(c.pb, 2) + 'x</td>' +
          '<td>' + fmt(c.roe, 1) + '%</td>' +
          '<td>' + fmt(c.gm, 1) + '%</td>' +
          '<td>' + fmt(c.rev_g, 1) + '%</td>' +
          '<td>' + fmt(c.dy, 2) + '%</td>' +
          '<td><a class="slink" href="../des/?code=' + encodeURIComponent(c.c) + '" target="_blank" onclick="event.stopPropagation()">DES</a></td>' +
        '</tr>';
      }).join('');
      tbody.querySelectorAll('tr').forEach(function (tr) {
        tr.onclick = function () { state.compareCode = tr.getAttribute('data-c'); renderAll(); };
      });
    }
  }

  function bindEvents() {
    var inp = document.getElementById('stockSearch');
    var dd = document.getElementById('searchDd');
    inp.oninput = function () {
      var q = inp.value.trim().toLowerCase();
      if (!q) { dd.classList.remove('open'); return; }
      var hits = state.all.filter(function (x) {
        return x.c.toLowerCase().indexOf(q) !== -1 || x.sn.toLowerCase().indexOf(q) !== -1;
      }).slice(0, 12);
      if (!hits.length) { dd.classList.remove('open'); return; }
      dd.innerHTML = hits.map(function (x) {
        return '<div class="dd-item" data-c="' + x.c + '"><span class="dd-code">' + x.c + '</span><span class="dd-mkt">' + x.m + '</span><span>' + x.sn + '</span><span class="dd-sec">' + (x.s || '') + '</span></div>';
      }).join('');
      dd.classList.add('open');
      dd.querySelectorAll('.dd-item').forEach(function (it) {
        it.onclick = function () { dd.classList.remove('open'); inp.value = ''; selectTarget(it.getAttribute('data-c')); };
      });
    };
    document.addEventListener('click', function (e) { if (!e.target.closest('.search-wrap')) dd.classList.remove('open'); });
    document.querySelectorAll('#mktBar .pill').forEach(function (b) {
      b.onclick = function () {
        document.querySelectorAll('#mktBar .pill').forEach(function (x) { x.classList.toggle('on', x === b); });
        state.mktMode = b.getAttribute('data-m');
        state.compareCode = null;
        renderAll();
      };
    });
    document.querySelectorAll('#secBar .pill').forEach(function (b) {
      b.onclick = function () {
        document.querySelectorAll('#secBar .pill').forEach(function (x) { x.classList.toggle('on', x === b); });
        state.secMode = b.getAttribute('data-s');
        state.compareCode = null;
        renderAll();
      };
    });
    window.addEventListener('desk-theme-change', renderAll);
    window.addEventListener('desk-updown-change', renderAll);
    window.addEventListener('hkdesk:colormode', renderAll);
  }

  function init() {
    bindEvents();
    Promise.all([
      WBFetch.fetchJSON(['../rv/data/rv_snapshot.json', '/tools/rv/data/rv_snapshot.json']),
      WBFetch.fetchJSON(['../macro/data/macro_data.json', '/tools/macro/data/macro_data.json'])
    ]).then(function (res) {
      var rv = res[0], mac = res[1];
      var macMap = {};
      (mac.stocks || []).forEach(function (s) { macMap[s.c] = s.b || []; });

      var raw = (rv.items || []).map(function (x) {
        var pe = (x.pe_ntm && x.pe_ntm > 0) ? x.pe_ntm : ((x.pe_ttm && x.pe_ttm > 0) ? x.pe_ttm : null);
        var mb = macMap[x.c] || [];
        return {
          c: x.c, m: x.m, s: x.s,
          sn: (window.WBUtils && WBUtils.toSimp) ? WBUtils.toSimp(x.n) : x.n,
          pe: pe, pb: (x.pb && x.pb > 0) ? x.pb : null,
          roe: x.roe, gm: x.gm, rev_g: x.rev_g, dy: x.dy,
          raw8: [
            pe ? Math.log(pe) : null,
            (x.pb && x.pb > 0) ? Math.log(x.pb) : null,
            typeof x.roe === 'number' ? x.roe : null,
            typeof x.gm === 'number' ? x.gm : null,
            typeof x.rev_g === 'number' ? x.rev_g : null,
            typeof x.dy === 'number' ? x.dy : null,
            typeof mb[0] === 'number' ? mb[0] : null,
            typeof mb[1] === 'number' ? mb[1] : null
          ]
        };
      });

      // Compute universe z-scores & 6-dim percentile ranks
      var stats = [];
      var sorted6 = [[], [], [], [], [], []];
      for (var d = 0; d < 8; d++) {
        var vals = raw.map(function (r) { return r.raw8[d]; }).filter(function (v) { return v !== null && isFinite(v); });
        var mean = vals.reduce(function (a, b) { return a + b; }, 0) / Math.max(1, vals.length);
        var sd = Math.sqrt(vals.reduce(function (a, b) { return a + (b - mean) * (b - mean); }, 0) / Math.max(1, vals.length)) || 1;
        stats.push({ mean: mean, sd: sd });
        if (d < 6) sorted6[d] = vals.slice().sort(function (a, b) { return a - b; });
      }
      function pctRank(arr, v) {
        if (v === null || !arr.length) return 50;
        var lo = 0, hi = arr.length - 1;
        while (lo < hi) {
          var mid = (lo + hi) >> 1;
          if (arr[mid] < v) lo = mid + 1; else hi = mid;
        }
        return Math.round(lo / arr.length * 100);
      }

      raw.forEach(function (r) {
        r.vec = r.raw8.map(function (v, d) {
          if (v === null || !isFinite(v)) return null;
          var z = (v - stats[d].mean) / stats[d].sd;
          return Math.max(-3, Math.min(3, z));
        });
        r.pct6 = [0, 1, 2, 3, 4, 5].map(function (d) { return pctRank(sorted6[d], r.raw8[d]); });
        state.byCode[r.c] = r;
      });
      state.all = raw;
      document.getElementById('asof').textContent = '截至 ' + (rv.asof_date || '—') + ' · ' + raw.length + ' 股 DNA';

      var qCode = new URLSearchParams(window.location.search).get('code');
      if (qCode && state.byCode[qCode.toUpperCase()]) state.curCode = qCode.toUpperCase();
      else if (qCode && state.byCode[qCode]) state.curCode = qCode;

      renderChips();
      renderAll();
    }).catch(function (err) {
      document.getElementById('stockTitle').textContent = '数据加载失败：' + (err && err.message ? err.message : String(err));
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
