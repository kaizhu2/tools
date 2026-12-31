/*!
 * shared/wb-utils.js — 全站统一基础工具库 (window.WBUtils)
 * 提供：代码归一化 normCode、繁简转换 toSimp、HTML 转义 esc、数值/百分比/IC 格式化与色类判断
 */
(function (global) {
  'use strict';

  var T2S = {
    '騰':'腾','訊':'讯','華':'华','豐':'丰','網':'网','團':'团','車':'车','藥':'药','醫':'医','銀':'银',
    '電':'电','氣':'气','鐵':'铁','農':'农','廣':'广','亞':'亚','龍':'龙','鳳':'凤','創':'创','維':'维',
    '達':'达','邁':'迈','賽':'赛','雲':'云','體':'体','學':'学','樂':'乐','視':'视','億':'亿','萬':'万',
    '匯':'汇','滙':'汇','郵':'邮','儲':'储','礦':'矿','鋼':'钢','鋁':'铝','銅':'铜','國':'国','際':'际',
    '機':'机','構':'构','寧':'宁','長':'长','發':'发','產':'产','業':'业','資':'资','經':'经','開':'开',
    '關':'关','聯':'联','東':'东','風':'风','險':'险','報':'报','數':'数','據':'据','證':'证','調':'调',
    '評':'评','價':'价','買':'买','賣':'卖','購':'购','設':'设','實':'实','變':'变','總':'总','務':'务',
    '動':'动','盤':'盘','會':'会','淨':'净','進':'进','運':'运','轉':'转','倉':'仓','離':'离','質':'质',
    '線':'线','纖':'纤','紙':'纸','紡':'纺','織':'织','綠':'绿','紅':'红','藍':'蓝','麗':'丽','陽':'阳',
    '飛':'飞','餐':'餐','飲':'饮','飾':'饰','寶':'宝','馬':'马','黃':'黄','點':'点','傳':'传','統':'统'
  };

  function toSimp(s) {
    return String(s || '').replace(/./g, function (ch) { return T2S[ch] || ch; });
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function normCode(raw) {
    var s = String(raw || '').trim().toUpperCase()
      .replace(/^(HK|SH|SZ|SS|US):/, '')
      .replace(/\.(HK|SH|SZ|SS|US)$/, '');
    if (/^\d+$/.test(s) && s.length < 5) s = ('00000' + s).slice(-5);
    return s;
  }

  function fmtN(v, d) {
    return (v != null && isFinite(v)) ? Number(v).toFixed(d == null ? 1 : d) : '—';
  }

  function fmtPct(v, sign, d) {
    if (v == null || !isFinite(v)) return '—';
    var n = Number(v);
    return (sign && n > 0 ? '+' : '') + n.toFixed(d == null ? 2 : d) + '%';
  }

  function fmtIC(v) {
    if (v == null || !isFinite(v)) return '—';
    var n = Number(v);
    return (n > 0 ? '+' : '') + n.toFixed(4);
  }

  function sgn(v, d, suf) {
    if (v == null || !isFinite(v)) return '—';
    var n = Number(v);
    return (n > 0 ? '+' : '') + n.toFixed(d == null ? 2 : d) + (suf || '');
  }

  function clsVal(v) {
    if (v == null || !isFinite(v) || Math.abs(Number(v)) < 1e-9) return '';
    return Number(v) > 0 ? 'pos' : 'neg';
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function mktTag(m) {
    var col = m === 'A' ? '#dc2626' : (m === 'HK' ? '#2563eb' : '#0d9488');
    var lbl = m === 'A' ? 'A股' : (m === 'HK' ? '港股' : '美股');
    return '<span style="display:inline-block;padding:1px 5px;border-radius:4px;font-size:10.5px;font-weight:700;color:#fff;background:' + col + ';margin-right:4px">' + lbl + '</span>';
  }

  function rotBadge(r) {
    if (!r) return '';
    if (r.rot_role === 'buy') return '<span class="chip-bull" title="' + esc((r.rot_group || '') + ' · ' + (r.rot_intra || '')) + '">主升</span>';
    if (r.rot_role === 'next') return '<span class="chip-neu" title="' + esc((r.rot_group || '') + ' · ' + (r.rot_intra || '')) + '">潜伏</span>';
    if (r.rot_role === 'avoid') return '<span class="chip-bear" title="' + esc(r.rot_group || '') + '">回避</span>';
    return '<span class="mut" style="font-size:11px">中性</span>';
  }


  var _src = (global.document && global.document.currentScript && global.document.currentScript.src) || '';
  var _root = _src ? _src.replace(/shared\/wb-utils\.js(\?.*)?$/, '') : '../';

  function hydrateEngineMeta() {
    var nodes = global.document ? global.document.querySelectorAll('[data-wb-ver],[data-wb-asof]') : [];
    if (!nodes || !nodes.length) return Promise.resolve(null);
    return fetch(_root + 'shared/engine-meta.json', { cache: 'default' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (meta) {
        if (!meta) return null;
        nodes.forEach(function (el) {
          if (el.hasAttribute('data-wb-ver') && meta.engine_version_short) {
            el.textContent = meta.engine_version_short;
          }
          if (el.hasAttribute('data-wb-asof') && meta.asof) {
            el.textContent = meta.asof;
          }
        });
        return meta;
      })
      .catch(function () { return null; });
  }

  if (global.document) {
    if (global.document.readyState === 'loading') {
      global.document.addEventListener('DOMContentLoaded', hydrateEngineMeta);
    } else {
      hydrateEngineMeta();
    }
  }

  global.WBUtils = {
    hydrateEngineMeta: hydrateEngineMeta,
    T2S: T2S,
    toSimp: toSimp,
    esc: esc,
    normCode: normCode,
    fmtN: fmtN,
    fmtPct: fmtPct,
    fmtIC: fmtIC,
    sgn: sgn,
    clsVal: clsVal,
    clamp: clamp,
    mktTag: mktTag,
    rotBadge: rotBadge
  };
})(window);
