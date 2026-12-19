import test, { beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  cacheTransaction,
  cleanupOldTransactions,
  getAllPendingTransactions,
  getTransaction,
  initTransactionCache,
  removeTransaction,
  restoreCheckoutState,
  updateTransactionStatus,
} from '../src/transaction-cache.js';

const HOUR = 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

// Only the parts of IndexedDB that transaction-cache.js uses: one store, one database.
function makeIndexedDB() {
  const stores = new Map();
  let upgrades = 0;

  const request = (run) => {
    const req = {};
    queueMicrotask(() => {
      req.result = structuredClone(run());
      req.onsuccess?.({ target: req });
    });
    return req;
  };

  const openStore = (name) => {
    const { keyPath, rows, indexes } = stores.get(name);
    return {
      put: (row) => request(() => void rows.set(row[keyPath], structuredClone(row))),
      get: (key) => request(() => rows.get(key)),
      delete: (key) => request(() => void rows.delete(key)),
      index: (field) => {
        assert.ok(indexes.has(field), `missing index ${field}`);
        return {
          getAll: (value) => request(() => [...rows.values()].filter((row) => row[field] === value)),
          openCursor: () => {
            const req = {};
            const queue = [...rows.values()].sort((a, b) => a[field] - b[field]);
            const step = () =>
              queueMicrotask(() => {
                const row = queue.shift();
                req.result = row
                  ? { value: row, delete: () => rows.delete(row[keyPath]), continue: step }
                  : null;
                req.onsuccess({ target: req });
              });
            step();
            return req;
          },
        };
      },
    };
  };

  const db = {
    objectStoreNames: { contains: (name) => stores.has(name) },
    createObjectStore: (name, { keyPath }) => {
      const store = { keyPath, rows: new Map(), indexes: new Set() };
      stores.set(name, store);
      return { createIndex: (index) => store.indexes.add(index) };
    },
    transaction: () => ({ objectStore: openStore }),
  };

  return {
    get upgrades() { return upgrades; },
    open: () => {
      const req = { result: db };
      queueMicrotask(() => {
        if (upgrades === 0) {
          upgrades += 1;
          req.onupgradeneeded({ target: req });
        }
        req.onsuccess({ target: req });
      });
      return req;
    },
  };
}

let clock;
const cacheAt = async (hash, time) => {
  clock.mock.mockImplementation(() => time);
  await cacheTransaction({ hash, merchant_id: 'm1', plan_id: 'p1', amount: '10' });
  clock.mock.mockImplementation(() => NOW);
};

beforeEach(() => {
  globalThis.indexedDB = makeIndexedDB();
  clock = mock.method(Date, 'now', () => NOW);
  mock.method(console, 'log', () => {});
});

afterEach(() => {
  mock.restoreAll();
  delete globalThis.indexedDB;
});

test('a cached transaction is stored as pending and survives reopening the database', async () => {
  await cacheTransaction({ hash: 'tx1', merchant_id: 'm1', plan_id: 'p1', amount: '10' });

  const stored = await getTransaction('tx1');
  assert.equal(stored.merchant_id, 'm1');
  assert.equal(stored.status, 'pending');
  assert.equal(stored.retry_count, 0);
  assert.equal(stored.timestamp, NOW);
  assert.equal(globalThis.indexedDB.upgrades, 1);
  assert.equal(await getTransaction('unknown'), undefined);
});

test('a status update records the outcome and drops the transaction from the pending list', async () => {
  await cacheAt('tx1', NOW);
  await cacheAt('tx2', NOW);

  await updateTransactionStatus('tx1', 'confirmed', { receipt: { id: 'r1' } });
  await updateTransactionStatus('tx2', 'failed', { error: 'rejected' });

  const confirmed = await getTransaction('tx1');
  assert.equal(confirmed.status, 'confirmed');
  assert.equal(confirmed.retry_count, 1);
  assert.deepEqual(confirmed.receipt, { id: 'r1' });
  assert.equal((await getTransaction('tx2')).error, 'rejected');
  assert.deepEqual(await getAllPendingTransactions(), []);
});

test('updating an unknown transaction rejects', async () => {
  await assert.rejects(updateTransactionStatus('nope', 'confirmed'), /Transaction not found/);
});

test('removeTransaction deletes only the given transaction', async () => {
  await cacheAt('tx1', NOW);
  await cacheAt('tx2', NOW);
  await removeTransaction('tx1');
  assert.deepEqual((await getAllPendingTransactions()).map((tx) => tx.transaction_hash), ['tx2']);
});

test('cleanup removes transactions older than seven days', async () => {
  const week = 7 * 24 * HOUR;
  await cacheAt('old', NOW - week - 1);
  await cacheAt('edge', NOW - week);
  await cacheAt('new', NOW);

  assert.deepEqual(await cleanupOldTransactions(), ['old']);
  assert.equal(await getTransaction('old'), undefined);
  assert.ok(await getTransaction('edge'));
});

test('restore returns the newest pending transaction from the last 24 hours', async () => {
  assert.equal(await restoreCheckoutState(), null);

  await cacheAt('stale', NOW - 24 * HOUR - 1);
  assert.equal(await restoreCheckoutState(), null);

  await cacheAt('newer', NOW - HOUR);
  await cacheAt('older', NOW - 2 * HOUR);
  assert.equal((await restoreCheckoutState()).transaction_hash, 'newer');

  await updateTransactionStatus('newer', 'confirmed');
  assert.equal((await restoreCheckoutState()).transaction_hash, 'older');
});

test('a database that cannot open rejects, and restore falls back to null', async () => {
  mock.method(console, 'error', () => {});
  const failure = new Error('blocked');
  globalThis.indexedDB = {
    open: () => {
      const req = { error: failure };
      queueMicrotask(() => req.onerror());
      return req;
    },
  };
  await assert.rejects(initTransactionCache(), failure);
  assert.equal(await restoreCheckoutState(), null);
});
