(function () {
  'use strict';

  var MONTHS_ZH = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];
  var MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  var state = {
    meta: null,
    closes: null,      // Float32Array [nItems * nSlots]
    itemIdx: 0,
    spreadCode: '',    // '' or benchmark code
    period: 'month',   // 'semi' | 'month' | 'quarter'
    years: 10,         // default 10Y
    endYear: 2026,
    metric: 'pct',     // 'pct' | 'net' | 'log'
    showExtra: true,
    showHighLow: false,
    inclCurInAvg: false,
    lastModel: null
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
  function fmtVal(v, metric, plus) {
    if (v == null || !isFinite(v)) return '—';
    var pfx = (plus && v > 0) ? '+' : '';
    if (metric === 'net') return pfx + v.toFixed(2);
    return pfx + v.toFixed(2) + '%';
  }
  function fmtCell(v, metric) {
    if (v == null || !isFinite(v)) return '';
    return v.toFixed(2);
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

  /* ---- Period label definitions ---- */
  function periodDefs(period) {
    if (period === 'semi') {
      var arr = [];
      for (var m = 0; m < 12; m++) {
        arr.push({ idx: m * 2, label: (m + 1) + '月下'.replace('下', '上'), short: (m + 1) + '上', en: MONTHS_EN[m] + ' 1H', slots: [m * 2] });
        arr.push({ idx: m * 2 + 1, label: (m + 1) + '月下', short: (m + 1) + '下', en: MONTHS_EN[m] + ' 2H', slots: [m * 2 + 1] });
      }
      return arr;
    }
    if (period === 'quarter') {
      return [
        { idx: 0, label: 'Q1 (1-3月)', short: 'Q1', en: 'Q1', startSlotOff: 0, endSlotOff: 5 },
        { idx: 1, label: 'Q2 (4-6月)', short: 'Q2', en: 'Q2', startSlotOff: 6, endSlotOff: 11 },
        { idx: 2, label: 'Q3 (7-9月)', short: 'Q3', en: 'Q3', startSlotOff: 12, endSlotOff: 17 },
        { idx: 3, label: 'Q4 (10-12月)', short: 'Q4', en: 'Q4', startSlotOff: 18, endSlotOff: 23 }
      ];
    }
    var mos = [];
    for (var m = 0; m < 12; m++) {
      mos.push({ idx: m, label: MONTHS_ZH[m], short: MONTHS_EN[m], en: MONTHS_EN[m], startSlotOff: m * 2, endSlotOff: m * 2 + 1 });
    }
    return mos;
  }

  /* ---- Effective close series (absolute or relative ratio A/B) ---- */
  function getEffectiveSeries(idxA, idxB) {
    var nSlots = state.meta.n_slots;
    var out = new Float64Array(nSlots);
    var baseA = idxA * nSlots;
    if (idxB < 0 || idxB === idxA) {
      for (var t = 0; t < nSlots; t++) out[t] = state.closes[baseA + t];
      return out;
    }
    var baseB = idxB * nSlots;
    for (var t = 0; t < nSlots; t++) {
      var a = state.closes[baseA + t], b = state.closes[baseB + t];
      out[t] = (isFinite(a) && isFinite(b) && b > 0) ? (a / b) * 100.0 : NaN;
    }
    return out;
  }

  function calcMetric(p0, p1, metric) {
    if (!isFinite(p0) || !isFinite(p1) || p0 <= 0 || p1 <= 0) return NaN;
    if (metric === 'net') return p1 - p0;
    if (metric === 'log') return Math.log(p1 / p0) * 100.0;
    return ((p1 / p0) - 1.0) * 100.0;
  }

  function mean(arr) {
    if (!arr.length) return NaN;
    var s = 0;
    for (var i = 0; i < arr.length; i++) s += arr[i];
    return s / arr.length;
  }
  function quantile(sorted, q) {
    if (!sorted.length) return NaN;
    var pos = (sorted.length - 1) * q;
    var lo = Math.floor(pos), hi = Math.ceil(pos);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }
  function std(arr) {
    if (arr.length < 2) return NaN;
    var mu = mean(arr), s = 0;
    for (var i = 0; i < arr.length; i++) s += (arr[i] - mu) * (arr[i] - mu);
    return Math.sqrt(s / (arr.length - 1));
  }

  /* ---- Compute Seasonality Model ---- */
  function buildModel() {
    if (!state.meta || !state.closes) return null;
    var meta = state.meta;
    var item = meta.items[state.itemIdx];
    var spreadIdx = state.spreadCode ? findItemIdx(state.spreadCode) : -1;
    var spreadItem = (spreadIdx >= 0 && spreadIdx !== state.itemIdx) ? meta.items[spreadIdx] : null;
    var ser = getEffectiveSeries(state.itemIdx, spreadItem ? spreadIdx : -1);

    var startY = meta.start_year;
    var endY = Math.min(state.endYear, meta.end_year);
    // Align with Bloomberg SEAG: show current endY + N prior completed years (or N years total when inclCurInAvg=true)
    var exclCur = (!state.inclCurInAvg && endY === meta.end_year && state.years < (endY - startY + 1));
    var firstY = Math.max(startY, exclCur ? (endY - state.years) : (endY - state.years + 1));
    var yrs = [];
    for (var y = endY; y >= firstY; y--) yrs.push(y);

    var pdefs = periodDefs(state.period);
    var nP = pdefs.length;

    // Matrix [year][period] = { val, p0, p1 }
    var rows = [];
    var colVals = [];
    for (var p = 0; p < nP; p++) colVals.push([]);
    var annVals = [];

    yrs.forEach(function (y) {
      var yBase = 1 + (y - startY) * 24;
      var cells = [];
      var yrFirstPx = ser[yBase - 1];
      var yrLastPx = NaN;
      var hasAny = false;

      for (var p = 0; p < nP; p++) {
        var s0, s1;
        if (state.period === 'semi') {
          s0 = yBase + p - 1;
          s1 = yBase + p;
        } else {
          s0 = yBase + pdefs[p].startSlotOff - 1;
          s1 = yBase + pdefs[p].endSlotOff;
        }
        // If prev slot is missing, search back up to 1 slot (e.g. Jan 1H holiday)
        var p0 = (s0 >= 0) ? ser[s0] : NaN;
        if (!isFinite(p0) && s0 - 1 >= 0) p0 = ser[s0 - 1];
        var p1 = (s1 < meta.n_slots) ? ser[s1] : NaN;
        if (!isFinite(p1) && state.period !== 'semi' && s1 - 1 > s0) p1 = ser[s1 - 1];
        var v = calcMetric(p0, p1, state.metric);
        if (isFinite(v)) {
          if (!exclCur || y < endY) colVals[p].push({ y: y, v: v });
          hasAny = true;
        }
        if (isFinite(p1)) yrLastPx = p1;
        if (!isFinite(yrFirstPx) && isFinite(p0)) yrFirstPx = p0;
        cells.push({ v: v, p0: p0, p1: p1 });
      }
      var ann = calcMetric(yrFirstPx, yrLastPx, state.metric);
      if (isFinite(ann) && (!exclCur || y < endY)) annVals.push({ y: y, v: ann });
      if (hasAny) rows.push({ year: y, cells: cells, ann: ann });
    });

    // Summary stats per period
    var colStats = colVals.map(function (arr, p) {
      var vs = arr.map(function (x) { return x.v; });
      var sorted = vs.slice().sort(function (a, b) { return a - b; });
      var posN = vs.filter(function (v) { return v > 0; }).length;
      return {
        p: p,
        label: pdefs[p].label,
        short: pdefs[p].short,
        n: vs.length,
        avg: mean(vs),
        med: quantile(sorted, 0.5),
        q1: quantile(sorted, 0.25),
        q3: quantile(sorted, 0.75),
        win: vs.length ? (posN / vs.length) * 100.0 : NaN,
        posN: posN,
        max: sorted.length ? sorted[sorted.length - 1] : NaN,
        min: sorted.length ? sorted[0] : NaN,
        std: std(vs),
        items: arr
      };
    });

    var annVs = annVals.map(function (x) { return x.v; });
    var annSorted = annVs.slice().sort(function (a, b) { return a - b; });
    var annPos = annVs.filter(function (v) { return v > 0; }).length;
    var annStats = {
      n: annVs.length,
      avg: mean(annVs),
      med: quantile(annSorted, 0.5),
      win: annVs.length ? (annPos / annVs.length) * 100.0 : NaN,
      posN: annPos,
      max: annSorted.length ? annSorted[annSorted.length - 1] : NaN,
      min: annSorted.length ? annSorted[0] : NaN,
      std: std(annVs)
    };

    // Cumulative seasonality path per year (always in % return from Dec-end of prior year)
    var cumPaths = [];
    rows.forEach(function (r) {
      var yBase = 1 + (r.year - startY) * 24;
      var basePx = ser[yBase - 1];
      if (!isFinite(basePx) || basePx <= 0) return;
      var pts = [];
      for (var p = 0; p < nP; p++) {
        var s1 = state.period === 'semi' ? (yBase + p) : (yBase + pdefs[p].endSlotOff);
        var px = (s1 < meta.n_slots) ? ser[s1] : NaN;
        if (!isFinite(px) && state.period !== 'semi' && s1 - 1 >= yBase) px = ser[s1 - 1];
        pts.push(isFinite(px) ? +(((px / basePx) - 1) * 100).toFixed(2) : null);
      }
      cumPaths.push({ year: r.year, pts: pts });
    });

    // Recent 5Y vs Prior 5Y regime split (fixed relative to endY)
    var recent5 = [], prior5 = [];
    for (var p = 0; p < nP; p++) {
      var r5 = [], p5 = [];
      for (var y = endY; y > endY - 10 && y >= startY; y--) {
        var yBase = 1 + (y - startY) * 24;
        var s0 = state.period === 'semi' ? (yBase + p - 1) : (yBase + pdefs[p].startSlotOff - 1);
        var s1 = state.period === 'semi' ? (yBase + p) : (yBase + pdefs[p].endSlotOff);
        var p0 = s0 >= 0 ? ser[s0] : NaN;
        var p1 = s1 < meta.n_slots ? ser[s1] : NaN;
        var v = calcMetric(p0, p1, 'pct');
        if (isFinite(v)) {
          if (y > endY - 5) r5.push(v);
          else p5.push(v);
        }
      }
      recent5.push(mean(r5));
      prior5.push(mean(p5));
    }

    return {
      item: item,
      spreadItem: spreadItem,
      pdefs: pdefs,
      rows: rows,
      colStats: colStats,
      annStats: annStats,
      cumPaths: cumPaths,
      recent5: recent5,
      prior5: prior5,
      endY: endY,
      firstY: rows.length ? rows[rows.length - 1].year : firstY,
      avgYears: exclCur ? Math.max(1, rows.length - 1) : rows.length
    };
  }

  /* ---- Heatmap Cell Color (Respects WorkBuddy Global Up/Down Convention!) ---- */
  function hmCellStyle(v, scaleMax) {
    if (!isFinite(v)) return '';
    var mode = updownMode(); // 'hk' = green up / red down; 'cn' = red up / green down
    var isGreen = (mode === 'hk') ? (v >= 0) : (v < 0);
    var mag = Math.min(1, Math.abs(v) / Math.max(1e-6, scaleMax));
    var intensity = 0.18 + Math.pow(mag, 0.72) * 0.76;
    if (isGreen) {
      // Deep Bloomberg emerald green scale
      var r = Math.round(14 + (1 - intensity) * 26);
      var g = Math.round(58 + intensity * 126);
      var b = Math.round(32 + (1 - intensity) * 20);
      return 'background:rgb(' + r + ',' + g + ',' + b + ');color:#ffffff';
    } else {
      // Deep Bloomberg crimson red scale
      var r2 = Math.round(92 + intensity * 138);
      var g2 = Math.round(22 + (1 - intensity) * 26);
      var b2 = Math.round(30 + (1 - intensity) * 28);
      return 'background:rgb(' + r2 + ',' + g2 + ',' + b2 + ');color:#ffffff';
    }
  }

  function currentCalendarPeriodIdx() {
    // Current date is end of Dec -> upcoming period is Jan (idx 0); highlight Dec (last) or Jan (0)
    var now = new Date();
    var m = now.getMonth(); // 0..11
    var d = now.getDate();
    if (state.period === 'semi') return m * 2 + (d > 15 ? 1 : 0);
    if (state.period === 'quarter') return Math.floor(m / 3);
    return m;
  }

  /* ---- Render Everything ---- */
  function renderAll() {
    var M = buildModel();
    state.lastModel = M;
    if (!M) return;
    renderKpis(M);
    renderHeatmap(M);
    renderLineChart(M);
    renderBarWinChart(M);
    renderDispChart(M);
    renderRegimeChart(M);
    renderForwardChart(M);
    syncQuickChips();
  }

  function renderKpis(M) {
    var validCols = M.colStats.filter(function (c) { return c.n >= 2 && isFinite(c.avg); });
    var best = validCols.slice().sort(function (a, b) { return b.avg - a.avg; })[0];
    var worst = validCols.slice().sort(function (a, b) { return a.avg - b.avg; })[0];
    var bestWin = validCols.slice().sort(function (a, b) { return (b.win - a.win) || (b.avg - a.avg); })[0];

    var curIdx = currentCalendarPeriodIdx();
    var nextIdx = (curIdx + 1) % M.pdefs.length;
    var nextCol = M.colStats[nextIdx];
    var sigLbl = nextCol && isFinite(nextCol.avg)
      ? (nextCol.avg > 1.5 && nextCol.win >= 60 ? '历史强势窗口' : (nextCol.avg < -1.0 && nextCol.win <= 40 ? '季节性偏弱' : '季节性中性'))
      : '—';

    var spreadRange = (best && worst) ? (best.avg - worst.avg) : NaN;
    var lblTitle = M.spreadItem
      ? toSimp(M.item.n) + ' / ' + toSimp(M.spreadItem.n)
      : toSimp(M.item.n) + ' (' + M.item.c + ')';

    var clsOf = function (v) { return !isFinite(v) ? '' : (v >= 0 ? 'val-up' : 'val-down'); };

    document.getElementById('kpiStrip').innerHTML =
      '<div class="seag-kpi">' +
        '<div class="seag-kpi-lbl">当前标的 · ' + esc(M.item.m) + ' · ' + esc(M.item.s) + '</div>' +
        '<div class="seag-kpi-val">' + esc(lblTitle) + '</div>' +
        '<div class="seag-kpi-sub">有效年份 ' + M.rows.length + ' 年 (' + M.firstY + '–' + M.endY + ') · 覆盖至 ' + esc(M.item.d1) + '</div>' +
      '</div>' +
      '<div class="seag-kpi">' +
        '<div class="seag-kpi-lbl">下一窗口展望 · ' + (nextCol ? esc(nextCol.label) : '—') + '</div>' +
        '<div class="seag-kpi-val ' + (nextCol ? clsOf(nextCol.avg) : '') + '">' + (nextCol ? fmtVal(nextCol.avg, state.metric, true) : '—') + '</div>' +
        '<div class="seag-kpi-sub">' + sigLbl + ' · 胜率 ' + (nextCol && isFinite(nextCol.win) ? nextCol.win.toFixed(0) + '% (' + nextCol.posN + '/' + nextCol.n + ')' : '—') + '</div>' +
      '</div>' +
      '<div class="seag-kpi">' +
        '<div class="seag-kpi-lbl">历史最强周期 (Best)</div>' +
        '<div class="seag-kpi-val ' + (best ? clsOf(best.avg) : '') + '">' + (best ? esc(best.label) + ' ' + fmtVal(best.avg, state.metric, true) : '—') + '</div>' +
        '<div class="seag-kpi-sub">' + (best ? '中位数 ' + fmtVal(best.med, state.metric, true) + ' · 胜率 ' + best.win.toFixed(0) + '%' : '—') + '</div>' +
      '</div>' +
      '<div class="seag-kpi">' +
        '<div class="seag-kpi-lbl">历史最弱周期 (Worst)</div>' +
        '<div class="seag-kpi-val ' + (worst ? clsOf(worst.avg) : '') + '">' + (worst ? esc(worst.label) + ' ' + fmtVal(worst.avg, state.metric, true) : '—') + '</div>' +
        '<div class="seag-kpi-sub">' + (worst ? '中位数 ' + fmtVal(worst.med, state.metric, true) + ' · 胜率 ' + worst.win.toFixed(0) + '%' : '—') + '</div>' +
      '</div>' +
      '<div class="seag-kpi">' +
        '<div class="seag-kpi-lbl">最高胜率周期 (Win Rate)</div>' +
        '<div class="seag-kpi-val">' + (bestWin ? esc(bestWin.label) + ' ' + bestWin.win.toFixed(0) + '%' : '—') + '</div>' +
        '<div class="seag-kpi-sub">' + (bestWin ? bestWin.posN + '/' + bestWin.n + ' 年上涨 · 均值 ' + fmtVal(bestWin.avg, state.metric, true) : '—') + '</div>' +
      '</div>' +
      '<div class="seag-kpi">' +
        '<div class="seag-kpi-lbl">近 ' + M.rows.length + ' 年全年统计 &amp; 季节性峰谷差</div>' +
        '<div class="seag-kpi-val ' + clsOf(M.annStats.avg) + '">' + fmtVal(M.annStats.avg, state.metric, true) + '</div>' +
        '<div class="seag-kpi-sub">年胜率 ' + (isFinite(M.annStats.win) ? M.annStats.win.toFixed(0) + '%' : '—') + ' · 强弱周期差 ' + (isFinite(spreadRange) ? spreadRange.toFixed(2) + (state.metric === 'net' ? '' : 'pp') : '—') + '</div>' +
      '</div>';
  }

  function renderHeatmap(M) {
    var pLbl = state.period === 'semi' ? '半月度 (24期)' : (state.period === 'quarter' ? '季度 (4期)' : '月度 (12期)');
    var mLbl = state.metric === 'net' ? '涨跌额' : (state.metric === 'log' ? '对数收益 %' : '涨跌幅 %');
    document.getElementById('hmSub').textContent =
      toSimp(M.item.n) + (M.spreadItem ? ' / ' + toSimp(M.spreadItem.n) : '') + ' · ' + pLbl + ' · ' + M.firstY + '–' + M.endY + ' · ' + mLbl;

    // Color scale calibrated to 90th percentile of absolute values so outliers don't wash out normal cells
    var allAbs = [];
    M.rows.forEach(function (r) {
      r.cells.forEach(function (c) { if (isFinite(c.v)) allAbs.push(Math.abs(c.v)); });
    });
    allAbs.sort(function (a, b) { return a - b; });
    var p90 = allAbs.length ? quantile(allAbs, 0.90) : 10;
    var scaleMax = Math.max(state.metric === 'net' ? 1 : (state.period === 'semi' ? 6 : (state.period === 'quarter' ? 18 : 10)), p90);
    var annScale = scaleMax * (state.period === 'quarter' ? 2.0 : 2.6);

    var curIdx = currentCalendarPeriodIdx();
    var compactCls = state.period === 'semi' ? ' compact' : '';

    var html = '<table class="seag-hm-tbl' + compactCls + '"><thead><tr><th class="sticky-l">年份 / 统计</th>';
    M.pdefs.forEach(function (pd, idx) {
      var curCls = (idx === curIdx) ? ' class="cur-col"' : '';
      html += '<th' + curCls + ' title="' + esc(pd.en) + '">' + esc(state.period === 'semi' ? pd.short : pd.label) + '</th>';
    });
    html += '<th class="sticky-r">全年/YTD</th></tr></thead><tbody>';

    // Summary row 1: N-Yr Avg (matching BBG SEAG top row!)
    var avgRowCls = (!state.showExtra && !state.showHighLow) ? 'sum-row sum-sep' : 'sum-row';
    html += '<tr class="' + avgRowCls + '"><td class="sticky-l">' + (M.avgYears || M.rows.length) + '年均值</td>';
    M.colStats.forEach(function (cs) {
      html += isFinite(cs.avg)
        ? '<td class="hm-cell" style="' + hmCellStyle(cs.avg, scaleMax * 0.65) + '">' + fmtCell(cs.avg, state.metric) + '</td>'
        : '<td class="hm-empty">—</td>';
    });
    html += isFinite(M.annStats.avg)
      ? '<td class="sticky-r hm-cell" style="' + hmCellStyle(M.annStats.avg, annScale * 0.65) + '">' + fmtCell(M.annStats.avg, state.metric) + '</td>'
      : '<td class="sticky-r hm-empty">—</td>';
    html += '</tr>';

    if (state.showExtra) {
      // Median row
      html += '<tr class="sum-row"><td class="sticky-l">中位数</td>';
      M.colStats.forEach(function (cs) {
        html += isFinite(cs.med)
          ? '<td class="hm-cell" style="' + hmCellStyle(cs.med, scaleMax * 0.65) + '">' + fmtCell(cs.med, state.metric) + '</td>'
          : '<td class="hm-empty">—</td>';
      });
      html += isFinite(M.annStats.med)
        ? '<td class="sticky-r hm-cell" style="' + hmCellStyle(M.annStats.med, annScale * 0.65) + '">' + fmtCell(M.annStats.med, state.metric) + '</td>'
        : '<td class="sticky-r hm-empty">—</td>';
      html += '</tr>';

      // Win rate row
      var winRowCls = !state.showHighLow ? 'sum-row sum-sep' : 'sum-row';
      html += '<tr class="' + winRowCls + '"><td class="sticky-l">上涨胜率</td>';
      M.colStats.forEach(function (cs) {
        var col = isFinite(cs.win) ? (cs.win >= 60 ? upHex() : (cs.win <= 40 ? downHex() : 'var(--ink)')) : 'var(--ink3)';
        html += '<td class="win-cell" style="color:' + col + '">' + (isFinite(cs.win) ? cs.win.toFixed(0) + '%' : '—') + '</td>';
      });
      html += '<td class="sticky-r win-cell">' + (isFinite(M.annStats.win) ? M.annStats.win.toFixed(0) + '%' : '—') + '</td></tr>';
    }

    if (state.showHighLow) {
      var extraRows = [
        { lbl: '区间最高', key: 'max', sep: false },
        { lbl: '区间最低', key: 'min', sep: false },
        { lbl: '标准差', key: 'std', sep: true }
      ];
      extraRows.forEach(function (er) {
        html += '<tr class="sum-row' + (er.sep ? ' sum-sep' : '') + '"><td class="sticky-l">' + er.lbl + '</td>';
        M.colStats.forEach(function (cs) {
          var v = cs[er.key];
          html += '<td class="win-cell">' + (isFinite(v) ? fmtCell(v, state.metric) : '—') + '</td>';
        });
        var av = M.annStats[er.key];
        html += '<td class="sticky-r win-cell">' + (isFinite(av) ? fmtCell(av, state.metric) : '—') + '</td></tr>';
      });
    }

    // Individual Year Rows
    M.rows.forEach(function (r, rIdx) {
      html += '<tr' + (rIdx === 0 ? ' class="cur-yr"' : '') + '><td class="sticky-l">' + r.year + '</td>';
      r.cells.forEach(function (c, cIdx) {
        if (!isFinite(c.v)) {
          html += '<td class="hm-empty">—</td>';
        } else {
          var tip = r.year + ' ' + M.pdefs[cIdx].label + ': ' + fmtVal(c.v, state.metric, true) +
            ' (' + c.p0.toFixed(2) + ' → ' + c.p1.toFixed(2) + ')';
          html += '<td class="hm-cell" style="' + hmCellStyle(c.v, scaleMax) + '" title="' + esc(tip) + '">' + fmtCell(c.v, state.metric) + '</td>';
        }
      });
      html += isFinite(r.ann)
        ? '<td class="sticky-r hm-cell" style="' + hmCellStyle(r.ann, annScale) + '">' + fmtCell(r.ann, state.metric) + '</td>'
        : '<td class="sticky-r hm-empty">—</td>';
      html += '</tr>';
    });

    html += '</tbody></table>';
    document.getElementById('hmContainer').innerHTML = html;
  }

  /* ---- Chart 1: Multi-Year Seasonality Line Chart ---- */
  function renderLineChart(M) {
    var ch = getChart('chartLine');
    if (!ch) return;
    var labels = ['年初'].concat(M.pdefs.map(function (p) { return state.period === 'semi' ? p.short : p.label; }));
    var nP = M.pdefs.length;

    // Compute avg, P25, P75 across all years at each period
    var avgLine = [0], p25Line = [0], bandSpan = [0];
    for (var p = 0; p < nP; p++) {
      var vs = [];
      M.cumPaths.forEach(function (cp) { if (cp.pts[p] != null) vs.push(cp.pts[p]); });
      vs.sort(function (a, b) { return a - b; });
      avgLine.push(vs.length ? +mean(vs).toFixed(2) : null);
      var q25 = vs.length ? quantile(vs, 0.25) : null;
      var q75 = vs.length ? quantile(vs, 0.75) : null;
      p25Line.push(q25 != null ? +q25.toFixed(2) : null);
      bandSpan.push((q25 != null && q75 != null) ? +(q75 - q25).toFixed(2) : null);
    }

    var series = [
      {
        name: 'P25下界', type: 'line', stack: 'iqr', data: p25Line,
        showSymbol: false, lineStyle: { opacity: 0 }, areaStyle: { opacity: 0 }, tooltip: { show: false }, silent: true
      },
      {
        name: 'P25–P75 区间', type: 'line', stack: 'iqr', data: bandSpan,
        showSymbol: false, lineStyle: { opacity: 0 }, areaStyle: { color: 'rgba(59,130,246,0.14)' }, tooltip: { show: false }, silent: true
      }
    ];

    var legendNames = ['N年均值'];
    M.cumPaths.forEach(function (cp, idx) {
      var data = [0].concat(cp.pts);
      if (idx === 0) {
        legendNames.unshift(String(cp.year) + ' (当年)');
        series.push({
          name: String(cp.year) + ' (当年)', type: 'line', data: data,
          showSymbol: true, symbolSize: 5, lineStyle: { width: 3, color: '#2563eb' }, itemStyle: { color: '#2563eb' }, z: 5
        });
      } else if (idx === 1) {
        legendNames.push(String(cp.year));
        series.push({
          name: String(cp.year), type: 'line', data: data,
          showSymbol: false, lineStyle: { width: 1.8, type: 'dashed', color: '#10b981' }, itemStyle: { color: '#10b981' }, z: 4
        });
      } else {
        series.push({
          name: String(cp.year), type: 'line', data: data,
          showSymbol: false, lineStyle: { width: 1, opacity: 0.28, color: '#94a3b8' }, itemStyle: { color: '#94a3b8' }, z: 2
        });
      }
    });

    series.push({
      name: 'N年均值', type: 'line', data: avgLine,
      showSymbol: true, symbolSize: 4, lineStyle: { width: 2.8, color: '#d97706' }, itemStyle: { color: '#d97706' }, z: 6,
      markLine: { silent: true, symbol: 'none', data: [{ yAxis: 0, lineStyle: { color: '#64748b', type: 'dashed', width: 1 } }] }
    });

    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      legend: { top: 0, type: 'scroll', data: legendNames },
      grid: { top: 38, left: 48, right: 24, bottom: 28, containLabel: true },
      xAxis: { type: 'category', data: labels, axisLabel: { hideOverlap: true } },
      yAxis: { type: 'value', axisLabel: { formatter: '{value}%' } },
      series: series
    }, true);
  }

  /* ---- Chart 2: Period Mean/Median vs Win Rate ---- */
  function renderBarWinChart(M) {
    var ch = getChart('chartBarWin');
    if (!ch) return;
    var up = upHex(), dn = downHex();
    var xLbls = M.pdefs.map(function (p) { return state.period === 'semi' ? p.short : p.label; });

    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      legend: { top: 0, type: 'scroll', data: ['均值', '中位数', '上涨胜率'] },
      grid: { top: 38, left: 44, right: 44, bottom: 28, containLabel: true },
      xAxis: { type: 'category', data: xLbls, axisLabel: { hideOverlap: true } },
      yAxis: [
        { type: 'value', axisLabel: { formatter: state.metric === 'net' ? '{value}' : '{value}%' } },
        { type: 'value', min: 0, max: 100, axisLabel: { formatter: '{value}%' }, splitLine: { show: false } }
      ],
      series: [
        {
          name: '均值', type: 'bar', barMaxWidth: 22,
          data: M.colStats.map(function (c) {
            return { value: isFinite(c.avg) ? +c.avg.toFixed(2) : null, itemStyle: { color: (c.avg >= 0 ? up : dn), borderRadius: [3, 3, 0, 0] } };
          })
        },
        {
          name: '中位数', type: 'bar', barMaxWidth: 14,
          data: M.colStats.map(function (c) {
            return { value: isFinite(c.med) ? +c.med.toFixed(2) : null, itemStyle: { color: 'rgba(100,116,139,0.55)', borderRadius: [2, 2, 0, 0] } };
          })
        },
        {
          name: '上涨胜率', type: 'line', yAxisIndex: 1, symbolSize: 6,
          lineStyle: { width: 2, color: '#d97706' }, itemStyle: { color: '#d97706' },
          data: M.colStats.map(function (c) { return isFinite(c.win) ? +c.win.toFixed(1) : null; }),
          markLine: { silent: true, symbol: 'none', data: [{ yAxis: 50, lineStyle: { color: '#94a3b8', type: 'dashed' } }] }
        }
      ]
    }, true);
  }

  /* ---- Chart 3: Period Return Dispersion & Individual Year Outliers ---- */
  function renderDispChart(M) {
    var ch = getChart('chartDisp');
    if (!ch) return;
    var xLbls = M.pdefs.map(function (p) { return state.period === 'semi' ? p.short : p.label; });
    var scatterPts = [];
    var medPts = [];
    M.colStats.forEach(function (c, p) {
      medPts.push(isFinite(c.med) ? +c.med.toFixed(2) : null);
      c.items.forEach(function (it) {
        scatterPts.push([p, +it.v.toFixed(2), it.y]);
      });
    });

    ch.setOption({
      tooltip: {
        trigger: 'item', confine: true,
        formatter: function (pr) {
          if (pr.seriesType === 'scatter') {
            return pr.data[2] + ' ' + M.pdefs[pr.data[0]].label + '<br>收益: <b>' + fmtVal(pr.data[1], state.metric, true) + '</b>';
          }
          return pr.name + '<br>中位数: <b>' + fmtVal(pr.value, state.metric, true) + '</b>';
        }
      },
      legend: { top: 0, data: ['历年单期样本', '中位数轨迹'] },
      grid: { top: 38, left: 46, right: 20, bottom: 28, containLabel: true },
      xAxis: { type: 'category', data: xLbls, axisLabel: { hideOverlap: true } },
      yAxis: { type: 'value', axisLabel: { formatter: state.metric === 'net' ? '{value}' : '{value}%' } },
      series: [
        {
          name: '历年单期样本', type: 'scatter', symbolSize: 6.5,
          itemStyle: { color: function (pr) { return pr.data[1] >= 0 ? upHex() : downHex(); }, opacity: 0.72 },
          data: scatterPts
        },
        {
          name: '中位数轨迹', type: 'line', symbolSize: 5,
          lineStyle: { width: 2.2, color: '#2563eb' }, itemStyle: { color: '#2563eb' },
          data: medPts,
          markLine: { silent: true, symbol: 'none', data: [{ yAxis: 0, lineStyle: { color: '#94a3b8', type: 'dashed' } }] }
        }
      ]
    }, true);
  }

  /* ---- Chart 4: Recent 5Y vs Prior 5Y Regime Shift ---- */
  function renderRegimeChart(M) {
    var ch = getChart('chartRegime');
    if (!ch) return;
    var xLbls = M.pdefs.map(function (p) { return state.period === 'semi' ? p.short : p.label; });
    var rLbl = (M.endY - 4) + '–' + M.endY + ' (近5年)';
    var pLbl = (M.endY - 9) + '–' + (M.endY - 5) + ' (前5年)';

    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      legend: { top: 0, data: [rLbl, pLbl] },
      grid: { top: 38, left: 44, right: 20, bottom: 28, containLabel: true },
      xAxis: { type: 'category', data: xLbls, axisLabel: { hideOverlap: true } },
      yAxis: { type: 'value', axisLabel: { formatter: '{value}%' } },
      series: [
        {
          name: rLbl, type: 'bar', barMaxWidth: 18,
          itemStyle: { color: '#2563eb', borderRadius: [3, 3, 0, 0] },
          data: M.recent5.map(function (v) { return isFinite(v) ? +v.toFixed(2) : null; })
        },
        {
          name: pLbl, type: 'bar', barMaxWidth: 18,
          itemStyle: { color: 'rgba(148,163,184,0.68)', borderRadius: [3, 3, 0, 0] },
          data: M.prior5.map(function (v) { return isFinite(v) ? +v.toFixed(2) : null; })
        }
      ]
    }, true);
  }

  /* ---- Chart 5: Forward N-Period Seasonal Window ---- */
  function renderForwardChart(M) {
    var ch = getChart('chartForward');
    if (!ch) return;
    var nP = M.pdefs.length;
    var startP = (currentCalendarPeriodIdx() + 1) % nP;
    var steps = Math.min(nP, state.period === 'semi' ? 12 : nP);

    var xLbls = [], cumAvg = [], cumWin = [];
    var runProd = 1.0;
    for (var s = 0; s < steps; s++) {
      var pIdx = (startP + s) % nP;
      var cs = M.colStats[pIdx];
      var r = isFinite(cs.avg) ? (state.metric === 'net' ? 0 : cs.avg / 100.0) : 0;
      runProd *= (1 + r);
      xLbls.push('+' + (s + 1) + ' ' + M.pdefs[pIdx].short);
      cumAvg.push(+((runProd - 1) * 100).toFixed(2));
      cumWin.push(isFinite(cs.win) ? +cs.win.toFixed(1) : null);
    }
    document.getElementById('fwdNote').textContent =
      '从 ' + M.pdefs[startP].label + ' 起未来 ' + steps + ' 期累计历史均值与当期胜率';

    ch.setOption({
      tooltip: { trigger: 'axis', confine: true },
      legend: { top: 0, data: ['累计季节性预期 (%)', '当期历史胜率 (%)'] },
      grid: { top: 38, left: 46, right: 44, bottom: 28, containLabel: true },
      xAxis: { type: 'category', data: xLbls, axisLabel: { hideOverlap: true } },
      yAxis: [
        { type: 'value', axisLabel: { formatter: '{value}%' } },
        { type: 'value', min: 0, max: 100, axisLabel: { formatter: '{value}%' }, splitLine: { show: false } }
      ],
      series: [
        {
          name: '累计季节性预期 (%)', type: 'line', smooth: 0.25,
          lineStyle: { width: 2.6, color: '#2563eb' }, itemStyle: { color: '#2563eb' },
          areaStyle: { color: 'rgba(37,99,235,0.12)' },
          data: cumAvg
        },
        {
          name: '当期历史胜率 (%)', type: 'bar', yAxisIndex: 1, barMaxWidth: 18,
          itemStyle: { color: 'rgba(217,119,6,0.45)', borderRadius: [3, 3, 0, 0] },
          data: cumWin
        }
      ]
    }, true);
  }

  /* ---- Export CSV ---- */
  function exportCsv() {
    var M = state.lastModel;
    if (!M) return;
    var hdr = ['Year'].concat(M.pdefs.map(function (p) { return p.en; })).concat(['Annual']);
    var lines = [hdr.join(',')];
    lines.push(['Avg'].concat(M.colStats.map(function (c) { return isFinite(c.avg) ? c.avg.toFixed(2) : ''; })).concat([isFinite(M.annStats.avg) ? M.annStats.avg.toFixed(2) : '']).join(','));
    lines.push(['Median'].concat(M.colStats.map(function (c) { return isFinite(c.med) ? c.med.toFixed(2) : ''; })).concat([isFinite(M.annStats.med) ? M.annStats.med.toFixed(2) : '']).join(','));
    lines.push(['WinRate%'].concat(M.colStats.map(function (c) { return isFinite(c.win) ? c.win.toFixed(1) : ''; })).concat([isFinite(M.annStats.win) ? M.annStats.win.toFixed(1) : '']).join(','));
    M.rows.forEach(function (r) {
      lines.push([r.year].concat(r.cells.map(function (c) { return isFinite(c.v) ? c.v.toFixed(2) : ''; })).concat([isFinite(r.ann) ? r.ann.toFixed(2) : '']).join(','));
    });
    var blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'SEAG_' + M.item.c.replace(/[^a-zA-Z0-9._-]/g, '_') + '_' + state.period + '_' + state.years + 'Y.csv';
    a.click();
  }

  /* ---- Search & Selection ---- */
  function findItemIdx(query) {
    if (!query || !state.meta) return -1;
    var q = String(query).trim().toUpperCase();
    var items = state.meta.items;
    for (var i = 0; i < items.length; i++) {
      var c = items[i].c.toUpperCase();
      if (c === q || c.split('.')[0] === q || c.replace(/^0+/, '') === q.replace(/^0+/, '')) return i;
    }
    for (var i = 0; i < items.length; i++) {
      var hay = (items[i].c + ' ' + toSimp(items[i].n) + ' ' + items[i].n).toUpperCase();
      if (hay.indexOf(q) !== -1) return i;
    }
    return -1;
  }

  function selectItem(idx) {
    if (idx < 0 || idx >= state.meta.items.length) return;
    state.itemIdx = idx;
    var it = state.meta.items[idx];
    document.getElementById('tickerInput').value = it.c + ' · ' + toSimp(it.n) + ' (' + (it.m === 'IDX' ? '指数' : it.m) + ')';
    try {
      var u = new URL(location.href);
      u.searchParams.set('code', it.c);
      history.replaceState(null, '', u.toString());
    } catch (e) {}
    renderAll();
  }

  function syncQuickChips() {
    var curCode = state.meta && state.meta.items[state.itemIdx] ? state.meta.items[state.itemIdx].c : '';
    document.querySelectorAll('#quickChips .seag-chip').forEach(function (b) {
      b.classList.toggle('on', b.dataset.code === curCode);
    });
  }

  function bindUI() {
    var inp = document.getElementById('tickerInput');
    var dd = document.getElementById('tickerDd');
    var clr = document.getElementById('tickerClear');

    function renderDd() {
      var q = (inp.value || '').trim().toLowerCase();
      if (!q || !state.meta) { dd.classList.remove('open'); return; }
      var hits = [];
      var items = state.meta.items;
      for (var i = 0; i < items.length && hits.length < 16; i++) {
        var it = items[i];
        var nm = toSimp(it.n);
        if ((it.c + ' ' + nm + ' ' + it.n + ' ' + it.s).toLowerCase().indexOf(q) !== -1) {
          hits.push({ idx: i, it: it, nm: nm });
        }
      }
      if (!hits.length) { dd.classList.remove('open'); return; }
      dd.innerHTML = hits.map(function (h) {
        var isIdx = h.it.m === 'IDX';
        return '<div class="seag-dd-item" data-idx="' + h.idx + '">' +
          '<span class="seag-dd-code">' + esc(h.it.c) + '</span>' +
          '<span class="seag-dd-mkt' + (isIdx ? ' idx' : '') + '">' + (isIdx ? '指数' : esc(h.it.m)) + '</span>' +
          '<span>' + esc(h.nm) + '</span>' +
          '<span class="seag-dd-sec">' + esc(h.it.s) + '</span>' +
        '</div>';
      }).join('');
      dd.classList.add('open');
    }

    inp.addEventListener('input', renderDd);
    inp.addEventListener('focus', function () { inp.select(); });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        var idx = findItemIdx(inp.value.split('·')[0].trim());
        if (idx >= 0) { dd.classList.remove('open'); selectItem(idx); }
      }
    });
    clr.addEventListener('click', function () { inp.value = ''; inp.focus(); dd.classList.remove('open'); });
    dd.addEventListener('click', function (e) {
      var el = e.target.closest('.seag-dd-item');
      if (!el) return;
      dd.classList.remove('open');
      selectItem(parseInt(el.dataset.idx, 10));
    });
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.seag-search-box')) dd.classList.remove('open');
    });

    document.getElementById('quickChips').addEventListener('click', function (e) {
      var b = e.target.closest('.seag-chip');
      if (!b) return;
      var idx = findItemIdx(b.dataset.code);
      if (idx >= 0) selectItem(idx);
    });

    document.getElementById('periodSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-period]');
      if (!b) return;
      state.period = b.dataset.period;
      this.querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x === b); });
      renderAll();
    });

    document.getElementById('yearsSel').addEventListener('change', function (e) { state.years = parseInt(e.target.value, 10); renderAll(); });
    document.getElementById('endYrSel').addEventListener('change', function (e) { state.endYear = parseInt(e.target.value, 10); renderAll(); });
    document.getElementById('metricSel').addEventListener('change', function (e) { state.metric = e.target.value; renderAll(); });
    document.getElementById('spreadSel').addEventListener('change', function (e) { state.spreadCode = e.target.value; renderAll(); });
    document.getElementById('chkExtraStats').addEventListener('change', function (e) { state.showExtra = e.target.checked; renderAll(); });
    document.getElementById('chkHighLow').addEventListener('change', function (e) { state.showHighLow = e.target.checked; renderAll(); });
    document.getElementById('chkInclCur').addEventListener('change', function (e) { state.inclCurInAvg = e.target.checked; renderAll(); });
    document.getElementById('btnExportCsv').addEventListener('click', exportCsv);

    // Re-render heatmap & charts if global up/down color mode changes
    window.addEventListener('desk-updown-change', renderAll);
    window.addEventListener('hkdesk:colormode', renderAll);
  }

  function init() {
    bindUI();
    var metaUrls = ['./data/seag_meta.json', '/tools/seag/data/seag_meta.json', '../seag/data/seag_meta.json'];
    var binUrls = ['./data/seag_closes.bin', '/tools/seag/data/seag_closes.bin', '../seag/data/seag_closes.bin'];

    var pMeta = (window.WBFetch && WBFetch.fetchJSON)
      ? WBFetch.fetchJSON(metaUrls, { cacheKey: 'seag_meta_v1', timeoutMs: 15000 })
      : fetch(metaUrls[0]).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });

    Promise.all([pMeta, fetchArrayBuffer(binUrls)])
      .then(function (res) {
        var meta = res[0], buf = res[1];
        state.meta = meta;
        state.closes = new Float32Array(buf);
        state.endYear = meta.end_year;

        var endSel = document.getElementById('endYrSel');
        var opts = '';
        for (var y = meta.end_year; y >= meta.start_year + 2; y--) {
          opts += '<option value="' + y + '"' + (y === meta.end_year ? ' selected' : '') + '>' + y + '</option>';
        }
        endSel.innerHTML = opts;

        document.getElementById('asofTxt').textContent =
          '数据截至 ' + (meta.asof_date || '') + ' · ' + meta.counts.IDX + ' 指数 + ' + (meta.n_items - meta.counts.IDX) + ' 个股 · 16Y';

        var qsCode = new URLSearchParams(location.search).get('code');
        var startIdx = qsCode ? findItemIdx(qsCode) : findItemIdx('META');
        if (startIdx < 0) startIdx = 0;
        selectItem(startIdx);
      })
      .catch(function (err) {
        document.getElementById('hmContainer').innerHTML =
          '<div class="seag-err">SEAG 数据加载失败：' + esc(err && err.message ? err.message : String(err)) + '。请刷新页面重试。</div>';
      });
  }

  init();
})();
