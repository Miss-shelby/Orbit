import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import app from '../index.js';
import { signChallenge } from './helpers.js';

const planId = 'e0b8e99b-5136-4d1d-9351-91a5db4fb056';
const otherPlanId = '11111111-5136-4d1d-9351-91a5db4fb056';
const alice = Keypair.random();
const mallory = Keypair.random();

// Applies predicates for real, so wallet binding, expiry and single use are exercised
const fakeSupabase = () => {
  const rows = {
    customer_portal_challenges: [],
    plans: [planId, otherPlanId].map((id) => ({ id, merchant_id: 'm1', currency: 'USDC', usdc_amount: 100 })),
    subscriptions: [],
    audit_logs: [],
    webhooks: [],
  };
  const from = (table) => {
    const predicates = [];
    let updates = null;
    let inserted = null;
    const run = () => {
      if (inserted) return inserted;
      const matches = (rows[table] ?? []).filter((row) => predicates.every((test) => test(row)));
      if (updates) matches.forEach((row) => Object.assign(row, updates));
      return matches.map((row) => ({ ...row }));
    };
    const one = async () => ({ data: run()[0] ?? null, error: null });
    const query = {
      select: () => query, order: () => query, limit: () => query, contains: () => query,
      eq: (key, value) => { predicates.push((row) => row[key] === value); return query; },
      is: (key, value) => { predicates.push((row) => (row[key] ?? null) === value); return query; },
      gt: (key, value) => { predicates.push((row) => row[key] > value); return query; },
      insert: (value) => {
        inserted = [value].flat().map((row) => ({ id: `row-${rows[table]?.length}`, ...row }));
        (rows[table] ??= []).push(...inserted);
        return query;
      },
      update: (value) => { updates = value; return query; },
      single: one, maybeSingle: one,
      then: (resolve, reject) => Promise.resolve({ data: run(), error: null }).then(resolve, reject),
    };
    return query;
  };
  return { rows, from, rpc: vi.fn(async () => ({ data: null, error: { code: 'P7501' } })) };
};

const challengeFor = async (keypair, plan = planId) => {
  const res = await request(app).post('/subscriptions/challenge')
    .send({ plan_id: plan, customer_wallet_address: keypair.publicKey() });
  expect(res.status).toBe(201);
  return res.body;
};

const subscribe = (proof, { wallet = alice, plan = planId, ...extra } = {}) =>
  request(app).post('/subscriptions').send({
    plan_id: plan, customer_wallet_address: wallet.publicKey(), wallet_proof: proof, ...extra,
  });

describe('POST /subscriptions wallet proof and rate limits (#411)', () => {
  let supabase;

  beforeEach(() => {
    supabase = app.locals.supabase = fakeSupabase();
    app.locals.rateLimiters.ip.reset(); // one store backs every limiter
  });
  afterEach(() => { delete app.locals.supabase; });

  const expectRejected = async (pending) => {
    const res = await pending;
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('wallet_proof_required');
    expect(supabase.rows.subscriptions).toHaveLength(0);
  };

  it('creates the subscription with a valid proof', async () => {
    const res = await subscribe(signChallenge(alice, await challengeFor(alice)));
    expect(res.status).toBe(201);
    expect(supabase.rows.subscriptions).toMatchObject([{ plan_id: planId, customer_wallet_address: alice.publicKey() }]);
  });

  it('issues a transaction that can never be submitted', async () => {
    const { transaction, network_passphrase } = await challengeFor(alice);
    expect(TransactionBuilder.fromXDR(transaction, network_passphrase).sequence).toBe('0');
  });

  it('rejects a missing or malformed proof', async () => {
    await expectRejected(subscribe(undefined));
    await expectRejected(subscribe('nope'));
    await expectRejected(subscribe({ challenge_id: 'x', signed_transaction: 'y' }));
  });

  it('rejects an unsigned challenge and one signed by another wallet', async () => {
    const challenge = await challengeFor(alice);
    await expectRejected(subscribe({ challenge_id: challenge.challenge_id, signed_transaction: challenge.transaction }));
    await expectRejected(subscribe(signChallenge(mallory, challenge)));
  });

  it('rejects a proof issued to a different wallet or plan', async () => {
    await expectRejected(subscribe(signChallenge(mallory, await challengeFor(mallory))));
    await expectRejected(subscribe(signChallenge(alice, await challengeFor(alice, otherPlanId))));
  });

  it('rejects a signature over a transaction other than the stored challenge', async () => {
    const first = await challengeFor(alice);
    const second = await challengeFor(alice);
    const proof = signChallenge(alice, second);
    await expectRejected(subscribe({ ...proof, challenge_id: first.challenge_id }));
  });

  it('rejects an expired challenge', async () => {
    const proof = signChallenge(alice, await challengeFor(alice));
    supabase.rows.customer_portal_challenges[0].expires_at = new Date(Date.now() - 1000).toISOString();
    await expectRejected(subscribe(proof));
  });

  it('accepts a proof only once', async () => {
    const proof = signChallenge(alice, await challengeFor(alice));
    expect((await subscribe(proof)).status).toBe(201);
    expect((await subscribe(proof)).status).toBe(401);
  });

  it('returns 429 to repeated requests from one IP, whatever X-Forwarded-For says', async () => {
    const statuses = [];
    for (let i = 0; i < 21; i++) {
      statuses.push((await subscribe(undefined).set('X-Forwarded-For', `10.0.0.${i}`)).status);
    }
    expect(statuses.slice(0, 20).every((status) => status === 401)).toBe(true);
    expect(statuses[20]).toBe(429);
  });

  it('blocks coupon lookups after repeated failures but still allows plain subscriptions', async () => {
    const validate = () => request(app).post('/api/promo/validate').send({ plan_id: planId, code: 'GUESS' });
    for (let i = 0; i < 9; i++) expect((await validate()).status).toBe(422);
    const tryCoupon = async () => subscribe(signChallenge(alice, await challengeFor(alice)), { coupon_code: 'GUESS' });
    expect((await tryCoupon()).status).toBe(422); // both routes share one allowance

    const blocked = await tryCoupon();
    expect(blocked.status).toBe(429);
    expect(blocked.headers['retry-after']).toBe('900');
    expect((await validate()).status).toBe(429);
    expect(supabase.rpc).toHaveBeenCalledTimes(1);
    expect((await subscribe(signChallenge(alice, await challengeFor(alice)))).status).toBe(201);
  });
});
