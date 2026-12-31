(function () {
  'use strict';

  var QUICK = ['NVDA', 'AAPL', '00700', '09988', '600519.SH', '300750.SZ', '^GSPC', '^HSI', '000300.SH'];
  var BASE_W = 1000;
  var state = {
    meta: null,
    prices: null,
    pes: null,
    nDates: 0,
    byCode: {},
    curCode: '00700',
    years: 5,
    dipPct: 10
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
  function fmtSgn(v) { return (v >= 0 ? '+' : '') + v.toFixed(1) + '%'; }
  function fmtMoney(v) { return v.toLocaleString('en-US', { maximumFractionDigits: 0 }); }

  function renderChips() {
    var box = document.getElementById('quickChips');
    box.innerHTML = QUICK.filter(function (c) { return !!state.byCode[c]; }).map(function (c) {
      var x = state.byCode[c];
      return '<button type="button" class="chip' + (c === state.curCode ? ' on' : '') + '" data-c="' + c + '">' + c + ' ' + x.sn + '</button>';
    }).join('');
    box.querySelectorAll('.chip').forEach(function (b) {
      b.onclick = function () { selectStock(b.getAttribute('data-c')); };
    });
  }

  function selectStock(code) {
    if (!state.byCode[code]) return;
    state.curCode = code;
    renderChips();
    renderAll();
  }

  function simStrategy(pxs, multFn) {
    var cost = 0, shares = 0, peakRoi = -999, mdd = 0;
    var rois = [];
    for (var i = 0; i < pxs.length; i++) {
      var p = pxs[i];
      var m = multFn(i, p);
      if (m > 0) {
        cost += BASE_W * m;
        shares += (BASE_W * m) / p;
      }
      var val = shares * p;
      var roi = cost > 0 ? (val / cost - 1) * 100 : 0;
      rois.push(+roi.toFixed(2));
      var nav = 1 + roi / 100;
      if (nav > peakRoi) peakRoi = nav;
      var dd = (nav / peakRoi - 1) * 100;
      if (dd < mdd) mdd = dd;
    }
    var endVal = shares * pxs[pxs.length - 1];
    var avgCost = shares > 0 ? cost / shares : 0;
    return { cost: cost, endVal: endVal, roi: (endVal / cost - 1) * 100, profit: endVal - cost, mdd: mdd, avgCost: avgCost, rois: rois };
  }

  function renderAll() {
    if (!state.meta || !state.prices) return;
    var it = state.byCode[state.curCode];
    if (!it) return;
    var D = state.nDates, off = it.i * D;
    var wantW = Math.min(D, state.years * 52);
    var dates = [], pxs = [], peArr = [];
    for (var j = D - wantW; j < D; j++) {
      var p = state.prices[off + j];
      if (p > 0 && isFinite(p)) {
        dates.push(state.meta.dates[j]);
        pxs.push(p);
        var pe = state.pes ? state.pes[off + j] : NaN;
        peArr.push(pe > 0 && pe < 500 ? pe : null);
      }
    }
    if (pxs.length < 12) return;

    var hasPE = peArr.filter(function (v) { return v !== null; }).length >= Math.floor(pxs.length * 0.4);
    var nW = pxs.length;

    // 1. Lump Sum (equal total capital = nW * BASE_W invested on day 0)
    var sLump = simStrategy(pxs, function (i) { return i === 0 ? nW : 0; });
    // 2. Weekly DCA
    var sDca = simStrategy(pxs, function () { return 1; });
    // 3. Valuation-aware DCA (2x when PE <= expanding median, 0.5x when > median; fallback to 52W MA)
    var seenPE = [];
    var sVal = simStrategy(pxs, function (i, p) {
      if (hasPE) {
        if (peArr[i] !== null) seenPE.push(peArr[i]);
        if (seenPE.length < 8 || peArr[i] === null) return 1;
        var sr = seenPE.slice().sort(function (a, b) { return a - b; });
        var med = sr[Math.floor(sr.length / 2)];
        return peArr[i] <= med ? 2.0 : 0.5;
      } else {
        var win = pxs.slice(Math.max(0, i - 51), i + 1);
        var ma = win.reduce(function (a, b) { return a + b; }, 0) / win.length;
        return p <= ma ? 2.0 : 0.5;
      }
    });
    // 4. Dip Buyer (2x when drawdown from running peak <= -dipPct%)
    var runPeak = pxs[0];
    var sDip = simStrategy(pxs, function (i, p) {
      if (p > runPeak) runPeak = p;
      var dd = (p / runPeak - 1) * 100;
      return dd <= -state.dipPct ? 2.0 : 1.0;
    });

    // Timing Regret Counterfactuals (Buy & Hold missing best/worst N weeks)
    var wRets = [];
    for (var k = 1; k < pxs.length; k++) wRets.push(pxs[k] / pxs[k - 1] - 1);
    var sortedR = wRets.slice().sort(function (a, b) { return a - b; });
    function compSkip(skipBest, skipWorst) {
      var arr = sortedR.slice(skipWorst, sortedR.length - skipBest);
      var v = 1;
      arr.forEach(function (r) { v *= (1 + r); });
      return (v - 1) * 100;
    }
    var regRows = [
      { l: '避开最差 10 周', v: compSkip(0, 10) },
      { l: '避开最差 5 周', v: compSkip(0, 5) },
      { l: '避开最差 3 周', v: compSkip(0, 3) },
      { l: '满仓不动', v: sLump.roi },
      { l: '错过最好 3 周', v: compSkip(3, 0) },
      { l: '错过最好 5 周', v: compSkip(5, 0) },
      { l: '错过最好 10 周', v: compSkip(10, 0) }
    ];

    var ud = upDown(), dark = isDark();
    var ink = dark ? '#cbd5e1' : '#334155';
    var split = dark ? 'rgba(148,163,184,0.16)' : '#eef2f7';
    var lastPx = pxs[pxs.length - 1];

    document.getElementById('stockTitle').textContent = it.sn + ' (' + it.c + ')';
    document.getElementById('stockMeta').innerHTML =
      '<span>区间: <b>' + dates[0] + ' ~ ' + dates[dates.length - 1] + ' (' + nW + '周)</b></span>' +
      '<span>最新价: <b>' + lastPx.toFixed(2) + '</b></span>' +
      '<span>智能定投触发源: <b>' + (hasPE ? '历史滚动 PE 中位数' : '52W 均线乖离率') + '</b></span>';
    document.getElementById('stockLinks').innerHTML =
      '<a class="slink" href="../des/?code=' + encodeURIComponent(it.c) + '">DES 全景</a>' +
      '<a class="slink" href="../pebd/?code=' + encodeURIComponent(it.c) + '">PEBD 估值河道</a>' +
      '<a class="slink" href="../twin/?code=' + encodeURIComponent(it.c) + '">TWIN K线孪生</a>';

    var strats = [
      { name: '一次性梭哈 (Lump Sum)', rule: '首周满仓买入持有', s: sLump, col: '#64748b' },
      { name: '每周无脑定投 (DCA)', rule: '每周等额买入 1.0x', s: sDca, col: '#2b5f8a' },
      { name: hasPE ? '低 PE 智能定投' : '均线智能定投', rule: hasPE ? 'PE≤中位买2x，高估买0.5x' : '价≤52W均线买2x，高于买0.5x', s: sVal, col: '#1f8a5f' },
      { name: '回撤加仓法 (Dip -' + state.dipPct + '%)', rule: '距前高跌≥' + state.dipPct + '%买2x，其余1x', s: sDip, col: '#d97706' }
    ];
    var bestS = strats.reduce(function (a, b) { return b.s.roi > a.s.roi ? b : a; }, strats[0]);
    var valAlpha = sVal.roi - sDca.roi;
    var miss5Drop = regRows[5].v - sLump.roi;

    var kpis = [
      { l: '最优策略冠军', v: bestS.name.split(' ')[0], s: '总收益 ' + fmtSgn(bestS.s.roi), col: bestS.s.roi >= 0 ? ud.up : ud.dn },
      { l: '一次性梭哈总收益', v: fmtSgn(sLump.roi), s: '最大回撤 ' + sLump.mdd.toFixed(1) + '%', col: sLump.roi >= 0 ? ud.up : ud.dn },
      { l: '每周无脑定投收益', v: fmtSgn(sDca.roi), s: '均价 ' + sDca.avgCost.toFixed(2) + ' vs 现价 ' + lastPx.toFixed(2), col: sDca.roi >= 0 ? ud.up : ud.dn },
      { l: '估值智能定投收益', v: fmtSgn(sVal.roi), s: '较无脑定投 ' + fmtSgn(valAlpha), col: sVal.roi >= 0 ? ud.up : ud.dn },
      { l: '回撤加仓法收益', v: fmtSgn(sDip.roi), s: '最大回撤 ' + sDip.mdd.toFixed(1) + '%', col: sDip.roi >= 0 ? ud.up : ud.dn },
      { l: '错过最好 5 周代价', v: fmtSgn(miss5Drop), s: '满仓 ' + fmtSgn(sLump.roi) + ' → ' + fmtSgn(regRows[5].v), col: ud.dn }
    ];
    document.getElementById('kpiGrid').innerHTML = kpis.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    var chN = getChart('chartNav');
    if (chN) {
      chN.setOption({
        backgroundColor: 'transparent',
        legend: { top: 0, type: 'scroll', textStyle: { color: ink, fontSize: 11 } },
        tooltip: { trigger: 'axis' },
        grid: { left: 50, right: 20, top: 40, bottom: 30 },
        xAxis: { type: 'category', data: dates, axisLabel: { color: ink, fontSize: 10.5 } },
        yAxis: { type: 'value', scale: true, axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}%' }, splitLine: { lineStyle: { color: split } } },
        series: strats.map(function (st) {
          return { name: st.name, type: 'line', data: st.s.rois, showSymbol: false, lineStyle: { width: 2.2, color: st.col }, itemStyle: { color: st.col } };
        })
      }, true);
    }

    var chR = getChart('chartRegret');
    if (chR) {
      chR.setOption({
        backgroundColor: 'transparent',
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
        grid: { left: 12, right: 56, top: 14, bottom: 26, containLabel: true },
        xAxis: { type: 'value', axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}%' }, splitLine: { lineStyle: { color: split } } },
        yAxis: { type: 'category', data: regRows.map(function (r) { return r.l; }), axisLabel: { color: ink, fontSize: 11 } },
        series: [{
          type: 'bar',
          barMaxWidth: 22,
          data: regRows.map(function (r, idx) {
            var col = idx === 3 ? '#2b5f8a' : (r.v >= sLump.roi ? ud.up : ud.dn);
            return { value: +r.v.toFixed(1), itemStyle: { color: col, borderRadius: 4 } };
          }),
          label: { show: true, position: 'right', fontSize: 10.5, color: ink, formatter: function (p) { return fmtSgn(p.value); } }
        }]
      }, true);
    }

    var tbody = document.querySelector('#wiTable tbody');
    if (tbody) {
      tbody.innerHTML = strats.map(function (st) {
        var s = st.s;
        var margin = (lastPx / s.avgCost - 1) * 100;
        return '<tr>' +
          '<td><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:' + st.col + ';margin-right:6px"></span><b>' + st.name + '</b></td>' +
          '<td style="color:var(--ink3)">' + st.rule + '</td>' +
          '<td>' + fmtMoney(s.cost) + '</td>' +
          '<td><b>' + fmtMoney(s.endVal) + '</b></td>' +
          '<td style="color:' + (s.roi >= 0 ? ud.up : ud.dn) + ';font-weight:700">' + fmtSgn(s.roi) + '</td>' +
          '<td style="color:' + (s.profit >= 0 ? ud.up : ud.dn) + '">' + (s.profit >= 0 ? '+' : '') + fmtMoney(s.profit) + '</td>' +
          '<td style="color:' + ud.dn + '">' + s.mdd.toFixed(1) + '%</td>' +
          '<td>' + s.avgCost.toFixed(2) + '</td>' +
          '<td style="color:' + (margin >= 0 ? ud.up : ud.dn) + '">' + fmtSgn(margin) + '</td>' +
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
    document.querySelectorAll('#horBar .pill').forEach(function (b) {
      b.onclick = function () {
        document.querySelectorAll('#horBar .pill').forEach(function (x) { x.classList.toggle('on', x === b); });
        state.years = Number(b.getAttribute('data-y'));
        renderAll();
      };
    });
    document.querySelectorAll('#dipBar .pill').forEach(function (b) {
      b.onclick = function () {
        document.querySelectorAll('#dipBar .pill').forEach(function (x) { x.classList.toggle('on', x === b); });
        state.dipPct = Number(b.getAttribute('data-d'));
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
      WBFetch.fetchJSON(['../hs/data/hs_meta.json', '/tools/hs/data/hs_meta.json']),
      fetch('../hs/data/hs_prices.bin').then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); }),
      fetch('../hs/data/hs_pe.bin').then(function (r) { return r.ok ? r.arrayBuffer() : null; }).catch(function () { return null; })
    ]).then(function (res) {
      state.meta = res[0];
      state.prices = new Float32Array(res[1]);
      state.pes = res[2] ? new Float32Array(res[2]) : null;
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
      renderAll();
    }).catch(function (err) {
      document.getElementById('stockTitle').textContent = '数据加载失败：' + (err && err.message ? err.message : String(err));
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
