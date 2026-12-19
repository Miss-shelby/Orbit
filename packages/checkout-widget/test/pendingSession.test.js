import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { SESSION_EXPIRY_MS, SESSION_KEY, clearPendingSession, loadPendingSession, savePendingSession } from '../src/pendingSession.js';

let store;
beforeEach(() => {
  store = new Map();
  globalThis.sessionStorage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
    removeItem: (key) => store.delete(key),
  };
});

test('saves, loads and clears a session', () => {
  savePendingSession({ hash: 'abc', planId: 'p1', stage: 'vault' });
  assert.equal(loadPendingSession().hash, 'abc');
  clearPendingSession();
  assert.equal(loadPendingSession(), null);
});

test('drops expired and incomplete sessions', () => {
  for (const bad of [{ hash: 'abc', savedAt: Date.now() - SESSION_EXPIRY_MS - 1 }, { savedAt: Date.now() }, { hash: 'abc' }]) {
    store.set(SESSION_KEY, JSON.stringify(bad));
    assert.equal(loadPendingSession(), null);
    assert.equal(store.has(SESSION_KEY), false);
  }
});

test('survives corrupt data and unavailable storage', () => {
  store.set(SESSION_KEY, '{');
  assert.equal(loadPendingSession(), null);
  delete globalThis.sessionStorage;
  assert.doesNotThrow(() => { savePendingSession({ hash: 'a' }); clearPendingSession(); });
  assert.equal(loadPendingSession(), null);
});
