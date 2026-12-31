(function () {
  'use strict';

  var QUICK_CODES = ['NVDA', 'AAPL', 'MSFT', '00700', '09988', '600519.SH', '300750.SZ'];
  var MULT_META = {
    pe: { name: 'P/E', base: '隐含 EPS' },
    pb: { name: 'P/B', base: '隐含 BVPS' },
    ps: { name: 'P/S', base: '隐含 SPS' }
  };

  var state = {
    index: null,
    itemMap: {},
    shards: {},
    curCode: 'AAPL',
    mult: 'pe',
    bandMode: 'std'
  };

  function isDark() {
    return document.documentElement.getAttribute('data-theme') === 'dark';
  }
  function cssVar(name, fb) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fb;
  }
  function fmt(v, d, suf) {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    return v.toFixed(d) + (suf || '');
  }
  function fmtSgn(v, d, suf) {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    return (v >= 0 ? '+' : '') + v.toFixed(d) + (suf || '');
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
    var fn = 'gf_' + mkt + '.json';
    return fetchJSONFallback(['../gf/data/' + fn, '/tools/gf/data/' + fn]).then(function (d) {
      state.shards[mkt] = d;
      return d;
    });
  }

  function quantile(sorted, q) {
    var pos = (sorted.length - 1) * q;
    var lo = Math.floor(pos), hi = Math.ceil(pos);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }

  function buildQuickChips() {
    var box = document.getElementById('quickChips');
    box.innerHTML = QUICK_CODES.filter(function (c) { return !!state.itemMap[c]; }).map(function (c) {
      return '<button type="button" class="chip' + (c === state.curCode ? ' on' : '') + '" data-code="' + c + '">' + c + ' ' + state.itemMap[c].n.slice(0, 4) + '</button>';
    }).join('');
    box.querySelectorAll('.chip').forEach(function (b) {
      b.addEventListener('click', function () { selectStock(b.getAttribute('data-code')); });
    });
  }

  function computeAttribution(validPts, lookbackQ) {
    if (validPts.length < 2) return null;
    var end = validPts[validPts.length - 1];
    var startIdx = Math.max(0, validPts.length - 1 - lookbackQ);
    var st = validPts[startIdx];
    if (st.px <= 0 || end.px <= 0 || st.e <= 0 || end.e <= 0 || st.m <= 0 || end.m <= 0) return null;
    var tot = (end.px / st.px - 1) * 100.0;
    var lnP = Math.log(end.px / st.px);
    var lnE = Math.log(end.e / st.e);
    var lnM = Math.log(end.m / st.m);
    var eContrib, mContrib;
    if (Math.abs(lnP) < 1e-6) {
      eContrib = (end.e / st.e - 1) * 100.0;
      mContrib = tot - eContrib;
    } else {
      eContrib = tot * (lnE / lnP);
      mContrib = tot * (lnM / lnP);
    }
    return {
      tot: Number(tot.toFixed(1)),
      e: Number(eContrib.toFixed(1)),
      m: Number(mContrib.toFixed(1)),
      qSpan: st.q + '~' + end.q
    };
  }

  function renderAll() {
    var it = state.itemMap[state.curCode];
    if (!it) return;
    var shard = state.shards[it.m];
    if (!shard || !shard[it.c]) return;
    var rec = shard[it.c];
    var mk = state.mult;
    var mm = MULT_META[mk];

    buildQuickChips();
    document.getElementById('stockTitle').textContent = it.c + ' · ' + it.n;
    document.getElementById('stockMeta').innerHTML =
      '<span>市场：<b>' + it.m + '</b></span>' +
      '<span>行业：<b>' + (it.s || '—') + '</b></span>' +
      '<span>估值维度：<b>' + mm.name + '（' + mm.base + '）</b></span>';
    document.getElementById('stockLinks').innerHTML =
      '<a class="slink" href="../des/?code=' + encodeURIComponent(it.c) + '">全景研报 DES →</a>' +
      '<a class="slink" href="../gf/?code=' + encodeURIComponent(it.c) + '">基本面 GF →</a>' +
      '<a class="slink" href="../eeo/?code=' + encodeURIComponent(it.c) + '">一致预期 EEO →</a>' +
      '<a class="slink" href="../rv/?code=' + encodeURIComponent(it.c) + '">可比估值 RV →</a>';

    var mArr = rec[mk] || [];
    var validPts = [];
    for (var i = 0; i < rec.q.length; i++) {
      var px = rec.px[i], mv = mArr[i];
      if (px && mv && px > 0 && mv > 0) {
        validPts.push({ q: rec.q[i], px: px, m: mv, e: px / mv });
      }
    }

    if (validPts.length < 4) {
      document.getElementById('kpiGrid').innerHTML = '<div class="kpi" style="grid-column:1/-1"><div class="kl">提示</div><div class="kv">该标的 ' + mm.name + ' 有效样本不足（可能处于亏损期），请切换 P/B 或 P/S 河道</div></div>';
      ['chartBand', 'chartAttrib', 'chartMult'].forEach(function (id) { var c = getChart(id); if (c) c.clear(); });
      document.querySelector('#bandTable tbody').innerHTML = '';
      return;
    }

    var mVals = validPts.map(function (p) { return p.m; });
    var sortedM = mVals.slice().sort(function (a, b) { return a - b; });
    var meanM = mVals.reduce(function (a, b) { return a + b; }, 0) / mVals.length;
    var sdM = Math.sqrt(mVals.reduce(function (a, b) { return a + (b - meanM) * (b - meanM); }, 0) / mVals.length);

    var levels, lbls;
    if (state.bandMode === 'pct') {
      levels = [quantile(sortedM, 0.9), quantile(sortedM, 0.75), quantile(sortedM, 0.5), quantile(sortedM, 0.25), quantile(sortedM, 0.1)];
      lbls = ['90% 高位 (' + levels[0].toFixed(1) + 'x)', '75% 偏高 (' + levels[1].toFixed(1) + 'x)', '50% 中位 (' + levels[2].toFixed(1) + 'x)', '25% 偏低 (' + levels[3].toFixed(1) + 'x)', '10% 低位 (' + levels[4].toFixed(1) + 'x)'];
    } else {
      var minFloor = Math.max(0.1, sortedM[0] * 0.7);
      levels = [meanM + 2 * sdM, meanM + sdM, meanM, Math.max(minFloor, meanM - sdM), Math.max(minFloor * 0.8, meanM - 2 * sdM)];
      lbls = ['+2σ 极高 (' + levels[0].toFixed(1) + 'x)', '+1σ 偏高 (' + levels[1].toFixed(1) + 'x)', '5Y均值 (' + levels[2].toFixed(1) + 'x)', '-1σ 偏低 (' + levels[3].toFixed(1) + 'x)', '-2σ 极低 (' + levels[4].toFixed(1) + 'x)'];
    }

    var last = validPts[validPts.length - 1];
    var pctRank = Math.round(sortedM.filter(function (v) { return v <= last.m; }).length / sortedM.length * 100);
    var midM = levels[2];
    var fairPx = last.e * midM;
    var revUp = (midM / last.m - 1) * 100.0;
    var zScore = sdM > 1e-6 ? (last.m - meanM) / sdM : 0;

    var att5 = computeAttribution(validPts, validPts.length - 1);
    var cards = [
      { l: '最新股价 / 中枢合理价', v: fmt(last.px, 2, '') + ' / ' + fmt(fairPx, 2, ''), s: '回归 5Y 中枢空间 ' + fmtSgn(revUp, 1, '%'), cls: revUp >= 0 ? 'up' : 'dn' },
      { l: '最新 ' + mm.name + ' / 5Y 中枢', v: fmt(last.m, 2, 'x') + ' / ' + fmt(midM, 2, 'x'), s: '当前处于 5Y ' + pctRank + '% 分位' },
      { l: '估值偏离 Z-Score', v: fmtSgn(zScore, 2, 'σ'), s: zScore >= 1 ? '高于 +1σ 偏贵区间' : (zScore <= -1 ? '低于 -1σ 便宜区间' : '处于 ±1σ 合理区间') },
      { l: '最新 ' + mm.base, v: fmt(last.e, 2, ''), s: '5Y初 ' + fmt(validPts[0].e, 2, '') + ' (' + fmtSgn((last.e / validPts[0].e - 1) * 100, 1, '%') + ')' },
      { l: '5Y 业绩驱动贡献', v: att5 ? fmtSgn(att5.e, 1, '%') : '—', s: '5Y 总涨跌 ' + (att5 ? fmtSgn(att5.tot, 1, '%') : '—') },
      { l: '5Y 估值扩张/收缩', v: att5 ? fmtSgn(att5.m, 1, '%') : '—', s: att5 && Math.abs(att5.e) >= Math.abs(att5.m) ? '以业绩增长为主导' : '以估值波动为主导' }
    ];
    document.getElementById('kpiGrid').innerHTML = cards.map(function (c) {
      return '<div class="kpi"><div class="kl">' + c.l + '</div><div class="kv ' + (c.cls || '') + '">' + c.v + '</div><div class="ks">' + c.s + '</div></div>';
    }).join('');

    var dark = isDark();
    var ink = dark ? '#d8dee9' : '#3d4750';
    var split = dark ? 'rgba(255,255,255,.08)' : 'rgba(16,20,24,.07)';
    var qs = validPts.map(function (p) { return p.q; });
    var bandCols = ['#e11d48', '#f59e0b', '#2b5f8a', '#10b981', '#059669'];

    // 1. Rainbow Valuation Band Chart
    document.getElementById('bandTitle').textContent = '5 年 ' + mm.name + ' 彩虹估值河道（股价 vs 历史倍数通道）';
    var chBand = getChart('chartBand');
    if (chBand) {
      var bSeries = levels.map(function (lv, idx) {
        return {
          name: lbls[idx], type: 'line', smooth: true, symbol: 'none',
          data: validPts.map(function (p) { return Number((p.e * lv).toFixed(2)); }),
          lineStyle: { width: idx === 2 ? 2 : 1.5, type: idx === 2 ? 'dashed' : 'solid', color: bandCols[idx], opacity: 0.85 },
          itemStyle: { color: bandCols[idx] }
        };
      });
      bSeries.push({
        name: '实际股价', type: 'line', smooth: 0.15, symbolSize: 5,
        data: validPts.map(function (p) { return p.px; }),
        lineStyle: { width: 3.2, color: dark ? '#f8fafc' : '#101418' },
        itemStyle: { color: dark ? '#f8fafc' : '#101418' },
        z: 10
      });
      chBand.setOption({
        animationDuration: 280,
        tooltip: { trigger: 'axis' },
        legend: { top: 0, type: 'scroll', textStyle: { color: ink, fontSize: 11 } },
        grid: { left: 54, right: 24, top: 38, bottom: 44 },
        xAxis: { type: 'category', data: qs, axisLabel: { color: ink, fontSize: 10.5 } },
        yAxis: { type: 'value', scale: true, axisLabel: { color: ink, fontSize: 10.5 }, splitLine: { lineStyle: { color: split } } },
        dataZoom: [{ type: 'inside', start: 0, end: 100 }, { type: 'slider', height: 16, bottom: 6, borderColor: split, textStyle: { color: ink } }],
        series: bSeries
      }, true);
    }

    // 2. Earnings vs Valuation Attribution Chart (1Y / 3Y / 5Y)
    var a1 = computeAttribution(validPts, 4);
    var a3 = computeAttribution(validPts, 12);
    var a5 = att5;
    var attRows = [
      { l: '近 1 年', d: a1 },
      { l: '近 3 年', d: a3 },
      { l: '近 5 年', d: a5 }
    ].filter(function (x) { return !!x.d; });

    var chAtt = getChart('chartAttrib');
    if (chAtt) {
      chAtt.setOption({
        animationDuration: 280,
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
        legend: { top: 0, textStyle: { color: ink, fontSize: 11 } },
        grid: { left: 50, right: 18, top: 34, bottom: 28 },
        xAxis: { type: 'category', data: attRows.map(function (x) { return x.l; }), axisLabel: { color: ink, fontSize: 11.5, fontWeight: 'bold' } },
        yAxis: { type: 'value', axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}%' }, splitLine: { lineStyle: { color: split } } },
        series: [
          { name: '总涨跌幅 (%)', type: 'bar', barMaxWidth: 24, data: attRows.map(function (x) { return x.d.tot; }), itemStyle: { color: '#2b5f8a', borderRadius: [4, 4, 0, 0] }, label: { show: true, position: 'top', fontSize: 10.5, color: ink, formatter: '{c}%' } },
          { name: mm.base + ' 业绩贡献 (%)', type: 'bar', barMaxWidth: 24, data: attRows.map(function (x) { return x.d.e; }), itemStyle: { color: '#059669', borderRadius: [4, 4, 0, 0] }, label: { show: true, position: 'top', fontSize: 10.5, color: ink, formatter: '{c}%' } },
          { name: mm.name + ' 估值贡献 (%)', type: 'bar', barMaxWidth: 24, data: attRows.map(function (x) { return x.d.m; }), itemStyle: { color: '#d97706', borderRadius: [4, 4, 0, 0] }, label: { show: true, position: 'top', fontSize: 10.5, color: ink, formatter: '{c}%' } }
        ]
      }, true);
    }

    // 3. Multiple Mean-Reversion Band Chart
    document.getElementById('multTitle').textContent = '5 年 ' + mm.name + ' 倍数均值回归通道';
    var chM = getChart('chartMult');
    if (chM) {
      chM.setOption({
        animationDuration: 280,
        tooltip: { trigger: 'axis' },
        grid: { left: 48, right: 24, top: 28, bottom: 28 },
        xAxis: { type: 'category', data: qs, axisLabel: { color: ink, fontSize: 10.5 } },
        yAxis: { type: 'value', scale: true, axisLabel: { color: ink, fontSize: 10.5, formatter: '{value}x' }, splitLine: { lineStyle: { color: split } } },
        series: [{
          name: mm.name, type: 'line', smooth: true, data: mVals,
          lineStyle: { width: 2.5, color: '#6355a8' }, itemStyle: { color: '#6355a8' },
          areaStyle: { color: 'rgba(99,85,168,.12)' },
          markLine: {
            silent: true, symbol: 'none',
            data: [
              { yAxis: Number(levels[1].toFixed(2)), lineStyle: { type: 'dashed', color: '#f59e0b' }, label: { formatter: '+1σ/75% ' + levels[1].toFixed(1) + 'x', color: '#f59e0b', fontSize: 10 } },
              { yAxis: Number(levels[2].toFixed(2)), lineStyle: { type: 'dashed', color: '#2b5f8a' }, label: { formatter: '中枢 ' + levels[2].toFixed(1) + 'x', color: '#2b5f8a', fontSize: 10 } },
              { yAxis: Number(levels[3].toFixed(2)), lineStyle: { type: 'dashed', color: '#059669' }, label: { formatter: '-1σ/25% ' + levels[3].toFixed(1) + 'x', color: '#059669', fontSize: 10 } }
            ]
          }
        }]
      }, true);
    }

    // 4. Table
    document.querySelector('#bandTable thead').innerHTML =
      '<tr><th>季度</th><th>实际股价</th><th>' + mm.name + ' (x)</th><th>' + mm.base + '</th><th>中枢合理价</th><th>偏离中枢</th><th>高位带价格</th><th>低位带价格</th></tr>';
    document.querySelector('#bandTable tbody').innerHTML = validPts.slice().reverse().map(function (p) {
      var fp = p.e * midM;
      var dev = (p.px / fp - 1) * 100.0;
      return '<tr><td>' + p.q + '</td><td><b>' + p.px.toFixed(2) + '</b></td><td>' + p.m.toFixed(2) + 'x</td><td>' + p.e.toFixed(2) + '</td>' +
        '<td>' + fp.toFixed(2) + '</td><td>' + fmtSgn(dev, 1, '%') + '</td><td>' + (p.e * levels[1]).toFixed(2) + '</td><td>' + (p.e * levels[3]).toFixed(2) + '</td></tr>';
    }).join('');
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
    loadShard(it.m).then(renderAll).catch(function (err) {
      document.getElementById('stockTitle').textContent = '加载失败：' + (err && err.message || err);
    });
  }

  function setupEvents() {
    var inp = document.getElementById('stockSearch');
    var dd = document.getElementById('searchDd');
    inp.addEventListener('input', function () {
      var q = inp.value.trim().toUpperCase();
      if (!q || !state.index) { dd.classList.remove('open'); return; }
      var hits = state.index.items.filter(function (x) {
        return x.c.toUpperCase().indexOf(q) !== -1 || (x.n && x.n.toUpperCase().indexOf(q) !== -1);
      }).slice(0, 16);
      dd.innerHTML = hits.length ? hits.map(function (x) {
        return '<div class="dd-item" data-code="' + x.c + '"><span class="dd-code">' + x.c + '</span><span>' + x.n + '</span><span class="dd-mkt">' + x.m + '</span><span class="dd-sec">' + (x.s || '') + '</span></div>';
      }).join('') : '<div class="dd-item" style="color:var(--ink3)">未找到匹配标的</div>';
      dd.querySelectorAll('.dd-item[data-code]').forEach(function (el) {
        el.addEventListener('click', function () { selectStock(el.getAttribute('data-code')); });
      });
      dd.classList.add('open');
    });
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.search-wrap')) dd.classList.remove('open');
    });

    document.querySelectorAll('#multBar .pill').forEach(function (b) {
      b.addEventListener('click', function () {
        state.mult = b.getAttribute('data-m');
        document.querySelectorAll('#multBar .pill').forEach(function (x) { x.classList.toggle('on', x === b); });
        renderAll();
      });
    });
    document.querySelectorAll('#bandBar .pill').forEach(function (b) {
      b.addEventListener('click', function () {
        state.bandMode = b.getAttribute('data-b');
        document.querySelectorAll('#bandBar .pill').forEach(function (x) { x.classList.toggle('on', x === b); });
        renderAll();
      });
    });

    document.getElementById('exportCsvBtn').addEventListener('click', function () {
      var rows = Array.prototype.slice.call(document.querySelectorAll('#bandTable tr')).map(function (tr) {
        return Array.prototype.slice.call(tr.children).map(function (td) { return '"' + td.textContent.replace(/"/g, '""') + '"'; }).join(',');
      });
      var blob = new Blob(['\uFEFF' + rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'bbg_pebd_' + state.curCode + '_' + state.mult + '.csv';
      a.click();
    });

    window.addEventListener('resize', function () {
      ['chartBand', 'chartAttrib', 'chartMult'].forEach(function (id) {
        var el = document.getElementById(id);
        var inst = el && echarts.getInstanceByDom(el);
        if (inst) inst.resize();
      });
    });
    window.addEventListener('wb-theme-change', renderAll);
    window.addEventListener('wb-color-change', renderAll);
  }

  function init() {
    setupEvents();
    fetchJSONFallback(['../gf/data/gf_index.json', '/tools/gf/data/gf_index.json'])
      .then(function (idx) {
        state.index = idx;
        idx.items.forEach(function (x) { state.itemMap[x.c] = x; });
        document.getElementById('asof').textContent = '数据截至 ' + (idx.asof || idx.updated_at) + ' · ' + idx.count + ' 只标的';
        var params = new URLSearchParams(window.location.search);
        var req = (params.get('code') || '').trim();
        var initCode = 'AAPL';
        if (req) {
          var up = req.toUpperCase();
          var found = state.itemMap[req] || idx.items.find(function (x) { return x.c.toUpperCase() === up || x.c.toUpperCase().indexOf(up) === 0; });
          if (found) initCode = found.c;
        }
        selectStock(initCode);
      })
      .catch(function (err) {
        document.getElementById('stockTitle').textContent = '索引加载失败：' + (err && err.message || err);
      });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
