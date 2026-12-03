/* 真的 Google 雲端：把 Android 原生（Credential Manager + Drive REST）包成與假雲端相同的 Drive 介面。
   網頁環境沒有 XixiNative，這個檔案不做任何事。 */
(function (root) {
  'use strict';

  // N：原生橋接，需有 cloudCall(id, op, argsJson)；原生處理完呼叫 root.__xixiCloud.done(id, ok, json)
  function create(N, host = root) {
    const pending = new Map();
    let seq = 0;
    host.__xixiCloud = {
      done(id, ok, json) {
        const waiter = pending.get(id);
        if (!waiter) return;
        pending.delete(id);
        let data;
        try { data = JSON.parse(json); } catch { data = null; }
        if (ok) waiter.resolve(data);
        else waiter.reject(Object.assign(new Error((data && data.message) || 'cloud error'), { code: (data && data.code) || 'failed' }));
      }
    };
    function call(op, args) {
      return new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        try { N.cloudCall(id, op, JSON.stringify(args || {})); }
        catch (error) { pending.delete(id); reject(Object.assign(error, { code: 'failed' })); }
      });
    }
    return {
      connect: () => call('signIn'),
      read: () => call('read'),
      write: (id, parent, backup, revision) => call('write', { backup, revision }),
      signOut: () => call('signOut')
    };
  }

  const api = { create };
  if (typeof module !== 'undefined') module.exports = api;
  else root.NativeDrive = api;
})(this);
