/* 備份及 CSV 轉換僅在裝置上執行。 */
(function (root, Core) {
  'use strict';

  const columns = ['日期', '代號', '買/賣', '股數', '價格', '手續費', '稅'];
  const midColumns = columns.concat(['帳戶', '類別']); // v0.2.7 以前的 9 欄 CSV
  const fullColumns = midColumns.concat(['手動']); // 手動：空白＝費稅依目前設定計算；「手續費」「稅」「手續費、稅」＝該金額人工指定、不隨設定重算
  // 舊版 7 欄、9 欄 CSV 仍可匯入（7 欄歸預設帳戶、現股）
  const manualFlags = new Map([['', [false, false]], ['手續費', [true, false]], ['稅', [false, true]], ['手續費、稅', [true, true]], ['手續費+稅', [true, true]], ['稅、手續費', [true, true]]]);
  const accountIdPattern = /^[\w-]{1,12}$/;
  const codePattern = /^[0-9A-Z]{4,6}$/;
  const idPattern = /^[\w-]{1,40}$/;
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const money = value => Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
  const matches = (value, pattern) => typeof value === 'string' && pattern.test(value);
  const validDate = value => matches(value, /^\d{4}-\d{2}-\d{2}$/) &&
    new Date(value).toJSON()?.slice(0, 10) === value;
  const optionalMoney = (row, keys) => keys.every(key => row[key] === undefined || money(row[key]));

  function blankState() {
    return { trades: [], announcements: [], accounts: [], overrides: {}, settings: { ...Core.DEFAULT_SETTINGS }, testDate: '' };
  }

  function exportBackup(state) {
    return JSON.stringify({ format: 'sxj-backup', version: 1, state }, null, 2);
  }

  function restoreBackup(text) {
    let file;
    try { file = JSON.parse(text.replace(/^\uFEFF/, '')); }
    catch { throw new Error('備份檔的 JSON 格式有誤。'); }
    if (!record(file) || file.format !== 'sxj-backup' || file.version !== 1 || !record(file.state)) {
      throw new Error('請選擇息息相記匯出的第 1 版 JSON 備份。');
    }
    const state = { ...file.state, accounts: file.state.accounts ?? [] };
    if (record(state.settings)) state.settings = { ...Core.DEFAULT_SETTINGS, ...state.settings }; // 舊備份沒有新設定項時補預設值
    if (!Array.isArray(state.accounts) || state.accounts.length > 20 || state.accounts.some((a, i) => !record(a) ||
        !matches(a.id, accountIdPattern) || a.id === 'default' || typeof a.name !== 'string' || !a.name.trim() || a.name.length > 20 ||
        state.accounts.findIndex(b => b.id === a.id) !== i)) {
      throw new Error('備份中的帳戶資料格式有誤。');
    }
    if (!Array.isArray(state.trades) || !Array.isArray(state.announcements) || !record(state.overrides) ||
        !record(state.settings) || !(state.testDate === '' || validDate(state.testDate))) {
      throw new Error('備份缺少交易、公告、股息更正、費率或測試日期，或其格式有誤。');
    }
    function verifyRows(rows, label, valid) {
      const ids = new Set();
      rows.forEach((row, index) => {
        if (!record(row) || !matches(row.id, idPattern) || ids.has(row.id) ||
            !matches(row.code, codePattern) || !valid(row)) {
          throw new Error('備份的第 ' + (index + 1) + ' 筆' + label + '格式有誤或編號重複。');
        }
        ids.add(row.id);
      });
    }
    verifyRows(state.trades, '交易', row => validDate(row.date) && ['buy', 'sell'].includes(row.side) &&
      money(row.shares) && row.shares > 0 && money(row.price) && row.price > 0 &&
      money(row.shares * row.price) && optionalMoney(row, ['fee', 'tax', 'feeDiscount']) &&
      (row.kind === undefined || ['spot', 'intraday'].includes(row.kind)) &&
      (row.accountId === undefined || row.accountId === 'default' || state.accounts.some(a => a.id === row.accountId)));
    verifyRows(state.announcements, '公告', row => validDate(row.exDate) && validDate(row.payDate) &&
      Core.validAnn(row) && optionalMoney(row, ['cash', 'stockRatio', 'nhiPerShare', 'wireFee']) &&
      (row.src === undefined || typeof row.src === 'string'));
    if (Object.entries(state.overrides).some(([id, amount]) => !idPattern.test(id) || !money(amount))) {
      throw new Error('備份中有無效的股息更正金額。');
    }
    if (Object.keys(Core.DEFAULT_SETTINGS).some(key => !Object.hasOwn(state.settings, key) || !money(state.settings[key])) ||
        Object.values(state.settings).some(value => !money(value))) {
      throw new Error('備份中的費率設定不完整或格式有誤。');
    }
    return state;
  }

  function exportTrades(state) {
    const rows = state.trades.map(trade => {
      const { fee, tax } = Core.tradeCosts(trade, trade.shares, state.settings);
      const account = Core.accounts(state).find(a => a.id === Core.accountOf(trade, state));
      return [trade.date, trade.code, trade.side === 'buy' ? '買' : '賣', trade.shares, trade.price, fee, tax,
        account.name.replace(/[",\r\n]/g, ' '), Core.kindOf(trade) === 'intraday' ? '當沖' : '現股',
        [Number.isFinite(trade.fee) ? '手續費' : '', Number.isFinite(trade.tax) ? '稅' : ''].filter(Boolean).join('、')];
    });
    return '\uFEFF' + [fullColumns, ...rows].map(row => row.join(',')).join('\r\n') + '\r\n';
  }

  function csvRows(text) {
    const rows = [];
    let cells = [], value = '', mode = 'start', error = '', line = 1, start = 1;
    function endCell() {
      cells.push(value.trim());
      value = '';
      mode = 'start';
    }
    function endRow() {
      endCell();
      if (error || cells.some(cell => cell !== '')) rows.push({ line: start, cells, error });
      cells = [];
      error = '';
      start = line + 1;
    }
    for (const ch of text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')) {
      if (ch === '\n') {
        if (mode === 'quoted') error = '引號未關閉';
        endRow();
      } else if (mode === 'quoted') {
        if (ch === '"') mode = 'closed';
        else value += ch;
      } else if (ch === ',') {
        endCell();
      } else if (ch === '"' && (mode === 'start' || mode === 'closed')) {
        if (mode === 'closed') value += '"';
        mode = 'quoted';
      } else {
        if (ch === '"' || mode === 'closed') error = '引號格式有誤';
        value += ch;
        mode = 'plain';
      }
      if (ch === '\n') line++;
    }
    if (mode === 'quoted') error = '引號未關閉';
    endRow();
    return rows;
  }

  function parseTrades(text, state, today, stocks) {
    const rows = csvRows(text);
    const header = rows.shift();
    const width = [fullColumns.length, midColumns.length].includes(header?.cells.length) ? header.cells.length : columns.length;
    if (!header || header.error || header.cells.length !== width ||
        header.cells.some((value, index) => value !== fullColumns[index])) {
      const garbled = text.includes('\uFFFD') ? '檔案疑似不是 UTF-8 編碼（例如 Big5），請在 Excel 另存為「CSV UTF-8（逗號分隔）」。' : '';
      return { trades: [], errors: ['第 ' + (header?.line || 1) + ' 列：欄名依序應為「' + columns.join('、') + '」，可再加「帳戶、類別、手動」。' + garbled] };
    }
    if (!rows.length) return { trades: [], errors: ['檔案沒有交易明細。'] };

    const trades = [], errors = new Map(), importedLines = new Map();
    const direction = new Map([['買', 'buy'], ['買進', 'buy'], ['buy', 'buy'], ['賣', 'sell'], ['賣出', 'sell'], ['sell', 'sell']]);
    const decimal = value => /^(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) && money(Number(value));

    for (const row of rows) {
      const issues = [];
      const [rawDate, cellCode, action, shares, price, fee, tax, accountName = '預設帳戶', category = '現股', manual] = row.cells;
      let date = rawDate, rawCode = cellCode;
      if (row.error) issues.push(row.error);
      else if (row.cells.length !== width) {
        issues.push('必須有 ' + width + ' 欄' + (row.cells.length > columns.length ? '（若數字含千分位逗號，請拿掉千分位逗號）' : ''));
      } else {
        const slash = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(rawDate);
        if (slash) date = slash[1] + '-' + slash[2].padStart(2, '0') + '-' + slash[3].padStart(2, '0');
        if (!validDate(date) || date > today) issues.push('日期無效或晚於目前日期（使用 YYYY-MM-DD 或 YYYY/M/D）');
        if (/^\d{1,3}$/.test(cellCode)) {
          const found = [4, 5, 6].map(n => cellCode.padStart(n, '0')).filter(c => Object.hasOwn(stocks, c));
          if (found.length === 1) rawCode = found[0];
          else issues.push('代號「' + cellCode + '」疑似被 Excel 去掉開頭的 0，' + (found.length ? '有多個可能（' + found.join('、') + '），' : '') + '請補回完整代號');
        } else if (!matches(rawCode, /^[0-9a-z]{4,6}$/i) || !Object.hasOwn(stocks, rawCode.toUpperCase())) issues.push('找不到代號，請保留開頭的 0');
        if (!direction.has(action)) issues.push('買/賣須填買或賣');
        const grouped = value => /^\d{1,3}(,\d{3})+$/.test(value);
        if (grouped(shares) || grouped(price) || grouped(fee) || grouped(tax)) issues.push('請拿掉千分位逗號');
        else if (!decimal(shares) || !Number.isSafeInteger(Number(shares)) || Number(shares) <= 0) issues.push('股數須為正整數');
        if (!grouped(price) && (!decimal(price) || Number(price) <= 0 || !money(Number(shares) * Number(price)))) issues.push('價格或成交金額無效');
        if (!grouped(fee) && !decimal(fee)) issues.push('手續費須為 0 以上的數字');
        if (!grouped(tax) && !decimal(tax)) issues.push('稅須為 0 以上的數字');
        if (!Core.accounts(state).some(a => a.name === accountName)) issues.push('找不到帳戶「' + accountName + '」，請先在設定新增同名帳戶');
        if (!['現股', '當沖'].includes(category)) issues.push('類別須填現股或當沖');
        if (manual !== undefined && !manualFlags.has(manual)) issues.push('手動欄須為空白、手續費、稅或「手續費、稅」');
      }
      if (issues.length) {
        errors.set(row.line, issues.join('、'));
        continue;
      }
      const id = 'c' + globalThis.crypto.randomUUID();
      const trade = { id, date, code: rawCode.toUpperCase(), side: direction.get(action),
        shares: Number(shares), price: Number(price),
        ...(accountName === '預設帳戶' ? {} : { accountId: Core.accounts(state).find(a => a.name === accountName).id }),
        ...(category === '當沖' ? { kind: 'intraday' } : {}) };
      // 檔案裡的手續費與稅若等於系統自動算出的金額（現行設定，或當沖未打折的稅），就不鎖定金額，之後改折數／費率報表會跟著變；
      // 只有人工改過、和自動值都不同的數字才原樣保留。
      const auto = Core.calcCosts(trade.side, trade.code, trade.shares, trade.price, state.settings, Core.kindOf(trade));
      const full = category === '當沖' ? Core.calcCosts(trade.side, trade.code, trade.shares, trade.price,
        { ...state.settings, dayTradeTaxFactor: 1 }, 'intraday') : auto;
      // 新格式（有「手動」欄）只鎖有標記的金額；舊格式沒有標記，才用上面的比對。
      const [lockFee, lockTax] = manual === undefined ? [Number(fee) !== auto.fee, Number(tax) !== auto.tax && Number(tax) !== full.tax] : manualFlags.get(manual);
      if (lockFee) trade.fee = Number(fee);
      if (lockTax) trade.tax = Number(tax);
      trades.push(trade);
      importedLines.set(id, row.line);
    }
    // 有格式錯誤時先讓使用者修正整份檔案，避免錯誤的買進列引發後續賣出誤報。
    if (!errors.size) {
      const clippedTrades = snapshot => Core.portfolio(snapshot, today, {}).holdings.flatMap(h =>
        h.trades.filter(t => t.clipped !== undefined));
      const previous = new Map(clippedTrades(state).map(t => [t.id, t.shares]));
      for (const trade of clippedTrades({ ...state, trades: state.trades.concat(trades) })) {
        const line = importedLines.get(trade.id);
        if (line) errors.set(line, '賣出 ' + trade.clipped + ' 股，但當時可賣 ' + trade.shares + ' 股');
        else if (!previous.has(trade.id) || trade.shares < previous.get(trade.id)) {
          const priorSale = trades.find(t => t.code === trade.code && t.side === 'sell' && t.date < trade.date);
          if (priorSale) errors.set(importedLines.get(priorSale.id),
            '匯入後，既有 ' + trade.date + ' 的 ' + trade.code + ' 賣出紀錄將超過可賣股數');
        }
      }
    }
    const key = t => [t.date, t.code, t.side, t.shares, t.price, Core.accountOf(t, state), Core.kindOf(t)].join('|');
    const seen = new Set(state.trades.map(key));
    const duplicates = errors.size ? 0 : trades.filter(t => seen.has(key(t))).length;
    return {
      duplicates,
      trades: errors.size ? [] : trades,
      errors: Array.from(errors).sort(([a], [b]) => a - b).map(([line, error]) => '第 ' + line + ' 列：' + error + '。')
    };
  }

  const api = { blankState, exportBackup, restoreBackup, exportTrades, parseTrades, validDate };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Transfer = api;
})(this, typeof module !== 'undefined' ? require('./core.js') : Core);
