/*!
 * unified-echarts.js — 全站统一 ECharts 图表风格、夜间模式、涨跌配色与防重叠/自适应拦截器
 * 在任何页面加载 ECharts 后自动统一：
 *   1) 字体族、字号层级与 tabular-nums 对齐
 *   2) 夜间模式全自动适配（坐标轴/图例/标题/网格线/Tooltip/DataZoom 清晰高对比）
 *   3) 涨跌配色严格跟随主页 localStorage['desk_updown']（实时监听跨标签页切换）
 *   4) 防遮挡与防大片空白：
 *      - ResizeObserver 自动响应 Tab 切换/折叠展开/窗口缩放，杜绝窄化与右侧空白
 *      - tooltip.confine / grid.containLabel / 缺失 grid 注入紧凑默认边距
 *      - 图例（含自动 series 命名）>=5 项自动 scroll，且自动推开 grid.top 防压住绘图区
 *      - 底部 dataZoom 滑块自动保证 grid.bottom >= 52 防遮挡 X 轴标签
 *      - 坐标轴 hideOverlap + 饼图 avoidLabelOverlap + 系列 labelLayout.hideOverlap
 */
(function () {
  'use strict';

  var FONT = '-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif';
  var registry = []; // [{ inst, rawOption }]

  function isDark() {
    try { return document.documentElement.getAttribute('data-theme') === 'dark'; } catch (e) { return false; }
  }

  function getColorMode() {
    try {
      var u = localStorage.getItem('desk_updown') || localStorage.getItem('desk_color_mode');
      if (u === 'hk' || u === 'cn') return u;
      var legacy = localStorage.getItem('hkdesk.colorMode');
      if (legacy === 'hk' || legacy === 'cn') return legacy;
    } catch (e) {}
    return 'hk';
  }

  var WB_ECHARTS_PALETTE = ['#2563eb', '#0d9488', '#d97706', '#dc2626', '#64748b', '#7c3aed', '#0891b2'];

  // 港美色（绿涨红跌）与 A 股色（红涨绿跌）全量色表互换
  var SWAP_HK = {
    '#c8322b': '#12874a', '#c0392b': '#177a52', '#dc2626': '#0d9488',
    '#e0534b': '#3fbc86', '#e5534b': '#3fbc86', '#ef4444': '#22c55e',
    '#d93829': '#12874a', '#c8362b': '#12874a', '#b91c1c': '#15803d',
    '#1f8a5f': '#c8322b', '#177a52': '#c0392b', '#12874a': '#c8322b',
    '#0d9488': '#dc2626', '#16a34a': '#dc2626', '#3fbc86': '#e0534b',
    '#22c55e': '#ef4444', '#10b981': '#e0534b', '#15803d': '#b91c1c'
  };

  function swapColorsInOption(opt, mode) {
    if (!opt || typeof opt !== 'object' || mode !== 'hk') return opt;
    var seen = new WeakSet();
    function walk(o) {
      if (!o || typeof o !== 'object' || seen.has(o)) return;
      seen.add(o);
      if (Array.isArray(o)) { for (var i = 0; i < o.length; i++) walk(o[i]); return; }
      var keys = Object.keys(o);
      for (var j = 0; j < keys.length; j++) {
        var k = keys[j], v = o[k];
        if (typeof v === 'string') {
          var mapped = SWAP_HK[v.toLowerCase()];
          if (mapped) o[k] = mapped;
        } else if (v && typeof v === 'object') {
          walk(v);
        }
      }
    }
    walk(opt);
    return opt;
  }

  function asArr(x) { return Array.isArray(x) ? x : (x ? [x] : []); }

  function patchAxes(axes, dark) {
    asArr(axes).forEach(function (ax) {
      if (!ax || typeof ax !== 'object') return;
      if (!ax.axisLabel) ax.axisLabel = {};
      if (ax.axisLabel.hideOverlap == null) ax.axisLabel.hideOverlap = true;
      if (dark) {
        ax.axisLabel.color = '#9fb0c2';
        if (!ax.nameTextStyle) ax.nameTextStyle = {};
        ax.nameTextStyle.color = '#9fb0c2';
        if (!ax.axisLine) ax.axisLine = {};
        if (!ax.axisLine.lineStyle) ax.axisLine.lineStyle = {};
        ax.axisLine.lineStyle.color = '#334150';
        if (ax.splitLine !== false) {
          if (!ax.splitLine) ax.splitLine = {};
          if (!ax.splitLine.lineStyle) ax.splitLine.lineStyle = {};
          ax.splitLine.lineStyle.color = 'rgba(139,152,166,0.16)';
        }
      }
    });
  }

  function unifyOption(opt, dom) {
    if (!opt || typeof opt !== 'object') return opt;
    var dark = isDark();
    var domW = (dom && dom.clientWidth > 0) ? dom.clientWidth : ((typeof window !== 'undefined' && window.innerWidth) ? window.innerWidth : 800);

    // 1) 全局字体、统一5色系与暗色文字基准
    if (!opt.color) opt.color = WB_ECHARTS_PALETTE.slice();
    if (!opt.textStyle) opt.textStyle = { fontFamily: FONT, fontSize: 12 };
    else if (!opt.textStyle.fontFamily) opt.textStyle.fontFamily = FONT;
    if (dark) opt.textStyle.color = '#d0dae5';

    // 2) Tooltip：防溢出截断 + 暗色/亮色自适应
    if (opt.tooltip && typeof opt.tooltip === 'object' && !Array.isArray(opt.tooltip)) {
      if (opt.tooltip.confine == null) opt.tooltip.confine = true;
      if (dark) {
        opt.tooltip.backgroundColor = 'rgba(24,31,38,0.96)';
        opt.tooltip.borderColor = '#334150';
        opt.tooltip.borderWidth = 1;
        opt.tooltip.textStyle = Object.assign({}, opt.tooltip.textStyle || {}, { color: '#e6edf3' });
        opt.tooltip.extraCssText = 'box-shadow:0 8px 24px rgba(0,0,0,.45);border-radius:8px;';
      } else {
        if (!opt.tooltip.backgroundColor) opt.tooltip.backgroundColor = 'rgba(255,255,255,0.97)';
        if (!opt.tooltip.borderColor) opt.tooltip.borderColor = '#e3e6ea';
        if (opt.tooltip.borderWidth == null) opt.tooltip.borderWidth = 1;
        if (!opt.tooltip.extraCssText) {
          opt.tooltip.extraCssText = 'box-shadow:0 6px 20px rgba(16,20,24,.10);border-radius:8px;';
        }
      }
      if (domW < 540) {
        opt.tooltip.extraCssText = (opt.tooltip.extraCssText || '') + ';max-width:86vw;white-space:normal;word-break:break-word;font-size:12px;';
      }
    }

    // 3) 标题与图例检测 + 防重叠滚动
    var hasTopTitle = false;
    asArr(opt.title).forEach(function (t) {
      if (!t || typeof t !== 'object') return;
      if (t.show !== false && t.text && t.bottom == null) hasTopTitle = true;
      if (dark) {
        t.textStyle = Object.assign({}, t.textStyle || {}, { color: '#e6edf3' });
        t.subtextStyle = Object.assign({}, t.subtextStyle || {}, { color: '#8b98a6' });
      }
    });

    var namedSeries = asArr(opt.series).filter(function (s) { return s && s.name; });
    var namedSeriesCount = namedSeries.length;
    var hasTopLegend = false;
    var hasTopYAxisName = asArr(opt.yAxis).some(function (ax) {
      return ax && ax.show !== false && ax.name && String(ax.name).trim() !== '' && (!ax.nameLocation || ax.nameLocation === 'end');
    });
    function estLegendPx(labels) {
      var total = 0;
      for (var i = 0; i < labels.length; i++) {
        var str = String(labels[i] || '');
        var w = 36; // icon + gap
        for (var j = 0; j < str.length; j++) {
          w += str.charCodeAt(j) > 255 ? 12.5 : 7.2;
        }
        total += w;
      }
      return total;
    }
    asArr(opt.legend).forEach(function (lg) {
      if (!lg || typeof lg !== 'object') return;
      if (lg.show !== false && lg.bottom == null && lg.orient !== 'vertical') {
        hasTopLegend = true;
        // 避免顶部图例压住顶部标题
        if (hasTopTitle && (lg.top == null || (typeof lg.top === 'number' && lg.top < 24))) {
          lg.top = 26;
        }
      }
      var labels = Array.isArray(lg.data)
        ? lg.data.map(function (it) { return (it && typeof it === 'object') ? it.name : it; })
        : namedSeries.map(function (s) { return s.name; });
      var itemCount = labels.length;
      var estW = estLegendPx(labels);
      // 超过容器宽度或项数过多时自动开启 scroll，防止长中文图例折行遮挡图表或被裁切
      if (!lg.type && lg.orient !== 'vertical' && (itemCount >= 5 || (domW < 520 && itemCount >= 4) || (domW > 120 && estW > domW - 28))) {
        lg.type = 'scroll';
      }
      if (lg.type === 'scroll' && lg.orient !== 'vertical') {
        if (lg.left == null && lg.right == null) { lg.left = 8; lg.right = 8; }
        if (lg.pageButtonGap == null) lg.pageButtonGap = 6;
      }
      // 禁止截断图例文字
      if (lg.textStyle && lg.textStyle.overflow === 'truncate') {
        delete lg.textStyle.overflow;
      }
      if (domW < 540) {
        lg.itemWidth = lg.itemWidth || 14;
        lg.itemHeight = lg.itemHeight || 8;
        lg.itemGap = lg.itemGap || 8;
        lg.textStyle = Object.assign({ fontSize: 11 }, lg.textStyle || {});
      }
      if (dark) {
        lg.textStyle = Object.assign({}, lg.textStyle || {}, { color: '#b8c4d0' });
        lg.pageTextStyle = Object.assign({}, lg.pageTextStyle || {}, { color: '#9fb0c2' });
        if (!lg.pageIconColor) lg.pageIconColor = '#9fb0c2';
        if (!lg.pageIconInactiveColor) lg.pageIconInactiveColor = '#475569';
      }
    });

    // 4) DataZoom 检测 + 暗色适配
    var hasBottomSlider = false;
    asArr(opt.dataZoom).forEach(function (dz) {
      if (!dz || typeof dz !== 'object' || dz.type === 'inside') return;
      if (dz.show !== false && dz.top == null) hasBottomSlider = true;
      if (dark) {
        dz.borderColor = '#2b3541';
        dz.backgroundColor = 'rgba(24,31,38,0.6)';
        dz.fillerColor = 'rgba(111,168,214,0.22)';
        dz.textStyle = Object.assign({}, dz.textStyle || {}, { color: '#9fb0c2' });
      }
    });

    // 5) Grid：默认 containLabel=true + 缺失时注入紧凑边距 + 防图例/Y轴名称/滑块遮挡
    var isCartesian = !!(opt.xAxis || opt.yAxis);
    var minTopNeeded = hasTopTitle && hasTopLegend
      ? (hasTopYAxisName ? 74 : 56)
      : (hasTopLegend ? (hasTopYAxisName ? 54 : 38) : (hasTopTitle ? 38 : (hasTopYAxisName ? 34 : 22)));
    if (isCartesian && !opt.grid) {
      opt.grid = {
        left: domW < 540 ? 8 : 14,
        right: domW < 540 ? 10 : 18,
        top: minTopNeeded,
        bottom: hasBottomSlider ? 52 : (domW < 540 ? 16 : 20),
        containLabel: true
      };
    } else if (opt.grid) {
      var hasBottomLegend = asArr(opt.legend).some(function (lg) {
        return lg && lg.show !== false && lg.bottom != null && lg.bottom !== 'auto';
      });
      var hasRightBarLabel = asArr(opt.series).some(function (s) {
        return s && s.type === 'bar' && s.label && s.label.show && s.label.position === 'right';
      });
      var minTop = (hasTopTitle || hasTopLegend) ? minTopNeeded : 0;
      asArr(opt.grid).forEach(function (g) {
        if (!g || typeof g !== 'object') return;
        if (g.containLabel == null) g.containLabel = true;
        if (minTop > 0 && typeof g.top === 'number' && g.top < minTop) {
          g.top = minTop;
        }
        if (hasBottomSlider && typeof g.bottom === 'number' && g.bottom < 50) {
          g.bottom = 52;
        } else if (hasBottomLegend && typeof g.bottom === 'number' && g.bottom < 38) {
          g.bottom = 40;
        }
        if (hasRightBarLabel && typeof g.right === 'number' && g.right < 42) {
          g.right = 44;
        }
      });
    }

    // 6) 坐标轴：防标签重叠 + 暗色清晰对比
    patchAxes(opt.xAxis, dark);
    patchAxes(opt.yAxis, dark);

    // 7) 系列数据标签防重叠（ECharts 5 labelLayout + 饼图防裁切）
    asArr(opt.series).forEach(function (s) {
      if (!s || typeof s !== 'object') return;
      if (s.label && s.label.show && !s.labelLayout) {
        s.labelLayout = { hideOverlap: true };
      }
      if (s.type === 'pie') {
        if (s.avoidLabelOverlap == null) s.avoidLabelOverlap = true;
        if (!s.labelLayout) s.labelLayout = { hideOverlap: true };
        if (dark && s.label && !s.label.color) {
          s.label.color = '#d0dae5';
        }
      }
    });

    // 8) 涨跌色严格跟随主页开关
    if (getColorMode() === 'hk') {
      swapColorsInOption(opt, 'hk');
    }
    return opt;
  }

  function cloneSafe(opt) {
    try { return JSON.parse(JSON.stringify(opt)); } catch (e) { return null; }
  }

  function refreshAllCharts() {
    registry = registry.filter(function (entry) {
      try { return entry.inst && !entry.inst.isDisposed(); } catch (e) { return false; }
    });
    registry.forEach(function (entry) {
      if (!entry.rawOption) return;
      try {
        var copy = cloneSafe(entry.rawOption);
        var dom = entry.inst.getDom && entry.inst.getDom();
        if (copy) entry.inst.__origSetOption(unifyOption(copy, dom), false, false);
      } catch (e) {}
    });
  }

  // 全局 ResizeObserver：自动修复 Tab 切换/折叠展开/窗口缩放导致的图表窄化或裁切
  var resizeTimer = null;
  var pendingResize = new Set();
  function scheduleResize(inst) {
    if (!inst) return;
    pendingResize.add(inst);
    if (resizeTimer) return;
    resizeTimer = window.requestAnimationFrame(function () {
      resizeTimer = null;
      pendingResize.forEach(function (it) {
        try {
          if (it && !it.isDisposed()) {
            var d = it.getDom && it.getDom();
            if (d && d.clientWidth > 0 && d.clientHeight > 0) it.resize();
          }
        } catch (e) {}
      });
      pendingResize.clear();
    });
  }

  var ro = (typeof ResizeObserver === 'function') ? new ResizeObserver(function (entries) {
    for (var i = 0; i < entries.length; i++) {
      var el = entries[i].target;
      if (el && el.__deskChartInst) scheduleResize(el.__deskChartInst);
    }
  }) : null;

  window.addEventListener('resize', function () {
    for (var i = 0; i < registry.length; i++) {
      scheduleResize(registry[i].inst);
    }
  });

  function patchECharts(ec) {
    var target = ec || window.echarts;
    if (!target || target.__deskUnified || typeof target.init !== 'function') return;
    target.__deskUnified = true;
    var origInit = target.init;
    target.init = function (dom) {
      var inst = (dom && typeof target.getInstanceByDom === 'function') ? target.getInstanceByDom(dom) : null;
      if (!inst || (inst.isDisposed && inst.isDisposed())) {
        inst = origInit.apply(this, arguments);
      }
      if (inst && typeof inst.setOption === 'function' && !inst.__deskWrapped) {
        inst.__deskWrapped = true;
        var origSet = inst.setOption.bind(inst);
        inst.__origSetOption = origSet;
        var rec = { inst: inst, rawOption: null };
        registry.push(rec);
        inst.setOption = function (option, notMerge, lazyUpdate) {
          var snap = cloneSafe(option);
          if (snap) rec.rawOption = snap;
          try { unifyOption(option, dom || (inst.getDom && inst.getDom())); } catch (e) {}
          return origSet(option, notMerge, lazyUpdate);
        };
        if (ro && dom && dom.nodeType === 1) {
          dom.__deskChartInst = inst;
          try { ro.observe(dom); } catch (e) {}
        }
      }
      return inst;
    };
  }

  // 若 echarts.min.js 在 body 末尾才加载，提前挂载 setter 钩子确保首张图表即被拦截
  if (window.echarts) {
    patchECharts(window.echarts);
  } else {
    try {
      var _ecRef;
      Object.defineProperty(window, 'echarts', {
        configurable: true,
        enumerable: true,
        get: function () { return _ecRef; },
        set: function (val) {
          _ecRef = val;
          patchECharts(val);
        }
      });
    } catch (e) {}
  }

  window.addEventListener('desk-theme-change', refreshAllCharts);
  window.addEventListener('desk-updown-change', refreshAllCharts);
  window.addEventListener('hkdesk:colormode', refreshAllCharts);

  document.addEventListener('DOMContentLoaded', function () { patchECharts(); });
  window.addEventListener('load', function () { patchECharts(); });
})();
