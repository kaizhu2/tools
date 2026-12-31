/**
 * WorkBuddy Unified Frontend Data Fetcher (shared/unified-fetch.js)
 * Standardizes browser-side JSON fetching, automatic trailing-slash-safe fallback chains,
 * credentials:'same-origin' mobile cookie preservation, ETag/304 caching,
 * localStorage stale-while-revalidate caching, canonical ticker normalization, and L1 FX.
 */
(function (global) {
  'use strict';

  var CACHE_PREFIX = 'wb_fetch_v1_';
  var MEM_TTL_MS = 5 * 60 * 1000; // 5-minute in-memory response cache per page session
  var _memCache = Object.create(null);
  var _inflight = Object.create(null);
  var _scriptSrc = (global.document && global.document.currentScript && global.document.currentScript.src) || '';
  var _sharedBase = _scriptSrc ? _scriptSrc.replace(/unified-fetch\.js(\?.*)?$/, '') : '';
  var _origFetch = (typeof global.fetch === 'function') ? global.fetch.bind(global) : null;

  function getCurrentModule() {
    try {
      var segs = String((global.location && global.location.pathname) || '').split('/').filter(Boolean);
      if (segs.length >= 1 && !/\.html?$/i.test(segs[0])) return segs[0];
    } catch (e) {}
    return '';
  }

  function expandRelativeUrl(u) {
    if (typeof u !== 'string' || !u) return [u];
    if (/^(https?:|\/\/|\/|\.\.\/|data:|blob:)/i.test(u)) return [u];
    var clean = u.replace(/^\.\//, '');
    var mod = getCurrentModule();
    if (!mod) return [u];
    var out = [u];
    var absPath = '/' + mod + '/' + clean;
    var relUp = '../' + mod + '/' + clean;
    if (out.indexOf(absPath) === -1) out.push(absPath);
    if (out.indexOf(relUp) === -1) out.push(relUp);
    return out;
  }

  function expandUrlList(urls) {
    var raw = Array.isArray(urls) ? urls : [urls];
    var out = [];
    for (var i = 0; i < raw.length; i++) {
      var expanded = expandRelativeUrl(raw[i]);
      for (var j = 0; j < expanded.length; j++) {
        if (expanded[j] && out.indexOf(expanded[j]) === -1) out.push(expanded[j]);
      }
    }
    return out;
  }

  // Transparent self-healing wrapper for legacy bare fetch('./data/...') or fetch('data/...') calls
  if (_origFetch && !global.__wbFetchPatched) {
    global.__wbFetchPatched = true;
    global.fetch = function (input, init) {
      var urlStr = (typeof input === 'string') ? input : '';
      var isRelData = urlStr && /^(?:\.\/)?data\//i.test(urlStr);
      if (!isRelData) {
        return _origFetch(input, init);
      }
      var opts = Object.assign({ credentials: 'same-origin' }, init || {});
      var cands = expandRelativeUrl(urlStr);
      function tryCand(idx) {
        return _origFetch(cands[idx], opts).then(function (resp) {
          var ct = (resp.headers && resp.headers.get && resp.headers.get('content-type')) || '';
          var badHtml = /\.json(\?|$)/i.test(cands[idx]) && /text\/html/i.test(ct);
          if ((resp.ok && !badHtml) || idx + 1 >= cands.length) {
            return resp;
          }
          return tryCand(idx + 1);
        }, function (err) {
          if (idx + 1 < cands.length) return tryCand(idx + 1);
          throw err;
        });
      }
      return tryCand(0);
    };
  }

  function normCode(raw) {
    var s = String(raw || '').trim().toUpperCase();
    s = s.replace(/^(HK|SH|SZ|SS|US):/, '').replace(/\.(HK|SH|SZ|SS|US)$/, '');
    if (/^\d{1,5}$/.test(s)) {
      while (s.length < 5) s = '0' + s;
    }
    return s;
  }

  function readCache(cacheKey) {
    if (!cacheKey) return null;
    try {
      var raw = localStorage.getItem(CACHE_PREFIX + cacheKey);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return (parsed && parsed.data) ? parsed.data : null;
    } catch (e) {
      return null;
    }
  }

  function fetchWithTimeout(url, timeoutMs, cacheMode) {
    var ms = timeoutMs || 15000;
    var mode = cacheMode || 'default';
    var f = _origFetch || global.fetch;
    if (typeof AbortController === 'undefined') {
      return f(url, { cache: mode, credentials: 'same-origin' });
    }
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, ms);
    return f(url, { cache: mode, credentials: 'same-origin', signal: ctrl.signal }).finally(function () {
      clearTimeout(timer);
    });
  }

  /**
   * Ordered multi-source JSON fetch with automatic relative-path fallback,
   * in-memory inflight deduplication & 5-min memory cache, browser HTTP Cache-Control/ETag reuse,
   * HTML/login-redirect guard, and localStorage fallback.
   * @param {string|string[]} urls - Primary URL or ordered array [primary, fallback1, ...]
   * @param {object} opts - { timeoutMs, cacheKey, bust, cache, ttlMs }
   */
  function fetchJSON(urls, opts) {
    opts = opts || {};
    var list = expandUrlList(urls);
    var primaryKey = list[0] || '';
    var cacheKey = opts.cacheKey ? (CACHE_PREFIX + opts.cacheKey) : null;
    var cacheMode = opts.bust ? 'no-store' : (opts.cache || 'default');
    var ttlMs = (opts.ttlMs != null) ? opts.ttlMs : MEM_TTL_MS;

    if (!opts.bust && primaryKey) {
      var mem = _memCache[primaryKey];
      if (mem && (Date.now() - mem.ts) < ttlMs) {
        return Promise.resolve(mem.data);
      }
      if (_inflight[primaryKey]) {
        return _inflight[primaryKey];
      }
    }

    function tryIndex(i) {
      if (i >= list.length) {
        if (cacheKey) {
          var cached = readCache(opts.cacheKey);
          if (cached) return Promise.resolve(cached);
        }
        return Promise.reject(new Error('All fetch sources failed: ' + list[0]));
      }
      var u = list[i];
      var reqUrl = u;
      if (opts.bust) {
        var sep = u.indexOf('?') >= 0 ? '&' : '?';
        reqUrl = u + sep + '_t=' + Date.now();
      }
      return fetchWithTimeout(reqUrl, opts.timeoutMs || 15000, cacheMode)
        .then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          var ct = (r.headers && r.headers.get && r.headers.get('content-type')) || '';
          if (/text\/html/i.test(ct)) throw new Error('Unexpected HTML response');
          return r.json();
        })
        .then(function (data) {
          if (primaryKey) {
            _memCache[primaryKey] = { ts: Date.now(), data: data };
          }
          if (cacheKey) {
            try {
              var s = JSON.stringify({ ts: Date.now(), data: data });
              if (s.length < 1800000) localStorage.setItem(cacheKey, s);
            } catch (e) {}
          }
          return data;
        })
        .catch(function () {
          return tryIndex(i + 1);
        });
    }

    var p = tryIndex(0);
    if (!opts.bust && primaryKey) {
      _inflight[primaryKey] = p;
      p.then(function () { delete _inflight[primaryKey]; }, function () { delete _inflight[primaryKey]; });
    }
    return p;
  }

  function prefetch(urls, opts) {
    if (!urls) return;
    var arr = Array.isArray(urls) ? urls : [urls];
    for (var i = 0; i < arr.length; i++) {
      if (arr[i]) fetchJSON(arr[i], opts).catch(function () {});
    }
  }

  var _fxPromise = null;
  function getFX() {
    if (_fxPromise) return _fxPromise;
    var govUrl = _sharedBase ? (_sharedBase + 'l1-governance.json') : './shared/l1-governance.json';
    _fxPromise = fetchJSON([govUrl, '/shared/l1-governance.json', '../shared/l1-governance.json'], { cacheKey: 'l1_gov', timeoutMs: 8000 })
      .then(function (d) { return (d && d.fx) || { USDCNY: 6.70, HKDCNY: 0.856, USDHKD: 7.82 }; })
      .catch(function () { return { USDCNY: 6.70, HKDCNY: 0.856, USDHKD: 7.82 }; });
    return _fxPromise;
  }

  global.WBFetch = {
    normCode: normCode,
    readCache: readCache,
    fetchJSON: fetchJSON,
    json: fetchJSON,
    prefetch: prefetch,
    getFX: getFX
  };
})(window);
