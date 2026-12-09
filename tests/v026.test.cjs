const assert = require('node:assert/strict');
const { test } = require('node:test');
const Core = require('../core.js');
const Transfer = require('../transfer.js');
const STOCKS = require('../stocks.js');
const DEMO = require('../demo.js');

const today = '2026-12-04';
const prices = { T001: 20, T002: 50 };
const base = () => ({ ...Transfer.blankState(), accounts: [{ id: 'b1', name: '券商B' }] });
const t = (id, date, side, shares, price, extra = {}) => ({ id, date, code: 'T001', side, shares, price, ...extra });

test('舊資料（沒有帳戶、類別）自動歸預設帳戶，結果與升級前相同', () => {
  const legacy = { ...Transfer.blankState(), trades: DEMO.trades.slice(), announcements: DEMO.announcements.slice() };
  delete legacy.accounts;
  const withAccounts = { ...legacy, accounts: [{ id: 'b1', name: '券商B' }] };
  const a = Core.portfolio(legacy, today, { 8883: 1000, 8881: 20, 8882: 40, 8884: 30 });
  const b = Core.portfolio(withAccounts, today, { 8883: 1000, 8881: 20, 8882: 40, 8884: 30 });
  assert.deepEqual(a.sum, b.sum);
  assert.equal(a.holdings.length, 4);
  assert.equal(a.holdings.find(h => h.code === '8881').shares, 16000);
  assert.deepEqual(Core.portfolio(withAccounts, today, {}, 'b1').holdings, []);
});

test('分帳：各帳戶庫存獨立，全部合計等於各帳戶相加；賣超只認該帳戶庫存', () => {
  const state = base();
  state.trades = [t('a', '2026-01-05', 'buy', 1000, 10), t('b', '2026-01-06', 'buy', 2000, 10, { accountId: 'b1' }),
    t('c', '2026-02-01', 'sell', 1500, 15)];
  const all = Core.portfolio(state, today, prices);
  const def = Core.portfolio(state, today, prices, 'default');
  const b1 = Core.portfolio(state, today, prices, 'b1');
  assert.equal(def.holdings[0].shares, 0);
  assert.equal(def.holdings[0].trades.find(x => x.id === 'c').clipped, 1500);
  assert.equal(def.holdings[0].trades.find(x => x.id === 'c').shares, 1000);
  assert.equal(b1.holdings[0].shares, 2000);
  assert.equal(all.holdings[0].shares, 2000);
  assert.equal(all.sum.realized, def.sum.realized + b1.sum.realized);
});

test('刪掉不存在的帳戶後，交易回預設帳戶、不會消失', () => {
  const state = base();
  state.trades = [t('a', '2026-01-05', 'buy', 1000, 10, { accountId: 'gone' })];
  assert.equal(Core.portfolio(state, today, prices).holdings[0].shares, 1000);
  assert.equal(Core.portfolio(state, today, prices, 'default').holdings[0].shares, 1000);
});

test('分帳股息：每個帳戶依自己的持股算，且更正金額分開存', () => {
  const state = base();
  state.trades = [t('a', '2026-01-05', 'buy', 1000, 10), t('b', '2026-01-06', 'buy', 3000, 10, { accountId: 'b1' })];
  state.announcements = [{ id: 'n1', code: 'T001', exDate: '2026-03-01', payDate: '2026-04-01', cash: 1, stockRatio: 0 }];
  state.overrides = { n1__b1: 2500 };
  const d = Core.allDividends(state, today).received;
  assert.equal(d.length, 2);
  assert.equal(d.find(x => x.accountId === 'default').net, 990);
  assert.equal(d.find(x => x.accountId === 'b1').net, 2500);
  assert.equal(Core.allDividends(state, today, 'b1').received.length, 1);
});

test('當沖：獨立計算、不進庫存與成本，證交稅依設定折數', () => {
  const state = base();
  state.trades = [t('a', '2026-01-05', 'buy', 1000, 100),
    t('d1', '2026-03-05', 'buy', 1000, 100, { kind: 'intraday' }), t('d2', '2026-03-05', 'sell', 1000, 101, { kind: 'intraday' })];
  const pf = Core.portfolio(state, today, { T001: 100 });
  assert.equal(pf.holdings[0].shares, 1000);
  assert.equal(pf.holdings[0].realized, 0);
  assert.equal(pf.intraday.realized, 564);
  assert.equal(pf.intraday.unmatched, 0);
  assert.equal(Core.tradeCosts(state.trades[2], 1000, state.settings).tax, 151);
  state.settings = { ...state.settings, dayTradeTaxFactor: 1 };
  assert.equal(Core.tradeCosts(state.trades[2], 1000, state.settings).tax, 303);
  state.trades.push(t('d3', '2026-03-06', 'buy', 1000, 100, { kind: 'intraday' }));
  assert.equal(Core.portfolio(state, today, { T001: 100 }).intraday.unmatched, 1000);
});

test('語音句子含「當沖」會標成當沖', () => {
  const parsed = Core.parseSentence('今天當沖買 T001 一張 22.5 元', { T001: ['測試'] }, today);
  assert.equal(parsed.kind, 'intraday');
  assert.equal(Core.parseSentence('今天買 T001 一張 22.5 元', { T001: ['測試'] }, today).kind, undefined);
});

test('年度報表：已實現、股利、手續費與稅，可選年度與帳戶', () => {
  const state = base();
  state.trades = [t('a', '2025-12-30', 'buy', 1000, 100), t('b', '2026-02-05', 'sell', 400, 110),
    t('d1', '2026-03-05', 'buy', 1000, 100, { kind: 'intraday' }), t('d2', '2026-03-05', 'sell', 1000, 101, { kind: 'intraday' }),
    t('e', '2026-04-05', 'buy', 500, 50, { accountId: 'b1' })];
  state.announcements = [{ id: 'n1', code: 'T001', exDate: '2026-03-01', payDate: '2026-04-01', cash: 1, stockRatio: 0.1 }];
  const r = Core.annualReport(state, today, 2026);
  assert.equal(r.spot, 3749);
  assert.equal(r.intraday, 564);
  assert.equal(r.cash, 590);
  assert.equal(r.stock, 60);
  assert.equal(r.fees, 62 + 142 + 143 + 35);
  assert.equal(r.tax, 132 + 151);
  assert.equal(r.wire, 10);
  assert.equal(Core.annualReport(state, today, 2025).fees, 142);
  assert.equal(Core.annualReport(state, today, 2026, "b1").fees, 35);
  assert.equal(Core.annualReport(state, today, 2026, 'b1').spot, 0);
});

test('CSV 與完整備份保留帳戶與類別；舊 7 欄 CSV 與舊備份仍可匯入', () => {
  const state = base();
  state.trades = [t('a', '2026-01-05', 'buy', 1000, 100, { accountId: 'b1' }), t('d', '2026-03-05', 'buy', 1000, 100, { kind: 'intraday' })];
  const csv = Transfer.exportTrades(state);
  assert.match(csv, /帳戶,類別/);
  const parsed = Transfer.parseTrades(csv, { ...state, trades: [] }, today, STOCKS);
  assert.deepEqual(parsed.errors.slice(0, 1), ['第 2 列：找不到代號，請保留開頭的 0。']); // T001 不是真實代號
  const real = { ...state, trades: state.trades.map(x => ({ ...x, code: '2330' })) };
  const ok = Transfer.parseTrades(Transfer.exportTrades(real), { ...real, trades: [] }, today, STOCKS);
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.trades[0].accountId, 'b1');
  assert.equal(ok.trades[1].kind, 'intraday');
  const bad = Transfer.parseTrades(Transfer.exportTrades(real), { ...real, accounts: [], trades: [] }, today, STOCKS);
  assert.match(bad.errors[0], /找不到帳戶「券商B」/);
  const legacyCsv = '日期,代號,買/賣,股數,價格,手續費,稅\n2026-01-05,2330,買,1000,100,142,0\n';
  const legacy = Transfer.parseTrades(legacyCsv, base(), today, STOCKS);
  assert.deepEqual(legacy.errors, []);
  assert.equal(legacy.trades[0].accountId, undefined);
  const restored = Transfer.restoreBackup(Transfer.exportBackup(real));
  assert.equal(restored.trades[0].accountId, 'b1');
  const oldBackup = JSON.stringify({ format: 'sxj-backup', version: 1, state: { trades: [], announcements: [], overrides: {}, testDate: '',
    settings: Object.fromEntries(Object.entries(Core.DEFAULT_SETTINGS).filter(([k]) => k !== 'dayTradeTaxFactor')) } });
  const old = Transfer.restoreBackup(oldBackup);
  assert.equal(old.settings.dayTradeTaxFactor, 0.5);
  assert.deepEqual(old.accounts, []);
  const tampered = JSON.parse(Transfer.exportBackup(real));
  tampered.state.trades[0].accountId = 'ghost';
  assert.throws(() => Transfer.restoreBackup(JSON.stringify(tampered)), /第 1 筆交易/);
});

test('賣出沖銷、編輯、刪除的庫存結果沒有退步（賣 31 股剩 69）', () => {
  const state = base();
  state.trades = [t('a', '2026-01-05', 'buy', 100, 20), t('s', '2026-01-06', 'sell', 31, 30)];
  assert.equal(Core.holdingOn(state, 'T001', today), 69);
  state.trades[1] = { ...state.trades[1], shares: 21 };
  assert.equal(Core.holdingOn(state, 'T001', today), 79);
  state.trades.pop();
  assert.equal(Core.holdingOn(state, 'T001', today), 100);
});

test('P3-3：匯入的交易依目前當沖折數重算，報表與設定一致', () => {
  // 以折數 1 匯出（當沖 2330 買 1000 股 @500、賣 1000 股 @510），之後設定改回 0.5 再匯入
  const mk = factor => ({ ...base(), settings: { ...Core.DEFAULT_SETTINGS, dayTradeTaxFactor: factor }, trades: [
    { id: 'b1', date: '2026-03-02', code: '2330', side: 'buy', shares: 1000, price: 500, kind: 'intraday' },
    { id: 's1', date: '2026-03-02', code: '2330', side: 'sell', shares: 1000, price: 510, kind: 'intraday' }] });
  const csv = Transfer.exportTrades(mk(1));
  const target = { ...mk(0.5), trades: [] };
  const parsed = Transfer.parseTrades(csv, target, today, STOCKS);
  assert.deepEqual(parsed.errors, []);
  const state = { ...target, trades: parsed.trades };
  const profit = Core.annualReport(state, today, 2026).intraday;
  const expected = Core.annualReport(mk(0.5), today, 2026).intraday;
  assert.equal(profit, expected, '匯入後損益應等於折數 0.5 的直接記帳結果');
  const sell = parsed.trades.find(t => t.side === 'sell');
  assert.equal(sell.tax, undefined, '稅不應被鎖成匯出當時的金額');
  // 改成折數 1 後，報表要跟著變
  const flipped = { ...state, settings: { ...state.settings, dayTradeTaxFactor: 1 } };
  assert.notEqual(Core.annualReport(flipped, today, 2026).intraday, profit);
  // 人工改過的稅仍保留
  // （v0.2.8 起要在「手動」欄標記才算人工指定）
  const custom = csv.replace(/(賣,1000,510,)\d+,\d+(,[^,\r\n]+,[^,\r\n]+),/, '$1' + '10,7$2,稅');
  const kept = Transfer.parseTrades(custom, target, today, STOCKS).trades.find(t => t.side === 'sell');
  assert.equal(kept.tax, 7);
});

test('v0.2.8：CSV「手動」欄只鎖有標記的手續費與稅（QA 的 C、D 兩項）', () => {
  const day = factor => ({ ...base(), settings: { ...Core.DEFAULT_SETTINGS, dayTradeTaxFactor: factor }, trades: [
    { id: 'b1', date: '2026-03-02', code: '2330', side: 'buy', shares: 1000, price: 500, kind: 'intraday' },
    { id: 's1', date: '2026-03-02', code: '2330', side: 'sell', shares: 1000, price: 510, kind: 'intraday' }] });
  // C：折數 0.5 匯出、折數 1 匯入；沒有標記就不能鎖，損益要等於折數 1 的直接結果
  const csv = Transfer.exportTrades(day(0.5));
  assert.match(csv.split('\r\n')[0], /,手動$/);
  const target = { ...day(1), trades: [] };
  const parsed = Transfer.parseTrades(csv, target, today, STOCKS);
  assert.deepEqual(parsed.errors, []);
  assert.ok(parsed.trades.every(x => x.fee === undefined && x.tax === undefined));
  assert.equal(Core.annualReport({ ...target, trades: parsed.trades }, today, 2026).intraday, Core.annualReport(day(1), today, 2026).intraday);
  // D：手續費折數 1 匯出、改 0.6 匯入；8 筆都不能被鎖
  const full = { ...base(), trades: Array.from({ length: 8 }, (_, i) => t('x' + i, '2026-02-0' + (i + 1), 'buy', 1000, 20 + i)) };
  const discounted = { ...base(), settings: { ...Core.DEFAULT_SETTINGS, feeDiscount: 0.6 }, trades: [] };
  const many = Transfer.parseTrades(Transfer.exportTrades(full).replace(/T001/g, '2330'), discounted, today, STOCKS);
  assert.deepEqual(many.errors, []);
  assert.equal(many.trades.length, 8);
  assert.ok(many.trades.every(x => x.fee === undefined));
  // 有標記的才鎖；匯出再匯入一圈保持相同
  const manual = { ...day(0.5), trades: [{ ...day(0.5).trades[0], fee: 11 }, { ...day(0.5).trades[1], tax: 7 }] };
  const back = Transfer.parseTrades(Transfer.exportTrades(manual), { ...day(0.5), trades: [] }, today, STOCKS);
  assert.deepEqual(back.errors, []);
  assert.equal(back.trades[0].fee, 11); assert.equal(back.trades[0].tax, undefined);
  assert.equal(back.trades[1].tax, 7); assert.equal(back.trades[1].fee, undefined);
  // 標記錯誤要擋下；舊格式 9 欄、7 欄照舊可匯入
  const bad = csv.replace(/,$/m, ',').replace(/\r\n(.*),\r\n/, '\r\n$1,亂填\r\n');
  assert.match(Transfer.parseTrades(bad, target, today, STOCKS).errors.join(''), /手動欄/);
  const nine = '日期,代號,買/賣,股數,價格,手續費,稅,帳戶,類別\r\n2026-01-05,2330,買,1000,100,142,0,預設帳戶,現股\r\n';
  assert.deepEqual(Transfer.parseTrades(nine, target, today, STOCKS).errors, []);
});

test('調整折數只影響新交易，既有損益、部分賣出與自訂手續費保留', () => {
  const state = base();
  state.trades = [
    t('buy', '2026-01-05', 'buy', 1000, 100),
    t('sell', '2026-01-06', 'sell', 1500, 120),
    t('manual', '2026-01-07', 'buy', 1000, 100, { fee: 30 })
  ];
  const before = Core.annualReport(state, today, 2026);
  const changed = Core.withFeeDiscount(state, 0.6);
  assert.deepEqual(Core.annualReport(changed, today, 2026), before);
  assert.equal(state.trades[0].feeDiscount, undefined);
  assert.equal(Core.tradeCosts(changed.trades[2], 1000, changed.settings).fee, 30);
  const newTrade = t('new', '2026-01-08', 'buy', 1000, 100);
  assert.equal(Core.tradeCosts(newTrade, 1000, changed.settings).fee, 85);
  const changedAgain = Core.withFeeDiscount({ ...changed, trades: changed.trades.concat(newTrade) }, 0.2);
  assert.deepEqual(changedAgain.trades.map(trade => trade.feeDiscount), [1, 1, 1, 0.6]);
  assert.equal(Core.tradeCosts(newTrade, 1000, changedAgain.settings).fee, 28);
  assert.deepEqual(Transfer.restoreBackup(Transfer.exportBackup(changedAgain)), changedAgain);
});
