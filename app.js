/* 畫面：首頁／持股／設定，語音或打字 → 確認畫面 → 入帳 */
(function () {
  'use strict';
  var KEY = 'sxj-state-v1';
  const nativeLedger = window.XixiNative?.readLedger && window.XixiNative?.writeLedger ? window.XixiNative : null;
  function readLedger() {
    return nativeLedger?.readLedger() ?? localStorage.getItem(KEY);
  }
  var $ = function (id) { return document.getElementById(id); };
  var fmt = function (n) { return Math.round(n).toLocaleString('zh-TW'); };
  var pct = function (x) { return x == null ? '—' : (x * 100).toFixed(1) + '%'; };
  var cls = function (n) { return n > 0 ? 'up' : n < 0 ? 'down' : ''; };
  var sign = function (n) { return (n > 0 ? '+' : '') + fmt(n); };
  var esc = function (s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  var nameOf = function (code) { return STOCKS[code] ? STOCKS[code][0] : code; };

  function fresh() {
    return { ...Transfer.blankState(), trades: DEMO.trades.slice(), announcements: DEMO.announcements.slice() };
  }
  var state, stored;
  try { stored = readLedger(); state = JSON.parse(stored) || fresh(); } catch (e) { state = fresh(); }
  state.settings = Object.assign({}, Core.DEFAULT_SETTINGS, state.settings);
  (function sanitize() {
    var D = /^\d{4}-\d{2}-\d{2}$/, C = /^[0-9A-Z]{4,6}$/, ID = /^[\w-]{1,40}$/;
    var num = function (x) { return typeof x === 'number' && isFinite(x) && x >= 0; };
    state.trades = (Array.isArray(state.trades) ? state.trades : []).filter(function (t) {
      return t && ID.test(t.id) && D.test(t.date) && C.test(t.code) && (t.side === 'buy' || t.side === 'sell') && num(t.shares) && num(t.price);
    });
    state.accounts = (Array.isArray(state.accounts) ? state.accounts : []).filter(function (a, i, all) {
      return a && /^[\w-]{1,12}$/.test(a.id) && a.id !== 'default' && typeof a.name === 'string' && a.name.trim() && a.name.length <= 20 &&
        all.findIndex(function (b) { return b && b.id === a.id; }) === i;
    });
    state.trades = state.trades.map(function (t) {
      var x = Object.assign({}, t);
      if (x.kind !== 'intraday') delete x.kind;
      if (x.accountId !== undefined && !state.accounts.some(function (a) { return a.id === x.accountId; })) delete x.accountId;
      return x;
    });
    state.announcements = (Array.isArray(state.announcements) ? state.announcements : []).filter(function (a) {
      return a && ID.test(a.id) && C.test(a.code) && Core.validAnn(a);
    });
    var ov = {}; Object.keys(state.overrides || {}).forEach(function (k) { if (ID.test(k) && num(state.overrides[k])) ov[k] = state.overrides[k]; });
    state.overrides = ov;
    Object.keys(state.settings).forEach(function (k) { if (!num(state.settings[k])) state.settings[k] = Core.DEFAULT_SETTINGS[k]; });
    if (state.testDate && !D.test(state.testDate)) state.testDate = '';
  })();
  function save(next = state, queue = true) {
    if (readLedger() !== stored) {
      toast('其他分頁已更新資料，請重新整理後再操作。');
      throw new Error('stale local ledger');
    }
    const serialized = JSON.stringify(next);
    if (nativeLedger) {
      if (!nativeLedger.writeLedger(serialized)) throw new Error('native ledger write failed');
      try { localStorage.removeItem(KEY); } catch { /* The native copy is authoritative. */ }
    } else {
      localStorage.setItem(KEY, serialized);
    }
    stored = serialized;
    state = next;
    if (queue) void backup.flush();
  }
  function today() { return state.testDate || Core.ymd(new Date()); }
  // ---------- 收盤價 ----------
  // 內建快照（stocks.js）＋ Android App 開啟時從證交所、櫃買中心公開資料更新；失敗就沿用上次的價格。
  var QKEY = 'sxj-quotes-v1', SNAPSHOT_DATES = { twse: '1151130', tpex: '1151201' }, QUOTE_TTL = 6 * 3600 * 1000;
  var quotes = (function () {
    try {
      var q = JSON.parse(localStorage.getItem(QKEY));
      if (q && q.twse && q.tpex && q.twse.p && q.tpex.p) return q;
    } catch (e) { /* 資料壞掉就回到內建快照 */ }
    return { twse: { date: '', p: {} }, tpex: { date: '', p: {} }, at: 0, fail: '' };
  })();
  var quoteBusy = false;
  function prices() {
    var p = {};
    Object.keys(STOCKS).forEach(function (k) { p[k] = quotes.tpex.p[k] || quotes.twse.p[k] || STOCKS[k][1]; });
    return p;
  }
  var rocDate = function (d) { return /^\d{7}$/.test(d) ? d.slice(0, 3) + '/' + d.slice(3, 5) + '/' + d.slice(5) : '—'; };
  function quoteSource() {
    var twse = rocDate(quotes.twse.date || SNAPSHOT_DATES.twse), tpex = rocDate(quotes.tpex.date || SNAPSHOT_DATES.tpex);
    var upd = quotes.at ? '上次自動更新 ' + new Date(quotes.at).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) + '。' : '尚未自動更新，目前用內建快照。';
    return '收盤價資料日：證交所 ' + twse + '、櫃買中心 ' + tpex + '（非即時行情）。' + upd +
      (quotes.fail ? '<br><b class="backup-error">' + esc(quotes.fail) + '</b>' : '');
  }
  function refreshQuotes(manual) {
    if (!window.XixiNative?.fetchQuotes) {
      if (manual) toast('收盤價自動更新只在 Android App 內提供，網頁測試版沿用內建快照。');
      return;
    }
    if (quoteBusy) return;
    if (!manual && Date.now() - quotes.at < QUOTE_TTL) return;
    quoteBusy = true;
    if (manual) toast('正在更新收盤價…');
    window.XixiNative.fetchQuotes();
  }
  function finishQuotes(ok, message) {
    quoteBusy = false;
    if (!ok) {
      quotes.fail = '收盤價更新失敗，沿用上次的價格（' + message + '）。';
      try { localStorage.setItem(QKEY, JSON.stringify(quotes)); } catch (e) { /* 只是快取 */ }
    }
    if (tab === 'hold' || tab === 'home') render();
    if (!ok) toast('收盤價更新失敗，沿用上次的價格');
  }
  window.__xixiQuotes = {
    result: function (text) {
      var data;
      try { data = JSON.parse(text); } catch (e) { return finishQuotes(false, '資料格式不符'); }
      var got = 0, failed = [];
      ['twse', 'tpex'].forEach(function (m) {
        var part = data && data[m], clean = {};
        if (!part || !/^\d{7}$/.test(part.date) || !part.p || typeof part.p !== 'object') { failed.push(m === 'twse' ? '證交所' : '櫃買中心'); return; }
        Object.keys(part.p).forEach(function (code) {
          var v = Number(part.p[code]);
          if (Object.hasOwn(STOCKS, code) && isFinite(v) && v > 0 && v < 100000) clean[code] = v;
        });
        if (!Object.keys(clean).length) { failed.push(m === 'twse' ? '證交所' : '櫃買中心'); return; }
        quotes[m] = { date: part.date, p: clean }; got++;
      });
      if (!got) return finishQuotes(false, '兩個來源都沒有可用資料');
      quotes.at = Date.now();
      quotes.fail = failed.length ? failed.join('、') + '這次沒有更新，該市場沿用上次價格。' : '';
      try { localStorage.setItem(QKEY, JSON.stringify(quotes)); } catch (e) { /* 只是快取 */ }
      quoteBusy = false;
      render();
      toast(failed.length ? '收盤價部分更新' : '收盤價已更新');
    },
    error: function (message) { finishQuotes(false, message || '網路無法連線'); }
  };
  function toast(msg) { var t = $('toast'); t.textContent = msg; t.style.display = 'block'; clearTimeout(toast.h); toast.h = setTimeout(function () { t.style.display = 'none'; }, 2200); }

  // 真的 Google 雲端只在 Android release 版啟用；網頁測試站與 debug 版（QA 用）使用假雲端
  const REAL_CLOUD = !!(window.XixiNative && window.XixiNative.realCloud && window.XixiNative.cloudCall && window.XixiNative.realCloud());
  const APP_VERSION = '0.2.12';
  let openedCloudReview = '';
  (function appBanner() {
    var b = document.getElementById('demoBanner');
    if (b && window.XixiNative) b.hidden = true; // App 內不顯示「存於瀏覽器」的網頁版提示
  })();
  const backup = CloudBackup.create({
    drive: REAL_CLOUD ? NativeDrive.create(window.XixiNative) : CloudBackup.fakeDrive(localStorage, () => navigator.onLine),
    realCloud: REAL_CLOUD,
    demoTrades: DEMO.trades,
    storage: localStorage,
    snapshot: () => {
      if (readLedger() !== stored) throw new Error('stale local ledger');
      return {
        content: Transfer.exportBackup(state),
        received: Core.allDividends(state, today()).received.map(item => item.ann.id)
      };
    },
    validate: Transfer.restoreBackup,
    replace: next => save(next || Transfer.blankState(), false),
    changed: updateBackupStatus
  });

  function updateBackupStatus(info = backup.view()) {
    const status = $('cloudStatus');
    if (!status) return;
    if (Boolean(info.account) !== Boolean($('cloudSettings') || $('cloudLogout'))) {
      render();
      return;
    }
    const time = info.at && new Date(info.at);
    const stamp = time && ((Core.ymd(time) === Core.ymd(new Date()) ? '今天' : Core.ymd(time)) +
      ' ' + time.toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false }));
    const message = {
      'signed-out': { 'not-configured': 'Google 登入尚未啟用，目前只能在本機記帳', 'no-account': '這支手機沒有可用的 Google 帳號，請先到系統設定新增',
        cancelled: '已取消登入', auth: 'Google 授權已失效。請重新登入以開啟備份，本機記帳仍可使用。' }[info.error] || '本機記帳可直接使用',
      waiting: '正在檢查備份',
      offline: '備份待補傳，網路恢復後會重試',
      failed: '備份操作失敗，請在設定中重試',
      restore: '雲端已有備份，請在設定選擇還原或以本機覆寫',
      paused: '自動備份已暫停，雲端備份會保留。新增或修改交易後，會先確認要保留哪份帳本。',
      review: '已暫停自動備份，請選擇要保留的帳本。',
      protected: '雲端備份已保留，空白或示範帳本不會覆寫。可在設定從雲端還原。',
      'no-backup': '找不到可還原的備份',
      saved: '自動備份已開啟'
    }[info.phase];
    status.textContent = (stamp ? '上次備份：' + stamp + '・' : '') + message;
    status.classList.toggle('backup-error', ['offline', 'failed'].includes(info.phase));
    document.querySelectorAll('[data-cloud-action]').forEach(button => { button.disabled = info.busy; });
    if ($('cloudResolve')) $('cloudResolve').hidden = info.phase !== 'review';
    if ($('cloudPrevious')) $('cloudPrevious').hidden = !info.history;
    if (info.review && info.phase === 'review' && !info.busy) {
      const key = info.review.revision + ':' + info.review.digest;
      if (key !== openedCloudReview && !$('cloudDialog').open && !$('transferDialog').open && !$('sheet').classList.contains('show')) {
        openedCloudReview = key;
        showCloudReview(info.review);
      }
    } else if (!info.review && !info.busy) {
      openedCloudReview = '';
    }
    if ($('cloudReplace')) $('cloudReplace').hidden = info.phase !== 'restore';
    if ($('cloudRetry')) $('cloudRetry').hidden = !['offline', 'failed'].includes(info.phase);
  }

  function backupCard(onHome) {
    const info = backup.view();
    const button = (id, text, hidden = false) => '<button class="btn sec" data-cloud-action id="' +
      id + '"' + (hidden ? ' hidden' : '') + '>' + text + '</button>';
    return '<section class="card cloud"><h3>備份與換機</h3>' +
      (REAL_CLOUD ? '<p class="k">不登入也能完整使用。登入後，記帳資料會自動備份到您自己的 Google 雲端硬碟（本 App 專屬資料夾），換手機登入同一帳號即可還原。</p>'
        : '<p class="k">目前使用模擬 Google 帳號與假雲端硬碟。請只輸入合成資料。</p>') +
      '<p class="k" id="cloudStatus" role="status"></p>' +
      (!info.account ? button('cloudLogin', REAL_CLOUD ? '用 Google 登入' : '用 Google 登入（模擬）') : '<p class="k">' + esc(info.account.email) + '</p>' +
        (onHome ? '<button class="btn sec" data-cloud-action id="cloudSettings">管理備份</button>' :
          '<div class="grid">' + button('cloudRestore', '從雲端還原') + button('cloudLogout', '登出') +
          button('cloudSwitch', '切換帳號') + button('cloudRetry', '重試備份', true) +
          button('cloudReplace', '以本機覆寫雲端', true) + button('cloudResolve', '選擇要保留的帳本', true) +
          button('cloudPrevious', '還原上一次的備份', true) + '</div>')) + '</section>';
  }

  function chooseDialog(title, message, actions, recommendFirst = false) {
    const dialog = $('cloudDialog');
    $('cloudTitle').textContent = title;
    $('cloudDescription').textContent = message;
    const choices = $('cloudChoices');
    choices.replaceChildren();
    choices.classList.toggle('one-column', recommendFirst);
    Object.entries(actions).forEach(([label, action]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn sec';
      button.textContent = label;
      button.onclick = async () => {
        dialog.close();
        try { await action(); }
        catch { toast('無法完成，請重新整理後再試。'); }
        render();
      };
      if (recommendFirst && !choices.children.length) button.className = 'btn';
      choices.append(button);
    });
    dialog.showModal();
    if (recommendFirst) choices.firstElementChild.focus();
  }

  function showCloudReview(review) {
    if (!review) return;
    chooseDialog('要保留哪份帳本？',
      '雲端有 ' + review.remoteCount + ' 筆，這台裝置有 ' + review.localCount +
      ' 筆。還原會取代本機紀錄，覆寫雲端則會保留原備份為上一份。', {
        '從雲端還原原帳本（建議）': () => backup.restore(review.revision),
        '用目前手機資料取代雲端': () => backup.replaceRemote(review)
      }, true);
  }

  function pickCloudAccount(exclude) {
    if (REAL_CLOUD) {
      chooseDialog('用 Google 登入', '登入後，記帳資料會備份到您自己的 Google 雲端硬碟（本 App 專屬資料夾）。我們看不到這些資料。',
        { '繼續用 Google 登入': () => backup.signIn() });
      return;
    }
    const actions = Object.fromEntries(CloudBackup.accounts.filter(account => account.id !== exclude)
      .map(account => [account.email, () => backup.signIn(account.id)]));
    chooseDialog('用 Google 登入（模擬）', '登入後會自動備份這台裝置的合成紀錄。若此帳號已有備份，請先選擇要保留哪一份。', actions);
  }

  function leaveCloud(switchAccount) {
    const account = backup.view().account;
    const leave = async keep => {
      if (await backup.signOut(keep) && switchAccount) pickCloudAccount(account.id);
    };
    chooseDialog(switchAccount ? '切換帳號' : '登出', '是否保留這支手機上的記帳資料？選「清除本機資料」會清除手機上的資料；雲端備份不會被刪除。尚未備份的變更在清除後無法復原。' +
      (switchAccount ? ' 若保留，本機資料在登入時可能備份到下一個帳號。' : ''), {
      '保留本機資料': () => leave(true),
      '清除本機資料': () => leave(false)
    });
  }

  function bindBackup() {
    if ($('cloudLogin')) $('cloudLogin').onclick = () => pickCloudAccount();
    if ($('cloudSettings')) $('cloudSettings').onclick = () => { tab = 'set'; render(); };
    if ($('cloudLogout')) $('cloudLogout').onclick = () => leaveCloud(false);
    if ($('cloudSwitch')) $('cloudSwitch').onclick = () => leaveCloud(true);
    if ($('cloudRetry')) $('cloudRetry').onclick = () => void backup.flush();
    if ($('cloudRestore')) $('cloudRestore').onclick = () => chooseDialog('從雲端還原',
      '此帳號的雲端備份會取代本機交易、配息與設定。', { '確認還原': () => backup.restore() });
    if ($('cloudResolve')) $('cloudResolve').onclick = () => showCloudReview(backup.view().review);
    if ($('cloudReplace')) $('cloudReplace').onclick = () => {
      const revision = backup.view().remoteRevision;
      chooseDialog('覆寫雲端備份', '這台裝置的資料會取代目前的雲端備份，原備份會保留為上一份。',
        { '確認覆寫': () => backup.replaceRemote({ revision }) });
    };
    if ($('cloudPrevious')) $('cloudPrevious').onclick = () => {
      const info = backup.view();
      if (!info.history) return;
      const date = new Date(info.history.at).toLocaleString('zh-TW');
      chooseDialog('還原上一次的備份',
        '還原 ' + date + ' 的交易、配息與設定，會取代這台裝置和目前的雲端備份。目前的雲端備份會保留為上一份。',
        { '確認還原上一份': () => backup.restore(info.remoteRevision, info.history.revision) });
    };
    if ($('privacyOpen')) $('privacyOpen').onclick = openPrivacy;
    if ($('contactUs')) $('contactUs').onclick = () => { window.location.href = contactHref(); };
    updateBackupStatus();
  }

  var tab = 'home', acctFilter = '', repYear = '';
  var accountName = function (id) { var a = Core.accounts(state).find(function (x) { return x.id === id; }); return a ? a.name : '預設帳戶'; };
  function render() {
    $('today').textContent = (state.testDate ? '測試日 ' : '') + today();
    if (acctFilter && !state.accounts.some(function (a) { return a.id === acctFilter; }) && acctFilter !== 'default') acctFilter = '';
    var pf = Core.portfolio(state, today(), prices(), tab === 'hold' ? acctFilter : '');
    $('view').innerHTML = tab === 'home' ? home(pf) : tab === 'hold' ? holdings(pf) : tab === 'rep' ? reportView() : settings();
    document.querySelectorAll('nav button').forEach(function (b) { b.classList.toggle('on', b.dataset.tab === tab); });
    $('mic').style.display = tab === 'hold' ? '' : 'none'; // 首頁用卡片內的大按鈕
    bind();
    bindBackup();
  }

  function divLine(d, showStatus) {
    var a = d.ann, badge = '';
    if (showStatus) badge = d.status === 'locked' ? '<span class="badge o">已除息・等發放</span>' : '<span class="badge">已公告</span>';
    else badge = d.overridden ? '<span class="badge o">手動修改</span>' : '<span class="badge g">自動入帳</span>';
    var acct = state.accounts.length ? '<span class="badge">' + esc(accountName(d.accountId)) + '</span>' : '';
    var detail = '除息 ' + esc(a.exDate.slice(5)) + '・發放 ' + esc(a.payDate.slice(5)) + '・' + fmt(d.entitled) + ' 股 × ' + esc(a.cash) + ' 元';
    var deduct = (d.nhi ? '健保 −' + fmt(d.nhi) + '・' : '') + '匯費 −' + d.fee + (d.addShares ? '・配股 +' + d.addShares + ' 股' : '');
    return '<div class="item" data-ann="' + esc(d.key) + '"><div class="l"><b>' + esc(nameOf(a.code)) + ' ' + esc(a.code) + badge + acct + '</b><span>' + detail + '</span><br><span>' + deduct + '</span></div><div class="r up">' + fmt(d.net) + '</div></div>';
  }

  function home(pf) {
    var s = pf.sum;
    var exp = pf.dividends.expected, rec = pf.dividends.received.slice().reverse().slice(0, 5);
    var expSum = exp.reduce(function (n, d) { return n + d.net; }, 0);
    const year = today().slice(0, 4);
    const paid = pf.dividends.received.filter(item => item.ann.payDate.startsWith(year));
    const paidShares = paid.reduce((sum, item) => sum + item.addShares, 0);
    const yearTrades = state.trades.filter(trade => trade.date.startsWith(year) && trade.date <= today());
    const buys = yearTrades.filter(trade => trade.side === 'buy').length;
    return '<div class="card"><h3>說一句話記帳</h3><button class="btn full talk" id="sayMic">🎙 按一下說話</button>' +
      '<div class="k" style="margin:8px 0 6px">例：「今天買〔代號〕兩張 22.5 元」。也可以打字：</div>' +
      '<div class="say"><input id="sayText" placeholder="今天買〔代號〕兩張 22.5 元" enterkeyhint="done"><button class="btn sec" id="sayGo">記一筆</button></div></div>' +
      '<div class="card"><div class="grid"><div><div class="k">今年已領股息</div><div class="v up">' + fmt(s.yearDiv) + '</div></div>' +
      '<div><div class="k">預計還會進來</div><div class="v">' + fmt(expSum) + '</div></div></div>' +
      '<div class="k" style="margin-top:8px">含息總報酬 <b class="' + cls(s.totalReturn) + '">' + sign(s.totalReturn) + '（' + pct(s.totalReturnPct) + '）</b>・成本已回收 ' + pct(s.recoveredPct) + '</div></div>' +
      backupCard(true) + '<div class="card" id="expected"><h3>預計股息</h3>' + (exp.length ? exp.map(function (d) { return divLine(d, true); }).join('') : '<div class="empty">目前沒有已公告、待發放的股息。</div>') + '</div>' +
      '<div class="card" id="received"><h3>最近入帳</h3>' + (rec.length ? rec.map(function (d) { return divLine(d, false); }).join('') : '<div class="empty">還沒有入帳的股息。</div>') + '</div>' +
      '<div class="card"><h3>' + year + ' 年記帳摘要</h3><div class="grid">' +
      '<div><div class="k">已領現金股息</div><b>' + fmt(s.yearDiv) + ' 元</b></div>' +
      '<div><div class="k">已入帳股票股利</div><b>' + fmt(paidShares) + ' 股</b></div>' +
      '<div><div class="k">買進筆數</div><b>' + fmt(buys) + '</b></div>' +
      '<div><div class="k">賣出筆數</div><b>' + fmt(yearTrades.length - buys) + '</b></div></div></div>';
  }

  function holdings(pf) {
    var list = pf.holdings.filter(h => h.shares > 0).sort((a, b) => a.code.localeCompare(b.code));
    var s = pf.sum;
    const closed = pf.holdings.filter(h => h.shares === 0 && h.trades.length);
    const day = pf.intraday;
    return acctChips() + '<div class="card"><div class="k">總市值</div><div class="v">' + fmt(s.mv) + '</div><div class="k" style="margin-top:6px">含息總報酬 <b class="' + cls(s.totalReturn) + '">' + sign(s.totalReturn) + '（' + pct(s.totalReturnPct) + '）</b>・已領股息 ' + fmt(s.divNet) + '</div></div>' +
      '<div class="card"><div class="grid"><div><div class="k">未實現損益</div><b>' + sign(s.mv - s.cost) +
      '</b></div><div><div class="k">已實現損益</div><b>' + sign(s.realized) + '</b></div></div></div>' +
      '<div class="card"><h3>持股 ' + list.length + ' 檔</h3>' + list.map(function (h) {
      var rp = h.recoveredPct || 0;
      return '<div class="item" data-code="' + h.code + '"><div class="l" style="flex:1"><b>' + esc(nameOf(h.code)) + ' ' + h.code + '</b>' +
        '<span>' + fmt(h.shares) + ' 股・均價 ' + h.avgCost.toFixed(2) + '・收盤價 ' + (h.price ?? '—') + '</span>' +
        '<span style="display:block">已領股息 ' + fmt(h.divNet) + '・成本已回收 ' + pct(h.recoveredPct) + '</span><div class="bar"><i style="width:' + Math.min(100, rp * 100) + '%"></i></div></div>' +
        '<div class="r" style="margin-left:12px"><div>' + (h.mv === null ? '—' : fmt(h.mv)) + '</div><div class="' + cls(h.totalReturn) + '" style="font-size:13px">含息 ' + (h.totalReturn === null ? '—' : sign(h.totalReturn)) + '<br>' + pct(h.totalReturnPct) + '</div></div></div>';
    }).join('') + (list.length ? '' : '<p class="empty">目前沒有持股。</p>') + '</div>' +
      (pf.dayTrades.length ? '<div class="card"><h3>當沖（獨立計算）</h3><div class="grid"><div><div class="k">當沖已實現損益</div><b class="' + cls(day.realized) + '">' + sign(day.realized) +
        '</b></div><div><div class="k">配對成功</div><b>' + fmt(day.matched.length) + ' 筆</b></div></div>' +
        (day.unmatched ? '<div class="warn" style="margin-top:8px">⚠ 有 ' + fmt(day.unmatched) + ' 股當沖沒有同日、同代號的買賣配對，沒有計入損益。</div>' : '') +
        '<div class="k" style="margin:8px 0">當沖不進庫存，也不影響持股成本與上方的持股損益。</div><button class="btn sec full" id="dayList">看當沖紀錄</button></div>' : '') +
      (closed.length ? '<div class="card"><h3>已結清交易</h3>' + closed.map(h =>
        '<button class="btn sec full" data-code="' + esc(h.code) + '">' + esc(nameOf(h.code)) + ' ' + esc(h.code) + '</button>'
      ).join('') + '</div>' : '') + '<div class="k" style="padding:0 4px 8px" id="quoteInfo">' + quoteSource() + '含息報酬＝未實現＋已實現＋已領股息（扣健保與匯費）。</div>' +
      '<button class="btn sec full" id="quoteRefresh" style="margin-bottom:12px">更新收盤價</button>';
  }

  function acctChips() {
    if (!state.accounts.length) return '';
    const chip = (id, label) => '<button class="chip' + (acctFilter === id ? ' on' : '') + '" data-acct="' + esc(id) + '">' + esc(label) + '</button>';
    return '<div class="chips" role="group" aria-label="帳戶篩選">' + chip('', '全部合計') + Core.accounts(state).map(a => chip(a.id, a.name)).join('') + '</div>';
  }

  // ---------- 年度報表 ----------
  function reportYears() {
    const years = new Set([today().slice(0, 4)]);
    state.trades.forEach(t => years.add(t.date.slice(0, 4)));
    Core.allDividends(state, today()).received.forEach(d => years.add(d.ann.payDate.slice(0, 4)));
    return [...years].sort().reverse();
  }
  function reportRows(year) {
    const r = Core.annualReport(state, today(), year, acctFilter);
    return [
      ['現股已實現損益', r.spot, '元'], ['當沖已實現損益', r.intraday, '元'], ['現金股利（實收）', r.cash, '元'], ['股票股利', r.stock, '股'],
      ['手續費（已扣在損益內）', r.fees, '元'], ['證交稅（已扣在損益內）', r.tax, '元'], ['二代健保（已扣在股利內）', r.nhi, '元'], ['匯費（已扣在股利內）', r.wire, '元'],
      ['合計：已實現損益＋現金股利', r.spot + r.intraday + r.cash, '元']
    ];
  }
  function reportView() {
    const years = reportYears();
    if (!years.includes(repYear)) repYear = years[0];
    const rows = reportRows(repYear);
    const unmatched = Core.annualReport(state, today(), repYear, acctFilter).unmatched;
    return acctChips() + '<div class="card"><h3>年度報表</h3><div class="f" style="grid-template-columns:72px 1fr"><label for="repYear">年度</label>' +
      '<select id="repYear">' + years.map(y => '<option' + (y === repYear ? ' selected' : '') + '>' + y + '</option>').join('') + '</select></div>' +
      rows.map((r, i) => '<div class="item"><div class="l">' + (i === rows.length - 1 ? '<b>' + r[0] + '</b>' : r[0]) + '</div><div class="r' + (i < 3 || i === 8 ? ' ' + cls(r[1]) : '') + '">' +
        (i < 2 || i === 8 ? sign(r[1]) : fmt(r[1])) + ' ' + r[2] + '</div></div>').join('') +
      (unmatched ? '<div class="warn" style="margin-top:8px">⚠ 有 ' + fmt(unmatched) + ' 股當沖沒有同日、同代號的配對，沒有計入損益。</div>' : '') +
      '<div class="k" style="margin:10px 0">依你輸入的交易與配息計算（' + (acctFilter ? esc(accountName(acctFilter)) : '全部帳戶合計') + '）。實際申報請以券商年度對帳單、扣繳憑單及稅務機關資料為準。</div>' +
      '<button class="btn full" id="repCsv">匯出 ' + repYear + ' 年報表 CSV</button></div>';
  }

  function accountSettings() {
    const rows = state.accounts.map(a => {
      const used = state.trades.filter(t => t.accountId === a.id).length;
      return '<div class="item"><div class="l"><b>' + esc(a.name) + '</b><span>' + used + ' 筆交易</span></div><button class="btn sec" data-acct-del="' + esc(a.id) + '" aria-label="刪除帳戶 ' + esc(a.name) + '">刪除</button></div>';
    }).join('');
    return '<div class="card" id="accounts"><h3>券商／帳戶</h3><p class="k">舊資料都在「預設帳戶」。新增帳戶後，記帳時可選擇歸屬，持股與報表可分帳或合計。</p>' +
      rows + '<div class="say" style="margin-top:8px"><input id="acctName" maxlength="20" placeholder="帳戶名稱（例：永豐、太太）"><button class="btn sec" id="acctAdd">新增</button></div></div>';
  }

  function reportCsv(year) {
    const q = v => '"' + String(v).replace(/"/g, '""') + '"';
    const scope = acctFilter ? accountName(acctFilter) : '全部帳戶';
    return '\uFEFF' + [['年度', '帳戶', '項目', '數值', '單位']].concat(reportRows(year).map(r => [year, scope, r[0], r[1], r[2]]))
      .map(r => r.map(q).join(',')).join('\r\n') + '\r\n';
  }

  function settings() {
    var s = state.settings;
    var f = function (k, label, step, hint = '') {
      const description = hint ? ' aria-describedby="' + k + 'Hint"' : '';
      return '<label for="' + k + '">' + label + '</label><input id="' + k + '" type="number" step="' + step +
        '" data-set="' + k + '" value="' + s[k] + '"' + description + '>' +
        (hint ? '<div class="k setting-hint" id="' + k + 'Hint">' + hint + '</div>' : '');
    };
    return backupCard(false) + accountSettings() + transferSettings() + '<div class="card set"><h3>費率（可依券商與法規調整）</h3><div class="f">' +
      f('feeDiscount', '手續費折數（6 折填 0.6）', '0.01', '只影響之後新增的交易') + f('minFee', '整股最低手續費（元）', '1') + f('minFeeOdd', '零股最低手續費（元）', '1') + f('feeRate', '手續費率', '0.000001') +
      f('taxStock', '股票證交稅', '0.0001') + f('dayTradeTaxFactor', '當沖證交稅折數（現行減半填 0.5，沒優惠填 1）', '0.01') + f('taxEtf', 'ETF 證交稅', '0.0001') + f('taxBondEtf', '債券 ETF 證交稅', '0.0001') +
      f('nhiRate', '二代健保費率', '0.0001') + f('nhiThreshold', '健保扣費門檻（元）', '1') + f('wireFee', '股息匯費（元，同銀行可填 0）', '1') + '</div></div>' +
      '<div class="card"><h3>測試：模擬配息公告</h3><div class="f"><label>代號</label><input id="annCode" placeholder="輸入代號"><label>每股現金</label><input id="annCash" type="number" step="0.001" value="1.25">' +
      '<label>每股配股</label><input id="annStock" type="number" step="0.001" value="0"><label>除息日</label><input id="annEx" type="date" value="2026-12-16"><label>發放日</label><input id="annPay" type="date" value="2027-01-14"></div>' +
      '<button class="btn full" id="annAdd">加入公告</button></div>' +
      '<div class="card"><h3>測試：把「今天」設成</h3><div class="say"><input id="tDate" type="date" value="' + (state.testDate || '') + '"><button class="btn" id="tSet">設定</button><button class="btn sec" id="tClr">回到真實日期</button></div></div>' +
      supportCard() + legalCard();
  }

  // 免責聲明與資料出處：法務長 2026-12-04 定稿。第 4 段（合成示範資料）與第 5 段的雲端說明依版本不同：
  // 真雲端版用定稿第 5 段；測試站的雲端說明只由網頁樣板提供。
  function legalCard() {
    var p = function (t) { return '<p>' + t + '</p>'; };
    return '<div class="card legal" id="legal"><h3>免責聲明與資料出處</h3>' +
      p('<b>1. 性質。</b>本工具為個人交易記錄、股息整理與試算工具。顯示內容（含預估股息、稅費及含息報酬）僅依您輸入的資料與公開公告計算，供記帳與資訊參考，並非證券投資顧問服務，不提供投資建議，不推薦、排名任何有價證券，也不提供目標價或買賣訊號。實際成交、費稅及入帳金額，請以券商對帳單、發行人公告及主管機關資料為準。年度報表為依您輸入的資料所做的整理，不是稅務申報文件，實際申報請以券商年度對帳單、扣繳憑單及稅務機關資料為準。本工具不保證資料與計算結果正確、完整或即時。') +
      p('<b>2. 資料來源與授權。</b>收盤價與股票代號、名稱取自：金融監督管理委員會證券期貨局 2026「個股日成交資訊」（臺灣證券交易所，https://data.gov.tw/dataset/11549）；金融監督管理委員會證券期貨局 2026「上櫃股票行情」（證券櫃檯買賣中心，https://data.gov.tw/dataset/11370）。此開放資料依政府資料開放授權條款（Open Government Data License）第 1 版進行公眾釋出，使用者於遵守本條款各項規定之前提下，得利用之。政府資料開放授權條款：https://data.gov.tw/license。收盤價以內建快照（上市資料日 115/11/30、上櫃資料日 115/12/01）為底，App 開啟時會連線上述機關的 OpenAPI 讀取最新收盤價；連線時不會傳送您的任何交易或個人資料；更新失敗時沿用上次價格。收盤價並非即時行情，可能延遲或有誤，畫面會標示資料日。') +
      p('<b>3. 與資料機關無關。</b>本工具為獨立第三方產品，與臺灣證券交易所、證券櫃檯買賣中心及資料提供機關無關，亦未獲其推薦、同意、許可或核准。') +
      (REAL_CLOUD ? '' : p('<b>4. 內測版。</b>內測版的交易及配息公告為合成示範資料，不代表任何真實持股或公告。')) +
      p(REAL_CLOUD
        ? '<b>5. 資料存放。</b>交易、配息更正、費率及備份檔內容只存放在您的手機。若您選擇用 Google 登入，記帳資料會自動備份到您自己 Google 雲端硬碟中本 App 的專屬資料夾，由 Google 保管；我們沒有伺服器，看不到這些資料。清除 App 資料、解除安裝或更換手機會使手機上的資料遺失，請定期匯出完整備份並妥善保管檔案。語音輸入使用手機系統的語音辨識服務，錄音可能傳送至 Google 處理，本 App 不保存錄音。詳見隱私權政策。'
        : '<b>5. 資料存放。</b>交易、配息更正、費率及備份檔內容由本機處理。' + (document.getElementById('testSiteCloudDisclosure')?.content.textContent || '本測試版只處理合成資料。') + '資料存放在本機，清除資料或更換裝置會遺失，請定期匯出完整備份並妥善保管檔案。語音輸入使用手機系統的語音辨識服務，錄音可能傳送至 Google 處理，本 App 不保存錄音。') +
      p('<b>6. 責任範圍。</b>在法律允許的範圍內，因資料延遲、錯誤、中斷、備份失敗或遺失，或依本工具資訊所作的決定而造成的損失，禾大投資股份有限公司（下稱「我們」）對免費使用者不負賠償責任。若日後提供付費功能，付費使用者的賠償責任以其就損害發生當月實際支付的費用為上限。<b>本條不排除或限制：</b>我們因故意或重大過失所生的責任；人身傷亡責任；依消費者保護法等強制規定不能排除或限制的責任；您依法享有的權利。') +
      p('<b>7. 適用法律與管轄。</b>本聲明及您使用息息相記所生的任何爭議，以中華民國（臺灣）法律為準據法，但不適用其法律衝突規定。因此涉訟時，雙方同意以臺灣臺北地方法院為第一審專屬管轄法院。前述約定不排除或限制您依所在地強制性法律享有、且不能以契約排除的消費者權利。本 App 以臺灣為提供對象。') +
      p('<b>8. 聯絡。</b>禾大投資股份有限公司（Hoda Investments Co.,Ltd.）　support@hodagroup.tw') + '</div>';
  }

  // 隱私權政策（privacy.html，同一份也公開在測試站）與聯絡我們（自動帶版本與機型，不含個資）
  function supportCard() {
    return '<div class="card"><h3>隱私權政策與聯絡我們</h3><div class="row2"><button class="btn sec" id="privacyOpen">隱私權政策</button>' +
      '<button class="btn sec" id="contactUs">聯絡我們</button></div></div>';
  }
  function contactHref() {
    var device = window.XixiNative && window.XixiNative.deviceInfo ? window.XixiNative.deviceInfo() : '網頁版';
    var body = '請在這行下面寫下您的問題（請勿附上持股或個人資料）：\n\n\n---\n息息相記 v' + APP_VERSION + '\n機型：' + device;
    return 'mailto:support@hodagroup.tw?subject=' + encodeURIComponent('息息相記 v' + APP_VERSION + ' 意見回饋') + '&body=' + encodeURIComponent(body);
  }
  function openPrivacy() {
    $('sheetBox').innerHTML = '<div class="legal" id="privacyBody"><p class="k">載入中…</p></div><div class="row2"><button class="btn" id="privacyClose">關閉</button></div>';
    $('privacyClose').onclick = closeSheet;
    $('sheet').classList.add('show');
    fetch('privacy.html', { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error(r.status); return r.text(); }).then(function (t) {
      var m = new DOMParser().parseFromString(t, 'text/html').getElementById('policy');
      if (!m) throw new Error('format');
      $('privacyBody').innerHTML = m.innerHTML;
    }).catch(function () {
      $('privacyBody').innerHTML = '<p>暫時無法載入隱私權政策。請連上網路後再試，或寄信到 <a href="mailto:support@hodagroup.tw">support@hodagroup.tw</a>。</p>';
    });
  }

  function transferSettings() {
    return '<section class="card transfer"><h3>備份與交易資料</h3>' +
      '<p class="k">備份包含交易、帳戶、配息公告、股息更正、費率與測試日期。</p>' +
      '<div class="grid"><button class="btn sec" id="backupOut">匯出完整備份</button>' +
      '<button class="btn sec" id="backupIn">從備份還原</button>' +
      '<button class="btn sec" id="csvOut">匯出交易 CSV</button>' +
      '<button class="btn sec" id="csvIn">匯入交易 CSV</button></div>' +
      '<p class="k">CSV 只含買賣（含帳戶、現股／當沖），不含配息與配股；換手機請用完整備份。CSV 會新增交易，請存成「CSV UTF-8」，並保留代號開頭的 0。</p>' +
      '<div id="transferResult" aria-live="polite"></div>' +
      '<div class="grid"><button class="btn danger" id="clearData">清空本機資料</button>' +
      '<button class="btn sec" id="reset">重設為示範資料</button></div></section>';
  }

  function transferMessage(message, errors = []) {
    const target = $('transferResult');
    target.replaceChildren();
    const summary = document.createElement('p');
    summary.textContent = message;
    target.append(summary);
    if (errors.length) {
      const list = document.createElement('ol');
      for (const error of errors) {
        const item = document.createElement('li');
        item.textContent = error;
        list.append(item);
      }
      target.append(list);
    }
  }

  function confirmTransfer(title, description, action, next, success, pauseBackup = false) {
    const dialog = $('transferDialog');
    $('transferTitle').textContent = title;
    $('transferDescription').textContent = description;
    $('transferConfirm').textContent = action;
    $('transferConfirm').onclick = () => {
      dialog.close();
      try {
        if (readLedger() !== stored) {
          transferMessage('其他分頁已更新資料。請重新整理後再操作。');
          return;
        }
        if (pauseBackup) backup.pause();
        save(next, !pauseBackup);
      } catch {
        transferMessage('無法寫入本機儲存空間，原有資料已保留。');
        return;
      }
      render();
      transferMessage(success);
    };
    dialog.showModal();
  }

  function downloadFile(filename, content, type) {
    if (window.XixiNative) { window.XixiNative.saveFile(filename, String(type).split(';')[0], content); return; }
    const url = URL.createObjectURL(new Blob([content], { type }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  function bindTransfers() {
    const input = $('transferFile');
    let fileRequest = 0;
    function pickFile(mode, accept) {
      fileRequest++;
      input.accept = accept;
      input.value = '';
      input.dataset.mode = mode;
      input.click();
    }
    input.onchange = async () => {
      const file = input.files[0];
      if (!file) return;
      const request = ++fileRequest;
      const mode = input.dataset.mode;
      try {
        const content = await file.text();
        if (request !== fileRequest || !$('transferResult')) return;
        if (mode === 'backup') {
          const next = Transfer.restoreBackup(content);
          confirmTransfer('還原完整備份', '將以備份中的 ' + next.trades.length + ' 筆交易及 ' +
            next.announcements.length + ' 筆公告與設定取代本機資料。', '確認還原', next, '已還原完整備份。');
        } else {
          const result = Transfer.parseTrades(content, state, today(), STOCKS);
          if (result.errors.length) {
            transferMessage('CSV 未匯入。請修正以下問題後重選檔案。', result.errors);
            return;
          }
          const next = { ...state, trades: state.trades.concat(result.trades) };
          confirmTransfer('匯入交易 CSV', '將新增 ' + result.trades.length +
            ' 筆交易。' + (result.duplicates ? '其中 ' + result.duplicates + ' 筆與現有交易相同，疑似重複匯入。' : '請確認這些交易還沒匯入。'), '確認匯入', next, '已匯入 ' + result.trades.length + ' 筆交易。');
        }
      } catch (error) {
        if (request === fileRequest && $('transferResult')) {
          transferMessage(mode === 'backup' && error instanceof Error && !(error instanceof DOMException)
            ? error.message : '無法讀取檔案，請檢查檔案後重試。');
        }
      }
    };
    $('backupOut').onclick = () => {
      downloadFile('息息相記-備份-' + today() + '.json', Transfer.exportBackup(state), 'application/json');
    };
    $('csvOut').onclick = () => {
      downloadFile('息息相記-交易-' + today() + '.csv', Transfer.exportTrades(state), 'text/csv;charset=utf-8');
    };
    $('backupIn').onclick = () => pickFile('backup', '.json,application/json');
    $('csvIn').onclick = () => pickFile('csv', '.csv,text/csv');
    $('clearData').onclick = () => confirmTransfer('清空本機資料', '將刪除本機所有交易、券商帳戶、配息公告、股息更正與設定。請先匯出備份。雲端備份會保留，自動備份將暫停。', '確認清空', Transfer.blankState(), '已清空本機資料。', true);
    $('reset').onclick = () => confirmTransfer('重設為示範資料', '將以合成示範資料取代本機所有紀錄與設定。請先匯出備份。雲端備份會保留，自動備份將暫停。', '確認重設', fresh(), '已重設為示範資料。', true);
  }

  // ---------- 確認畫面 ----------
  function invalidSales(trades, codes) {
    const ledger = { ...state, trades: trades.filter(trade => codes.includes(trade.code)),
      announcements: state.announcements.filter(ann => codes.includes(ann.code)) };
    const invalid = new Map();
    for (const position of Core.portfolio(ledger, today(), {}).holdings) {
      for (const trade of position.trades) {
        if (trade.clipped !== undefined) invalid.set(trade.id, trade.clipped - trade.shares);
      }
    }
    return invalid;
  }

  function breaksInventory(trades, codes) {
    const existing = invalidSales(state.trades, codes);
    return [...invalidSales(trades, codes)].some(([id, excess]) => excess > (existing.get(id) || 0));
  }

  // 新增交易的預設帳戶：固定用上次記帳選的帳戶（找不到就用預設帳戶），不跟著持股頁的篩選走
  var LAST_ACCT = 'sxj-last-acct';
  function lastEntryAccount() {
    var id = ''; try { id = localStorage.getItem(LAST_ACCT) || ''; } catch (e) { /* 取不到就用預設帳戶 */ }
    return state.accounts.some(function (a) { return a.id === id; }) ? id : 'default';
  }
  function openConfirm(p, original) {
    const id = original?.id || 't' + crypto.randomUUID();
    const d = { id, date: p.date, side: p.side || 'buy', code: p.code || '', shares: p.shares || '', price: p.price || '',
      kind: (original || p).kind === 'intraday' ? 'intraday' : 'spot',
      accountId: original ? Core.accountOf(original, state) : lastEntryAccount() };
    const missing = new Set(p.missing || []);
    let submitted = false;
    const box = $('sheetBox');
    box.innerHTML = '<div class="cTop" id="cTop" hidden></div>' + (p.raw ? '<div class="heard">聽到：「' + esc(p.raw) + '」</div>' : '') +
      '<div class="f"><label>買或賣</label><div class="seg"><button data-side="buy" class="buy">買進</button><button data-side="sell" class="sell">賣出</button></div>' +
      '<label>類別</label><div class="seg"><button data-kind="spot">現股</button><button data-kind="intraday">當沖</button></div>' +
      (state.accounts.length ? '<label for="cAcct">帳戶</label><select id="cAcct">' + Core.accounts(state).map(a => '<option value="' + esc(a.id) + '">' + esc(a.name) + '</option>').join('') + '</select>' : '') +
      '<label>股票</label><input id="cCode" value="' + esc(d.code) + '" placeholder="代號">' +
      '<label></label><div class="k" id="cName"></div>' +
      '<label>股數</label><input id="cShares" type="number" inputmode="numeric" value="' + d.shares + '">' +
      '<label>價格</label><input id="cPrice" type="number" inputmode="decimal" step="0.01" value="' + d.price + '">' +
      '<label>日期</label><input id="cDate" type="date" value="' + d.date + '"></div>' +
      '<div class="warn" id="cWarn" hidden></div><div class="sum" id="cSum" hidden></div>' +
      '<div class="row2"><button class="btn sec" id="cCancel">取消</button><button class="btn" id="cOk">' + (original ? '儲存修改' : '確認入帳') + '</button></div>';
    const sides = box.querySelectorAll('[data-side]');
    const kinds = box.querySelectorAll('[data-kind]');
    const acctField = $('cAcct');
    if (acctField) acctField.value = d.accountId;
    const codeField = $('cCode');
    const sharesField = $('cShares');
    const priceField = $('cPrice');
    const dateField = $('cDate');
    const warning = $('cWarn');
    const summary = $('cSum');
    const confirm = $('cOk');

    function updatePreview() {
      d.code = codeField.value.trim().toUpperCase();
      d.shares = sharesField.valueAsNumber;
      d.price = priceField.valueAsNumber;
      d.date = dateField.value;
      const knownStock = Object.hasOwn(STOCKS, d.code);
      const validShares = Number.isSafeInteger(d.shares) && d.shares > 0;
      const validPrice = Number.isFinite(d.price) && d.price > 0;
      const future = d.date > today();
      const valid = knownStock && validShares && validPrice && d.shares * d.price <= Number.MAX_SAFE_INTEGER &&
        Transfer.validDate(d.date) && !future;
      const trade = { id: d.id, date: d.date, side: d.side, code: d.code, shares: d.shares, price: d.price };
      if (original?.feeDiscount !== undefined) trade.feeDiscount = original.feeDiscount;
      if (d.kind === 'intraday') trade.kind = 'intraday';
      if (d.accountId !== 'default') trade.accountId = d.accountId;
      if (original && ['side', 'code', 'shares', 'price', 'date'].every(key => original[key] === d[key]) &&
          (original.kind === 'intraday') === (d.kind === 'intraday') && Core.accountOf(original, state) === d.accountId) {
        for (const key of ['fee', 'tax']) if (original[key] !== undefined) trade[key] = original[key];
      }
      const trades = original ? state.trades.map(item => item.id === id ? trade : item) : state.trades.concat(trade);
      const over = valid && breaksInventory(trades, [d.code, original?.code]);
      const ok = valid && !over;
      const c = ok ? Core.tradeCosts(trade, trade.shares, state.settings) : null;
      const resolved = { 股票: knownStock, 股數: validShares, 價格: validPrice };
      const remaining = [...missing].filter(label => !resolved[label]);
      const warn = [];
      if (remaining.length) warn.push('沒聽到：' + remaining.join('、') + '，請補上');
      if (over) warn.push('這筆異動會讓賣出股數超過當時庫存，請檢查日期與股數');
      if (future) warn.push('日期在今天之後，請改日期');
      $('cName').textContent = knownStock ? nameOf(d.code) : '找不到這個代號';
      warning.hidden = !warn.length;
      warning.textContent = warn.length ? '⚠ ' + warn.join('；') : '';
      summary.hidden = !c;
      summary.innerHTML = c ? (d.kind === 'intraday' ? '【當沖】' : '') + (d.side === 'buy' ? '買進' : '賣出') + ' ' + fmt(d.shares) + ' 股（' + (d.shares / 1000) + ' 張）× ' + d.price + ' = ' + fmt(c.amount) +
        '<br>手續費 ' + fmt(c.fee) + (c.tax ? '・證交稅 ' + fmt(c.tax) : '') + (d.kind === 'intraday' ? '<br><span class="k">當沖需同一天、同帳戶買賣同一檔才會配對，不計入庫存成本。</span>' : '') + '<br><b>' + (d.side === 'buy' ? '應付 ' + fmt(-c.net) : '實收 ' + fmt(c.net)) + ' 元</b>' : '';
      $('cTop').hidden = !c;
      $('cTop').textContent = c ? (d.side === 'buy' ? '應付 ' + fmt(-c.net) : '實收 ' + fmt(c.net)) + ' 元' : '';
      confirm.disabled = !ok;
      confirm.style.opacity = ok ? '' : '.4';
      return ok ? trades : null;
    }

    for (const button of sides) {
      button.classList.toggle('on', button.dataset.side === d.side);
      button.onclick = () => {
        d.side = button.dataset.side;
        missing.delete('買或賣');
        for (const option of sides) option.classList.toggle('on', option === button);
        updatePreview();
      };
    }
    for (const button of kinds) {
      button.classList.toggle('on', button.dataset.kind === d.kind);
      button.onclick = () => {
        d.kind = button.dataset.kind;
        for (const option of kinds) option.classList.toggle('on', option === button);
        updatePreview();
      };
    }
    if (acctField) acctField.onchange = () => { d.accountId = acctField.value; updatePreview(); };
    for (const field of [codeField, sharesField, priceField, dateField]) field.oninput = updatePreview;
    $('cCancel').onclick = closeSheet;
    confirm.onclick = () => {
      if (submitted) return;
      const trades = updatePreview();
      if (!trades) return;
      submitted = true;
      const transactionChanged = !original || JSON.stringify(d) !== initial;
      try { save({ ...state, trades }, !transactionChanged); }
      catch { submitted = false; return toast('無法儲存，請重新整理後再試。'); }
      if (transactionChanged) void backup.transactionSaved();
      if (!original) { try { localStorage.setItem(LAST_ACCT, d.accountId); } catch (e) { /* 只是偏好 */ } }
      closeSheet();
      render();
      toast(original ? '已儲存修改' : '已入帳：' + (d.side === 'buy' ? '買進 ' : '賣出 ') + nameOf(d.code) + ' ' + fmt(d.shares) + ' 股');
    };
    updatePreview();
    const initial = JSON.stringify(d);
    confirmDirty = () => !submitted && JSON.stringify(d) !== initial;
    $('sheet').classList.add('show');
  }
  var confirmDirty = null, dvBack = null;
  function closeSheet() { confirmDirty = null; dvBack = null; $('sheet').classList.remove('show'); }
  $('sheet').onclick = function (e) { if (e.target.id === 'sheet') { closeSheet(); updateBackupStatus(); } };

  function heard(text) { openConfirm(Core.parseSentence(text, STOCKS, today())); }

  // ---------- 持股明細 ----------
  function tradeRow(t, showName) {
    var tags = (state.accounts.length ? '<span class="badge">' + esc(accountName(Core.accountOf(t, state))) + '</span>' : '') + (Core.kindOf(t) === 'intraday' ? '<span class="badge o">當沖</span>' : '');
    return '<div class="item"><div class="l"><b>' + (showName ? esc(nameOf(t.code)) + ' ' : '') + esc(t.date) + ' ' + (t.side === 'buy' ? '買進' : '賣出') + ' ' + fmt(t.shares) + ' 股 @' + esc(t.price) + tags + '</b><span>手續費 ' + t.fee + (t.tax ? '・稅 ' + t.tax : '') + '</span></div><div class="row2 trade-actions"><button class="btn sec" data-edit="' + esc(t.id) + '">編輯</button><button class="btn sec" data-del="' + esc(t.id) + '">刪除</button></div></div>';
  }
  function bindTradeRows(code) {
    $('sheetBox').querySelectorAll('[data-edit]').forEach(button => {
      button.onclick = () => {
        const original = state.trades.find(trade => trade.id === button.dataset.edit);
        openConfirm(original, original);
      };
    });
    $('sheetBox').querySelectorAll('[data-del]').forEach(button => {
      button.onclick = () => {
        const target = state.trades.find(trade => trade.id === button.dataset.del);
        const trades = state.trades.filter(trade => trade.id !== button.dataset.del);
        if (breaksInventory(trades, [code || target.code])) return toast('刪除會讓其他交易賣超，請先更正後續賣出紀錄。');
        chooseDialog('刪除這筆買賣？', '刪除後會重新計算庫存、股息與損益。', {
          '確認刪除': () => {
            save({ ...state, trades });
            closeSheet();
            toast('已刪除交易');
          }
        });
      };
    });
  }
  function openDayTrades() {
    var pf = Core.portfolio(state, today(), prices(), acctFilter);
    $('sheetBox').innerHTML = '<h3>當沖紀錄' + (acctFilter ? '・' + esc(accountName(acctFilter)) : '') + '</h3><div class="sum">已配對 ' + fmt(pf.intraday.matched.length) + ' 筆・已實現 <b class="' + cls(pf.intraday.realized) + '">' + sign(pf.intraday.realized) + '</b>' +
      (pf.intraday.unmatched ? '<br>未配對 ' + fmt(pf.intraday.unmatched) + ' 股（沒計入損益）' : '') + '</div>' +
      pf.dayTrades.slice().reverse().map(function (t) { return tradeRow(t, true); }).join('') +
      '<button class="btn sec full" id="dClose" style="margin-top:12px">關閉</button>';
    bindTradeRows();
    $('dClose').onclick = closeSheet;
    $('sheet').classList.add('show');
  }
  function openDetail(code) {
    var pf = Core.portfolio(state, today(), prices());
    var h = pf.holdings.find(function (x) { return x.code === code; });
    $('sheetBox').innerHTML = '<h3>' + esc(nameOf(code)) + ' ' + code + '</h3><div class="sum">投入 ' + fmt(h.invested) + '・持有成本 ' + fmt(h.cost) + '・市值 ' + fmt(h.mv) +
      '<br>未實現 ' + sign(h.unrealized) + '・已實現 ' + sign(h.realized) + '・已領股息 ' + fmt(h.divNet) + '（健保已扣 ' + fmt(h.nhi) + '）<br><b>含息總報酬 ' + sign(h.totalReturn) + '（' + pct(h.totalReturnPct) + '）</b></div>' +
      '<h3>買賣</h3>' + h.trades.slice().reverse().map(tradeRow).join('') + '<h3 style="margin-top:12px">股息（點金額可改實收）</h3>' + (h.dividends.length ? h.dividends.slice().reverse().map(function (d) { return divLine(d, false); }).join('') : '<div class="empty">尚無</div>') +
      '<button class="btn sec full" id="dClose" style="margin-top:12px">關閉</button>';
    bindTradeRows(code);
    $('sheetBox').querySelectorAll('[data-ann]').forEach(function (el) { el.onclick = function () { openDiv(el.dataset.ann, code); }; });
    $('dClose').onclick = closeSheet;
    $('sheet').classList.add('show');
  }
  function openDiv(annId, code) {
    var dv = Core.allDividends(state, today()), all = dv.received.concat(dv.expected);
    var d = all.find(function (x) { return x.key === annId; }); if (!d) return;
    var a = d.ann, line = function (k, v) { return '<div class="item"><div class="l">' + k + '</div><div class="r">' + v + '</div></div>'; };
    $('sheetBox').innerHTML = '<h3>' + esc(nameOf(a.code)) + ' ' + esc(a.code) + ' 股息</h3>' +
      line('除息日／發放日', esc(a.exDate) + '／' + esc(a.payDate)) + line('除息前持股', fmt(d.entitled) + ' 股') + line('每股現金', esc(a.cash) + ' 元') +
      line('毛額', fmt(d.gross)) + line('二代健保', d.nhi ? '−' + fmt(d.nhi) : '未達門檻，不扣') + line('匯費', '−' + d.fee) +
      (d.addShares ? line('配股', '+' + fmt(d.addShares) + ' 股') : '') +
      (state.accounts.length ? line('帳戶', esc(accountName(d.accountId))) : '') +
      line('<b>' + (d.overridden ? '實收（手動更正）' : '實收') + '</b>', '<b>' + fmt(d.net) + '</b>') +
      '<div id="dvForm" hidden><div class="say" style="margin-top:8px"><input id="dvAmt" type="number" inputmode="numeric" min="0" step="1" value="' + d.net + '" aria-label="存摺上實際入帳的金額（元）"><button class="btn" id="dvSave">儲存</button></div><div class="k">填存摺上實際入帳的金額（元）。</div></div>' +
      '<div class="row2" id="dvRow"><button class="btn sec" id="dvEdit">更正實收金額</button>' + (d.overridden ? '<button class="btn sec" id="dvAuto">恢復自動計算</button>' : '<button class="btn sec" id="dvClose">關閉</button>') + '</div>';
    var leaveDiv = function () { confirmDirty = null; dvBack = null; if (code && code !== true) openDetail(code); else closeSheet(); };
    dvBack = leaveDiv; confirmDirty = null;
    var back = function () { save(); render(); leaveDiv(); };
    $('dvEdit').onclick = function () {
      $('dvRow').hidden = true; $('dvForm').hidden = false; $('dvAmt').focus(); $('dvAmt').select();
      confirmDirty = function () { return $('dvForm') && !$('dvForm').hidden && String($('dvAmt').value).trim() !== String(d.net); };
    };
    $('dvSave').onclick = function () {
      var v = $('dvAmt').value, n = Number(String(v).replace(/,/g, '').trim());
      if (!isFinite(n) || n < 0 || String(v).trim() === '') return toast('請輸入 0 以上的數字');
      state.overrides[annId] = Math.round(n); back();
    };
    if ($('dvAuto')) $('dvAuto').onclick = function () { delete state.overrides[annId]; back(); };
    if ($('dvClose')) $('dvClose').onclick = closeSheet;
    $('sheet').classList.add('show');
  }

  // ---------- 綁定 ----------
  function bind() {
    var go = $('sayGo');
    if (go) {
      go.onclick = function () { var v = $('sayText').value.trim(); if (v) heard(v); };
      $('sayText').onkeydown = function (e) { if (e.key === 'Enter') go.onclick(); };
    }
    document.querySelectorAll('[data-code]').forEach(function (el) { el.onclick = function () { openDetail(el.dataset.code); }; });
    document.querySelectorAll('#received [data-ann], #expected [data-ann]').forEach(function (el) { el.onclick = function () { openDiv(el.dataset.ann); }; });
    if ($('sayMic')) $('sayMic').onclick = function () { $('mic').onclick(); };
    document.querySelectorAll('[data-set]').forEach(function (el) {
      el.onchange = function () {
        const key = el.dataset.set;
        const value = el.valueAsNumber;
        if (!Number.isFinite(value) || value < 0) {
          el.value = state.settings[key];
          return toast('請輸入 0 以上的數字');
        }
        const next = key === 'feeDiscount' ? Core.withFeeDiscount(state, value) : { ...state, settings: { ...state.settings, [key]: value } };
        try { if (next !== state) save(next); }
        catch { el.value = state.settings[key]; return toast('無法儲存，請重新整理後再試。'); }
        toast('已更新');
      };
    });
    if ($('backupOut')) bindTransfers();
    document.querySelectorAll('[data-acct]').forEach(function (el) { el.onclick = function () { acctFilter = el.dataset.acct; render(); }; });
    if ($('dayList')) $('dayList').onclick = openDayTrades;
    if ($('quoteRefresh')) $('quoteRefresh').onclick = function () { refreshQuotes(true); };
    if ($('repYear')) $('repYear').onchange = function () { repYear = $('repYear').value; render(); };
    if ($('repCsv')) $('repCsv').onclick = function () { downloadFile('息息相記-年度報表-' + repYear + '.csv', reportCsv(repYear), 'text/csv;charset=utf-8'); };
    if ($('acctAdd')) {
      $('acctAdd').onclick = function () {
        var name = $('acctName').value.trim();
        if (!name) return toast('請輸入帳戶名稱');
        if (name.length > 20) return toast('帳戶名稱請在 20 字內');
        if (Core.accounts(state).some(function (a) { return a.name === name; })) return toast('已經有同名的帳戶');
        if (state.accounts.length >= 19) return toast('帳戶最多 20 個');
        var next = { ...state, accounts: state.accounts.concat({ id: 'a' + crypto.randomUUID().slice(0, 8), name: name }) };
        try { save(next); } catch (e) { return toast('無法儲存，請重新整理後再試。'); }
        render(); toast('已新增帳戶：' + name);
      };
      document.querySelectorAll('[data-acct-del]').forEach(function (el) {
        el.onclick = function () {
          var id = el.dataset.acctDel, a = state.accounts.find(function (x) { return x.id === id; });
          if (state.trades.some(function (t) { return t.accountId === id; })) return toast('這個帳戶還有交易，請先把交易改到其他帳戶再刪除。');
          chooseDialog('刪除帳戶「' + a.name + '」？', '只會刪除這個空的帳戶。', {
            '確認刪除': function () {
              var ov = {}; Object.keys(state.overrides).forEach(function (k) { if (!k.endsWith('__' + id)) ov[k] = state.overrides[k]; });
              save({ ...state, accounts: state.accounts.filter(function (x) { return x.id !== id; }), overrides: ov });
              toast('已刪除帳戶');
            }
          });
        };
      });
    }
    if ($('annAdd')) {
      $('annAdd').onclick = function () {
        var code = $('annCode').value.trim().toUpperCase();
        if (!STOCKS[code]) return toast('找不到代號 ' + code);
        var ann = { id: 'u' + Date.now(), code: code, cash: Number($('annCash').value) || 0, stockRatio: Number($('annStock').value) || 0, exDate: $('annEx').value, payDate: $('annPay').value, src: '測試模擬' };
        if (!Core.validAnn(ann) || !(ann.cash > 0 || ann.stockRatio > 0)) return toast('請填除息日、發放日（不能早於除息日）和配息金額');
        var dup = state.announcements.some(function (a) { return a.code === code && a.exDate === ann.exDate; });
        state.announcements = state.announcements.filter(function (a) { return !(a.code === code && a.exDate === ann.exDate); });
        state.announcements.push(ann);
        save(); tab = 'home'; render(); toast((dup ? '已更新 ' : '已加入 ') + nameOf(code) + ' 配息公告');
      };
      $('tSet').onclick = function () { if (!/^\d{4}-\d{2}-\d{2}$/.test($('tDate').value)) return toast('請選日期'); state.testDate = $('tDate').value; save(); tab = 'home'; render(); };
      $('tClr').onclick = function () { state.testDate = ''; save(); render(); };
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
    $('mic').classList.add('on'); if ($('sayMic')) $('sayMic').textContent = '● 聽你說中…再按一下停止'; toast('請說：今天買〔代號〕兩張 22.5 元');
    rec.onresult = function (e) { heard(e.results[0][0].transcript); };
    rec.onerror = function (e) {
      var m = { 'not-allowed': '沒有麥克風權限，請改用下方文字輸入（或到系統設定→應用程式→息息相記→權限開啟）', 'service-not-allowed': '這台裝置沒有語音辨識服務，請改用文字輸入', network: '語音辨識需要網路，請改用文字輸入' }[e.error];
      toast(m || '沒聽清楚，再說一次');
      if (m) { if (tab !== 'home') { tab = 'home'; render(); } if ($('sayText')) $('sayText').focus(); }
    };
    rec.onend = function () { rec = null; $('mic').classList.remove('on'); if ($('sayMic')) $('sayMic').textContent = '🎙 按一下說話'; };
    rec.start();
  };

  // 返回鍵：先關對話框／表單（有未存內容先確認），再回首頁，最後才離開 App
  window.__xixiBack = function () {
    var dlg = document.querySelector('dialog[open]');
    if (dlg) { dlg.close(); return true; }
    if ($('sheet').classList.contains('show')) {
      var leave = dvBack || closeSheet;
      if (confirmDirty && confirmDirty()) {
        chooseDialog('放棄尚未儲存的內容？', dvBack ? '更正的金額還沒儲存，離開後填的內容會消失。' : '這筆交易還沒入帳，離開後填的內容會消失。', { '放棄並返回': function () { leave(); } });
      } else leave();
      return true;
    }
    if (tab !== 'home') { tab = 'home'; render(); window.scrollTo(0, 0); return true; }
    return false;
  };
  // 鍵盤開啟時：收起底部列、把正在輸入的欄位捲到看得見的位置
  var maxViewport = window.innerHeight, imeCss = 0;
  // Android 原生把鍵盤高度（CSS 像素）傳進來；系統若已經自己縮小視窗（舊版 Android），只補還差的部分，避免縮兩次
  function applyIme() {
    var shrunk = Math.max(0, maxViewport - window.innerHeight), gap = Math.max(0, imeCss - shrunk);
    document.documentElement.style.setProperty('--ime', gap + 'px');
    document.body.classList.toggle('kb', imeCss > 0 || shrunk > maxViewport * 0.25);
  }
  window.__xixiIme = function (px) {
    imeCss = Math.max(0, Number(px) || 0);
    applyIme();
    var f = document.activeElement;
    if (imeCss > 0 && f && f.matches && f.matches('input,select,textarea')) setTimeout(function () { f.scrollIntoView({ block: 'nearest' }); }, 120);
  };
  window.addEventListener('resize', function () {
    if (!imeCss) maxViewport = Math.max(maxViewport, window.innerHeight);
    applyIme();
  });
  document.addEventListener('focusin', function (e) {
    if (e.target.matches && e.target.matches('input,select')) setTimeout(function () { e.target.scrollIntoView({ block: 'nearest' }); }, 350);
  });

  window.App = { heard: heard, state: function () { return state; } };
  if ('serviceWorker' in navigator && location.protocol === 'https:' && !window.XixiNative) navigator.serviceWorker.register('sw.js').catch(error => console.error('無法啟用離線模式', error));
  render();
  refreshQuotes(false);
  void backup.flush();
  window.addEventListener('online', () => void backup.flush());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { void backup.flush(); refreshQuotes(false); } });
  setInterval(() => { if (!document.hidden) void backup.flush(); }, 60000);
})();
