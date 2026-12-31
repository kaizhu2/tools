(function () {
  'use strict';

  var STORAGE_KEY = 'wbtools_quiz_stats_v1';
  var WIN = 26, FWD = 13;
  var state = {
    meta: null,
    prices: null,
    pes: null,
    nDates: 0,
    mkt: 'ALL',
    round: null,
    revealed: false,
    history: []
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

  function loadHistory() {
    try {
      var raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
      if (Array.isArray(raw)) state.history = raw;
    } catch (e) { state.history = []; }
  }
  function saveHistory() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state.history.slice(-100))); } catch (e) {}
  }

  function pickRound() {
    if (!state.meta || !state.prices) return;
    var items = state.meta.items.filter(function (it) {
      if (it.m === 'IDX') return false;
      if (state.mkt !== 'ALL' && it.m !== state.mkt) return false;
      return true;
    });
    if (!items.length) return;
    var D = state.nDates;
    var chosen = null;
    for (var attempt = 0; attempt < 250; attempt++) {
      var it = items[Math.floor(Math.random() * items.length)];
      var s = 10 + Math.floor(Math.random() * Math.max(1, D - WIN - FWD - 15));
      var off = it.i * D;
      var arr = [];
      var ok = true;
      for (var j = 0; j < WIN + FWD; j++) {
        var v = state.prices[off + s + j];
        if (!(v > 0 && isFinite(v))) { ok = false; break; }
        arr.push(v);
      }
      if (!ok) continue;
      // Compute clues at T0 = WIN - 1
      var pre = arr.slice(0, WIN);
      var p0 = pre[0], pT0 = pre[WIN - 1], pEnd = arr[WIN + FWD - 1];
      var r6m = (pT0 / p0 - 1) * 100;
      var peak = Math.max.apply(null, pre);
      var dd = (pT0 / peak - 1) * 100;
      var logR = [];
      for (var k = 1; k < pre.length; k++) logR.push(Math.log(pre[k] / pre[k - 1]));
      var meanR = logR.reduce(function (a, b) { return a + b; }, 0) / logR.length;
      var vol = Math.sqrt(logR.reduce(function (a, b) { return a + (b - meanR) * (b - meanR); }, 0) / Math.max(1, logR.length - 1)) * Math.sqrt(52) * 100;
      var curPE = state.pes ? state.pes[off + s + WIN - 1] : NaN;
      if (!(curPE > 0 && curPE < 300)) curPE = null;

      // Normalize entire path to 100 at W1
      var normAll = arr.map(function (v) { return +(v / p0 * 100).toFixed(2); });
      var ma10 = normAll.map(function (_, idx) {
        if (idx < 9) return null;
        var sum = 0;
        for (var m = idx - 9; m <= idx; m++) sum += normAll[m];
        return +(sum / 10).toFixed(2);
      });

      chosen = {
        it: it, s: s,
        dt0: state.meta.dates[s],
        dtT0: state.meta.dates[s + WIN - 1],
        dtEnd: state.meta.dates[s + WIN + FWD - 1],
        r6m: r6m, dd: dd, vol: vol, curPE: curPE,
        fwd3m: (pEnd / pT0 - 1) * 100,
        normAll: normAll, ma10: ma10
      };
      break;
    }
    if (!chosen) return;
    state.round = chosen;
    state.revealed = false;
    renderRound();
  }

  function renderRound() {
    var r = state.round;
    if (!r) return;
    var ud = upDown(), dark = isDark();
    var ink = dark ? '#cbd5e1' : '#334155';
    var split = dark ? 'rgba(148,163,184,0.16)' : '#eef2f7';
    var nIdx = state.history.length + (state.revealed ? 0 : 1);

    document.getElementById('roundTitle').textContent = state.revealed
      ? ('第 ' + nIdx + ' 题揭晓：' + r.it.sn + ' (' + r.it.c + ') · ' + r.dt0 + ' ~ ' + r.dtEnd)
      : ('第 ' + nIdx + ' 题 · 匿名 26 周真实走势，判断未来 13 周（3M）方向');

    var clues = [
      { l: '所属市场', v: r.it.m, s: '代码与日期已隐藏' },
      { l: '所属行业', v: r.it.s || '综合', s: '行业属性线索' },
      { l: '前期 6M 涨跌', v: fmtSgn(r.r6m), s: r.r6m > 15 ? '强势动量形态' : (r.r6m < -15 ? '深度超跌形态' : '区间震荡形态'), col: r.r6m >= 0 ? ud.up : ud.dn },
      { l: '距 6M 高点回撤', v: r.dd.toFixed(1) + '%', s: '当前相对位置' },
      { l: '6M 年化波动率', v: r.vol.toFixed(1) + '%', s: r.vol > 45 ? '高弹性标的' : '稳健波动标的' },
      { l: '当时 P/E 估值', v: r.curPE ? r.curPE.toFixed(1) + 'x' : '无 PE', s: 'T0 时点真实估值' }
    ];
    document.getElementById('clueGrid').innerHTML = clues.map(function (c) {
      return '<div class="clue"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    var xLbls = [];
    for (var i = 0; i < WIN; i++) xLbls.push(state.revealed ? state.meta.dates[r.s + i].slice(2) : ('W' + (i + 1)));
    for (var f = 0; f < FWD; f++) xLbls.push(state.revealed ? state.meta.dates[r.s + WIN + f].slice(2) : ('+W' + (f + 1)));

    var preData = r.normAll.slice(0, WIN).concat(new Array(FWD).fill(null));
    var maData = r.ma10.slice(0, WIN).concat(new Array(FWD).fill(null));
    var fwdData = new Array(WIN - 1).fill(null).concat(r.normAll.slice(WIN - 1));

    var series = [
      {
        name: '已知 26 周走势',
        type: 'line',
        data: preData,
        showSymbol: false,
        lineStyle: { width: 2.6, color: dark ? '#f8fafc' : '#0f172a' },
        itemStyle: { color: dark ? '#f8fafc' : '#0f172a' },
        markLine: {
          silent: true, symbol: 'none',
          lineStyle: { type: 'dashed', color: '#3b82f6', width: 1.5 },
          data: [{ xAxis: WIN - 1, label: { formatter: '决策点 T0', color: '#3b82f6', fontSize: 10.5 } }]
        }
      },
      {
        name: '10W 均线',
        type: 'line',
        data: maData,
        showSymbol: false,
        lineStyle: { width: 1.5, type: 'dashed', color: '#f59e0b' },
        itemStyle: { color: '#f59e0b' }
      }
    ];
    if (state.revealed) {
      var fCol = r.fwd3m >= 0 ? ud.up : ud.dn;
      series.push({
        name: '真实后续 +13W (' + fmtSgn(r.fwd3m) + ')',
        type: 'line',
        data: fwdData,
        showSymbol: false,
        lineStyle: { width: 3.2, color: fCol },
        itemStyle: { color: fCol },
        areaStyle: { color: r.fwd3m >= 0 ? 'rgba(18,135,74,0.12)' : 'rgba(200,50,43,0.12)' }
      });
    }

    var ch = getChart('chartBlind');
    if (ch) {
      ch.setOption({
        backgroundColor: 'transparent',
        legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
        tooltip: { trigger: 'axis' },
        grid: { left: 48, right: 20, top: 38, bottom: 28 },
        xAxis: { type: 'category', data: xLbls, axisLabel: { color: ink, fontSize: 10.5 } },
        yAxis: { type: 'value', scale: true, name: 'W1=100', axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
        series: series
      }, true);
    }

    document.getElementById('btnLong').disabled = state.revealed;
    document.getElementById('btnFlat').disabled = state.revealed;
    document.getElementById('btnShort').disabled = state.revealed;
    document.getElementById('btnNext').style.display = state.revealed ? 'inline-block' : 'none';
    if (!state.revealed) document.getElementById('revealBox').style.display = 'none';
  }

  function submitChoice(dir) {
    if (state.revealed || !state.round) return;
    var r = state.round;
    var ud = upDown();
    state.revealed = true;
    var pnl = dir === 1 ? r.fwd3m : (dir === -1 ? -r.fwd3m : 0);
    var dirTxt = dir === 1 ? '做多' : (dir === -1 ? '做空' : '观望');
    var hit = dir === 0 ? (Math.abs(r.fwd3m) < 5) : (pnl > 0);

    state.history.push({
      c: r.it.c, n: r.it.sn, m: r.it.m, dtT0: r.dtT0,
      dir: dir, dirTxt: dirTxt, fwd3m: +r.fwd3m.toFixed(1), pnl: +pnl.toFixed(1),
      r6m: +r.r6m.toFixed(1), pe: r.curPE ? +r.curPE.toFixed(1) : null, hit: hit
    });
    saveHistory();

    var box = document.getElementById('revealBox');
    box.style.display = 'flex';
    box.innerHTML =
      '<span>揭晓答案：<b>' + r.it.sn + ' (' + r.it.c + ')</b> [' + r.dtT0 + ' → ' + r.dtEnd + ']</span>' +
      '<span>真实 3M 涨跌：<b style="color:' + (r.fwd3m >= 0 ? ud.up : ud.dn) + '">' + fmtSgn(r.fwd3m) + '</b></span>' +
      '<span>你的操作：<b>' + dirTxt + '</b> · 本次盈亏：<b style="color:' + (pnl >= 0 ? ud.up : ud.dn) + '">' + fmtSgn(pnl) + '</b></span>' +
      '<a class="slink" href="../des/?code=' + encodeURIComponent(r.it.c) + '" target="_blank">去 DES 看该公司 →</a>';

    renderRound();
    renderStats();
  }

  function renderStats() {
    var ud = upDown(), dark = isDark();
    var ink = dark ? '#cbd5e1' : '#334155';
    var split = dark ? 'rgba(148,163,184,0.16)' : '#eef2f7';
    var h = state.history;
    var active = h.filter(function (x) { return x.dir !== 0; });
    var wins = active.filter(function (x) { return x.pnl > 0; }).length;
    var winRate = active.length ? (wins / active.length * 100) : 0;
    var eq = [100];
    var nav = 100;
    h.forEach(function (x) {
      nav = nav * (1 + Math.max(-50, Math.min(100, x.pnl)) / 100);
      eq.push(+nav.toFixed(2));
    });
    var avgPnl = active.length ? active.reduce(function (a, b) { return a + b.pnl; }, 0) / active.length : 0;

    // Style diagnosis
    var diag = '完成 3 题以上自动生成行为金融风格诊断';
    if (active.length >= 3) {
      var dipBuys = active.filter(function (x) { return x.dir === 1 && x.r6m < -10; });
      var momBuys = active.filter(function (x) { return x.dir === 1 && x.r6m > 10; });
      if (dipBuys.length > momBuys.length) {
        var dw = dipBuys.filter(function (x) { return x.pnl > 0; }).length / dipBuys.length * 100;
        diag = '行为画像：偏爱左侧抄底超跌股（占比 ' + Math.round(dipBuys.length / active.length * 100) + '%，抄底胜率 ' + dw.toFixed(0) + '%）';
      } else if (momBuys.length > dipBuys.length) {
        var mw = momBuys.filter(function (x) { return x.pnl > 0; }).length / momBuys.length * 100;
        diag = '行为画像：偏爱右侧顺势追强（占比 ' + Math.round(momBuys.length / active.length * 100) + '%，顺势胜率 ' + mw.toFixed(0) + '%）';
      } else {
        diag = '行为画像：多空均衡型选手（胜率 ' + winRate.toFixed(0) + '%，单笔均盈亏 ' + fmtSgn(avgPnl) + '）';
      }
    }
    document.getElementById('styleDiag').textContent = diag;

    var kpis = [
      { l: '累计作答题数', v: h.length + ' 题', s: '出手 ' + active.length + ' 次 · 观望 ' + (h.length - active.length) + ' 次' },
      { l: '出手方向胜率', v: active.length ? winRate.toFixed(1) + '%' : '—', s: wins + ' 胜 / ' + (active.length - wins) + ' 负', col: winRate >= 50 ? ud.up : (active.length ? ud.dn : 'var(--ink)') },
      { l: '模拟累计净值', v: nav.toFixed(1), s: '100 起步 · 累计 ' + fmtSgn(nav - 100), col: nav >= 100 ? ud.up : ud.dn },
      { l: '单笔平均盈亏', v: active.length ? fmtSgn(avgPnl) : '—', s: '按 3M 真实持仓结算', col: avgPnl >= 0 ? ud.up : ud.dn },
      { l: '做多出手占比', v: active.length ? Math.round(active.filter(function (x) { return x.dir === 1; }).length / active.length * 100) + '%' : '—', s: '多空情绪偏好' },
      { l: '单笔最佳战绩', v: active.length ? fmtSgn(Math.max.apply(null, active.map(function (x) { return x.pnl; }))) : '—', s: '历史最高单题收益', col: ud.up }
    ];
    document.getElementById('statKpis').innerHTML = kpis.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    var chE = getChart('chartEq');
    if (chE) {
      chE.setOption({
        backgroundColor: 'transparent',
        tooltip: { trigger: 'axis' },
        grid: { left: 48, right: 18, top: 18, bottom: 26 },
        xAxis: { type: 'category', data: eq.map(function (_, i) { return i === 0 ? '起点' : '#' + i; }), axisLabel: { color: ink, fontSize: 10.5 } },
        yAxis: { type: 'value', scale: true, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
        series: [{
          name: '模拟净值', type: 'line', data: eq, smooth: 0.15,
          lineStyle: { width: 2.5, color: '#2b5f8a' },
          itemStyle: { color: '#2b5f8a' },
          areaStyle: { color: 'rgba(43,95,138,0.12)' },
          markLine: { silent: true, symbol: 'none', lineStyle: { type: 'dashed', color: '#94a3b8' }, data: [{ yAxis: 100 }] }
        }]
      }, true);
    }

    var tbody = document.querySelector('#histTable tbody');
    if (tbody) {
      tbody.innerHTML = h.slice().reverse().map(function (x, i) {
        var idx = h.length - i;
        return '<tr onclick="window.open(\'../des/?code=' + encodeURIComponent(x.c) + '\',\'_blank\')">' +
          '<td>#' + idx + '</td>' +
          '<td><b>' + x.c + '</b> <span style="color:var(--ink3)">' + x.n + '</span></td>' +
          '<td>' + x.dtT0 + '</td>' +
          '<td>' + x.dirTxt + '</td>' +
          '<td style="color:' + (x.fwd3m >= 0 ? ud.up : ud.dn) + '">' + fmtSgn(x.fwd3m) + '</td>' +
          '<td style="color:' + (x.pnl >= 0 ? ud.up : ud.dn) + ';font-weight:700">' + fmtSgn(x.pnl) + '</td>' +
        '</tr>';
      }).join('');
    }
  }

  function bindEvents() {
    document.querySelectorAll('#mktBar .pill').forEach(function (b) {
      b.onclick = function () {
        document.querySelectorAll('#mktBar .pill').forEach(function (x) { x.classList.toggle('on', x === b); });
        state.mkt = b.getAttribute('data-m');
        pickRound();
      };
    });
    document.getElementById('btnLong').onclick = function () { submitChoice(1); };
    document.getElementById('btnFlat').onclick = function () { submitChoice(0); };
    document.getElementById('btnShort').onclick = function () { submitChoice(-1); };
    document.getElementById('btnNext').onclick = pickRound;
    document.getElementById('btnResetStats').onclick = function () {
      state.history = [];
      saveHistory();
      renderStats();
      pickRound();
    };
    document.addEventListener('keydown', function (e) {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      if (!state.revealed) {
        if (e.key === '1') submitChoice(1);
        else if (e.key === '2') submitChoice(0);
        else if (e.key === '3') submitChoice(-1);
      } else if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        pickRound();
      }
    });
    window.addEventListener('desk-theme-change', function () { renderRound(); renderStats(); });
    window.addEventListener('desk-updown-change', function () { renderRound(); renderStats(); });
    window.addEventListener('hkdesk:colormode', function () { renderRound(); renderStats(); });
  }

  function init() {
    loadHistory();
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
      });
      document.getElementById('asof').textContent = '题库 ' + state.meta.items.length + ' 股 · 5Y 真实行情';
      renderStats();
      pickRound();
    }).catch(function (err) {
      document.getElementById('roundTitle').textContent = '数据加载失败：' + (err && err.message ? err.message : String(err));
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
