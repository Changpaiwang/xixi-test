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

  }
});

test('清空或重設後新增交易須先確認，覆寫後仍可救回完整的 8 筆原帳本', async () => {
  const original = {
    ...Transfer.blankState(),
    trades: [...demo.trades, buy, sale],
    announcements: demo.announcements,
    settings: { ...Core.DEFAULT_SETTINGS, feeDiscount: 0.6 },
    testDate: today
  };
  for (const trades of [[], demo.trades]) {
    const local = storage();
    const cloud = Cloud.fakeDrive(storage(), () => true);
    const phone = device(local, cloud);
    phone.save(original);
    await phone.backup.signIn('a');
    const before = await cloud.read('a', Cloud.folder);

    const enterNewTrade = async phone => {
      phone.backup.pause();
      phone.save({ ...Transfer.blankState(), trades });
      const edited = { ...phone.ledger(), trades: [...trades, { ...buy, id: 'new' }] };
      phone.save(edited);
      assert.equal(await phone.backup.transactionSaved(), false);
      assert.equal(phone.backup.view().phase, 'review');
      assert.equal(phone.backup.view().review.localCount, trades.length + 1);
      assert.equal(phone.backup.view().review.remoteCount, 8);
      assert.equal(await phone.backup.replaceRemote({ revision: before.revision }), false);
      assert.deepEqual(await cloud.read('a', Cloud.folder), before);
      return edited;
    };

    await enterNewTrade(phone);
    const reopened = device(local, cloud);
    assert.equal(await reopened.backup.flush(), false);
    assert.deepEqual(await cloud.read('a', Cloud.folder), before);
    assert.equal(await reopened.backup.restore(reopened.backup.view().review.revision), true);
    assert.deepEqual(reopened.ledger(), original);

    const edited = await enterNewTrade(reopened);
    assert.equal(await reopened.backup.replaceRemote(reopened.backup.view().review), true);
    const written = await cloud.read('a', Cloud.folder);
    assert.deepEqual(Transfer.restoreBackup(written.content), edited);
    assert.equal(written.previous.revision, before.revision);
    assert.equal(written.previous.content, before.content);
    assert.equal(written.previous.previous, undefined);

    const next = device(local, cloud);
    const newer = { ...edited, testDate: '2026-12-05' };
    next.save(newer);
    await next.backup.flush();
    const newest = await cloud.read('a', Cloud.folder);
    assert.equal(newest.previous.content, before.content);
    assert.deepEqual(newest.received, before.received);

    assert.equal(await next.backup.restore(newest.revision, before.revision), true);
    assert.deepEqual(next.ledger(), original);
    const promoted = await cloud.read('a', Cloud.folder);
    assert.equal(promoted.content, before.content);
    assert.equal(promoted.previous.content, newest.content);
    assert.equal(await next.backup.flush(), true);
    assert.deepEqual(await cloud.read('a', Cloud.folder), promoted);

    const afterReload = device(local, cloud);
    afterReload.backup.pause();
    afterReload.save(edited);
    assert.equal(await afterReload.backup.transactionSaved(), false);
    assert.equal(afterReload.backup.view().review.remoteCount, 8);
    assert.equal(await afterReload.backup.replaceRemote(afterReload.backup.view().review), true);
    const overwrittenAgain = await cloud.read('a', Cloud.folder);
    assert.equal(overwrittenAgain.previous.content, before.content);
    assert.equal(await afterReload.backup.restore(overwrittenAgain.revision, overwrittenAgain.previous.revision), true);
    assert.deepEqual(afterReload.ledger(), original);
  }
});

test('還原歷史時若雲端寫入失敗，雲端兩份備份和本機帳本均保留', async () => {
  const cloud = Cloud.fakeDrive(storage(), () => true);
  let failWrite = false;
  const drive = {
    ...cloud,
    async write(...args) {
      if (failWrite) throw Object.assign(new Error('offline'), { code: 'offline' });
      return cloud.write(...args);
    }
  };
  const phone = device(storage(), drive);
  const original = { ...Transfer.blankState(), trades: [buy, sale] };
  phone.save(original);
  await phone.backup.signIn('a');
  phone.backup.pause();
  const local = { ...original, trades: [{ ...buy, id: 'new' }] };
  phone.save(local);
  await phone.backup.transactionSaved();
  await phone.backup.replaceRemote(phone.backup.view().review);
  const before = await cloud.read('a', Cloud.folder);
  failWrite = true;
  assert.equal(await phone.backup.restore(before.revision, before.previous.revision), false);
  assert.equal(phone.backup.view().phase, 'offline');
  assert.deepEqual(await cloud.read('a', Cloud.folder), before);
  assert.deepEqual(phone.ledger(), local);
});

test('本機少於雲端一半時需確認，其他裝置更新後舊的同意不得生效', async () => {
  const cloud = Cloud.fakeDrive(storage(), () => true);
  const phone = device(storage(), cloud);
  const full = { ...Transfer.blankState(), trades: [...demo.trades, buy, sale] };
  phone.save(full);
  await phone.backup.signIn('a');
  const before = await cloud.read('a', Cloud.folder);
  phone.save({ ...full, trades: [buy] });
  assert.equal(await phone.backup.flush(), false);
  const choice = phone.backup.view().review;
  assert.equal(choice.remoteCount, 8);
  assert.equal(choice.localCount, 1);

  const other = device(storage(), cloud);
  await other.backup.signIn('a');
  await other.backup.restore();
  other.save({ ...full, trades: [...full.trades, { ...buy, id: 'other' }] });
  await other.backup.transactionSaved();
  const updated = await cloud.read('a', Cloud.folder);
  assert.notEqual(updated.revision, before.revision);
  assert.equal(await phone.backup.replaceRemote(choice), false);
  assert.deepEqual(await cloud.read('a', Cloud.folder), updated);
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
