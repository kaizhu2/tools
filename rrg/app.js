(function () {
  'use strict';

  var PAL = ['#2563eb', '#d97706', '#10b981', '#dc2626', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#ea580c', '#4f46e5', '#0d9488', '#64748b'];

  var PRESETS = {
    mag7:   { bm: '^GSPC', codes: ['AAPL', 'MSFT', 'NVDA', 'META', 'GOOGL', 'AMZN', 'TSLA'], lbl: '美股科技七巨头 vs 标普500' },
    hktech: { bm: '^HSI',  codes: ['00700', '09988', '03690', '01810', '09618', '09999', '09888', '01024'], lbl: '港股互联网龙头 vs 恒生指数' },
    semi:   { bm: '^GSPC', codes: ['NVDA', 'AVGO', 'AMD', 'TSM', 'QCOM', 'INTC', 'ASML', '00981'], lbl: '全球半导体龙头 vs 标普500' }
  };

  var state = {
    meta: null,
    prices: null,
    scope: 'sec_US',
    tail: 8,
    frameIdx: 0,      // index into computed RRG frames
    playing: false,
    timer: null,
    model: null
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
  function fmtPct(v, plus) {
    if (v == null || !isFinite(v)) return '—';
    return (plus && v > 0 ? '+' : '') + v.toFixed(1) + '%';
  }
  function fetchArrayBuffer(urls) {
    var i = 0;
    function next(err) {
      if (i >= urls.length) return Promise.reject(err || new Error('Binary load failed'));
      var u = urls[i++];
      return fetch(u, { cache: 'default' })
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); })
        .catch(function (e) { return next(e); });
    }
    return next();
  }

  function ema(arr, span) {
    var k = 2 / (span + 1);
    var out = new Array(arr.length).fill(NaN);
    var prev = NaN;
    for (var i = 0; i < arr.length; i++) {
      var v = arr[i];
      if (!isFinite(v)) continue;
      prev = isFinite(prev) ? (v * k + prev * (1 - k)) : v;
      out[i] = prev;
    }
    return out;
  }

  function rollingZ100(arr, win) {
    var out = new Array(arr.length).fill(NaN);
    for (var i = win - 1; i < arr.length; i++) {
      var s = 0, cnt = 0;
      for (var j = i - win + 1; j <= i; j++) { if (isFinite(arr[j])) { s += arr[j]; cnt++; } }
      if (cnt < Math.floor(win * 0.6)) continue;
      var mu = s / cnt, vs = 0;
      for (var j = i - win + 1; j <= i; j++) { if (isFinite(arr[j])) vs += (arr[j] - mu) * (arr[j] - mu); }
      var sd = Math.sqrt(vs / Math.max(1, cnt - 1));
      if (sd > 1e-9 && isFinite(arr[i])) {
        out[i] = 100 + ((arr[i] - mu) / sd) * 2.0; // standard JdK scaling around 100
      }
    }
    return out;
  }

  function findIdx(code) {
    var q = code.toUpperCase();
    for (var i = 0; i < state.meta.items.length; i++) {
      var c = state.meta.items[i].c.toUpperCase();
      if (c === q || c.split('.')[0] === q) return i;
    }
    return -1;
  }

  /* ---- Build RRG Series (JdK RS-Ratio & RS-Momentum) ---- */
  function buildModel() {
    if (!state.meta || !state.prices) return null;
    var nD = state.meta.n_dates;
    var dates = state.meta.dates;
    var bmCode, members = [], title = '';

    if (state.scope.startsWith('sec_')) {
      var mk = state.scope.split('_')[1];
      bmCode = mk === 'A' ? '000300.SH' : (mk === 'HK' ? '^HSI' : '^GSPC');
      title = (mk === 'A' ? 'A股各行业 vs 沪深300' : (mk === 'HK' ? '港股各行业 vs 恒生指数' : '美股各行业 vs 标普500'));
      var bySec = {};
      state.meta.items.forEach(function (it) {
        if (it.m === mk) {
          if (!bySec[it.s]) bySec[it.s] = [];
          bySec[it.s].push(it.i);
        }
      });
      Object.keys(bySec).filter(function (s) { return bySec[s].length >= 6; }).forEach(function (sec) {
        // Equal-weight cumulative sector index
        var idxs = bySec[sec];
        var nav = new Float64Array(nD);
        nav[0] = 100;
        for (var t = 1; t < nD; t++) {
          var sr = 0, cnt = 0;
          for (var k = 0; k < idxs.length; k++) {
            var b = idxs[k] * nD;
            var p0 = state.prices[b + t - 1], p1 = state.prices[b + t];
            if (isFinite(p0) && isFinite(p1) && p0 > 0) {
              sr += Math.max(-0.5, Math.min(0.8, p1 / p0 - 1));
              cnt++;
            }
          }
          nav[t] = nav[t - 1] * (1 + (cnt ? sr / cnt : 0));
        }
        members.push({ id: sec, name: sec + ' (' + idxs.length + ')', px: nav });
      });
    } else {
      var pr = PRESETS[state.scope];
      bmCode = pr.bm;
      title = pr.lbl;
      pr.codes.forEach(function (c) {
        var idx = findIdx(c);
        if (idx < 0) return;
        var it = state.meta.items[idx];
        var arr = new Float64Array(nD);
        var b = idx * nD;
        for (var t = 0; t < nD; t++) arr[t] = state.prices[b + t];
        members.push({ id: it.c, name: toSimp(it.n), px: arr });
      });
    }

    var bmIdx = findIdx(bmCode);
    if (bmIdx < 0 || !members.length) return null;
    var bmPx = new Float64Array(nD);
    var bmBase = bmIdx * nD;
    for (var t = 0; t < nD; t++) bmPx[t] = state.prices[bmBase + t];

    var computed = members.map(function (m, mi) {
      var rs = new Array(nD).fill(NaN);
      for (var t = 0; t < nD; t++) {
        if (isFinite(m.px[t]) && isFinite(bmPx[t]) && bmPx[t] > 0) rs[t] = (m.px[t] / bmPx[t]) * 100;
      }
      var rsSm = ema(rs, 10);
      var rsRatio = rollingZ100(rsSm, 26);
      var roc = new Array(nD).fill(NaN);
      for (var t = 1; t < nD; t++) {
        if (isFinite(rsRatio[t]) && isFinite(rsRatio[t - 1])) roc[t] = (rsRatio[t] / rsRatio[t - 1] - 1) * 100;
      }
      var rsMom = rollingZ100(ema(roc, 8), 26);
      return { id: m.id, name: m.name, color: PAL[mi % PAL.length], px: m.px, rs: rs, ratio: rsRatio, mom: rsMom };
    });

    // Valid playback window: last 80 weeks where ratio & mom exist
    var validFrames = [];
    for (var t = Math.max(40, nD - 80); t < nD; t++) {
      if (computed.some(function (c) { return isFinite(c.ratio[t]) && isFinite(c.mom[t]); })) {
        validFrames.push(t);
      }
    }
    return { title: title, dates: dates, bmPx: bmPx, items: computed, frames: validFrames };
  }

  function quadOf(x, y) {
    if (x >= 100 && y >= 100) return { k: 'lead', lbl: '领涨 Leading' };
    if (x >= 100 && y < 100)  return { k: 'weak', lbl: '走弱 Weakening' };
    if (x < 100  && y < 100)  return { k: 'lag',  lbl: '落后 Lagging' };
    return { k: 'imp', lbl: '改善 Improving' };
  }

  function renderFrame() {
    var M = state.model;
    if (!M || !M.frames.length) return;
    var fPos = Math.min(M.frames.length - 1, Math.max(0, state.frameIdx));
    var tCur = M.frames[fPos];
    var dtCur = M.dates[tCur];
    document.getElementById('curDateLbl').textContent = dtCur;
    document.getElementById('heroSub').textContent = M.title + ' · 截至 ' + dtCur + ' · 拖尾 ' + state.tail + ' 周';

    var qCounts = { lead: [], weak: [], lag: [], imp: [] };
    var series = [];
    var tableRows = [];

    var minX = 96, maxX = 104, minY = 96, maxY = 104;

    M.items.forEach(function (it) {
      var x = it.ratio[tCur], y = it.mom[tCur];
      if (!isFinite(x) || !isFinite(y)) return;
      var q = quadOf(x, y);
      qCounts[q.k].push(it.name);

      var pts = [];
      for (var k = Math.max(0, tCur - state.tail + 1); k <= tCur; k++) {
        var rx = it.ratio[k], ry = it.mom[k];
        if (isFinite(rx) && isFinite(ry)) {
          pts.push([+rx.toFixed(2), +ry.toFixed(2), M.dates[k]]);
          if (rx < minX) minX = rx;
          if (rx > maxX) maxX = rx;
          if (ry < minY) minY = ry;
          if (ry > maxY) maxY = ry;
        }
      }
      if (!pts.length) return;

      // Tail line
      series.push({
        name: it.name,
        type: 'line',
        data: pts,
        showSymbol: true,
        symbolSize: function (_, pr) { return pr.dataIndex === pts.length - 1 ? 12 : 4; },
        lineStyle: { width: 2.2, color: it.color, opacity: 0.82 },
        itemStyle: { color: it.color },
        label: {
          show: true,
          position: 'top',
          formatter: function (pr) { return pr.dataIndex === pts.length - 1 ? it.name : ''; },
          fontSize: 11,
          fontWeight: 'bold',
          color: it.color
        }
      });

      var relRet = function (w) {
        if (tCur >= w && isFinite(it.rs[tCur]) && isFinite(it.rs[tCur - w]) && it.rs[tCur - w] > 0) {
          return ((it.rs[tCur] / it.rs[tCur - w]) - 1) * 100;
        }
        return null;
      };
      tableRows.push({
        name: it.name, color: it.color, q: q, x: x, y: y,
        r4: relRet(4), r13: relRet(13), r52: relRet(52),
        dist: Math.sqrt((x - 100) * (x - 100) + (y - 100) * (y - 100))
      });
    });

    // Render 4 Quadrant KPIs
    document.getElementById('kpiStrip').innerHTML =
      '<div class="rrg-kpi q-lead"><div class="rrg-kpi-lbl">领涨象限 Leading (RS>100, Mom>100)</div><div class="rrg-kpi-val">' + qCounts.lead.length + ' 个</div><div class="rrg-kpi-sub">' + esc(qCounts.lead.slice(0, 4).join(' · ') || '暂无') + '</div></div>' +
      '<div class="rrg-kpi q-weak"><div class="rrg-kpi-lbl">走弱象限 Weakening (RS>100, Mom<100)</div><div class="rrg-kpi-val">' + qCounts.weak.length + ' 个</div><div class="rrg-kpi-sub">' + esc(qCounts.weak.slice(0, 4).join(' · ') || '暂无') + '</div></div>' +
      '<div class="rrg-kpi q-lag"><div class="rrg-kpi-lbl">落后象限 Lagging (RS<100, Mom<100)</div><div class="rrg-kpi-val">' + qCounts.lag.length + ' 个</div><div class="rrg-kpi-sub">' + esc(qCounts.lag.slice(0, 4).join(' · ') || '暂无') + '</div></div>' +
      '<div class="rrg-kpi q-imp"><div class="rrg-kpi-lbl">改善象限 Improving (RS<100, Mom>100)</div><div class="rrg-kpi-val">' + qCounts.imp.length + ' 个</div><div class="rrg-kpi-sub">' + esc(qCounts.imp.slice(0, 4).join(' · ') || '暂无') + '</div></div>';

    // Symmetric padding around 100
    var padX = Math.max(4, Math.ceil(Math.max(100 - minX, maxX - 100) + 1));
    var padY = Math.max(4, Math.ceil(Math.max(100 - minY, maxY - 100) + 1));

    var ch = getChart('chartRrg');
    if (ch) {
      // Quadrant background markArea attached to first series
      if (series.length) {
        series[0].markLine = {
          silent: true, symbol: 'none',
          lineStyle: { color: '#64748b', width: 1.5, type: 'solid' },
          data: [{ xAxis: 100 }, { yAxis: 100 }]
        };
        series[0].markArea = {
          silent: true,
          data: [
            [{ xAxis: 100, yAxis: 100, itemStyle: { color: 'rgba(18,135,74,0.06)' }, name: '领涨 Leading' }, { xAxis: 100 + padX, yAxis: 100 + padY }],
            [{ xAxis: 100, yAxis: 100 - padY, itemStyle: { color: 'rgba(217,119,6,0.06)' }, name: '走弱 Weakening' }, { xAxis: 100 + padX, yAxis: 100 }],
            [{ xAxis: 100 - padX, yAxis: 100 - padY, itemStyle: { color: 'rgba(200,54,43,0.06)' }, name: '落后 Lagging' }, { xAxis: 100, yAxis: 100 }],
            [{ xAxis: 100 - padX, yAxis: 100, itemStyle: { color: 'rgba(37,99,235,0.06)' }, name: '改善 Improving' }, { xAxis: 100, yAxis: 100 + padY }]
          ],
          label: { show: true, position: 'inside', color: '#94a3b8', fontSize: 12, fontWeight: 'bold' }
        };
      }
      ch.setOption({
        animation: false,
        tooltip: {
          trigger: 'item', confine: true,
          formatter: function (pr) {
            var d = pr.data;
            return '<b>' + esc(pr.seriesName) + '</b> (' + d[2] + ')<br>RS-Ratio: <b>' + d[0] + '</b><br>RS-Momentum: <b>' + d[1] + '</b>';
          }
        },
        legend: { top: 0, type: 'scroll' },
        grid: { top: 38, left: 50, right: 24, bottom: 38, containLabel: true },
        xAxis: { type: 'value', name: 'JdK RS-Ratio (相对趋势)', nameLocation: 'middle', nameGap: 24, min: 100 - padX, max: 100 + padX },
        yAxis: { type: 'value', name: 'JdK RS-Momentum (相对动量)', min: 100 - padY, max: 100 + padY },
        series: series
      }, true);
    }

    // Table
    tableRows.sort(function (a, b) { return b.x - a.x; });
    var body = tableRows.map(function (r) {
      return '<tr>' +
        '<td class="tl"><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:' + r.color + ';margin-right:6px"></span><b>' + esc(r.name) + '</b></td>' +
        '<td class="tl"><span class="rrg-qbadge ' + r.q.k + '">' + r.q.lbl + '</span></td>' +
        '<td style="font-weight:700">' + r.x.toFixed(2) + '</td>' +
        '<td style="font-weight:700">' + r.y.toFixed(2) + '</td>' +
        '<td>' + r.dist.toFixed(2) + '</td>' +
        '<td class="' + (r.r4 != null ? (r.r4 >= 0 ? 'val-up' : 'val-down') : '') + '">' + fmtPct(r.r4, true) + '</td>' +
        '<td class="' + (r.r13 != null ? (r.r13 >= 0 ? 'val-up' : 'val-down') : '') + '">' + fmtPct(r.r13, true) + '</td>' +
        '<td class="' + (r.r52 != null ? (r.r52 >= 0 ? 'val-up' : 'val-down') : '') + '">' + fmtPct(r.r52, true) + '</td>' +
      '</tr>';
    }).join('');
    document.getElementById('tblWrap').innerHTML =
      '<table class="rrg-tbl"><thead><tr><th class="tl">板块 / 标的</th><th class="tl">当前象限</th><th>RS-Ratio</th><th>RS-Momentum</th><th>偏离度</th><th>4W 相对超额</th><th>13W 相对超额</th><th>52W 相对超额</th></tr></thead><tbody>' + body + '</tbody></table>';
  }

  function stopPlay() {
    state.playing = false;
    if (state.timer) { clearInterval(state.timer); state.timer = null; }
    var b = document.getElementById('btnPlay');
    if (b) { b.textContent = '▶ 播放轮动动画'; b.classList.remove('paused'); }
  }

  function rebuild() {
    stopPlay();
    state.model = buildModel();
    if (!state.model || !state.model.frames.length) return;
    var sl = document.getElementById('timeSlider');
    sl.max = state.model.frames.length - 1;
    state.frameIdx = state.model.frames.length - 1;
    sl.value = state.frameIdx;
    renderFrame();
  }

  function exportCsv() {
    var M = state.model;
    if (!M) return;
    var tCur = M.frames[state.frameIdx];
    var lines = ['Name,Date,Quadrant,RS_Ratio,RS_Momentum'];
    M.items.forEach(function (it) {
      var x = it.ratio[tCur], y = it.mom[tCur];
      if (isFinite(x) && isFinite(y)) {
        lines.push(['"' + it.name + '"', M.dates[tCur], quadOf(x, y).lbl, x.toFixed(2), y.toFixed(2)].join(','));
      }
    });
    var blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'RRG_' + state.scope + '_' + M.dates[tCur] + '.csv';
    a.click();
  }

  function bindUI() {
    document.getElementById('scopeSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-scope]');
      if (!b) return;
      state.scope = b.dataset.scope;
      this.querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x === b); });
      rebuild();
    });
    document.getElementById('tailSel').addEventListener('change', function (e) {
      state.tail = parseInt(e.target.value, 10);
      renderFrame();
    });
    document.getElementById('timeSlider').addEventListener('input', function (e) {
      stopPlay();
      state.frameIdx = parseInt(e.target.value, 10);
      renderFrame();
    });
    document.getElementById('btnPlay').addEventListener('click', function () {
      if (!state.model) return;
      if (state.playing) { stopPlay(); return; }
      state.playing = true;
      this.textContent = '⏸ 暂停播放';
      this.classList.add('paused');
      if (state.frameIdx >= state.model.frames.length - 1) state.frameIdx = 0;
      state.timer = setInterval(function () {
        state.frameIdx++;
        if (state.frameIdx >= state.model.frames.length) {
          state.frameIdx = state.model.frames.length - 1;
          stopPlay();
        }
        document.getElementById('timeSlider').value = state.frameIdx;
        renderFrame();
      }, 240);
    });
    document.getElementById('btnExportCsv').addEventListener('click', exportCsv);
  }

  function init() {
    bindUI();
    var mUrls = ['../hs/data/hs_meta.json', '/tools/hs/data/hs_meta.json'];
    var bUrls = ['../hs/data/hs_prices.bin', '/tools/hs/data/hs_prices.bin'];
    var pMeta = (window.WBFetch && WBFetch.fetchJSON)
      ? WBFetch.fetchJSON(mUrls, { cacheKey: 'hs_meta_v1', timeoutMs: 15000 })
      : fetch(mUrls[0]).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });

    Promise.all([pMeta, fetchArrayBuffer(bUrls)])
      .then(function (res) {
        state.meta = res[0];
        state.prices = new Float32Array(res[1]);
        document.getElementById('asofTxt').textContent =
          '数据截至 ' + (state.meta.asof_date || '') + ' · 5Y 相对旋转轮动';
        rebuild();
      })
      .catch(function (err) {
        document.getElementById('tblWrap').innerHTML =
          '<div class="rrg-err">RRG 数据加载失败：' + esc(err && err.message ? err.message : String(err)) + '</div>';
      });
  }

  init();
})();
