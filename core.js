/* 核心計算：語音句子解析、手續費稅、配息自動入帳、含息報酬。瀏覽器與 Node 共用。 */
(function (root) {
  'use strict';

  var DEFAULT_SETTINGS = {
    feeRate: 0.001425,     // 券商手續費率
    feeDiscount: 1,        // 手續費折數（6 折填 0.6）
    minFee: 20,            // 最低手續費（整股）
    minFeeOdd: 1,          // 零股最低手續費（依券商調整）
    taxStock: 0.003,       // 股票證交稅（賣出）
    taxEtf: 0.001,         // ETF 證交稅（賣出）
    taxBondEtf: 0,         // 債券 ETF 證交稅（停徵中；2027 起延長修法未三讀，依交割日判斷）
    nhiRate: 0.0211,       // 二代健保補充保費費率
    nhiThreshold: 20000,   // 單筆達此金額才扣
    wireFee: 10            // 股息匯費
  };

  // ---------- 小工具 ----------
  function r6(x) { return Math.round(x * 1e6) / 1e6; } // 消除浮點誤差（0.7×90＝62.999…）
  function floorX(x) { return Math.floor(r6(x)); }
  function roundX(x) { return Math.round(r6(x)); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function addDays(dateStr, n) {
    var p = dateStr.split('-').map(Number);
    var d = new Date(p[0], p[1] - 1, p[2] + n);
    return ymd(d);
  }
  function isEtf(code) { return /^00/.test(code); }
  function isBondEtf(code) { return /^00\d{3,4}B$/.test(code); }

  // ---------- 中文數字 ----------
  var DIG = { '零': 0, '〇': 0, '一': 1, '壹': 1, '二': 2, '兩': 2, '貳': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };
  var UNIT = { '十': 10, '百': 100, '千': 1000 };
  function cnInt(s) {
    if (!/[十百千萬]/.test(s)) { // 逐字念的代號，例：零零九一九
      return s.split('').map(function (c) { return DIG[c]; }).join('');
    }
    var total = 0, section = 0, num = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s[i];
      if (c in DIG) num = DIG[c];
      else if (c in UNIT) { section += (num || 1) * UNIT[c]; num = 0; }
      else if (c === '萬') { total += (section + num) * 10000; section = 0; num = 0; }
    }
    return String(total + section + num);
  }
  function cnToArabic(text) {
    return text.replace(/[零〇一壹二兩貳三四五六七八九十百千萬]+(?:點[零〇一二兩三四五六七八九]+)?/g, function (m) {
      var parts = m.split('點');
      var intPart = cnInt(parts[0]);
      if (parts[1]) intPart += '.' + parts[1].split('').map(function (c) { return DIG[c]; }).join('');
      return intPart;
    });
  }
  function toHalf(s) {
    return s.replace(/[！-～]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
      .replace(/　/g, ' ').replace(/臺/g, '台');
  }

  // ---------- 股票名稱對照 ----------
  var ALIAS = { '台積': '2330', '積電': '2330', '發哥': '2454', '鴻海': '2317', '國泰高股息': '00878', '元大高股息': '0056', '群益高息': '00919', '群益精選高息': '00919', '元大台灣50': '0050', '台灣50': '0050' };
  function findStock(text, stocks) {
    var t = text.replace(/臺/g, '台');
    // 先比對名稱與別名（N2：「賣出玉山金 3150 股」的 3150 是股數，不是代號）
    var best = null;
    Object.keys(stocks).forEach(function (code) {
      var name = stocks[code][0].replace(/臺/g, '台');
      if (name.length >= 2 && t.indexOf(name) >= 0 && (!best || name.length > best.matched.length)) best = { code: code, matched: name };
    });
    if (best) return best;
    Object.keys(ALIAS).forEach(function (a) {
      if (t.indexOf(a) >= 0 && (!best || a.length > best.matched.length)) best = { code: ALIAS[a], matched: a };
    });
    if (best) return best;
    // 再找代號；緊貼「股／張／元／塊」的數字是數量或價格，跳過
    var m = t.match(/(?:^|[^\d.])(00\d{3,4}[A-Za-z]?|\d{4})(?![\d.])(?!\s*[股張元塊])/g) || [];
    for (var i = 0; i < m.length; i++) {
      var code = m[i].replace(/^[^\d]/, '').toUpperCase();
      if (stocks[code]) return { code: code, matched: code };
    }
    return null;
  }

  // ---------- 句子解析 ----------
  // 例：「今天買 00919 兩張，22.5 元」「賣出台積電 100 股 1050」
  function parseSentence(raw, stocks, today) {
    var out = { raw: raw, date: today, side: null, code: null, shares: null, price: null, missing: [] };
    var text = toHalf(String(raw || '')).replace(/(\d),(\d{3})/g, '$1$2').trim();
    // 代號和張數黏在一起（例：零零九一九三張、009193張）→ 拆開
    text = text.replace(/([零〇一二兩三四五六七八九\d]{5,})(?=張|股)/g, function (m) {
      var digits = m.replace(/[^\d]/g, '').length === m.length ? m : m.split('').map(function (c) { return DIG[c]; }).join('');
      for (var L = 6; L >= 4; L--) {
        if (digits.length > L && stocks[digits.slice(0, L)]) return digits.slice(0, L) + ' ' + m.slice(L);
      }
      return m;
    });

    // 先找股票（在中文數字轉換前，避免「統一」被轉成數字）
    var st = findStock(text, stocks);
    if (!st) { // 代號可能是逐字念的中文數字
      st = findStock(cnToArabic(text), stocks);
      if (st) text = cnToArabic(text);
    }
    if (st) { out.code = st.code; text = text.replace(st.matched, ' '); }
    text = cnToArabic(text);

    // 日期
    var mDate;
    if (/前天/.test(text)) out.date = addDays(today, -2);
    else if (/昨天|昨日/.test(text)) out.date = addDays(today, -1);
    if ((mDate = text.match(/(?:(\d{2,4})年)?(\d{1,2})月(\d{1,2})[日號]/))) {
      var y = mDate[1] ? Number(mDate[1]) : Number(today.slice(0, 4));
      if (y < 1000) y += 1911;
      out.date = y + '-' + pad(Number(mDate[2])) + '-' + pad(Number(mDate[3]));
      if (!mDate[1] && out.date > today) out.date = (y - 1) + out.date.slice(4);
      text = text.replace(mDate[0], ' ');
    } else if ((mDate = text.match(/(\d{1,2})\/(\d{1,2})(?![\d.])/))) {
      out.date = today.slice(0, 4) + '-' + pad(Number(mDate[1])) + '-' + pad(Number(mDate[2]));
      if (out.date > today) out.date = (Number(today.slice(0, 4)) - 1) + out.date.slice(4);
      text = text.replace(mDate[0], ' ');
    }

    // 買賣
    if (/賣/.test(text)) out.side = 'sell';
    else if (/買/.test(text)) out.side = 'buy';

    // 張數／股數
    var mQty = text.match(/(\d+(?:\.\d+)?)\s*張/);
    if (mQty) { out.shares = Math.round(Number(mQty[1]) * 1000); text = text.replace(mQty[0], ' '); }
    else if ((mQty = text.match(/(\d+)\s*股/))) { out.shares = Number(mQty[1]); text = text.replace(mQty[0], ' '); }

    // 價格
    var mSpoken = text.match(/(\d+)\s*(?:元|塊)(\d{1,2})(?![\d張股])/);
    var mPrice = mSpoken ? [mSpoken[0], mSpoken[1] + '.' + mSpoken[2]] : text.match(/(?:價格|價錢|單價|成交價|每股|@)\s*(\d+(?:\.\d+)?)/) || text.match(/(\d+(?:\.\d+)?)\s*(?:元|塊)/);
    if (mPrice) out.price = Number(mPrice[1]);
    else {
      var nums = text.match(/\d+(?:\.\d+)?/g);
      if (nums && nums.length) out.price = Number(nums[nums.length - 1]);
    }

    if (!out.side) out.missing.push('買或賣');
    if (!out.code) out.missing.push('股票');
    if (!out.shares) out.missing.push('股數');
    if (!out.price) out.missing.push('價格');
    return out;
  }

  // ---------- 手續費與稅 ----------
  function calcCosts(side, code, shares, price, s) {
    s = s || DEFAULT_SETTINGS;
    var amount = roundX(shares * price);
    var minFee = shares < 1000 ? (s.minFeeOdd != null ? s.minFeeOdd : s.minFee) : s.minFee;
    var fee = Math.max(minFee, floorX(amount * s.feeRate * s.feeDiscount));
    var rate = isBondEtf(code) ? s.taxBondEtf : (isEtf(code) ? s.taxEtf : s.taxStock);
    var tax = side === 'sell' ? floorX(amount * rate) : 0;
    var net = side === 'buy' ? -(amount + fee) : amount - fee - tax;
    return { amount: amount, fee: fee, tax: tax, net: net };
  }

  function tradeCosts(trade, shares, settings) {
    var cost = calcCosts(trade.side, trade.code, shares, trade.price, settings);
    if (shares === trade.shares) {
      if (Number.isFinite(trade.fee) && trade.fee >= 0) cost.fee = trade.fee;
      if (Number.isFinite(trade.tax) && trade.tax >= 0) cost.tax = trade.tax;
      cost.net = (trade.side === 'buy' ? -cost.amount : cost.amount) - cost.fee - cost.tax;
    }
    return cost;
  }

  // ---------- 持股（某日之前） ----------
  function sharesBefore(trades, code, date) { // date 當天之前（不含）成交的持股
    return trades.reduce(function (n, t) {
      if (t.code !== code || t.date >= date) return n;
      return n + (t.side === 'buy' ? t.shares : -t.shares);
    }, 0);
  }

  // ---------- 配息 ----------
  // 每筆公告：{id, code, exDate, payDate, cash(元/股), stockRatio(股/股)}
  // 除息日前一天收盤持有的股數才有資格；發放日到了自動入帳，可由使用者覆寫實收金額
  function dividendFor(ann, trades, s, stockDivShares) {
    s = s || DEFAULT_SETTINGS;
    var entitled = sharesBefore(trades, ann.code, ann.exDate) + (stockDivShares || 0);
    var gross = floorX(entitled * (ann.cash || 0));
    var addShares = floorX(entitled * (ann.stockRatio || 0));
    // 健保費基：ETF 只算「股利所得」部分（ann.nhiPerShare，未公告時暫用全額），同一基準日配股以面額 10 元併入
    var cashBase = ann.nhiPerShare != null ? floorX(entitled * ann.nhiPerShare) : gross;
    var nhiBase = cashBase + addShares * 10;
    var nhi = nhiBase >= s.nhiThreshold ? roundX(cashBase * s.nhiRate) : 0;
    var fee = gross > 0 ? (ann.wireFee != null ? ann.wireFee : s.wireFee) : 0;
    return { ann: ann, entitled: entitled, gross: gross, nhiBase: nhiBase, nhi: nhi, fee: fee, net: Math.max(0, gross - nhi - fee), addShares: addShares };
  }

  var DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  function validAnn(a) {
    return a && DATE_RE.test(a.exDate) && DATE_RE.test(a.payDate) && a.payDate >= a.exDate &&
      isFinite(a.cash || 0) && (a.cash || 0) >= 0 && isFinite(a.stockRatio || 0) && (a.stockRatio || 0) >= 0;
  }

  function allDividends(state, today) {
    var s = state.settings || DEFAULT_SETTINGS;
    var seen = {};
    var anns = (state.announcements || []).filter(function (a) { return validAnn(a); }).reverse()
      .filter(function (a) { var k = a.code + '|' + a.exDate; if (seen[k]) return false; seen[k] = 1; return true; }) // 同代號同除息日只算最新一筆
      .sort(function (a, b) { return a.exDate < b.exDate ? -1 : 1; });
    var extra = {}; // 先前配股帶來的股數，依除權日累計
    var received = [], expected = [];
    anns.forEach(function (a) {
      var stockShares = (extra[a.code] || []).filter(function (x) { return x.date < a.exDate; }).reduce(function (n, x) { return n + x.shares; }, 0);
      var d = dividendFor(a, state.trades, s, stockShares);
      if (d.entitled <= 0) return;
      var ov = (state.overrides || {})[a.id];
      if (ov != null && isFinite(ov) && Number(ov) >= 0) { d.net = Number(ov); d.overridden = true; }
      if (d.addShares) (extra[a.code] = extra[a.code] || []).push({ date: a.payDate, shares: d.addShares });
      if (a.payDate <= today) { d.status = 'received'; received.push(d); }
      else { d.status = a.exDate <= today ? 'locked' : 'upcoming'; expected.push(d); }
    });
    return { received: received, expected: expected };
  }

  // ---------- 持股與含息報酬 ----------
  function portfolio(state, today, prices) {
    var s = state.settings || DEFAULT_SETTINGS;
    var divs = allDividends(state, today);
    var map = {};
    function get(code) {
      return map[code] || (map[code] = { code: code, shares: 0, cost: 0, invested: 0, realized: 0, divNet: 0, divGross: 0, nhi: 0, trades: [], dividends: [] });
    }
    var events = [];
    state.trades.forEach(function (t) { if (t.date <= today) events.push({ date: t.date, kind: 0, t: t }); });
    divs.received.forEach(function (d) { events.push({ date: d.ann.payDate, kind: 1, d: d }); });
    events.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : a.kind - b.kind; });
    events.forEach(function (e) {
      if (e.kind === 0) {
        var t = e.t, p = get(t.code);
        // 賣超過持股：只認可賣股數（費稅也依可賣股數重算），避免已實現損益虛增
        var qty = t.side === 'sell' ? Math.min(t.shares, p.shares) : t.shares;
        var c = tradeCosts(t, qty, s);
        p.trades.push(Object.assign({}, t, c, qty !== t.shares ? { shares: qty, clipped: t.shares } : {}));
        if (t.side === 'buy') { p.shares += qty; p.cost -= c.net; p.invested -= c.net; }
        else if (qty > 0) {
          var costOut = p.cost * qty / p.shares;
          p.realized += c.net - costOut; p.cost -= costOut; p.shares -= qty;
        }
      } else {
        var q = get(e.d.ann.code);
        q.divNet += e.d.net; q.divGross += e.d.gross; q.nhi += e.d.nhi; q.dividends.push(e.d);
        q.shares += e.d.addShares;
      }
    });
    var list = Object.keys(map).map(function (k) {
      var p = map[k];
      p.price = prices[k] != null ? prices[k] : 0;
      p.mv = roundX(p.shares * p.price);
      p.cost = Math.round(p.cost); p.realized = Math.round(p.realized);
      p.unrealized = p.mv - p.cost;
      p.totalReturn = p.unrealized + p.realized + p.divNet;
      p.totalReturnPct = p.invested ? p.totalReturn / p.invested : 0;
      p.recoveredPct = p.cost > 0 ? p.divNet / p.cost : null;
      p.avgCost = p.shares ? p.cost / p.shares : 0;
      return p;
    });
    var sum = list.reduce(function (a, p) {
      a.mv += p.mv; a.cost += p.cost; a.invested += p.invested; a.realized += p.realized; a.divNet += p.divNet; a.totalReturn += p.totalReturn; return a;
    }, { mv: 0, cost: 0, invested: 0, realized: 0, divNet: 0, totalReturn: 0 });
    sum.totalReturnPct = sum.invested ? sum.totalReturn / sum.invested : 0;
    sum.recoveredPct = sum.cost ? sum.divNet / sum.cost : null;
    sum.yearDiv = divs.received.filter(function (d) { return d.ann.payDate.slice(0, 4) === today.slice(0, 4); }).reduce(function (n, d) { return n + d.net; }, 0);
    return { holdings: list, sum: sum, dividends: divs };
  }

  // 某日收盤後的持股（含已入帳配股），給賣出上限用
  function holdingOn(state, code, date) {
    var h = portfolio(state, date, {}).holdings.filter(function (x) { return x.code === code; })[0];
    return h ? h.shares : 0;
  }

  var api = { DEFAULT_SETTINGS: DEFAULT_SETTINGS, parseSentence: parseSentence, calcCosts: calcCosts, tradeCosts: tradeCosts, cnToArabic: cnToArabic,
    sharesBefore: sharesBefore, validAnn: validAnn, holdingOn: holdingOn, dividendFor: dividendFor, allDividends: allDividends, portfolio: portfolio, addDays: addDays, ymd: ymd };
  if (typeof module !== 'undefined') module.exports = api; else root.Core = api;
})(this);
