import assert from 'node:assert/strict';
import test from 'node:test';
import { Account, BASE_FEE, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { PasskeyWalletAdapter } from '../src/passkey.js';
import { SessionWalletAdapter } from '../src/sessionKey.js';
import { proveWallet } from '../src/walletProof.js';

const keypair = Keypair.random();
const challengeXdr = (sequence) => new TransactionBuilder(new Account(keypair.publicKey(), sequence), {
  fee: BASE_FEE, networkPassphrase: Networks.TESTNET,
}).addOperation(Operation.manageData({ name: 'orbit subscribe', value: 'nonce' })).setTimeout(60).build().toXDR();

const prove = (wallet, reply, calls = []) => proveWallet({
  apiUrl: 'https://api.test', wallet, address: keypair.publicKey(), planId: 'plan-1', networkPassphrase: Networks.TESTNET,
  fetchImpl: async (url, init) => { calls.push([url, JSON.parse(init.body)]); return reply; },
});
const ok = (transaction) => ({ ok: true, json: async () => ({ challenge_id: 'c1', transaction }) });

for (const [name, wallet] of [
  ['passkey', new PasskeyWalletAdapter(keypair)],
  ['session key', new SessionWalletAdapter({ keypair, permissions: { maxSpendUsdc: 5 } })],
]) {
  test(`a ${name} wallet signs the challenge`, async () => {
    const calls = [];
    const proof = await prove(wallet, ok(challengeXdr('-1')), calls);
    assert.deepEqual(calls, [['https://api.test/subscriptions/challenge', { plan_id: 'plan-1', customer_wallet_address: keypair.publicKey() }]]);
    assert.equal(proof.challenge_id, 'c1');
    const signed = TransactionBuilder.fromXDR(proof.signed_transaction, Networks.TESTNET);
    assert.ok(keypair.verify(signed.hash(), signed.signatures[0].signature));
  });
}

test('refuses to sign a transaction that could be submitted', async () => {
  const wallet = { signTransaction: () => assert.fail('must not sign') };
  await assert.rejects(prove(wallet, ok(challengeXdr('41'))), /not safe to sign/);
});

test('surfaces the backend error and a declined signature', async () => {
  await assert.rejects(prove({}, { ok: false, json: async () => ({ error: 'Slow down' }) }), /Slow down/);
  const wallet = { signTransaction: async () => { throw new Error('User declined'); } };
  await assert.rejects(prove(wallet, ok(challengeXdr('-1'))), /User declined/);
});
