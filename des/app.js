(function () {
  'use strict';

  var QUICK_CODES = ['NVDA', 'AAPL', 'MSFT', '00700', '09988', '600519.SH', '300750.SZ'];

  var state = {
    curCode: 'NVDA',
    allCodes: [],
    rv: {}, fa: {}, wacc: {}, mrr: {}, most: {}, si: {}, ovdv: {}, macro: {},
    gfShards: {},
    asof: ''
  };

  function isDark() {
    return document.documentElement.getAttribute('data-theme') === 'dark';
  }
  function cssVar(name, fb) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fb;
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
  function fetchOpt(paths) {
    var i = 0;
    function next() {
      if (i >= paths.length) return Promise.resolve(null);
      return WBFetch.fetchJSON(paths[i++]).catch(function () { return next(); });
    }
    return next();
  }

  function loadGfShard(mkt) {
    if (state.gfShards[mkt]) return Promise.resolve(state.gfShards[mkt]);
    var fn = 'gf_' + mkt + '.json';
    return fetchOpt(['../gf/data/' + fn, '/tools/gf/data/' + fn]).then(function (d) {
      state.gfShards[mkt] = d || {};
      return state.gfShards[mkt];
    });
  }

  function buildQuickChips() {
    var box = document.getElementById('quickChips');
    box.innerHTML = QUICK_CODES.filter(function (c) { return !!state.rv[c]; }).map(function (c) {
      return '<button type="button" class="chip' + (c === state.curCode ? ' on' : '') + '" data-code="' + c + '">' + c + ' ' + state.rv[c].n.slice(0, 4) + '</button>';
    }).join('');
    box.querySelectorAll('.chip').forEach(function (b) {
      b.addEventListener('click', function () { selectStock(b.getAttribute('data-code')); });
    });
  }

  function kv(label, val, cls) {
    return '<div class="kv-row"><span>' + label + '</span><b' + (cls ? ' class="' + cls + '"' : '') + '>' + val + '</b></div>';
  }
  function retCls(v) {
    return (v === null || v === undefined) ? '' : (v >= 0 ? 'up' : 'dn');
  }

  function renderTearsheet(code) {
    var rv = state.rv[code];
    if (!rv) return;
    var fa = state.fa[code];
    var wacc = state.wacc[code];
    var mrr = state.mrr[code];
    var most = state.most[code];
    var si = state.si[code];
    var ovdv = state.ovdv[code];
    var mac = state.macro[code];
    var enc = encodeURIComponent(code);

    buildQuickChips();

    // 1. Hero Banner
    document.getElementById('heroTitle').textContent = rv.c + ' · ' + rv.n;
    var rYtd = mrr && mrr.r ? mrr.r.ytd : null;
    document.getElementById('heroPx').innerHTML = fmt(rv.px, 2, '') +
      (rYtd !== null ? (' <span class="' + retCls(rYtd) + '" style="font-size:14px">YTD ' + fmtSgn(rYtd, 1, '%') + '</span>') : '');

    document.getElementById('heroMeta').innerHTML =
      '<span>市场：<b>' + rv.m + '</b></span>' +
      '<span>行业：<b>' + (rv.s || '—') + '</b></span>' +
      '<span>美元市值：<b>$' + fmt(rv.mc, 1, 'B') + '</b></span>' +
      '<span>卖方覆盖：<b>' + (rv.n_est || '—') + ' 家</b></span>' +
      '<span>目标价隐含空间：<b>' + fmtSgn(rv.tp_up, 1, '%') + '</b></span>';

    var badges = [];
    if (fa) badges.push({ txt: '财报质量 ' + fa.qs + '/100', cls: fa.qs >= 65 ? 'good' : (fa.qs < 40 ? 'warn' : '') });
    if (wacc) badges.push({ txt: 'EVA 护城河 ' + fmtSgn(wacc.eva, 1, 'pp'), cls: wacc.eva >= 5 ? 'good' : (wacc.eva < 0 ? 'warn' : '') });
    if (si) badges.push({ txt: '逼空分 ' + si.sq + ' · SI ' + si.si + '%', cls: si.sq >= 80 ? 'warn' : '' });
    if (ovdv) badges.push({ txt: '30D IV ' + ovdv.iv + '% (5Y分位 ' + fmt(ovdv.iv_p5y, 0, '%') + ')', cls: '' });
    if (most) badges.push({ txt: '量价：' + most.vp + ' (RVOL ' + fmt(most.rvol, 2, 'x') + ')', cls: '' });
    document.getElementById('heroBadges').innerHTML = badges.map(function (b) {
      return '<span class="hbadge ' + b.cls + '">' + b.txt + '</span>';
    }).join('');

    // Auto-generated factual synthesis from live metrics
    var sents = [];
    sents.push('<b>估值与成长</b>：NTM P/E ' + fmt(rv.pe_ntm, 1, 'x') + '、P/B ' + fmt(rv.pb, 2, 'x') + '、ROE ' + fmt(rv.roe, 1, '%') + '、营收增速 ' + fmtSgn(rv.rev_g, 1, '%') + '，TTM FCF 收益率 ' + fmt(rv.fcf_y, 2, '%') + '，卖方目标价隐含空间 ' + fmtSgn(rv.tp_up, 1, '%') + '。');
    if (fa || wacc) {
      sents.push('<b>质量与护城河</b>：' + (fa ? ('综合财报质量分 ' + fa.qs + '（净现比 ' + fmt(fa.ocf_ni, 2, 'x') + '、Sloan 应计 ' + fmtSgn(fa.accrual, 1, '%') + '）；') : '') + (wacc ? ('ROIC ' + wacc.roic + '% 对比 WACC ' + wacc.wacc + '%，EVA 利差 ' + fmtSgn(wacc.eva, 2, 'pp') + '（5Y 达标率 ' + wacc.beat + '%）。') : ''));
    }
    if (si || ovdv || most) {
      sents.push('<b>筹码与交易</b>：' + (most ? ('本周成交 $' + fmt(most.to, 1, 'M') + '（RVOL ' + fmt(most.rvol, 2, 'x') + '，' + most.vp + '）；') : '') + (si ? ('空头占比 ' + si.si + '%（回补 ' + fmt(si.dtc, 1, '天') + '，逼空分 ' + si.sq + '）；') : '') + (ovdv ? ('30D IV ' + ovdv.iv + '%，VRP ' + fmtSgn(ovdv.vrp, 1, 'pt') + '，90/110 偏度 ' + fmtSgn(ovdv.sk, 1, 'pt') + '。') : ''));
    }
    document.getElementById('heroSummary').innerHTML = sents.join(' ');

    // 2. 8-Dimension Cards
    var dims = [
      {
        t: '① 估值与成长 (RV)', go: '../rv/?code=' + enc,
        body: [
          kv('NTM P/E / TTM P/E', fmt(rv.pe_ntm, 1, 'x') + ' / ' + fmt(rv.pe_ttm, 1, 'x')),
          kv('P/B / EV/EBITDA', fmt(rv.pb, 2, 'x') + ' / ' + fmt(rv.ev_eb, 1, 'x')),
          kv('营收 / 净利增速', fmtSgn(rv.rev_g, 1, '%') + ' / ' + fmtSgn(rv.ni_g, 1, '%')),
          kv('毛利率 / 营业利润率', fmt(rv.gm, 1, '%') + ' / ' + fmt(rv.opm, 1, '%')),
          kv('TTM FCF 收益率 / 股息率', fmt(rv.fcf_y, 2, '%') + ' / ' + fmt(rv.dy, 2, '%')),
          kv('卖方目标价空间', fmtSgn(rv.tp_up, 1, '%'), retCls(rv.tp_up))
        ].join('')
      },
      {
        t: '② 杜邦与财报质量 (FA)', go: '../fa/?code=' + enc,
        body: fa ? [
          kv('综合质量分', fa.qs + ' / 100'),
          kv('ROE = 净利率 × 周转 × 乘数', fmt(fa.roe, 1, '%')),
          kv('净利率 / 资产周转率', fmt(fa.npm, 1, '%') + ' / ' + fmt(fa.ato, 2, 'x')),
          kv('权益乘数 / 负债率', fmt(fa.em, 2, 'x') + ' / ' + fmt(fa.lev, 1, '%')),
          kv('净现比 (OCF/NI) / 应计率', fmt(fa.ocf_ni, 2, 'x') + ' / ' + fmtSgn(fa.accrual, 1, '%')),
          kv('研发强度 / 股本YoY', fmt(fa.rd_rev, 1, '%') + ' / ' + fmtSgn(fa.sh_yoy, 2, '%'))
        ].join('') : '<div class="dim-na">暂无完整 4Q 滚动财务数据</div>'
      },
      {
        t: '③ 资本成本与护城河 (WACC)', go: '../wacc/?code=' + enc,
        body: wacc ? [
          kv('EVA 利差 (ROIC−WACC)', fmtSgn(wacc.eva, 2, 'pp'), wacc.eva >= 0 ? 'up' : 'dn'),
          kv('当前 ROIC / 5Y中位', fmt(wacc.roic, 2, '%') + ' / ' + fmt(wacc.roic_med, 2, '%')),
          kv('综合 WACC', fmt(wacc.wacc, 2, '%')),
          kv('股权成本 Ke / 税后 Kd', fmt(wacc.ke, 2, '%') + ' / ' + fmt(wacc.kd, 2, '%')),
          kv('Blume Beta / 股权权重', fmt(wacc.b_adj, 2, '') + ' / ' + fmt(wacc.we, 1, '%')),
          kv('5Y 跑赢 WACC 达标率', fmt(wacc.beat, 0, '%'))
        ].join('') : '<div class="dim-na">暂无 ROIC/WACC 数据</div>'
      },
      {
        t: '④ 动量与技术位置 (MRR)', go: '../mrr/?code=' + enc,
        body: mrr ? [
          kv('近 1W / 1M 涨跌', fmtSgn(mrr.r['1w'], 1, '%') + ' / ' + fmtSgn(mrr.r['1m'], 1, '%'), retCls(mrr.r['1m'])),
          kv('近 3M / YTD 涨跌', fmtSgn(mrr.r['3m'], 1, '%') + ' / ' + fmtSgn(mrr.r.ytd, 1, '%'), retCls(mrr.r.ytd)),
          kv('近 1Y / 3Y 涨跌', fmtSgn(mrr.r['1y'], 1, '%') + ' / ' + fmtSgn(mrr.r['3y'], 1, '%'), retCls(mrr.r['1y'])),
          kv('偏离 20W / 50W 均线', fmtSgn(mrr.ma20, 1, '%') + ' / ' + fmtSgn(mrr.ma50, 1, '%')),
          kv('距 52W 高点 / 低点', fmtSgn(mrr.hi52, 1, '%') + ' / ' + fmtSgn(mrr.lo52, 1, '%')),
          kv('所属指数', (mrr.idx || []).join(', ') || '—')
        ].join('') : '<div class="dim-na">暂无指数成分排行数据</div>'
      },
      {
        t: '⑤ 流动性与量价 (MOST)', go: '../most/?code=' + enc,
        body: most ? [
          kv('量价形态标签', most.vp),
          kv('本周成交额 / 日均', '$' + fmt(most.to, 1, 'M') + ' / $' + fmt(most.adt, 1, 'M')),
          kv('相对放量 RVOL (52W)', fmt(most.rvol, 2, 'x')),
          kv('4W 持续放量比', fmt(most.rvol4, 2, 'x')),
          kv('5Y 量能分位 / 年化换手', fmt(most.p5y, 0, '%') + ' / ' + fmt(most.tr, 0, '%')),
          kv('Amihud 冲击成本', fmt(most.ami, 2, ''))
        ].join('') : '<div class="dim-na">暂无成交额数据</div>'
      },
      {
        t: '⑥ 空头与逼空监控 (SI)', go: '../si/?code=' + enc,
        body: si ? [
          kv('逼空潜力综合分', fmt(si.sq, 1, '') + ' / 100'),
          kv('最新空头占比 SI%', fmt(si.si, si.m === 'A' ? 3 : 2, '%')),
          kv('5Y 空头拥挤分位', fmt(si.si_5y, 0, '%')),
          kv('近 1M 空头变动', fmtSgn(si.chg1m, si.m === 'A' ? 3 : 2, 'pp')),
          kv('回补天数 (DTC)', fmt(si.dtc, 2, ' 天')),
          kv('空头名义金额', '$' + fmt(si.usd, 1, 'M'))
        ].join('') : '<div class="dim-na">暂无空头申报数据</div>'
      },
      {
        t: '⑦ 期权曲面与偏度 (OVDV)', go: '../ovdv/?code=' + enc,
        body: ovdv ? [
          kv('30D ATM IV / RV4W', fmt(ovdv.iv, 1, '%') + ' / ' + fmt(ovdv.rv, 1, '%')),
          kv('波动率溢价 VRP', fmtSgn(ovdv.vrp, 1, ' pt')),
          kv('5Y IV 分位 / 1Y Rank', fmt(ovdv.iv_p5y, 0, '%') + ' / ' + fmt(ovdv.ivr_1y, 0, '%')),
          kv('90/110 Put-Call Skew', fmtSgn(ovdv.sk, 1, ' pt')),
          kv('Put/Call OI 比率', fmt(ovdv.pcr_oi, 2, '')),
          kv('未平仓总 OI', ovdv.oi >= 1000 ? (ovdv.oi / 1000).toFixed(1) + 'K' : String(ovdv.oi))
        ].join('') : '<div class="dim-na">' + (rv.m === 'A' ? 'A 股暂无个股期权曲面' : '暂无期权曲面数据') + '</div>'
      },
      {
        t: '⑧ 宏观因子敏感度 (MACRO)', go: '../macro/',
        body: mac ? [
          kv('6 因子宏观解释度 R²', fmt(mac.r2, 1, '%')),
          kv('美债 10Y (+50bp)', fmtSgn(mac.b[0], 2, '%'), retCls(mac.b[0])),
          kv('美元指数 (+3%)', fmtSgn(mac.b[1], 2, '%'), retCls(mac.b[1])),
          kv('WTI 原油 (+10%)', fmtSgn(mac.b[2], 2, '%'), retCls(mac.b[2])),
          kv('黄金 / 铜 (+10%)', fmtSgn(mac.b[3], 1, '%') + ' / ' + fmtSgn(mac.b[4], 1, '%')),
          kv('VIX 飙升 (+5pt)', fmtSgn(mac.b[5], 2, '%'), retCls(mac.b[5]))
        ].join('') : '<div class="dim-na">暂无宏观回归数据</div>'
      }
    ];

    document.getElementById('dimGrid').innerHTML = dims.map(function (d) {
      return '<div class="dim-card"><div class="dim-hd"><h3>' + d.t + '</h3><a class="dim-go" href="' + d.go + '">深入 →</a></div><div class="kv-list">' + d.body + '</div></div>';
    }).join('');

    // 3. Render 3 Charts
    renderRadar(fa, code);
    renderMacroBar(mac);
    loadGfShard(rv.m).then(function (shard) { renderPriceFund(shard[code]); });
  }

  function renderPriceFund(rec) {
    var ch = getChart('chartPriceFund');
    if (!ch) return;
    if (!rec) { ch.clear(); return; }
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';
    ch.setOption({
      animationDuration: 260,
      tooltip: { trigger: 'axis' },
      legend: { top: 0, textStyle: { color: ink, fontSize: 10.5 } },
      grid: { left: 46, right: 44, top: 34, bottom: 26 },
      xAxis: { type: 'category', data: rec.q, axisLabel: { color: ink, fontSize: 10 } },
      yAxis: [
        { type: 'value', name: '股价', scale: true, nameTextStyle: { color: ink, fontSize: 10 }, axisLabel: { color: ink, fontSize: 10 }, splitLine: { lineStyle: { color: split } } },
        { type: 'value', name: 'ROE% / PE', scale: true, nameTextStyle: { color: ink, fontSize: 10 }, axisLabel: { color: ink, fontSize: 10 }, splitLine: { show: false } }
      ],
      series: [
        { name: '股价', type: 'line', yAxisIndex: 0, data: rec.px, smooth: true, connectNulls: true, lineStyle: { width: 2.3, color: '#2b5f8a' }, itemStyle: { color: '#2b5f8a' } },
        { name: 'ROE (%)', type: 'line', yAxisIndex: 1, data: rec.roe || [], smooth: true, connectNulls: true, lineStyle: { width: 1.8, color: '#059669' }, itemStyle: { color: '#059669' } },
        { name: 'P/E (x)', type: 'line', yAxisIndex: 1, data: rec.pe || [], smooth: true, connectNulls: true, lineStyle: { width: 1.8, type: 'dashed', color: '#d97706' }, itemStyle: { color: '#d97706' } }
      ]
    }, true);
  }

  function renderRadar(fa, code) {
    var ch = getChart('chartRadar');
    if (!ch) return;
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.12)' : 'rgba(16,20,24,.08)';
    var vals = (fa && fa.sub) ? fa.sub : [50, 50, 50, 50, 50];
    ch.setOption({
      animationDuration: 260,
      tooltip: { trigger: 'item' },
      radar: {
        radius: '62%', center: ['50%', '52%'],
        indicator: [
          { name: '盈利', max: 100 }, { name: '现金流', max: 100 },
          { name: '营运', max: 100 }, { name: '安全', max: 100 }, { name: '回报', max: 100 }
        ],
        axisName: { color: ink, fontSize: 11 },
        splitLine: { lineStyle: { color: split } }
      },
      series: [{
        type: 'radar',
        data: [
          { value: vals, name: code, lineStyle: { width: 2.2, color: '#2b5f8a' }, itemStyle: { color: '#2b5f8a' }, areaStyle: { color: 'rgba(43,95,138,.22)' } },
          { value: [50, 50, 50, 50, 50], name: '中枢(50)', lineStyle: { width: 1.4, type: 'dashed', color: '#94a3b8' }, itemStyle: { color: '#94a3b8' } }
        ]
      }]
    }, true);
  }

  function renderMacroBar(mac) {
    var ch = getChart('chartMacroBar');
    if (!ch) return;
    if (!mac) { ch.clear(); return; }
    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';
    var upCol = cssVar('--up', '#16a34a');
    var dnCol = cssVar('--down', '#dc2626');
    var labels = ['10Y+50bp', 'DXY+3%', '油+10%', '金+10%', '铜+10%', 'VIX+5'];
    ch.setOption({
      animationDuration: 260,
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
      grid: { left: 42, right: 16, top: 24, bottom: 28 },
      xAxis: { type: 'category', data: labels, axisLabel: { color: ink, fontSize: 10 } },
      yAxis: { type: 'value', axisLabel: { color: ink, fontSize: 10, formatter: '{value}%' }, splitLine: { lineStyle: { color: split } } },
      series: [{
        type: 'bar', barMaxWidth: 26,
        data: mac.b.map(function (v) { return { value: v, itemStyle: { color: v >= 0 ? upCol : dnCol, borderRadius: v >= 0 ? [4, 4, 0, 0] : [0, 0, 4, 4] } }; }),
        label: { show: true, position: 'top', color: ink, fontSize: 10, fontWeight: 'bold', formatter: function (p) { return (p.value >= 0 ? '+' : '') + p.value + '%'; } }
      }]
    }, true);
  }

  function selectStock(code) {
    if (!state.rv[code]) return;
    state.curCode = code;
    document.getElementById('stockSearch').value = '';
    document.getElementById('searchDd').classList.remove('open');
    try {
      var u = new URL(window.location.href);
      u.searchParams.set('code', code);
      window.history.replaceState(null, '', u.toString());
    } catch (e) {}
    renderTearsheet(code);
  }

  function setupEvents() {
    var inp = document.getElementById('stockSearch');
    var dd = document.getElementById('searchDd');
    inp.addEventListener('input', function () {
      var q = inp.value.trim().toUpperCase();
      if (!q) { dd.classList.remove('open'); return; }
      var hits = state.allCodes.filter(function (it) {
        return it.c.toUpperCase().indexOf(q) !== -1 || (it.n && it.n.toUpperCase().indexOf(q) !== -1);
      }).slice(0, 18);
      dd.innerHTML = hits.length ? hits.map(function (it) {
        return '<div class="dd-item" data-code="' + it.c + '"><span class="dd-code">' + it.c + '</span><span>' + it.n + '</span><span class="dd-mkt">' + it.m + '</span><span class="dd-sec">' + (it.s || '') + '</span></div>';
      }).join('') : '<div class="dd-item" style="color:var(--ink3)">未找到匹配标的</div>';
      dd.querySelectorAll('.dd-item[data-code]').forEach(function (el) {
        el.addEventListener('click', function () { selectStock(el.getAttribute('data-code')); });
      });
      dd.classList.add('open');
    });
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.search-wrap')) dd.classList.remove('open');
    });

    document.getElementById('btnPrint').addEventListener('click', function () { window.print(); });
    window.addEventListener('resize', function () {
      ['chartPriceFund', 'chartRadar', 'chartMacroBar'].forEach(function (id) {
        var el = document.getElementById(id);
        var inst = el && echarts.getInstanceByDom(el);
        if (inst) inst.resize();
      });
    });
    window.addEventListener('wb-theme-change', function () { renderTearsheet(state.curCode); });
    window.addEventListener('wb-color-change', function () { renderTearsheet(state.curCode); });
  }

  function init() {
    setupEvents();
    Promise.all([
      fetchOpt(['../rv/data/rv_snapshot.json', '/tools/rv/data/rv_snapshot.json']),
      fetchOpt(['../fa/data/fa_index.json', '/tools/fa/data/fa_index.json']),
      fetchOpt(['../wacc/data/wacc_snapshot.json', '/tools/wacc/data/wacc_snapshot.json']),
      fetchOpt(['../mrr/data/mrr_snapshot.json', '/tools/mrr/data/mrr_snapshot.json']),
      fetchOpt(['../most/data/most_snapshot.json', '/tools/most/data/most_snapshot.json']),
      fetchOpt(['../si/data/si_snapshot.json', '/tools/si/data/si_snapshot.json']),
      fetchOpt(['../ovdv/data/ovdv_snapshot.json', '/tools/ovdv/data/ovdv_snapshot.json']),
      fetchOpt(['../macro/data/macro_data.json', '/tools/macro/data/macro_data.json'])
    ]).then(function (res) {
      var rvD = res[0], faD = res[1], wD = res[2], mrrD = res[3], mostD = res[4], siD = res[5], ovD = res[6], macD = res[7];
      if (!rvD || !rvD.items) throw new Error('核心估值库加载失败');
      state.asof = rvD.asof_date || rvD.updated_at || '';
      state.allCodes = rvD.items;
      rvD.items.forEach(function (x) { state.rv[x.c] = x; });
      if (faD && faD.items) faD.items.forEach(function (x) { state.fa[x.c] = x; });
      if (wD && wD.items) wD.items.forEach(function (x) { state.wacc[x.c] = x; });
      if (mrrD && mrrD.items) mrrD.items.forEach(function (x) { state.mrr[x.c] = x; });
      if (mostD && mostD.items) mostD.items.forEach(function (x) { state.most[x.c] = x; });
      if (siD && siD.items) siD.items.forEach(function (x) { state.si[x.c] = x; });
      if (ovD && ovD.items) ovD.items.forEach(function (x) { state.ovdv[x.c] = x; });
      if (macD && macD.stocks) macD.stocks.forEach(function (x) { state.macro[x.c] = x; });

      document.getElementById('asof').textContent = '已聚合 8 维数据库 · ' + rvD.items.length + ' 只标的 · 截至 ' + state.asof;

      var params = new URLSearchParams(window.location.search);
      var req = (params.get('code') || '').trim();
      var initCode = 'NVDA';
      if (req) {
        var up = req.toUpperCase();
        var found = state.rv[req] || rvD.items.find(function (x) { return x.c.toUpperCase() === up || x.c.toUpperCase().indexOf(up) === 0; });
        if (found) initCode = found.c;
      }
      selectStock(initCode);
    }).catch(function (err) {
      document.getElementById('heroTitle').textContent = '数据聚合失败：' + (err && err.message || err);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
