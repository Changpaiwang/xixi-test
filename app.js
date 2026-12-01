/* 畫面：首頁／持股／設定，語音或打字 → 確認畫面 → 入帳 */
(function () {
  'use strict';
  var KEY = 'sxj-state-v1';
  var $ = function (id) { return document.getElementById(id); };
  var fmt = function (n) { return Math.round(n).toLocaleString('zh-TW'); };
  var pct = function (x) { return x == null ? '—' : (x * 100).toFixed(1) + '%'; };
  var cls = function (n) { return n > 0 ? 'up' : n < 0 ? 'down' : ''; };
  var sign = function (n) { return (n > 0 ? '+' : '') + fmt(n); };
  var esc = function (s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  var nameOf = function (code) { return STOCKS[code] ? STOCKS[code][0] : code; };

  function fresh() {
    return { trades: DEMO.trades.slice(), announcements: DEMO.announcements.slice(), overrides: {}, settings: Object.assign({}, Core.DEFAULT_SETTINGS), testDate: '' };
  }
  var state;
  try { state = JSON.parse(localStorage.getItem(KEY)) || fresh(); } catch (e) { state = fresh(); }
  state.settings = Object.assign({}, Core.DEFAULT_SETTINGS, state.settings);
  function save() { localStorage.setItem(KEY, JSON.stringify(state)); }
  function today() { return state.testDate || Core.ymd(new Date()); }
  function prices() { var p = {}; Object.keys(STOCKS).forEach(function (k) { p[k] = STOCKS[k][1]; }); return p; }
  function toast(msg) { var t = $('toast'); t.textContent = msg; t.style.display = 'block'; clearTimeout(toast.h); toast.h = setTimeout(function () { t.style.display = 'none'; }, 2200); }

  var tab = 'home';
  function render() {
    $('today').textContent = (state.testDate ? '測試日 ' : '') + today();
    var pf = Core.portfolio(state, today(), prices());
    $('view').innerHTML = tab === 'home' ? home(pf) : tab === 'hold' ? holdings(pf) : settings();
    document.querySelectorAll('nav button').forEach(function (b) { b.classList.toggle('on', b.dataset.tab === tab); });
    $('mic').style.display = tab === 'set' ? 'none' : '';
    bind();
  }

  function divLine(d, showStatus) {
    var a = d.ann, badge = '';
    if (showStatus) badge = d.status === 'locked' ? '<span class="badge o">已除息・等發放</span>' : '<span class="badge">已公告</span>';
    else badge = d.overridden ? '<span class="badge o">手動修改</span>' : '<span class="badge g">自動入帳</span>';
    var detail = '除息 ' + a.exDate.slice(5) + '・發放 ' + a.payDate.slice(5) + '・' + fmt(d.entitled) + ' 股 × ' + a.cash + ' 元';
    var deduct = (d.nhi ? '健保 −' + fmt(d.nhi) + '・' : '') + '匯費 −' + d.fee + (d.addShares ? '・配股 +' + d.addShares + ' 股' : '');
    return '<div class="item" data-ann="' + a.id + '"><div class="l"><b>' + esc(nameOf(a.code)) + ' ' + a.code + badge + '</b><span>' + detail + '</span><br><span>' + deduct + '</span></div><div class="r up">' + fmt(d.net) + '</div></div>';
  }

  function home(pf) {
    var s = pf.sum;
    var exp = pf.dividends.expected, rec = pf.dividends.received.slice().reverse().slice(0, 5);
    var expSum = exp.reduce(function (n, d) { return n + d.net; }, 0);
    return '<div class="card"><div class="k">總市值</div><div class="v">' + fmt(s.mv) + '</div>' +
      '<div class="grid" style="margin-top:10px"><div><div class="k">含息總報酬</div><div class="v ' + cls(s.totalReturn) + '" style="font-size:20px">' + sign(s.totalReturn) + '<br><small>' + pct(s.totalReturnPct) + '</small></div></div>' +
      '<div><div class="k">今年已領股息</div><div class="v up" style="font-size:20px">' + fmt(s.yearDiv) + '<br><small class="k">成本已回收 ' + pct(s.recoveredPct) + '</small></div></div></div></div>' +
      '<div class="card"><h3>說一句話記帳</h3><div class="say"><input id="sayText" placeholder="例：今天買 00919 兩張 22.5 元" enterkeyhint="done"><button class="btn" id="sayGo">記</button></div>' +
      '<div class="k" style="margin-top:8px">按下方麥克風直接說，或在這裡打字。</div></div>' +
      '<div class="card" id="expected"><h3>預計股息 <span class="k">共 ' + fmt(expSum) + ' 元</span></h3>' + (exp.length ? exp.map(function (d) { return divLine(d, true); }).join('') : '<div class="empty">目前沒有已公告、還沒發放的配息。</div>') + '</div>' +
      '<div class="card" id="received"><h3>最近入帳</h3>' + (rec.length ? rec.map(function (d) { return divLine(d, false); }).join('') : '<div class="empty">還沒有入帳的股息。</div>') + '</div>';
  }

  function holdings(pf) {
    var list = pf.holdings.filter(function (h) { return h.shares > 0; }).sort(function (a, b) { return b.mv - a.mv; });
    return '<div class="card"><h3>持股 ' + list.length + ' 檔</h3>' + list.map(function (h) {
      var rp = h.recoveredPct || 0;
      return '<div class="item" data-code="' + h.code + '"><div class="l" style="flex:1"><b>' + esc(nameOf(h.code)) + ' ' + h.code + '</b>' +
        '<span>' + fmt(h.shares) + ' 股・均價 ' + h.avgCost.toFixed(2) + '・現價 ' + h.price + '</span>' +
        '<span style="display:block">已領股息 ' + fmt(h.divNet) + '・成本已回收 ' + pct(h.recoveredPct) + '</span><div class="bar"><i style="width:' + Math.min(100, rp * 100) + '%"></i></div></div>' +
        '<div class="r" style="margin-left:12px"><div>' + fmt(h.mv) + '</div><div class="' + cls(h.totalReturn) + '" style="font-size:13px">含息 ' + sign(h.totalReturn) + '<br>' + pct(h.totalReturnPct) + '</div></div></div>';
    }).join('') + '</div><div class="k" style="padding:0 4px 12px">現價：證交所 115/11/30、櫃買中心 115/12/01 收盤價。含息報酬＝未實現＋已實現＋已領股息（扣健保與匯費）。</div>';
  }

  function settings() {
    var s = state.settings;
    var f = function (k, label, step) { return '<label>' + label + '</label><input type="number" step="' + step + '" data-set="' + k + '" value="' + s[k] + '">'; };
    return '<div class="card set"><h3>費率（可依券商與法規調整）</h3><div class="f">' +
      f('feeDiscount', '手續費折數（6 折填 0.6）', '0.01') + f('minFee', '最低手續費（元）', '1') + f('feeRate', '手續費率', '0.000001') +
      f('taxStock', '股票證交稅', '0.0001') + f('taxEtf', 'ETF 證交稅', '0.0001') + f('taxBondEtf', '債券 ETF 證交稅', '0.0001') +
      f('nhiRate', '二代健保費率', '0.0001') + f('nhiThreshold', '健保扣費門檻（元）', '1') + f('wireFee', '股息匯費（元）', '1') + '</div></div>' +
      '<div class="card"><h3>測試：模擬配息公告</h3><div class="f"><label>代號</label><input id="annCode" value="00919"><label>每股現金</label><input id="annCash" type="number" step="0.001" value="1.25">' +
      '<label>每股配股</label><input id="annStock" type="number" step="0.001" value="0"><label>除息日</label><input id="annEx" type="date" value="2026-12-16"><label>發放日</label><input id="annPay" type="date" value="2027-01-14"></div>' +
      '<button class="btn full" id="annAdd">加入公告</button></div>' +
      '<div class="card"><h3>測試：把「今天」設成</h3><div class="say"><input id="tDate" type="date" value="' + (state.testDate || '') + '"><button class="btn" id="tSet">設定</button><button class="btn sec" id="tClr">回到真實日期</button></div></div>' +
      '<div class="card"><button class="btn sec full" id="reset">重設為示範資料</button></div>';
  }

  // ---------- 確認畫面 ----------
  function openConfirm(p) {
    var d = { date: p.date, side: p.side || 'buy', code: p.code || '', shares: p.shares || '', price: p.price || '' };
    function draw() {
      var ok = d.code && STOCKS[d.code] && d.shares > 0 && d.price > 0;
      var c = ok ? Core.calcCosts(d.side, d.code, Number(d.shares), Number(d.price), state.settings) : null;
      var held = d.code ? Core.sharesBefore(state.trades, d.code, '9999-12-31') : 0;
      var warn = [];
      if (p.missing && p.missing.length) warn.push('沒聽到：' + p.missing.join('、') + '，請補上');
      if (d.side === 'sell' && Number(d.shares) > held) warn.push('目前只有 ' + fmt(held) + ' 股');
      $('sheetBox').innerHTML = (p.raw ? '<div class="heard">聽到：「' + esc(p.raw) + '」</div>' : '') +
        '<div class="f"><label>買或賣</label><div class="seg"><button data-side="buy" class="buy ' + (d.side === 'buy' ? 'on' : '') + '">買進</button><button data-side="sell" class="sell ' + (d.side === 'sell' ? 'on' : '') + '">賣出</button></div>' +
        '<label>股票</label><input id="cCode" value="' + esc(d.code) + '" placeholder="代號">' +
        '<label></label><div class="k" id="cName">' + (STOCKS[d.code] ? esc(nameOf(d.code)) : '找不到這個代號') + '</div>' +
        '<label>股數</label><input id="cShares" type="number" inputmode="numeric" value="' + d.shares + '">' +
        '<label>價格</label><input id="cPrice" type="number" inputmode="decimal" step="0.01" value="' + d.price + '">' +
        '<label>日期</label><input id="cDate" type="date" value="' + d.date + '"></div>' +
        (warn.length ? '<div class="warn">⚠ ' + warn.join('；') + '</div>' : '') +
        (c ? '<div class="sum">' + (d.side === 'buy' ? '買進' : '賣出') + ' ' + fmt(d.shares) + ' 股（' + (d.shares / 1000) + ' 張）× ' + d.price + ' = ' + fmt(c.amount) +
          '<br>手續費 ' + fmt(c.fee) + (c.tax ? '・證交稅 ' + fmt(c.tax) : '') + '<br><b>' + (d.side === 'buy' ? '應付 ' + fmt(-c.net) : '實收 ' + fmt(c.net)) + ' 元</b></div>' : '') +
        '<div class="row2"><button class="btn sec" id="cCancel">取消</button><button class="btn" id="cOk" ' + (ok ? '' : 'disabled style="opacity:.4"') + '>確認入帳</button></div>';
      $('sheetBox').querySelectorAll('[data-side]').forEach(function (b) { b.onclick = function () { d.side = b.dataset.side; draw(); }; });
      [['cCode', 'code'], ['cShares', 'shares'], ['cPrice', 'price'], ['cDate', 'date']].forEach(function (x) {
        $(x[0]).onchange = function () { d[x[1]] = x[1] === 'code' ? this.value.trim().toUpperCase() : x[1] === 'date' ? this.value : Number(this.value); p.missing = []; draw(); };
      });
      $('cCancel').onclick = closeSheet;
      $('cOk').onclick = function () {
        state.trades.push({ id: 't' + Date.now(), date: d.date, code: d.code, side: d.side, shares: Number(d.shares), price: Number(d.price) });
        save(); closeSheet(); render(); toast('已入帳：' + (d.side === 'buy' ? '買進 ' : '賣出 ') + nameOf(d.code) + ' ' + fmt(d.shares) + ' 股');
      };
    }
    draw(); $('sheet').classList.add('show');
  }
  function closeSheet() { $('sheet').classList.remove('show'); }
  $('sheet').onclick = function (e) { if (e.target.id === 'sheet') closeSheet(); };

  function heard(text) { openConfirm(Core.parseSentence(text, STOCKS, today())); }

  // ---------- 持股明細 ----------
  function openDetail(code) {
    var pf = Core.portfolio(state, today(), prices());
    var h = pf.holdings.find(function (x) { return x.code === code; });
    $('sheetBox').innerHTML = '<h3>' + esc(nameOf(code)) + ' ' + code + '</h3><div class="sum">投入 ' + fmt(h.invested) + '・持有成本 ' + fmt(h.cost) + '・市值 ' + fmt(h.mv) +
      '<br>未實現 ' + sign(h.unrealized) + '・已實現 ' + sign(h.realized) + '・已領股息 ' + fmt(h.divNet) + '（健保已扣 ' + fmt(h.nhi) + '）<br><b>含息總報酬 ' + sign(h.totalReturn) + '（' + pct(h.totalReturnPct) + '）</b></div>' +
      '<h3>買賣</h3>' + h.trades.slice().reverse().map(function (t) {
        return '<div class="item"><div class="l"><b>' + t.date + ' ' + (t.side === 'buy' ? '買進' : '賣出') + ' ' + fmt(t.shares) + ' 股 @' + t.price + '</b><span>手續費 ' + t.fee + (t.tax ? '・稅 ' + t.tax : '') + '</span></div><button class="btn sec" data-del="' + t.id + '" style="padding:6px 10px;font-size:13px">刪除</button></div>';
      }).join('') + '<h3 style="margin-top:12px">股息（點金額可改實收）</h3>' + (h.dividends.length ? h.dividends.slice().reverse().map(function (d) { return divLine(d, false); }).join('') : '<div class="empty">尚無</div>') +
      '<button class="btn sec full" id="dClose" style="margin-top:12px">關閉</button>';
    $('sheetBox').querySelectorAll('[data-del]').forEach(function (b) {
      b.onclick = function () { if (!confirm('刪除這筆買賣？')) return; state.trades = state.trades.filter(function (t) { return t.id !== b.dataset.del; }); save(); render(); openDetail(code); };
    });
    $('sheetBox').querySelectorAll('[data-ann]').forEach(function (el) { el.onclick = function () { editDividend(el.dataset.ann, code); }; });
    $('dClose').onclick = closeSheet;
    $('sheet').classList.add('show');
  }
  function editDividend(annId, code) {
    var cur = state.overrides[annId];
    var v = prompt('實際入帳金額（留空＝回到自動計算）', cur != null ? cur : '');
    if (v === null) return;
    if (v.trim() === '') delete state.overrides[annId]; else state.overrides[annId] = Number(v);
    save(); render(); if (code) openDetail(code);
  }

  // ---------- 綁定 ----------
  function bind() {
    var go = $('sayGo');
    if (go) {
      go.onclick = function () { var v = $('sayText').value.trim(); if (v) heard(v); };
      $('sayText').onkeydown = function (e) { if (e.key === 'Enter') go.onclick(); };
    }
    document.querySelectorAll('[data-code]').forEach(function (el) { el.onclick = function () { openDetail(el.dataset.code); }; });
    document.querySelectorAll('#received [data-ann]').forEach(function (el) { el.onclick = function () { editDividend(el.dataset.ann); }; });
    document.querySelectorAll('[data-set]').forEach(function (el) {
      el.onchange = function () { state.settings[el.dataset.set] = Number(el.value); save(); toast('已更新'); };
    });
    if ($('annAdd')) {
      $('annAdd').onclick = function () {
        var code = $('annCode').value.trim().toUpperCase();
        if (!STOCKS[code]) return toast('找不到代號 ' + code);
        state.announcements.push({ id: 'u' + Date.now(), code: code, cash: Number($('annCash').value), stockRatio: Number($('annStock').value), exDate: $('annEx').value, payDate: $('annPay').value, src: '測試模擬' });
        save(); tab = 'home'; render(); toast('已加入 ' + nameOf(code) + ' 配息公告');
      };
      $('tSet').onclick = function () { state.testDate = $('tDate').value; save(); tab = 'home'; render(); };
      $('tClr').onclick = function () { state.testDate = ''; save(); render(); };
      $('reset').onclick = function () { if (confirm('清掉所有紀錄，回到示範資料？')) { state = fresh(); save(); render(); } };
    }
  }
  document.querySelectorAll('nav button').forEach(function (b) { b.onclick = function () { tab = b.dataset.tab; render(); window.scrollTo(0, 0); }; });

  // ---------- 語音 ----------
  var rec = null;
  $('mic').onclick = function () {
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { tab = 'home'; render(); $('sayText').focus(); toast('這個瀏覽器不支援直接聽，請按鍵盤上的麥克風說話'); return; }
    if (rec) { rec.stop(); return; }
    rec = new SR(); rec.lang = 'zh-TW'; rec.interimResults = false; rec.maxAlternatives = 1;
    $('mic').classList.add('on'); toast('請說：今天買 00919 兩張 22.5 元');
    rec.onresult = function (e) { heard(e.results[0][0].transcript); };
    rec.onerror = function (e) { toast(e.error === 'not-allowed' ? '請允許使用麥克風' : '沒聽清楚，再說一次'); };
    rec.onend = function () { rec = null; $('mic').classList.remove('on'); };
    rec.start();
  };

  window.App = { heard: heard, state: function () { return state; } };
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');
  render();
})();
