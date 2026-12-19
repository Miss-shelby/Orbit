import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { Keypair } from '@stellar/stellar-sdk';
import { createRequire } from 'node:module';
import { createFakeSupabase } from './fakeSupabase.js';

const require = createRequire(import.meta.url);
const {
  generateUserDek,
  encryptDek,
  decryptDek,
  encryptPii,
  decryptPii,
  computeSubjectHash,
  computePseudonym,
  getOrCreateUserDek,
  destroyUserDek,
  signCertificate,
  executeErasureRequest,
  registerPrivacyRoutes,
} = require('../privacy.js');

function withCatchableSupabase(seed) {
  const base = createFakeSupabase(seed);
  const wrapBuilder = (builder) =>
    new Proxy(builder, {
      get(target, prop, receiver) {
        if (prop === 'catch') {
          return (onRejected) => Promise.resolve().then(() => target).catch(onRejected);
        }
        const val = Reflect.get(target, prop, receiver);
        if (typeof val === 'function') {
          return (...args) => {
            const res = val.apply(target, args);
            if (res && typeof res.then === 'function') {
              return wrapBuilder(res);
            }
            return res;
          };
        }
        return val;
      },
    });
  return {
    tables: base.tables,
    from: (table) => wrapBuilder(base.from(table)),
  };
}

describe('privacy', () => {
  const origMaster = process.env.PRIVACY_MASTER_KEY;
  const origSign = process.env.PRIVACY_COMPLIANCE_SIGNING_SECRET;

  beforeEach(() => {
    process.env.PRIVACY_MASTER_KEY = 'test-master-kek-secret-key-only';
    process.env.PRIVACY_COMPLIANCE_SIGNING_SECRET = 'test-compliance-signing-secret';
  });

  afterEach(() => {
    if (origMaster === undefined) delete process.env.PRIVACY_MASTER_KEY;
    else process.env.PRIVACY_MASTER_KEY = origMaster;
    if (origSign === undefined) delete process.env.PRIVACY_COMPLIANCE_SIGNING_SECRET;
    else process.env.PRIVACY_COMPLIANCE_SIGNING_SECRET = origSign;
  });

  it('encryptPii / decryptPii round-trips and fails cleanly with wrong key or tampered data', () => {
    const dek = generateUserDek();
    const wrongDek = generateUserDek();
    const sealed = encryptPii('alice@example.com', dek);

    expect(decryptPii(sealed, dek)).toBe('alice@example.com');
    expect(decryptPii(sealed, wrongDek)).toBeNull();

    const parsed = JSON.parse(sealed);
    const tamperedCipher = Buffer.from(parsed.c, 'base64');
    tamperedCipher[0] ^= 0xff;
    parsed.c = tamperedCipher.toString('base64');
    expect(decryptPii(JSON.stringify(parsed), dek)).toBeNull();
    expect(decryptPii(null, dek)).toBeNull();
    expect(encryptPii('', dek)).toBeNull();
  });

  it('encryptDek / decryptDek round-trips with master key and throws on wrong/missing key', () => {
    const dek = generateUserDek();
    const master = crypto.createHash('sha256').update('test-master-key').digest();
    const wrongMaster = crypto.createHash('sha256').update('wrong-master-key').digest();

    const wrapped = encryptDek(dek, master);
    expect(decryptDek(wrapped.encryptedDek, wrapped.iv, wrapped.authTag, master)).toEqual(dek);

    expect(() =>
      decryptDek(wrapped.encryptedDek, wrapped.iv, wrapped.authTag, wrongMaster),
    ).toThrow();
    expect(() =>
      decryptDek(wrapped.encryptedDek, wrapped.iv, wrapped.authTag, null),
    ).toThrow();
  });

  it('destroyUserDek shreds the stored DEK so earlier ciphertext cannot be unlocked', async () => {
    const supabase = withCatchableSupabase({ user_encryption_keys: [] });
    const merchantId = 'merch-1';
    const wallet = Keypair.random().publicKey();

    const dek = await getOrCreateUserDek(supabase, merchantId, wallet);
    expect(Buffer.isBuffer(dek)).toBe(true);
    const sealed = encryptPii('secret-pii', dek);
    expect(decryptPii(sealed, dek)).toBe('secret-pii');

    await destroyUserDek(supabase, merchantId, wallet);

    const afterDestroy = await getOrCreateUserDek(supabase, merchantId, wallet);
    expect(afterDestroy).toBeNull();
    const row = supabase.tables.user_encryption_keys[0];
    expect(row.status).toBe('shredded');
    expect(row.encrypted_dek).toBeNull();
  });

  it('executeErasureRequest shreds DEK, anonymizes records, signs certificate, and replays idempotently', async () => {
    const merchantId = 'merch-1';
    const wallet = Keypair.random().publicKey();
    const supabase = withCatchableSupabase({
      user_encryption_keys: [],
      subscriptions: [
        {
          id: 'sub-1',
          customer_wallet_address: wallet,
          status: 'active',
          metadata: { email: 'alice@example.com' },
          plans: { merchant_id: merchantId },
        },
      ],
      audit_logs: [
        {
          id: 'log-1',
          merchant_id: merchantId,
          actor_address: wallet,
          ip_address: '10.0.0.1',
          changes_before: { email: 'alice@example.com' },
          changes_after: { email: 'alice2@example.com' },
        },
      ],
      payment_transactions: [
        {
          id: 'tx-1',
          merchant_id: merchantId,
          customer_wallet_address: wallet,
          amount: '1000000',
        },
      ],
      compliance_deletion_certificates: [],
    });

    await getOrCreateUserDek(supabase, merchantId, wallet);

    const first = await executeErasureRequest({
      supabase,
      merchantId,
      customerWalletAddress: wallet,
      reason: 'User GDPR request',
    });

    expect(first.idempotent).toBe(false);
    expect(first.certificate.subject_hash).toBe(computeSubjectHash(merchantId, wallet));
    expect(first.certificate.pseudonym).toBe(computePseudonym(merchantId, wallet));
    expect(first.certificate.dek_destroyed).toBe(true);
    expect(first.signature).toBe(signCertificate(first.certificate));

    expect(supabase.tables.subscriptions[0].customer_wallet_address).toBe(first.certificate.pseudonym);
    expect(supabase.tables.subscriptions[0].status).toBe('cancelled');
    expect(supabase.tables.audit_logs[0].ip_address).toBe('0.0.0.0');
    expect(supabase.tables.payment_transactions[0].customer_wallet_address).toBe(
      first.certificate.pseudonym,
    );

    const second = await executeErasureRequest({
      supabase,
      merchantId,
      customerWalletAddress: wallet,
    });
    expect(second.idempotent).toBe(true);
    expect(second.certificate.certificate_id).toBe(first.certificate.certificate_id);
  });

  it('registerPrivacyRoutes enforces auth and validation errors', async () => {
    const supabase = withCatchableSupabase({
      user_encryption_keys: [],
      subscriptions: [],
      audit_logs: [],
      payment_transactions: [],
      compliance_deletion_certificates: [],
    });

    const unauthApp = express();
    unauthApp.use(express.json());
    registerPrivacyRoutes(unauthApp, {
      getPrimarySupabase: () => supabase,
      authenticateMerchant: (_req, res) => res.status(401).json({ error: 'Unauthorized' }),
    });
    const unauthRes = await request(unauthApp)
      .post('/privacy/erasure-request')
      .send({ customer_wallet_address: Keypair.random().publicKey() });
    expect(unauthRes.status).toBe(401);

    const app = express();
    app.use(express.json());
    registerPrivacyRoutes(app, {
      getPrimarySupabase: () => supabase,
      authenticateMerchant: (req, _res, next) => {
        req.merchant = { id: 'merch-1' };
        next();
      },
    });

    const shortRes = await request(app)
      .post('/privacy/erasure-request')
      .send({ customer_wallet_address: 'short' });
    expect(shortRes.status).toBe(400);

    const badGRes = await request(app)
      .post('/privacy/erasure-request')
      .send({ customer_wallet_address: 'G_INVALID_STELLAR_ADDRESS_0000' });
    expect(badGRes.status).toBe(400);

    const validWallet = Keypair.random().publicKey();
    const okRes = await request(app)
      .post('/privacy/erasure-request')
      .send({ customer_wallet_address: validWallet, reason: 'GDPR' });
    expect(okRes.status).toBe(201);
    expect(okRes.body.success).toBe(true);
    expect(okRes.body.signature).toBe(signCertificate(okRes.body.certificate));
  });
});
