(function () {
  'use strict';

  var QUICK = ['NVDA', 'AAPL', 'META', 'TSLA', 'MSFT', '00700', '09988', '03690'];
  var state = {
    all: [],
    byCode: {},
    curCode: 'NVDA',
    mkt: 'ALL',
    sig: 'ALL',
    sortKey: 'ratio',
    sortDir: -1
  };

  function isDark() {
    return document.documentElement.getAttribute('data-theme') === 'dark';
  }
  function upDown() {
    var mode = (window.WB && WB.updownMode) ? WB.updownMode() : (localStorage.getItem('desk_updown') || 'hk');
    return mode === 'cn' ? { up: '#c8322b', dn: '#1f8a5f' } : { up: '#12874a', dn: '#c8362b' };
  }
  function getChart(id) {
    var el = document.getElementById(id);
    if (!el || typeof echarts === 'undefined') return null;
    return echarts.getInstanceByDom(el) || echarts.init(el);
  }
  function fmt(v, d) {
    return (v === null || v === undefined || !isFinite(v)) ? '—' : Number(v).toFixed(d === undefined ? 2 : d);
  }
  function fmtSgn(v, d) {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    return (v >= 0 ? '+' : '') + Number(v).toFixed(d === undefined ? 1 : d) + '%';
  }

  function filtered() {
    return state.all.filter(function (x) {
      if (state.mkt !== 'ALL' && x.m !== state.mkt) return false;
      if (state.sig !== 'ALL' && x.sigKey !== state.sig) return false;
      return true;
    });
  }

  function renderChips() {
    var box = document.getElementById('quickChips');
    if (!box) return;
    box.innerHTML = QUICK.filter(function (c) { return !!state.byCode[c]; }).map(function (c) {
      var x = state.byCode[c];
      return '<button type="button" class="chip' + (c === state.curCode ? ' on' : '') + '" data-code="' + c + '">' + c + ' ' + x.n + '</button>';
    }).join('');
    box.querySelectorAll('.chip').forEach(function (b) {
      b.onclick = function () { selectStock(b.getAttribute('data-code')); };
    });
  }

  function selectStock(code) {
    if (!state.byCode[code]) return;
    state.curCode = code;
    renderChips();
    renderAll();
  }

  function renderKPIs(x) {
    var ud = upDown();
    document.getElementById('stockTitle').textContent = x.n + ' (' + x.c + ')';
    document.getElementById('stockMeta').innerHTML =
      '<span>市场: <b>' + x.m + '</b></span>' +
      '<span>行业: <b>' + (x.s || '—') + '</b></span>' +
      '<span>现价: <b>' + fmt(x.px, 2) + '</b></span>' +
      '<span>有效财报季数: <b>' + x.nq + ' 季</b></span>' +
      '<span>30D IV: <b>' + fmt(x.iv, 1) + '%</b></span>';
    document.getElementById('stockLinks').innerHTML =
      '<a class="slink" href="../des/?code=' + encodeURIComponent(x.c) + '">DES 全景</a>' +
      '<a class="slink" href="../ern/?code=' + encodeURIComponent(x.c) + '">ERN 财报</a>' +
      '<a class="slink" href="../ovdv/?code=' + encodeURIComponent(x.c) + '">OVDV 隐波</a>';

    var sigCol = x.sigKey === 'BUY' ? '#1f8a5f' : (x.sigKey === 'SELL' ? '#c8322b' : 'var(--ink)');
    var cards = [
      { l: '期权隐含周振幅 (ATM 跨式)', v: '±' + fmt(x.imp1w, 2) + '%', s: '1σ 理论周幅 ±' + fmt(x.imp1s, 2) + '%' },
      { l: '20Q 历史平均绝对振幅', v: '±' + fmt(x.avgAbs, 2) + '%', s: '中位振幅 ±' + fmt(x.medAbs, 2) + '%' },
      { l: '历史 / 隐含比值', v: fmt(x.ratio, 2) + 'x', s: x.ratio >= 1.15 ? '市场低估财报波动' : (x.ratio <= 0.85 ? '市场高估财报波动' : '期权定价中性'), col: sigCol },
      { l: '买跨式历史胜率', v: fmt(x.winRate, 1) + '%', s: x.beatCnt + ' / ' + x.nq + ' 季突破隐含区间', col: x.winRate >= 55 ? '#1f8a5f' : (x.winRate <= 40 ? '#c8322b' : 'var(--ink)') },
      { l: '历史最大单季波动', v: fmtSgn(x.maxSigned, 1), s: '发生于 ' + (x.maxQ || '—'), col: x.maxSigned >= 0 ? ud.up : ud.dn },
      { l: '交易台定价信号', v: x.sig, s: '30D IV 5Y 分位 ' + fmt(x.ivP5y, 0) + '%', col: sigCol }
    ];
    document.getElementById('kpiGrid').innerHTML = cards.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv"' + (c.col ? ' style="color:' + c.col + '"' : '') + '>' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');
  }

  function renderQuad(list) {
    var ch = getChart('chartQuad');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#cbd5e1' : '#334155';
    var split = dark ? 'rgba(148,163,184,0.16)' : '#eef2f7';
    var dense = list.length > 24;

    var byRatio = list.slice().sort(function (a, b) { return b.ratio - a.ratio; });
    var labelSet = {};
    labelSet[state.curCode] = true;
    byRatio.slice(0, 8).forEach(function (x) { labelSet[x.c] = true; });
    byRatio.slice(-6).forEach(function (x) { labelSet[x.c] = true; });

    var maxV = 12;
    list.forEach(function (x) {
      maxV = Math.max(maxV, x.imp1w, x.avgAbs);
    });
    maxV = Math.min(25, Math.ceil(maxV + 1));

    var groups = { BUY: [], FAIR: [], SELL: [] };
    list.forEach(function (x) {
      var isSel = x.c === state.curCode;
      groups[x.sigKey].push({
        value: [x.imp1w, x.avgAbs, isSel ? 17 : Math.max(7, Math.min(15, 6 + x.nq * 0.35))],
        item: x,
        itemStyle: isSel ? { borderColor: dark ? '#fff' : '#0f172a', borderWidth: 2.2, opacity: 1 } : undefined,
        label: { show: !dense || !!labelSet[x.c] }
      });
    });

    var series = [
      { name: '买跨占优 (>1.15x)', type: 'scatter', data: groups.BUY, symbolSize: function (v) { return v[2]; }, itemStyle: { color: '#1f8a5f', opacity: 0.8 }, labelLayout: { hideOverlap: true }, label: { position: 'top', fontSize: 9.5, color: ink, formatter: function (p) { return p.data && p.data.item ? p.data.item.c : ''; } } },
      { name: '定价合理', type: 'scatter', data: groups.FAIR, symbolSize: function (v) { return v[2]; }, itemStyle: { color: '#64748b', opacity: 0.65 }, labelLayout: { hideOverlap: true }, label: { position: 'top', fontSize: 9.5, color: ink, formatter: function (p) { return p.data && p.data.item ? p.data.item.c : ''; } } },
      { name: '卖波占优 (<0.85x)', type: 'scatter', data: groups.SELL, symbolSize: function (v) { return v[2]; }, itemStyle: { color: '#c8322b', opacity: 0.8 }, labelLayout: { hideOverlap: true }, label: { position: 'top', fontSize: 9.5, color: ink, formatter: function (p) { return p.data && p.data.item ? p.data.item.c : ''; } } },
      {
        name: '盈亏平衡线 (y=x)', type: 'line', silent: true, symbol: 'none',
        data: [[0, 0], [maxV, maxV]],
        lineStyle: { type: 'dashed', width: 1.5, color: dark ? '#94a3b8' : '#475569' }
      }
    ];

    document.getElementById('quadSub').textContent = '共 ' + list.length + ' 只期权标的 · 45° 虚线以上买跨占优（点击散点切换下钻）';
    ch.setOption({
      backgroundColor: 'transparent',
      legend: { top: 0, type: 'scroll', textStyle: { color: ink, fontSize: 11 } },
      tooltip: {
        trigger: 'item',
        formatter: function (p) {
          var x = p.data && p.data.item;
          if (!x) return '';
          return '<b>' + x.n + ' (' + x.c + ')</b> [' + x.m + ']<br/>' +
            '隐含周振幅: <b>±' + fmt(x.imp1w, 2) + '%</b> (IV ' + fmt(x.iv, 1) + '%)<br/>' +
            '20Q 历史均幅: <b>±' + fmt(x.avgAbs, 2) + '%</b> (中位 ±' + fmt(x.medAbs, 2) + '%)<br/>' +
            '历史/隐含比值: <b>' + fmt(x.ratio, 2) + 'x</b> · 买跨胜率: <b>' + fmt(x.winRate, 1) + '%</b>';
        }
      },
      grid: { left: 50, right: 20, top: 42, bottom: 38 },
      xAxis: { type: 'value', name: '期权隐含周振幅 (%)', nameLocation: 'middle', nameGap: 22, min: 0, max: maxV, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
      yAxis: { type: 'value', name: '20Q 历史均幅 (%)', min: 0, max: maxV, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
      series: series
    }, true);

    ch.off('click');
    ch.on('click', function (p) {
      if (p.data && p.data.item) selectStock(p.data.item.c);
    });
  }

  function renderHist(x) {
    var ch = getChart('chartHist');
    if (!ch) return;
    var dark = isDark();
    var ud = upDown();
    var ink = dark ? '#cbd5e1' : '#334155';
    var split = dark ? 'rgba(148,163,184,0.16)' : '#eef2f7';
    var rows = x.rows;
    document.getElementById('histTitle').textContent = x.n + ' (' + x.c + ') · 近 ' + rows.length + ' 季财报周真实涨跌 vs ±' + fmt(x.imp1w, 1) + '% 走廊';

    ch.setOption({
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: function (ps) {
          var r = rows[ps[0].dataIndex];
          if (!r) return '';
          var hit = Math.abs(r.r1w) > x.imp1w ? '<span style="color:#1f8a5f">突破隐含区间 (买跨盈利)</span>' : '<span style="color:#c8322b">落在区间内 (卖波盈利)</span>';
          return '<b>' + r.p + '</b> (' + r.d + ')<br/>财报周真实涨跌: <b>' + fmtSgn(r.r1w, 2) + '</b><br/>EPS 同比: ' + (r.yoy !== null && r.yoy !== undefined ? fmtSgn(r.yoy, 1) : '—') + '<br/>' + hit;
        }
      },
      grid: { left: 48, right: 20, top: 34, bottom: 42 },
      xAxis: { type: 'category', data: rows.map(function (r) { return r.p; }), axisLabel: { color: ink, fontSize: 10, rotate: 32 } },
      yAxis: { type: 'value', axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}%' }, splitLine: { lineStyle: { color: split } } },
      series: [{
        name: '财报周 1W 涨跌',
        type: 'bar',
        barMaxWidth: 22,
        data: rows.map(function (r) {
          var beat = Math.abs(r.r1w) > x.imp1w;
          return {
            value: r.r1w,
            itemStyle: {
              color: r.r1w >= 0 ? ud.up : ud.dn,
              opacity: beat ? 0.95 : 0.45,
              borderRadius: r.r1w >= 0 ? [3, 3, 0, 0] : [0, 0, 3, 3]
            }
          };
        }),
        markLine: {
          silent: true,
          symbol: 'none',
          lineStyle: { type: 'dashed', width: 1.6, color: '#d97706' },
          data: [
            { yAxis: +x.imp1w.toFixed(2), label: { formatter: '+隐含 ' + fmt(x.imp1w, 1) + '%', color: '#d97706', fontSize: 10 } },
            { yAxis: -x.imp1w.toFixed(2), label: { formatter: '-隐含 ' + fmt(x.imp1w, 1) + '%', color: '#d97706', fontSize: 10 } }
          ]
        }
      }]
    }, true);
  }

  function renderTable(list) {
    var tbody = document.querySelector('#evTable tbody');
    if (!tbody) return;
    var k = state.sortKey, dir = state.sortDir;
    var sorted = list.slice().sort(function (a, b) {
      var va = a[k], vb = b[k];
      if (typeof va === 'string' || typeof vb === 'string') return String(va || '').localeCompare(String(vb || '')) * dir;
      return ((va || 0) - (vb || 0)) * dir;
    });
    tbody.innerHTML = sorted.map(function (x) {
      var bcls = x.sigKey === 'BUY' ? 'buy' : (x.sigKey === 'SELL' ? 'sell' : 'fair');
      return '<tr data-c="' + x.c + '" class="' + (x.c === state.curCode ? 'act-row' : '') + '">' +
        '<td>' + x.c + ' <span style="font-weight:400;color:var(--ink3)">' + x.n + '</span></td>' +
        '<td>' + x.m + '</td>' +
        '<td>' + fmt(x.iv, 1) + '%</td>' +
        '<td>±' + fmt(x.imp1w, 2) + '%</td>' +
        '<td>±' + fmt(x.avgAbs, 2) + '%</td>' +
        '<td>±' + fmt(x.medAbs, 2) + '%</td>' +
        '<td>' + fmtSgn(x.maxSigned, 1) + '</td>' +
        '<td><b>' + fmt(x.ratio, 2) + 'x</b></td>' +
        '<td>' + fmt(x.winRate, 1) + '%</td>' +
        '<td><span class="badge ' + bcls + '">' + x.sig + '</span></td>' +
      '</tr>';
    }).join('');
    tbody.querySelectorAll('tr').forEach(function (tr) {
      tr.onclick = function () { selectStock(tr.getAttribute('data-c')); };
    });
  }

  function renderAll() {
    var list = filtered();
    if (!list.length) return;
    if (!state.byCode[state.curCode]) state.curCode = list[0].c;
    var cur = state.byCode[state.curCode];
    renderKPIs(cur);
    renderQuad(list);
    renderHist(cur);
    renderTable(list);
  }

  function bindEvents() {
    var inp = document.getElementById('stockSearch');
    var dd = document.getElementById('searchDd');
    inp.oninput = function () {
      var q = inp.value.trim().toLowerCase();
      if (!q) { dd.classList.remove('open'); return; }
      var hits = state.all.filter(function (x) {
        return x.c.toLowerCase().indexOf(q) !== -1 || x.n.toLowerCase().indexOf(q) !== -1;
      }).slice(0, 12);
      if (!hits.length) { dd.classList.remove('open'); return; }
      dd.innerHTML = hits.map(function (x) {
        return '<div class="dd-item" data-c="' + x.c + '"><span class="dd-code">' + x.c + '</span><span class="dd-mkt">' + x.m + '</span><span>' + x.n + '</span><span class="dd-sec">' + fmt(x.ratio, 2) + 'x</span></div>';
      }).join('');
      dd.classList.add('open');
      dd.querySelectorAll('.dd-item').forEach(function (it) {
        it.onclick = function () {
          dd.classList.remove('open');
          inp.value = '';
          selectStock(it.getAttribute('data-c'));
        };
      });
    };
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.search-wrap')) dd.classList.remove('open');
    });

    document.querySelectorAll('#mktBar .pill').forEach(function (b) {
      b.onclick = function () {
        document.querySelectorAll('#mktBar .pill').forEach(function (x) { x.classList.toggle('on', x === b); });
        state.mkt = b.getAttribute('data-m');
        renderAll();
      };
    });
    document.querySelectorAll('#sigBar .pill').forEach(function (b) {
      b.onclick = function () {
        document.querySelectorAll('#sigBar .pill').forEach(function (x) { x.classList.toggle('on', x === b); });
        state.sig = b.getAttribute('data-s');
        renderAll();
      };
    });
    document.querySelectorAll('#evTable th[data-k]').forEach(function (th) {
      th.onclick = function () {
        var k = th.getAttribute('data-k');
        if (state.sortKey === k) state.sortDir *= -1;
        else { state.sortKey = k; state.sortDir = -1; }
        renderTable(filtered());
      };
    });
    document.getElementById('exportCsvBtn').onclick = function () {
      var list = filtered();
      var hdr = ['代码', '名称', '市场', '30D_IV%', '隐含周幅%', '20Q均幅%', '20Q中位%', '最大单季%', '历史/隐含', '买跨胜率%', '定价信号'];
      var lines = [hdr.join(',')].concat(list.map(function (x) {
        return [x.c, '"' + x.n.replace(/"/g, '""') + '"', x.m, fmt(x.iv, 1), fmt(x.imp1w, 2), fmt(x.avgAbs, 2), fmt(x.medAbs, 2), fmt(x.maxSigned, 1), fmt(x.ratio, 2), fmt(x.winRate, 1), x.sig].join(',');
      }));
      var blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'earnvol_scanner.csv';
      a.click();
    };

    window.addEventListener('desk-theme-change', renderAll);
    window.addEventListener('desk-updown-change', renderAll);
    window.addEventListener('hkdesk:colormode', renderAll);
  }

  function init() {
    bindEvents();
    Promise.all([
      WBFetch.fetchJSON(['../ovdv/data/ovdv_snapshot.json', '/tools/ovdv/data/ovdv_snapshot.json']),
      WBFetch.fetchJSON(['../ern/data/ern_US.json', '/tools/ern/data/ern_US.json']),
      WBFetch.fetchJSON(['../ern/data/ern_HK.json', '/tools/ern/data/ern_HK.json'])
    ]).then(function (res) {
      var ov = res[0], ernUS = res[1], ernHK = res[2];
      var ernMap = {};
      Object.keys(ernUS).forEach(function (k) { ernMap[k] = ernUS[k]; });
      Object.keys(ernHK).forEach(function (k) { ernMap[k] = ernHK[k]; });

      var out = [];
      (ov.items || []).forEach(function (it) {
        var rows = (ernMap[it.c] || []).filter(function (r) { return r && typeof r.r1w === 'number' && isFinite(r.r1w); });
        if (rows.length < 4 || !it.iv || it.iv <= 0) return;
        var imp1s = it.iv * Math.sqrt(5 / 252);
        var imp1w = imp1s * 0.8;
        var absArr = rows.map(function (r) { return Math.abs(r.r1w); });
        var sortedAbs = absArr.slice().sort(function (a, b) { return a - b; });
        var avgAbs = absArr.reduce(function (a, b) { return a + b; }, 0) / absArr.length;
        var medAbs = sortedAbs[Math.floor(sortedAbs.length / 2)];
        var maxRow = rows.reduce(function (best, r) { return Math.abs(r.r1w) > Math.abs(best.r1w) ? r : best; }, rows[0]);
        var beatCnt = absArr.filter(function (v) { return v > imp1w; }).length;
        var winRate = (beatCnt / absArr.length) * 100;
        var ratio = avgAbs / Math.max(0.1, imp1w);
        var sigKey = ratio >= 1.15 ? 'BUY' : (ratio <= 0.85 ? 'SELL' : 'FAIR');
        var sig = sigKey === 'BUY' ? '买跨占优' : (sigKey === 'SELL' ? '卖波占优' : '定价合理');
        var nm = (window.WBUtils && WBUtils.toSimp) ? WBUtils.toSimp(it.n) : it.n;
        var rec = {
          c: it.c, n: nm, m: it.m, s: it.s, px: it.px, iv: it.iv, ivP5y: it.iv_p5y,
          imp1s: imp1s, imp1w: imp1w, avgAbs: avgAbs, medAbs: medAbs,
          maxAbs: Math.abs(maxRow.r1w), maxSigned: maxRow.r1w, maxQ: maxRow.p,
          nq: rows.length, beatCnt: beatCnt, winRate: winRate, ratio: ratio,
          sigKey: sigKey, sig: sig, rows: rows
        };
        out.push(rec);
        state.byCode[rec.c] = rec;
      });
      state.all = out;
      document.getElementById('asof').textContent = '截至 ' + (ov.asof || '—') + ' · ' + out.length + ' 期权标的';

      var qCode = new URLSearchParams(window.location.search).get('code');
      if (qCode && state.byCode[qCode.toUpperCase()]) state.curCode = qCode.toUpperCase();
      else if (qCode && state.byCode[qCode]) state.curCode = qCode;
      else if (!state.byCode[state.curCode] && out.length) state.curCode = out[0].c;

      renderChips();
      renderAll();
    }).catch(function (err) {
      document.getElementById('stockTitle').textContent = '数据加载失败：' + (err && err.message ? err.message : String(err));
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
