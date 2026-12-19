import assert from 'node:assert/strict';
import test from 'node:test';
import { Networks } from '@stellar/stellar-sdk';
import { assetKey, authorizeSwapPlan, fetchPayWithBalances, fetchSwapQuote, fromStroops, payWithAssetsFor, toStroops } from '../src/swap.js';

const [xlm, usdc] = payWithAssetsFor(Networks.TESTNET);
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

test('converts between decimals and stroops exactly', () => {
  assert.equal(toStroops('12.3456789'), 123456789n);
  assert.equal(toStroops('0.1'), 1000000n);
  assert.equal(fromStroops(123456789n), '12.3456789');
  assert.equal(assetKey(xlm), 'native');
  assert.equal(assetKey(usdc), `USDC:${usdc.issuer}`);
});

test('lists only assets the wallet can spend', async () => {
  const load = (response) => fetchPayWithBalances({ horizonUrl: 'h', address: 'G', assets: [xlm, usdc], fetchImpl: async () => response });
  const balances = await load(reply({ balances: [
    { asset_type: 'native', balance: '5.0' },
    { asset_code: 'USDC', asset_issuer: usdc.issuer, balance: '0.0000000' },
  ] }));
  assert.deepEqual(balances.map((asset) => asset.code), ['XLM']);
  assert.deepEqual(await load(reply({}, 404)), []);
  await assert.rejects(load(reply({}, 500)), /balances/);
});

const quote = (records) => fetchSwapQuote({
  horizonUrl: 'h', sourceAsset: xlm, destAsset: usdc, destAmount: '10.0000000', slippagePct: 1,
  fetchImpl: async (url) => reply({ _embedded: { records: records(url.includes('destination_amount=1.0000000')) } }),
});

test('quotes the cheapest path with price impact and a slippage cap', async () => {
  const result = await quote((mid) => (mid ? [{ source_amount: '2.0' }] : [{ source_amount: '30.0' }, { source_amount: '22.0' }]));
  assert.equal(result.sourceAmount, '22.0000000');
  assert.equal(result.maxInputStroops, 222200000n);
  assert.ok(Math.abs(result.priceImpactPct - 10) < 1e-9);
});

test('returns null without a path and refuses a missing router', async () => {
  assert.equal(await quote(() => []), null);
  await assert.rejects(authorizeSwapPlan({}), /swap router/);
});
