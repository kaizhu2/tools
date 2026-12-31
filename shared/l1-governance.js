/*!
 * l1-governance.js — HK Research Desk L1 数据治理共享库 (Single Source of Truth)
 * 提供全站统一的：
 *   1. 官方基准汇率 (USDCNY / HKDCNY / USDHKD) 及币种换算
 *   2. 统一涨跌配色规范 (hk 绿涨红跌 / cn 红涨绿跌，支持全局切换与持久化)
 *   3. 主数据名称与代码清洗 (13F/期权/基金/港股通实体映射纠偏)
 *   4. 数据完整性门禁 (crowding 盘中残缺快照过滤等)
 *   5. 全站 32 模块统一数据更新时间与新鲜度计算 (computeFreshness)
 */
(function (global) {
  'use strict';

  var DEFAULT_CADENCE_THRESHOLDS = {
    live:   { ok_days: null, warn_days: null },
    daily:  { ok_days: 3,    warn_days: 7 },
    weekly: { ok_days: 8,    warn_days: 15 },
    manual: { ok_days: 7,    warn_days: 14 }
  };

  var DEFAULT_GOV = {
    schema_version: '1.1.0',
    fx: { USDCNY: 6.7017, HKDCNY: 0.8563, USDHKD: 7.8263, asof: '2026-12-18' },
    color_convention: { default_mode: 'hk' },
    master_entities: {
      ticker_fixes: {
        'ELECTRONIC ARTS INC': 'EA',
        'ELECTRONIC ARTS': 'EA',
        'SK HYNIX INC.': '000660.KS',
        'SK HYNIX INC': '000660.KS'
      },
      name_fixes: {
        '02943': '并行交易临时柜台(02943)',
        '01548': '金斯瑞生物科技',
        '01548.HK': '金斯瑞生物科技'
      },
      non_fund_13f_entities: [
        'NVIDIA CORP', 'ALPHABET INC', 'MICROSOFT CORP', 'APPLE INC',
        'AMAZON COM INC', 'META PLATFORMS INC', 'INTEL CORP',
        'ARM HOLDINGS', 'QUALCOMM INC', 'SOFTBANK GROUP CORP'
      ],
      non_ndx100_option_exclusions: ['ANT', 'SPCX']
    },
    data_quality_gates: {
      crowding_min_turnover_ratio_vs_20d: 0.50,
      stale_warn_days: 3,
      stale_critical_days: 7,
      cadence_thresholds: DEFAULT_CADENCE_THRESHOLDS
    },
    health: {}
  };

  function resolveBasePath() {
    var scripts = document.getElementsByTagName('script');
    for (var i = scripts.length - 1; i >= 0; i--) {
      var src = scripts[i].getAttribute('src') || '';
      if (src.indexOf('l1-governance.js') !== -1) {
        return src.replace(/l1-governance\.js(\?.*)?$/, '');
      }
    }
    return './shared/';
  }

  var base = resolveBasePath();
  var state = DEFAULT_GOV;
  var listeners = [];

  function notify() {
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](state); } catch (e) {}
    }
  }

  function load() {
    if (typeof fetch !== 'function') return Promise.resolve(state);
    var url = base + 'l1-governance.json';
    var p = (global.WBFetch && global.WBFetch.fetchJSON)
      ? global.WBFetch.fetchJSON(url, { cacheKey: 'l1_gov', timeoutMs: 8000 })
      : fetch(url, { cache: 'default', credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; });
    return p
      .then(function (d) {
        if (d && d.fx) {
          state = d;
          notify();
        }
        return state;
      })
      .catch(function () { return state; });
  }

  function toCNY(val, ccy) {
    var n = Number(val);
    if (!isFinite(n)) return null;
    var c = String(ccy || 'CNY').toUpperCase();
    var fx = state.fx || DEFAULT_GOV.fx;
    if (c === 'CNY' || c === 'RMB') return n;
    if (c === 'HKD' || c === 'HK$') return n * (fx.HKDCNY || 0.8563);
    if (c === 'USD' || c === '$') return n * (fx.USDCNY || 6.7017);
    return n;
  }

  function cleanTicker(ticker, name) {
    var t = String(ticker || '').trim();
    var nm = String(name || '').trim().toUpperCase();
    var fixes = (state.master_entities && state.master_entities.ticker_fixes) || {};
    if (fixes[nm]) return fixes[nm];
    if (t === 'BYDIF' && nm.indexOf('ELECTRONIC ARTS') !== -1) return 'EA';
    return t;
  }

  function cleanName(code, name) {
    var c = String(code || '').trim();
    var s = String(name || '').trim();
    var fixes = (state.master_entities && state.master_entities.name_fixes) || {};
    if (fixes[c]) return fixes[c];
    if (!s || s === c) return fixes[c] || c;
    s = s.replace(/-一千$/g, '').replace(/\s+港股$/g, '').trim();
    return s || c;
  }

  function isNonFund13F(fundName) {
    var u = String(fundName || '').trim().toUpperCase();
    var list = (state.master_entities && state.master_entities.non_fund_13f_entities) || [];
    for (var i = 0; i < list.length; i++) {
      if (u === list[i] || u.indexOf(list[i]) === 0) return true;
    }
    return false;
  }

  function isExcludedOptionTicker(ticker) {
    var u = String(ticker || '').trim().toUpperCase();
    var list = (state.master_entities && state.master_entities.non_ndx100_option_exclusions) || [];
    return list.indexOf(u) !== -1;
  }

  function checkTurnoverCompleteness(todayAmt, avg20Amt) {
    var ratio = (state.data_quality_gates && state.data_quality_gates.crowding_min_turnover_ratio_vs_20d) || 0.50;
    if (!isFinite(todayAmt) || !isFinite(avg20Amt) || avg20Amt <= 0) return { ok: true, ratio: 1 };
    var r = todayAmt / avg20Amt;
    return { ok: r >= ratio, ratio: r, threshold: ratio };
  }

  /**
   * 统一全站更新时间与新鲜度计算（主页卡片、晨报页及任意子页共用）
   * @param {string} modId 模块 ID
   * @param {string} [overrideTs] updates.json 中可能更新的 YYYY-MM-DD HH:MM 时间戳
   * @param {object} [govObj] 可选已拉取的 l1-governance.json 对象
   */
  function computeFreshness(modId, overrideTs, govObj) {
    var g = govObj || state || DEFAULT_GOV;
    var mods = (g && g.health) || {};
    var m = mods[modId] || {};
    var cadence = m.cadence || 'daily';
    var tsA = String(m.updated_at || '').trim();
    var tsB = String(overrideTs || '').trim();
    var ts = (tsB && (!tsA || tsB > tsA)) ? tsB : tsA;

    if (cadence === 'live') {
      return {
        updated_at: ts,
        cadence: 'live',
        status: 'ok',
        age_days: 0,
        label: '实时拉取',
        display_text: '实时拉取',
        tooltip: ts ? ('实时拉取 · 基础库 ' + ts) : '浏览器端实时拉取最新行情/财报'
      };
    }

    if (!ts || !/^\d{4}-\d{2}-\d{2}/.test(ts)) {
      return {
        updated_at: '',
        cadence: cadence,
        status: 'warn',
        age_days: null,
        label: '待更新',
        display_text: '—',
        tooltip: '暂无更新时间记录'
      };
    }

    // 按北京时间(UTC+8)计算自然日滞后，与后端 l1_governance.py 严格一致
    var nowMs = Date.now() + 8 * 3600 * 1000;
    var nowDay = Math.floor(nowMs / 86400000);
    var p = ts.slice(0, 10).split('-');
    var tsDay = Math.floor(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 86400000);
    var age = Math.max(0, nowDay - tsDay);

    var thMap = (g.data_quality_gates && g.data_quality_gates.cadence_thresholds) || DEFAULT_CADENCE_THRESHOLDS;
    var th = thMap[cadence] || DEFAULT_CADENCE_THRESHOLDS.daily;
    var okMax = th.ok_days != null ? th.ok_days : 3;
    var warnMax = th.warn_days != null ? th.warn_days : 7;

    var status = age <= okMax ? 'ok' : (age <= warnMax ? 'warn' : 'stale');
    var label = status === 'ok' ? '最新' : ('滞后' + age + '天');
    var detailParts = [];
    // Respect backend file-integrity issues and lagging sub-component files (never mask broken/stale sub-files!)
    if (m.issues && m.issues.length) {
      status = 'stale';
      label = m.label || '文件异常';
      detailParts.push('异常: ' + m.issues.join(', '));
    } else if (m.stale_files && m.stale_files.length) {
      if (status === 'ok') {
        status = 'warn';
        label = m.label || '子文件滞后';
      }
      detailParts.push('滞后子文件: ' + m.stale_files.map(function (sf) {
        return sf.file + '(' + sf.age_days + 'd)';
      }).join(', '));
    }
    var tip = '数据状态: ' + label + ' (' + cadence + ' · ' + ts + ')' + (detailParts.length ? ' · ' + detailParts.join(' | ') : '');
    return {
      updated_at: ts,
      cadence: cadence,
      status: status,
      age_days: age,
      label: label,
      display_text: ts,
      tooltip: tip
    };
  }

  function getColorMode() {
    try {
      var m = localStorage.getItem('desk_color_mode');
      if (m === 'hk' || m === 'cn') return m;
    } catch (e) {}
    return (state.color_convention && state.color_convention.default_mode) || 'hk';
  }

  function setColorMode(mode) {
    if (mode !== 'hk' && mode !== 'cn') return;
    try { localStorage.setItem('desk_color_mode', mode); } catch (e) {}
    applyColorConvention(mode);
  }

  function applyColorConvention(mode) {
    var m = mode || getColorMode();
    if (document && document.documentElement) {
      document.documentElement.setAttribute('data-color-mode', m);
    }
    return m;
  }

  var readyPromise = load();

  // Auto-render compact V1.5 & Dual-Lens Resonance status strip on all 10 vertical sector terminals
  (function mountSectorV15Strip() {
    if (typeof document === 'undefined' || typeof location === 'undefined') return;
    var SECS = ['consumer', 'semiconductor', 'internet', 'pharma', 'metals', 'auto', 'transport', 'energy', 'financials', 'electronics'];
    var parts = (location.pathname || '').split('/').filter(Boolean);
    var sec = null;
    for (var i = parts.length - 1; i >= 0; i--) {
      if (SECS.indexOf(parts[i]) !== -1) { sec = parts[i]; break; }
    }
    if (!sec) return;
    var run = function () {
      if (document.getElementById('wb-v15-sector-strip')) return;
      var fj = function (u, ck) {
        return (global.WBFetch && global.WBFetch.fetchJSON)
          ? global.WBFetch.fetchJSON(u, { cacheKey: ck, timeoutMs: 12000 }).catch(function () { return null; })
          : fetch(u, { cache: 'default', credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
      };
      Promise.all([
        fj('../shared/sector_10_validation.json', 'sec10_val'),
        fj('../dual-lens/data/dual_lens.json', 'dual_lens')
      ]).then(function (res) {
        var val = res[0], dl = res[1];
        if (!val || !val.sectors) return;
        var srec = val.sectors.filter(function (x) { return x.sector === sec; })[0];
        if (!srec) return;
        var drec = (dl && dl.per_sector_ablation) ? dl.per_sector_ablation.filter(function (x) { return x.sector === sec; })[0] : null;
        var resCnt = (dl && dl.stocks) ? dl.stocks.filter(function (x) { return x.sector === sec && x.quad === 'resonance'; }).length : 0;
        var bar = document.createElement('div');
        bar.id = 'wb-v15-sector-strip';
        bar.style.cssText = 'max-width:1360px;margin:8px auto 0;padding:8px 14px;border-radius:10px;border:1px solid var(--line,rgba(148,163,184,.25));background:var(--panel,rgba(37,99,235,.06));display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;font-size:12px;line-height:1.4';
        var fIc = function (v) { return (v >= 0 ? '+' : '') + Number(v).toFixed(4); };
        var fPct = function (v) { return (v >= 0 ? '+' : '') + Number(v).toFixed(1) + '%'; };
        var dualHtml = drec ? (' · 双视角(' + drec.weight_rule + ') OOS 超额 <b>' + fPct(drec.dual_v1.ex) + '</b> / 多空 <b>' + fPct(drec.dual_v1.ls) + '</b>') : '';
        bar.innerHTML =
          '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px">' +
            '<span style="padding:2px 7px;border-radius:999px;background:rgba(16,185,129,.14);color:#059669;font-weight:700;font-size:11px">V1.5 增强</span>' +
            '<span>基座(<b>' + srec.base_arch + '</b>) OOS IC <b>' + fIc(srec.base_oos.ic) + '</b> → 融合 <b>' + fIc(srec.fusion_oos.ic) + '</b>' + dualHtml + '</span>' +
          '</div>' +
          '<div style="display:flex;align-items:center;gap:10px">' +
            '<span>本行业双高共振 <b>' + resCnt + '</b> 只</span>' +
            '<a href="../dual-lens/" style="color:#2563eb;font-weight:700;text-decoration:none">双视角共振总榜 →</a>' +
          '</div>';
        var header = document.querySelector('header, .wb-topbar, .topbar, nav');
        if (header && header.parentNode) {
          header.parentNode.insertBefore(bar, header.nextSibling);
        } else if (document.body) {
          document.body.insertBefore(bar, document.body.firstChild);
        }
      });
    };
    var scheduleRun = function () {
      if (typeof global.requestIdleCallback === 'function') {
        global.requestIdleCallback(run, { timeout: 1200 });
      } else {
        setTimeout(run, 350);
      }
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scheduleRun);
    else scheduleRun();
  })();

  // === WorkBuddy Design System v2.1: Unified Single-Row Page Title + Collapsible "? 口径说明" Popover ===
  function applyUnifiedTitle(scopeRoot) {
    if (typeof document === 'undefined') return;
    if (document.body && (document.body.getAttribute('data-color-control') === '1' || document.getElementById('groupNav'))) return;
    var root = scopeRoot || document;
    var h1 = root.querySelector('main h1, .wrap h1, .container h1, .ms-wrap h1, h1')
          || (scopeRoot ? null : document.querySelector('.rkhead h2, main > h2, .wrap > h2'));
    if (!h1 || h1.getAttribute('data-wb-title-done') === '1') return;
    h1.setAttribute('data-wb-title-done', '1');

    var notes = [];
    // 1) Extract bloated inline <span> inside <h1> (> 26 chars) into popover
    var h1Spans = Array.prototype.slice.call(h1.children || []).filter(function (el) {
      return el.tagName === 'SPAN' && !el.classList.contains('tag') && !el.classList.contains('badge') && !el.classList.contains('wb-badge');
    });
    h1Spans.forEach(function (sp) {
      var txt = (sp.textContent || '').trim();
      if (txt.length > 26) notes.push(sp);
    });

    // 2) Extract verbose <p class="lead|sub|..."> or non-interactive <div class="note|hint|hintbar|src-note|analysis-note"> right below title
    var titleHost = h1.parentElement;
    var searchAnchor = h1;
    if (titleHost && (/^(page-hd|hd-row|title-row|top-row|hero-hd|sec-hd|hdr-row|rkhead)$/.test(titleHost.className || '') || (titleHost.children.length <= 3 && titleHost.tagName === 'DIV' && !titleHost.classList.contains('wrap') && !titleHost.classList.contains('container') && !titleHost.classList.contains('ms-wrap')))) {
      searchAnchor = titleHost;
    }
    var candList = [];
    if (h1.nextElementSibling) candList.push(h1.nextElementSibling);
    if (searchAnchor.nextElementSibling && searchAnchor.nextElementSibling !== h1.nextElementSibling) candList.push(searchAnchor.nextElementSibling);
    candList.forEach(function (el) {
      if (!el) return;
      var cls = (el.className || '').toLowerCase();
      var txt = (el.textContent || '').trim();
      if (el.tagName === 'P') {
        var isLead = /\b(lead|sub|subtitle|desc|intro|note|hint)\b/.test(cls);
        if (isLead && (txt.length > 24 || cls.indexOf('lead') !== -1)) {
          if (notes.indexOf(el) === -1) notes.push(el);
        }
      } else if (el.tagName === 'DIV') {
        var isDivNote = /\b(note|hint|hintbar|src-note|analysis-note)\b/.test(cls);
        var hasControl = !!el.querySelector('input, select, button');
        if (isDivNote && !hasControl && txt.length > 42 && cls.indexOf('wb-info') === -1) {
          if (notes.indexOf(el) === -1) notes.push(el);
        }
      }
    });

    if (!notes.length) return;

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'wb-info-btn';
    btn.setAttribute('aria-expanded', 'false');
    btn.innerHTML = '<i>?</i><span>口径说明</span>';

    var pop = document.createElement('div');
    pop.className = 'wb-info-panel';
    pop.hidden = true;
    notes.forEach(function (node) {
      node.classList.add('wb-info-item');
      pop.appendChild(node);
    });

    btn.addEventListener('click', function () {
      var open = pop.hidden;
      pop.hidden = !open;
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      btn.classList.toggle('on', open);
    });

    h1.classList.add('wb-page-title');
    h1.appendChild(btn);
    if (searchAnchor.parentNode) {
      searchAnchor.parentNode.insertBefore(pop, searchAnchor.nextSibling);
    }
  }
  (function mountUnifiedTitleAndInfo() {
    if (typeof document === 'undefined') return;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { applyUnifiedTitle(null); });
    else applyUnifiedTitle(null);
  })();

  global.L1Gov = {
    get state() { return state; },
    get fx() { return state.fx || DEFAULT_GOV.fx; },
    get health() { return state.health || {}; },
    ready: readyPromise,
    onReady: function (fn) {
      if (typeof fn === 'function') {
        listeners.push(fn);
        readyPromise.then(fn);
      }
    },
    toCNY: toCNY,
    cleanTicker: cleanTicker,
    cleanName: cleanName,
    isNonFund13F: isNonFund13F,
    isExcludedOptionTicker: isExcludedOptionTicker,
    checkTurnoverCompleteness: checkTurnoverCompleteness,
    computeFreshness: computeFreshness,
    getColorMode: getColorMode,
    setColorMode: setColorMode,
    applyColorConvention: applyColorConvention,
    applyUnifiedTitle: applyUnifiedTitle
  };
})(window);
