const assert = require('node:assert/strict');
const { test } = require('node:test');
const Cloud = require('../cloud-backup.js');
const Core = require('../core.js');
const Transfer = require('../transfer.js');
const demo = require('../demo.js');

function storage() {
  const records = new Map();
  return {
    getItem: key => records.get(key) ?? null,
    setItem: (key, value) => records.set(key, value),
    removeItem: key => records.delete(key)
  };
}

const today = '2026-12-03';
const buy = { id: 'buy', code: 'T001', date: '2026-11-23', side: 'buy', shares: 100, price: 20 };
const sale = { ...buy, id: 'sale', date: '2026-11-24', side: 'sell', shares: 31, price: 30 };

function device(local, drive) {
  const ledger = () => JSON.parse(local.getItem('ledger')) || Transfer.blankState();
  const save = state => local.setItem('ledger', JSON.stringify(state ?? Transfer.blankState()));
  let received = [];
  const backup = Cloud.create({
    drive, storage: local,
    snapshot: () => ({ content: Transfer.exportBackup(ledger()), received }),
    validate: Transfer.restoreBackup, replace: save, demoTrades: demo.trades, changed() {}
  });
  return { ledger, save, backup, recordDividends: value => { received = value; } };
}

test('免登入能記帳、計庫存、匯出 CSV，且假雲端沒有帳本', async () => {
  const drive = Cloud.fakeDrive(storage(), () => true);
  const phone = device(storage(), drive);
  phone.save({ ...phone.ledger(), trades: [buy, sale] });
  await phone.backup.flush();
  assert.equal(Core.holdingOn(phone.ledger(), buy.code, today), 69);
  const csv = Transfer.exportTrades(phone.ledger());
  const imported = Transfer.parseTrades(csv, Transfer.blankState(), today, { T001: ['合成'] });
  assert.deepEqual(imported.errors, []);
  assert.equal(imported.trades.length, 2);
  assert.equal(await drive.read('a', Cloud.folder), null);
});

test('登入、每筆交易自動備份、啟動時有新入帳股利則更新備份', async () => {
  const drive = Cloud.fakeDrive(storage(), () => true);
  const local = storage();
  const phone = device(local, drive);
  assert.equal(await phone.backup.signIn('a'), true);
  assert.equal(phone.backup.view().phase, 'saved');
  assert.ok(phone.backup.view().at);
  phone.save({ ...phone.ledger(), trades: [buy] });
  await phone.backup.flush();
  const remote = await drive.read('a', Cloud.folder);
  assert.equal(Transfer.restoreBackup(remote.content).trades.length, 1);
  const next = device(local, drive);
  next.recordDividends(['paid-dividend']);
  await next.backup.flush();
  const paid = await drive.read('a', Cloud.folder);
  assert.notEqual(paid.revision, remote.revision);
  assert.deepEqual(paid.received, ['paid-dividend']);
  await next.backup.flush();
  assert.equal((await drive.read('a', Cloud.folder)).revision, paid.revision);
});

test('斷網未上傳，保留待補狀態，重開及恢復連線後補傳一次', async () => {
  let online = true;
  const drive = Cloud.fakeDrive(storage(), () => online);
  const local = storage();
  const phone = device(local, drive);
  await phone.backup.signIn('a');
  const before = await drive.read('a', Cloud.folder);
  online = false;
  phone.save({ ...phone.ledger(), trades: [buy, sale] });
  assert.equal(await phone.backup.flush(), false);
  assert.equal(phone.backup.view().phase, 'offline');
  assert.equal(phone.backup.view().at, before.at);
  const reopened = device(local, drive);
  assert.equal(reopened.ledger().trades.length, 2);
  await reopened.backup.flush();
  assert.equal(reopened.backup.view().phase, 'offline');
  online = true;
  await reopened.backup.flush();
  const after = await drive.read('a', Cloud.folder);
  assert.notEqual(after.revision, before.revision);
  assert.equal(Transfer.restoreBackup(after.content).trades.length, 2);
});

test('登出保留／清除、切換帳號隔離，重裝後原帳號一鍵還原', async () => {
  const drive = Cloud.fakeDrive(storage(), () => true);
  const first = device(storage(), drive);
  first.save({ ...first.ledger(), trades: [buy, sale] });
  await first.backup.signIn('a');
  await first.backup.signOut(true);
  assert.equal(first.ledger().trades.length, 2);
  await first.backup.signIn('a');
  assert.equal(first.backup.view().phase, 'restore');
  await first.backup.signOut(false);
  assert.equal(first.ledger().trades.length, 0);
  await first.backup.signIn('b');
  assert.equal(Transfer.restoreBackup((await drive.read('b', Cloud.folder)).content).trades.length, 0);
  const cloud = await drive.read('a', Cloud.folder);
  const installedAgain = device(storage(), drive);
  await installedAgain.backup.signIn('a');
  assert.equal(installedAgain.backup.view().phase, 'restore');
  assert.equal((await drive.read('a', Cloud.folder)).revision, cloud.revision);
  assert.equal(await installedAgain.backup.restore(), true);
  assert.deepEqual(installedAgain.ledger().trades, [buy, sale]);
  assert.equal(Core.holdingOn(installedAgain.ledger(), buy.code, today), 69);
});

test('多裝置若已有更新，舊裝置不得自動覆寫', async () => {
  const drive = Cloud.fakeDrive(storage(), () => true);
  const older = device(storage(), drive);
  const newer = device(storage(), drive);
  await older.backup.signIn('a');
  await newer.backup.signIn('a');
  await newer.backup.restore();
  newer.save({ ...newer.ledger(), trades: [buy] });
  await newer.backup.flush();
  older.save({ ...older.ledger(), trades: [buy, sale] });
  assert.equal(await older.backup.flush(), false);
  assert.equal(older.backup.view().phase, 'restore');
  assert.deepEqual(Transfer.restoreBackup((await drive.read('a', Cloud.folder)).content).trades, [buy]);
});

test('清空與重設後保留雲端 8 筆原交易，重開仍暫停且可完整還原', async () => {
  const original = {
    ...Transfer.blankState(),
    trades: [...demo.trades, buy, sale],
    announcements: demo.announcements,
    settings: { ...Core.DEFAULT_SETTINGS, feeDiscount: 0.6 },
    testDate: today
  };
  for (const replacement of [
    Transfer.blankState(),
    { ...Transfer.blankState(), trades: demo.trades, announcements: demo.announcements }
  ]) {
    const local = storage();
    const cloud = Cloud.fakeDrive(storage(), () => true);
    const phone = device(local, cloud);
    phone.save(original);
    await phone.backup.signIn('a');
    const before = await cloud.read('a', Cloud.folder);
    assert.equal(Transfer.restoreBackup(before.content).trades.length, 8);

    phone.backup.pause();
    phone.save(replacement);
    const reopened = device(local, cloud);
    assert.equal(reopened.backup.view().phase, 'paused');
    assert.equal(await reopened.backup.flush(), false);
    assert.equal(await reopened.backup.replaceRemote(), false);
    assert.deepEqual(await cloud.read('a', Cloud.folder), before);
    assert.equal(await reopened.backup.restore(), true);
    assert.deepEqual(reopened.ledger(), original);
    assert.equal(reopened.backup.view().phase, 'saved');

    // 即使暫停狀態已解除，空白或未編輯的示範交易仍不得覆寫。
    reopened.save(replacement);
    assert.equal(await reopened.backup.flush(), false);
    assert.equal(reopened.backup.view().phase, 'protected');
    assert.equal(await reopened.backup.replaceRemote(), false);
    assert.deepEqual(await cloud.read('a', Cloud.folder), before);

    reopened.backup.pause();
    const edited = { ...replacement, trades: [...replacement.trades, buy] };
    reopened.save(edited);
    assert.equal(await reopened.backup.transactionSaved(), true);
    assert.deepEqual(Transfer.restoreBackup((await cloud.read('a', Cloud.folder)).content), edited);
  }
});

test('配股發放日可賣出入帳股數，後續重算不重複扣庫存', () => {
  const portfolio = {
    ...Transfer.blankState(),
    trades: [buy, { ...sale, date: '2026-12-02', shares: 105 }],
    announcements: [
      { id: 'pay', code: buy.code, exDate: '2026-11-25', payDate: '2026-12-02', cash: 0, stockRatio: 0.1 }
    ]
  };
  const holding = Core.portfolio(portfolio, today, {}).holdings[0];
  assert.equal(holding.trades[1].clipped, undefined);
  assert.equal(holding.shares, 5);
  assert.equal(Core.holdingOn(Transfer.restoreBackup(Transfer.exportBackup(portfolio)), buy.code, today), 5);
});
