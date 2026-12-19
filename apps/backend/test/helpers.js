import { generateApiKey } from '../apiKeys.js';
import { TransactionBuilder } from '@stellar/stellar-sdk';
import { issueChallenge } from '../wallet-proof.js';

// Builds a valid API key plus the api_keys row (with joined merchant) the auth lookup returns
export const makeApiKey = ({ merchantId, walletAddress, environment = 'test', ...overrides }) => {
  const { secret, prefix, hash } = generateApiKey(environment);
  const row = {
    id: '9c3e1b52-7d4a-4f8e-b1a2-c3d4e5f60718',
    merchant_id: merchantId,
    name: 'Test key',
    key_prefix: prefix,
    key_hash: hash,
    environment,
    // Recent, so the throttled last_used_at write does not fire and disturb mock call assertions
    last_used_at: new Date().toISOString(),
    revoked_at: null,
    merchants: { id: merchantId, name: 'Acme', wallet_address: walletAddress },
    ...overrides,
  };
  return { secret, header: `Bearer ${secret}`, row };
};

// Wraps a hand-rolled Supabase mock so the API key lookup resolves to `row`.
// Every other table is delegated to the original mock unchanged.
export const withApiKeyRow = (supabase, row) => {
  const keyQuery = {};
  for (const name of ['select', 'eq', 'update']) keyQuery[name] = () => keyQuery;
  keyQuery.maybeSingle = async () => ({ data: row, error: null });
  keyQuery.then = (resolve) => resolve({ data: null, error: null });
  return new Proxy(supabase, {
    get(target, prop, receiver) {
      if (prop === 'from') {
        return (table) => (table === 'api_keys' ? keyQuery : target.from(table));
      }
      return Reflect.get(target, prop, receiver);
    },
  });
};

// Signs a subscription challenge the way a checkout wallet does (#411)
export const signChallenge = (keypair, { challenge_id, transaction, network_passphrase }) => {
  const tx = TransactionBuilder.fromXDR(transaction, network_passphrase);
  tx.sign(keypair);
  return { challenge_id, signed_transaction: tx.toXDR() };
};

// For suites that mock Supabase by hand: issues a challenge, signs it, and returns the
// proof with the stored row their challenge lookup should resolve to.
export const makeWalletProof = async (keypair, planId) => {
  let row;
  const supabase = { from: () => ({ insert: async (inserted) => { row = inserted; return { error: null }; } }) };
  const challenge = await issueChallenge(supabase, { wallet: keypair.publicKey(), planId });
  return { proof: signChallenge(keypair, challenge), row };
};
