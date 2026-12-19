import test, { beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import {
  authenticateOrRegisterPasskey,
  base64UrlToBuffer,
  bufferToBase64Url,
  ensureSmartAccountDeployed,
  formatSep0043Signature,
  isPasskeySupported,
  isSmartAccountDeployed,
  PasskeyConnector,
  PasskeyWalletAdapter,
} from '../src/passkey.js';

const GLOBALS = ['window', 'navigator', 'localStorage'];
const original = Object.fromEntries(
  GLOBALS.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]),
);

// `navigator` is a read-only getter in Node, so plain assignment does not replace it.
const setGlobal = (name, value) =>
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

const bytes = (...values) => Uint8Array.from(values).buffer;

const makeAssertion = () => ({
  id: 'cred-1',
  rawId: bytes(1, 2, 3),
  response: {
    clientDataJSON: bytes(4, 5),
    authenticatorData: bytes(6),
    signature: bytes(251, 255, 254),
  },
});

function installBrowser({ create, get } = {}) {
  const credentials = {
    create: mock.fn(create ?? (async () => ({ id: 'cred-1', rawId: bytes(1, 2, 3) }))),
    get: mock.fn(get ?? (async () => makeAssertion())),
  };
  setGlobal('window', {
    PublicKeyCredential: { isUserVerifyingPlatformAuthenticatorAvailable: async () => true },
    location: { hostname: 'pay.example.com' },
    crypto: globalThis.crypto,
  });
  setGlobal('navigator', { credentials });
  return credentials;
}

beforeEach(() => {
  const store = new Map();
  setGlobal('localStorage', {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  });
});

afterEach(() => {
  mock.restoreAll();
  for (const name of GLOBALS) {
    if (original[name]) Object.defineProperty(globalThis, name, original[name]);
    else delete globalThis[name];
  }
});

function makeTx(keypair) {
  return new TransactionBuilder(new Account(keypair.publicKey(), '1'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.payment({ destination: keypair.publicKey(), asset: Asset.native(), amount: '1' }),
    )
    .setTimeout(30)
    .build();
}

function assertSignedBy(signedTxXdr, keypair) {
  const signed = TransactionBuilder.fromXDR(signedTxXdr, Networks.TESTNET);
  assert.equal(signed.signatures.length, 1);
  assert.ok(keypair.verify(signed.hash(), signed.signatures[0].signature));
}

test('base64url encoding is URL safe, unpadded and reversible', () => {
  assert.equal(bufferToBase64Url(bytes(251, 255, 254)), '-__-');
  for (let length = 0; length <= 4; length += 1) {
    const input = Uint8Array.from({ length }, (_, i) => 250 + i);
    const encoded = bufferToBase64Url(input);
    assert.doesNotMatch(encoded, /[+/=]/);
    assert.deepEqual(base64UrlToBuffer(encoded), input);
  }
});

test('passkeys are supported only with the full WebAuthn API', () => {
  delete globalThis.window;
  assert.equal(isPasskeySupported(), false);

  installBrowser();
  assert.equal(isPasskeySupported(), true);

  delete globalThis.window.PublicKeyCredential;
  assert.equal(isPasskeySupported(), false);
});

test('isSmartAccountDeployed treats a lookup failure as not deployed', async () => {
  assert.equal(await isSmartAccountDeployed({ getAccount: async () => ({ id: 'G' }) }, 'G'), true);
  const missing = { getAccount: async () => { throw new Error('not found'); } };
  assert.equal(await isSmartAccountDeployed(missing, 'G'), false);
});

test('ensureSmartAccountDeployed skips friendbot for an existing account', async () => {
  const fetchMock = mock.method(globalThis, 'fetch', async () => ({ ok: false }));
  const server = { getAccount: async () => ({ id: 'G' }) };

  assert.deepEqual(await ensureSmartAccountDeployed({ server, address: 'G' }), {
    deployed: true,
    created: false,
  });
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('ensureSmartAccountDeployed reports failure when friendbot refuses or is unreachable', async () => {
  const server = { getAccount: async () => { throw new Error('not found'); } };
  const failed = { deployed: false, created: false };

  const fetchMock = mock.method(globalThis, 'fetch', async () => ({ ok: false }));
  assert.deepEqual(await ensureSmartAccountDeployed({ server, address: 'G A' }), failed);
  assert.match(fetchMock.mock.calls[0].arguments[0], /addr=G%20A$/);

  mock.method(console, 'warn', () => {});
  fetchMock.mock.mockImplementation(async () => { throw new Error('offline'); });
  assert.deepEqual(await ensureSmartAccountDeployed({ server, address: 'G' }), failed);
});

test('formatSep0043Signature encodes every assertion field', () => {
  assert.equal(formatSep0043Signature(null), null);
  assert.deepEqual(formatSep0043Signature(makeAssertion()), {
    format: 'sep-0043:webauthn',
    credentialId: 'cred-1',
    authenticatorData: 'Bg',
    clientDataJSON: 'BAU',
    signature: '-__-',
    rawId: 'AQID',
  });
});

test('connector refuses to run without WebAuthn', async () => {
  delete globalThis.window;
  const connector = new PasskeyConnector();
  await assert.rejects(connector.register(), /not supported/);
  await assert.rejects(connector.authenticate(), /not supported/);
  await assert.rejects(authenticateOrRegisterPasskey(), /not supported/);
});

test('the first visit registers a passkey and the next one reuses its account', async () => {
  const credentials = installBrowser();

  const first = await authenticateOrRegisterPasskey({ userName: 'Ada' });
  assert.equal(first.isNew, true);
  const { publicKey } = credentials.create.mock.calls[0].arguments[0];
  assert.equal(publicKey.rp.id, 'pay.example.com');
  assert.equal(publicKey.user.name, 'Ada');
  assert.equal(publicKey.authenticatorSelection.userVerification, 'required');

  const second = await authenticateOrRegisterPasskey();
  assert.equal(second.isNew, false);
  assert.equal(second.address, first.address);
  assert.equal(second.credentialId, 'cred-1');
  assert.equal(second.sep0043Auth.credentialId, 'cred-1');
  assert.equal(credentials.create.mock.callCount(), 1);
  assert.equal(credentials.get.mock.callCount(), 1);
});

test('a dismissed registration or authentication prompt is reported as cancelled', async () => {
  installBrowser({ create: async () => null, get: async () => null });
  const connector = new PasskeyConnector();
  await assert.rejects(connector.register(), /creation was cancelled/);
  await assert.rejects(connector.authenticate(), /authentication was cancelled/);
});

test('adapter signs without a prompt when WebAuthn is unavailable', async () => {
  delete globalThis.window;
  const keypair = Keypair.random();
  const adapter = new PasskeyWalletAdapter(keypair);

  assert.deepEqual(await adapter.getAddress(), { address: keypair.publicKey() });
  const { signedTxXdr, sep0043Auth } = await adapter.signTransaction(makeTx(keypair).toXDR());
  assertSignedBy(signedTxXdr, keypair);
  assert.equal(sep0043Auth, null);
});

test('adapter uses the transaction hash as the WebAuthn challenge', async () => {
  const credentials = installBrowser();
  const keypair = Keypair.random();
  const tx = makeTx(keypair);

  const { signedTxXdr, sep0043Auth } = await new PasskeyWalletAdapter(keypair).signTransaction(tx.toXDR());

  const { challenge } = credentials.get.mock.calls[0].arguments[0].publicKey;
  assert.deepEqual(Buffer.from(challenge), Buffer.from(tx.hash()));
  assertSignedBy(signedTxXdr, keypair);
  assert.equal(sep0043Auth.format, 'sep-0043:webauthn');
});

test('adapter does not sign when the biometric prompt is cancelled or fails', async () => {
  const keypair = Keypair.random();
  const xdr = makeTx(keypair).toXDR();
  const adapter = new PasskeyWalletAdapter(keypair);

  installBrowser({
    get: async () => { throw Object.assign(new Error('denied'), { name: 'NotAllowedError' }); },
  });
  await assert.rejects(adapter.signTransaction(xdr), { message: 'Biometric authentication was cancelled.' });

  installBrowser({ get: async () => { throw new Error('hardware fault'); } });
  await assert.rejects(adapter.signTransaction(xdr), { message: 'hardware fault' });
});
