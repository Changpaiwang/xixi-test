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
    const needsReview = () => storage.getItem(pauseKey) === 'review';
    const resume = () => storage.removeItem(pauseKey);
    let session = JSON.parse(storage.getItem(key) || 'null');
    let busy = false, rerun = false;
    let phase = session ? 'waiting' : 'signed-out';
    let lastError = '';
    let review = null, remoteRevision = null, history = null;

    function saveSession(next) {
      if (next) storage.setItem(key, JSON.stringify(next));
      else storage.removeItem(key);
      session = next;
    }

    function view() {
      return {
        phase: session && isPaused() ? 'paused' : phase, busy, account: session?.account,
        at: session?.at, error: lastError, review, remoteRevision, history
      };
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

    function showRemote(remote) {
      remoteRevision = remote?.revision || null;
      history = remote?.previous?.content
        ? { revision: remote.previous.revision, at: remote.previous.at } : null;
    }

    function previousVersion(remote, explicit) {
      if (!remote) return null;
      // Keep the backup displaced by an explicit overwrite through later automatic uploads.
      if (!explicit && remote.previous?.pinned) return remote.previous;
      const { content, received, revision, at } = remote;
      return { content, received, revision, at, pinned: explicit };
    }

    async function upload(confirmed = null) {
      if (!session || isPaused()) return false;
      const local = snapshot();
      const reviewing = needsReview();
      const digest = await version(local);
      const remote = await drive.read(session.account.id, folder);
      if (isPaused() || snapshot().content !== local.content) return false;
      showRemote(remote);
      review = null;
      const replacing = confirmed && confirmed.revision === remoteRevision &&
        (!confirmed.digest || confirmed.digest === digest);
      if (confirmed && !replacing) {
        status('restore');
        rerun = true;
        return false;
      }
      if (remote) {
        const trades = validate(local.content).trades;
        const remoteCount = validate(remote.content).trades.length;
        const emptyOrDemo = trades.every(trade => demoTrades.some(sample =>
          ['id', 'code', 'side', 'date', 'shares', 'price', 'fee', 'tax'].every(key => trade[key] === sample[key]) &&
          (trade.accountId || 'default') === (sample.accountId || 'default') &&
          (trade.kind || 'spot') === (sample.kind || 'spot')));
        if (!confirmed && !needsReview() && remoteRevision === session.revision && digest === session.digest) {
          status('saved');
          return true;
        }
        if (emptyOrDemo && remoteCount > 0) {
          status(remoteRevision === session.revision ? 'protected' : 'restore');
          return false;
        }
        if (remoteCount > 0 && (needsReview() || trades.length * 2 <= remoteCount)) {
          review = { revision: remoteRevision, digest, localCount: trades.length, remoteCount };
          if (!replacing || !confirmed.digest) {
            status('review');
            return false;
          }
        }
      }
      if (!replacing && remoteRevision !== session.revision) {
        status('restore');
        return false;
      }
      const previous = previousVersion(remote, Boolean(replacing));
      const payload = previous ? { ...local, previous } : local;
      const result = await drive.write(session.account.id, folder, payload, remoteRevision);
      saveSession({ ...session, revision: result.revision, at: result.at, digest });
      showRemote(result);
      review = null;
      if (reviewing && needsReview() && snapshot().content === local.content) resume();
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
      pause: () => {
        storage.setItem(pauseKey, '1');
        review = null;
      },
      transactionSaved: () => {
        if (isPaused()) storage.setItem(pauseKey, 'review');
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
        review = null;
        showRemote(null);
        if (drive.signOut) { try { await drive.signOut(); } catch { /* 本機已登出，Google 端清除失敗不影響 */ } }
        status('signed-out');
        return true;
      }),
      restore: (expectedRevision, historicalRevision) => run(async () => {
        if (!session) return false;
        const start = snapshot().content;
        const remote = await drive.read(session.account.id, folder);
        showRemote(remote);
        const selected = historicalRevision ? remote?.previous : remote;
        if (!selected) {
          status('no-backup');
          return false;
        }
        if ((expectedRevision && remote.revision !== expectedRevision) ||
            (historicalRevision && selected.revision !== historicalRevision)) {
          status('restore');
          return false;
        }
        const next = validate(selected.content);
        const digest = await version(selected);
        if (snapshot().content !== start) {
          status('restore');
          return false;
        }
        let current = remote;
        if (historicalRevision) {
          // Promote the restored backup and preserve the displaced one in the same write.
          const { content, received } = selected;
          current = await drive.write(session.account.id, folder,
            { content, received, previous: previousVersion(remote, true) }, remote.revision);
          showRemote(current);
          if (snapshot().content !== start) {
            status('restore');
            return false;
          }
        }
        replace(next);
        saveSession({ ...session, revision: current.revision, at: current.at, digest });
        resume();
        review = null;
        status('saved');
        return true;
      }),
      replaceRemote: confirmed => confirmed?.revision ? run(() => upload(confirmed)) : Promise.resolve(false)
    };
  }

  const api = { create, fakeDrive, accounts, scopes, folder };
  if (typeof module !== 'undefined') module.exports = api;
  else root.CloudBackup = api;
})(this);
