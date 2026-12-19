import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Asset,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import {
  clearLegacyStoredSessionKey,
  createDelegatedSessionKey,
  DEFAULT_MAX_SPEND_USDC,
  DEFAULT_SESSION_DURATION_MS,
  getActiveSessionKey,
  revokeSessionKey,
  SESSION_KEY_STORAGE,
  SessionWalletAdapter,
} from '../src/sessionKey.js';

function makeMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    has: (k) => store.has(k),
  };
}

function makeDummyTxXdr(sourcePublicKey) {
  const account = {
    accountId: () => sourcePublicKey,
    sequenceNumber: () => '1',
    incrementSequenceNumber: () => {},
  };
  return new TransactionBuilder(account, {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.payment({
        destination: Keypair.random().publicKey(),
        asset: Asset.native(),
        amount: '1',
      }),
    )
    .setTimeout(30)
    .build()
    .toXDR();
}

test('migration clears any legacy session key stored in localStorage/sessionStorage', () => {
  const local = makeMemoryStorage({
    [SESSION_KEY_STORAGE]: JSON.stringify({ secret: 'SLEGACY', address: 'GLEGACY' }),
    unrelated: 'keep',
  });
  const session = makeMemoryStorage({
    [SESSION_KEY_STORAGE]: JSON.stringify({ secret: 'SLEGACY2' }),
  });
  globalThis.window = { localStorage: local, sessionStorage: session };
  globalThis.localStorage = local;
  globalThis.sessionStorage = session;

  try {
    clearLegacyStoredSessionKey();
    assert.equal(local.getItem(SESSION_KEY_STORAGE), null);
    assert.equal(session.getItem(SESSION_KEY_STORAGE), null);
    assert.equal(local.getItem('unrelated'), 'keep');
  } finally {
    revokeSessionKey();
  }
});

test('createDelegatedSessionKey keeps secret in memory only with finite defaults', () => {
  const local = makeMemoryStorage();
  const session = makeMemoryStorage();
  globalThis.window = { localStorage: local, sessionStorage: session };
  globalThis.localStorage = local;
  globalThis.sessionStorage = session;

  try {
    const created = createDelegatedSessionKey({ delegatedBy: 'GMASTER' });
    assert.equal(local.getItem(SESSION_KEY_STORAGE), null);
    assert.equal(session.getItem(SESSION_KEY_STORAGE), null);
    assert.equal(created.secret, undefined);
    assert.equal(created.permissions.maxSpendUsdc, DEFAULT_MAX_SPEND_USDC);
    assert.equal(created.permissions.autoRenew, false);
    assert.ok(created.expiresAt - created.createdAt <= DEFAULT_SESSION_DURATION_MS + 50);

    const active = getActiveSessionKey();
    assert.equal(active.address, created.address);

    assert.throws(
      () =>
        createDelegatedSessionKey({
          permissions: { maxSpendUsdc: 'unlimited' },
        }),
      /finite positive maxSpendUsdc/,
    );
  } finally {
    revokeSessionKey();
  }
});

test('SessionWalletAdapter enforces spend limit and session expiry', async () => {
  const local = makeMemoryStorage();
  globalThis.window = { localStorage: local };
  globalThis.localStorage = local;

  try {
    const sess = createDelegatedSessionKey({
      validDurationMs: 60_000,
      permissions: { maxSpendUsdc: 50, autoRenew: false },
    });
    const adapter = new SessionWalletAdapter(sess);
    const xdr = makeDummyTxXdr(sess.address);

    const signed1 = await adapter.signTransaction(xdr, { amountUsdc: 30 });
    assert.ok(signed1.signedTxXdr);

    await assert.rejects(
      () => adapter.signTransaction(xdr, { amountUsdc: 25 }),
      /exceeds remaining session spend limit/,
    );

    const signed2 = await adapter.signTransaction(xdr, { amountUsdc: 20 });
    assert.ok(signed2.signedTxXdr);

    // Expired session refuses signing and clears active session
    sess.expiresAt = Date.now() - 1;
    await assert.rejects(
      () => adapter.signTransaction(xdr, { amountUsdc: 0 }),
      /expired/,
    );
    assert.equal(getActiveSessionKey(), null);
  } finally {
    revokeSessionKey();
  }
});
