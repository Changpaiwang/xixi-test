const assert = require('node:assert/strict');
const { test } = require('node:test');
const NativeDrive = require('../native-drive.js');
const CloudBackup = require('../cloud-backup.js');

// 假原生：依 cloudCall 協定回覆，模擬 Google／Drive 行為（非同步回呼）
function fakeNative(mode = {}) {
  const host = {};
  let file = null;
  const N = {
    cloudCall(id, op, args) {
      const a = JSON.parse(args);
      setTimeout(() => {
        const done = host.__xixiCloud.done;
        if (mode.fail && mode.fail[op]) return done(id, false, JSON.stringify({ code: mode.fail[op], message: 'x' }));
        if (op === 'signIn') return done(id, true, JSON.stringify({ id: 'g1', name: 'Tester', email: 't@example.com' }));
        if (op === 'signOut') return done(id, true, 'null');
        if (op === 'read') return done(id, true, JSON.stringify(file));
        if (op === 'write') {
          if ((file?.revision || null) !== a.revision) return done(id, false, JSON.stringify({ code: 'conflict', message: 'c' }));
          file = { ...a.backup, revision: 'r' + Math.random(), at: '2026-12-04T00:00:00Z' };
          return done(id, true, JSON.stringify(file));
        }
      }, 0);
    }
  };
  return { N, host, get file() { return file; }, set file(v) { file = v; } };
}

function setup(mode, seed = {}) {
  const f = fakeNative(mode);
  const drive = NativeDrive.create(f.N, f.host);
  const store = new Map(Object.entries(seed));
  const storage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) };
  const local = { content: { trades: [1] }, received: [] };
  const cb = CloudBackup.create({ drive, storage, realCloud: true, snapshot: () => local, validate: x => x, replace: () => {}, changed: () => {} });
  return { f, cb, local, storage };
}

test('正式版升級不採用舊版模擬登入，也不寫入帳本或送出背景請求', async () => {
  const key = 'sxj-backup-session-v1';
  const fakeSession = JSON.stringify({ account: { id: 'a', email: 'test-a@example.test' }, revision: 'fake' });
  const { f, cb, local, storage } = setup(null, { [key]: fakeSession });
  const calls = [];
  f.N.cloudCall = (id, op) => calls.push(op);
  assert.equal(cb.view().phase, 'signed-out');
  assert.equal(await cb.flush(), false);
  assert.deepEqual(calls, []);
  assert.deepEqual(local.content, { trades: [1] });
  assert.equal(storage.getItem(key), fakeSession);
});

test('v0.2.8 原生雲端：登入後上傳，狀態變 saved', async () => {
  const { f, cb } = setup();
  assert.equal(await cb.signIn('g1'), true);
  assert.equal(cb.view().phase, 'saved');
  assert.deepEqual(f.file.content, { trades: [1] });
  assert.ok(f.file.revision);
});

test('v0.2.8 原生雲端：雲端已被別台改過 → 要求還原而不是覆蓋', async () => {
  const { f, cb, local } = setup();
  await cb.signIn('g1');
  f.file = { ...f.file, revision: 'other', content: { trades: [9] } };
  local.content = { trades: [1, 2] };
  await cb.flush();
  assert.equal(cb.view().phase, 'restore');
  assert.deepEqual(f.file.content, { trades: [9] });
});

test('v0.2.8 原生雲端：使用者取消、未設定、沒有帳號 → 不算備份失敗，維持登出', async () => {
  for (const code of ['cancelled', 'not-configured', 'no-account']) {
    const { cb } = setup({ fail: { signIn: code } });
    assert.equal(await cb.signIn('g1'), false);
    assert.equal(cb.view().phase, 'signed-out', code);
    assert.equal(cb.view().error, code);
  }
});

test('原生雲端：離線可補傳，授權失效暫停備份直到使用者重新登入', async () => {
  const a = setup(); await a.cb.signIn('g1');
  a.f.N.cloudCall = (id, op) => setTimeout(() => a.f.host.__xixiCloud.done(id, false, JSON.stringify({ code: 'offline', message: 'o' })), 0);
  a.local.content = { trades: [5] };
  await a.cb.flush();
  assert.equal(a.cb.view().phase, 'offline');
  const b = setup(); await b.cb.signIn('g1');
  const original = b.f.N.cloudCall;
  const calls = [];
  b.f.N.cloudCall = (id, op) => {
    calls.push(op);
    setTimeout(() => b.f.host.__xixiCloud.done(id, false, JSON.stringify({ code: 'auth', message: 'a' })), 0);
  };
  b.local.content = { trades: [6] };
  await b.cb.flush();
  assert.equal(b.cb.view().phase, 'signed-out');
  assert.equal(b.cb.view().error, 'auth');
  assert.equal(await b.cb.flush(), false);
  assert.deepEqual(calls, ['read']);
  assert.deepEqual(b.local.content, { trades: [6] });
  b.f.N.cloudCall = original;
  assert.equal(await b.cb.signIn('g1'), true);
  assert.equal(b.cb.view().phase, 'restore');
  assert.deepEqual(b.f.file.content, { trades: [1] });
});

test('v0.2.8 原生雲端：登出會呼叫原生 signOut，且回呼不重複處理', async () => {
  const { f, cb } = setup();
  let calls = [];
  const orig = f.N.cloudCall; f.N.cloudCall = (id, op, a) => { calls.push(op); orig(id, op, a); };
  await cb.signIn('g1');
  await cb.signOut(true);
  assert.ok(calls.includes('signOut'));
  assert.equal(cb.view().phase, 'signed-out');
  f.host.__xixiCloud.done(999, true, 'null'); // 不存在的 id 不得丟錯
});
