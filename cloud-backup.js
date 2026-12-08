/* 備份流程只依賴 Drive 介面。內測版的 Drive 與 Google 帳號皆為合成資料。 */
(function (root) {
  'use strict';

  const folder = 'appDataFolder';
  const scopes = [
    'openid',
    'email',
    "https://www.googleapis.com/auth/drive.appdata"
  ];
  const accounts = [
    { id: 'a', email: 'test-a@example.test' },
    { id: 'b', email: 'test-b@example.test' }
  ];

  function fakeDrive(storage, online) {
    function check() {
      if (!online()) throw Object.assign(new Error('offline'), { code: 'offline' });
    }
    const key = (id, parent) => 'sxj-fake-drive:' + id + ':' + parent;
    function read(id, parent) {
      return JSON.parse(storage.getItem(key(id, parent)));
    }
    return {
      async connect(id) {
        check();
        const account = accounts.find(item => item.id === id);
        if (!account) throw new Error('unknown account');
        return account;
      },
      async read(id, parent) {
        check();
        return read(id, parent);
      },
      async write(id, parent, backup, revision) {
        check();
        if ((read(id, parent)?.revision || null) !== revision) {
          throw Object.assign(new Error('conflict'), { code: 'conflict' });
        }
        const result = { ...backup, revision: crypto.randomUUID(), at: new Date().toISOString() };
        storage.setItem(key(id, parent), JSON.stringify(result));
        return result;
      }
    };
  }

  function create({ drive, storage, snapshot, validate, replace, changed, demoTrades = [], realCloud = false }) {
    // 模擬登入的紀錄只能由測試版讀取。正式版使用獨立的登入狀態，帳本維持原位。
    const key = realCloud ? 'sxj-google-backup-session-v1' : 'sxj-backup-session-v1';
    const pauseKey = key + '-paused';
    const isPaused = () => storage.getItem(pauseKey) === '1';
    const resume = () => storage.removeItem(pauseKey);
    let session = JSON.parse(storage.getItem(key) || 'null');
    let busy = false, rerun = false;
    let phase = session ? 'waiting' : 'signed-out';
    let lastError = '';

    function saveSession(next) {
      if (next) storage.setItem(key, JSON.stringify(next));
      else storage.removeItem(key);
      session = next;
    }

    function view() {
      return { phase: session && isPaused() ? 'paused' : phase, busy, account: session?.account, at: session?.at, error: lastError };
    }

    function status(next) {
      phase = next;
      changed(view());
    }

    async function version(backup) {
      const hash = await crypto.subtle.digest('SHA-256',
        new TextEncoder().encode(JSON.stringify([backup.content, backup.received])));
      return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
    }

    async function run(action) {
      if (busy) return false;
      busy = true;
      changed(view());
      lastError = '';
      try {
        return await action();
      } catch (error) {
        if (['cancelled', 'not-configured', 'no-account', 'auth'].includes(error.code)) {
          if (realCloud && session && error.code !== 'cancelled') saveSession(null);
          lastError = error.code;
          status(session ? (error.code === 'auth' ? 'failed' : phase) : 'signed-out');
          return false;
        }
        status(error.code === 'offline' ? 'offline' : error.code === 'conflict' ? 'restore' : 'failed');
        return false;
      } finally {
        busy = false;
        changed(view());
        if (rerun) {
          rerun = false;
          void flush();
        }
      }
    }

    async function upload(allowReplace = false) {
      if (!session || isPaused()) return false;
      const local = snapshot();
      const digest = await version(local);
      const remote = await drive.read(session.account.id, folder);
      if (isPaused()) return false;
      const revision = remote?.revision || null;
      if (revision !== session.revision && !allowReplace) {
        status('restore');
        return false;
      }
      if (!allowReplace && digest === session.digest) {
        status('saved');
        return true;
      }
      if (remote) {
        const trades = validate(local.content).trades;
        const emptyOrDemo = trades.every(trade => demoTrades.some(sample =>
          ['id', 'code', 'side', 'date', 'shares', 'price', 'fee', 'tax'].every(key => trade[key] === sample[key]) &&
          (trade.accountId || 'default') === (sample.accountId || 'default') &&
          (trade.kind || 'spot') === (sample.kind || 'spot')));
        if (emptyOrDemo && validate(remote.content).trades.length > 0) {
          status('protected');
          return false;
        }
      }
      const result = await drive.write(session.account.id, folder, local, revision);
      saveSession({ ...session, revision: result.revision, at: result.at, digest });
      status('saved');
      return true;
    }

    function flush() {
      if (!session || isPaused()) return Promise.resolve(false);
      if (busy) {
        rerun = true;
        return Promise.resolve(false);
      }
      return run(() => upload());
    }

    return {
      view,
      flush,
      pause: () => storage.setItem(pauseKey, '1'),
      transactionSaved: () => {
        if (isPaused()) resume();
        return flush();
      },
      signIn: id => run(async () => {
        if (session) return false;
        const account = await drive.connect(id);
        saveSession({ account, revision: null, digest: null, at: null });
        await upload();
        return true;
      }),
      signOut: keep => run(async () => {
        // 清除本機前先隔離雲端工作。若寫入本機失敗，保留登入狀態。
        if (!keep) replace(null);
        saveSession(null);
        if (drive.signOut) { try { await drive.signOut(); } catch { /* 本機已登出，Google 端清除失敗不影響 */ } }
        status('signed-out');
        return true;
      }),
      restore: () => run(async () => {
        if (!session) return false;
        const start = snapshot().content;
        const remote = await drive.read(session.account.id, folder);
        if (!remote) {
          status('no-backup');
          return false;
        }
        const next = validate(remote.content);
        const digest = await version(remote);
        if (snapshot().content !== start) {
          status('restore');
          return false;
        }
        replace(next);
        saveSession({ ...session, revision: remote.revision, at: remote.at, digest });
        resume();
        status('saved');
        return true;
      }),
      replaceRemote: () => run(() => upload(true))
    };
  }

  const api = { create, fakeDrive, accounts, scopes, folder };
  if (typeof module !== 'undefined') module.exports = api;
  else root.CloudBackup = api;
})(this);
