import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { Keypair } from '@stellar/stellar-sdk';
import app from '../index.js';
import { makeApiKey } from './helpers.js';
import { validateGraphqlQuery } from '../graphql.js';

const merchantId = '7f8b9a10-b2c3-4d5e-a6f7-112233445566';
const planId = 'e0b8e99b-5136-4d1d-9351-91a5db4fb056';
const subId = '4a7f2e18-6c51-41b9-9cf3-90d1bf379b32';
const otherId = '00000000-0000-4000-8000-000000000000';
const wallet = Keypair.random();
let key, supabase, queries, walletChallenges, sessions;

beforeEach(() => {
  key = makeApiKey({ merchantId, walletAddress: wallet.publicKey() }); queries = []; walletChallenges = []; sessions = [];
  const merchantRow = { id: merchantId, name: 'Merchant', wallet_address: wallet.publicKey(), created_at: '2026-01-01T00:00:00.000Z' };
  supabase = { from: vi.fn((table) => {
    const query = { table, filters: [], action: 'select', payload: null }; queries.push(query);
    const chain = {};
    for (const method of ['select', 'eq', 'in', 'is', 'gt', 'lt', 'order', 'range', 'limit']) {
      chain[method] = vi.fn((...args) => { query.filters.push([method, ...args]); return chain; });
    }
    for (const method of ['insert', 'upsert', 'update']) {
      chain[method] = vi.fn((payload) => { query.action = method; query.payload = payload; return chain; });
    }
    chain.delete = vi.fn(() => { query.action = 'delete'; return chain; });
    const rows = () => table === 'merchants' ? [merchantRow] :
      table === 'wallet_auth_challenges' ? walletChallenges :
      table === 'merchant_sessions' ? sessions :
      table === 'plans' ? [{ id: planId, merchant_id: merchantId, name: 'Pro', usdc_amount: '290000000', interval_seconds: 2592000 }] :
      table === 'subscriptions' ? [subId, '4a7f2e18-6c51-41b9-9cf3-90d1bf379b33'].map((id) => ({ id, plan_id: planId, status: 'past_due', customer_wallet_address: wallet.publicKey(), next_billing_date: '2026-11-01' })) : [];
    const matches = (row) => query.filters.every(([method, column, value]) => {
      if (method === 'eq') return row[column] === value;
      if (method === 'is') return row[column] === value;
      if (method === 'gt') return new Date(row[column]).getTime() > new Date(value).getTime();
      if (method === 'lt') return new Date(row[column]).getTime() < new Date(value).getTime();
      if (method === 'in') return value.includes(row[column]);
      return true;
    });
    const result = () => {
      if (query.action === 'insert' || query.action === 'upsert') {
        const inserted = Array.isArray(query.payload) ? query.payload : [query.payload];
        for (const value of inserted) {
          if (table === 'wallet_auth_challenges') walletChallenges.push(value);
          else if (table === 'merchant_sessions') sessions.push(value);
          else if (table === 'merchants') Object.assign(merchantRow, value);
        }
        if (table === 'merchants') return { data: [merchantRow], count: 1, error: null };
        return { data: inserted, count: inserted.length, error: null };
      }
      const currentRows = rows();
      const filtered = currentRows.filter(matches);
      if (query.action === 'update') {
        filtered.forEach((row) => Object.assign(row, query.payload));
        return { data: filtered, count: filtered.length, error: null };
      }
      if (query.action === 'delete') {
        for (const row of filtered) currentRows.splice(currentRows.indexOf(row), 1);
        return { data: filtered, count: filtered.length, error: null };
      }
      let data = filtered;
      if (table === 'merchant_sessions') data = data.map((session) => ({
        ...session,
        merchants: merchantRow,
      }));
      return { data, count: data.length, error: null };
    };
    chain.then = (resolve, reject) => Promise.resolve(result()).then(resolve, reject);
    chain.maybeSingle = async () => table === 'api_keys' ? { data: key.row } : { data: result().data[0] || null, error: null };
    chain.single = async () => ({ data: result().data[0] || null, error: null });
    return chain;
  }), rpc: vi.fn(async (name) => ({ data: name === 'merchant_analytics' ? { activeSubscribers: 2, settledPayments: 4, settledAmount: '123000000' } : [] })) };
  app.locals.supabase = supabase;
  app.locals.rateLimiters.ip.reset(); app.locals.rateLimiters.apiKey.reset();
});
afterAll(async () => { await app.locals.graphqlServer.stop(); });
const gql = (query, variables, auth = key.header) => request(app).post('/graphql').set('Authorization', auth).send({ query, variables });

describe('Federated merchant analytics API', () => {
  it('rejects excessive GraphQL depth and complexity before execution', () => {
    expect(() => validateGraphqlQuery('{ merchant(id: "7f8b9a10-b2c3-4d5e-a6f7-112233445566") { plans { merchant { plans { merchant { plans { merchant { plans { name } } } } } } } } }'))
      .toThrow(/depth exceeds maximum|depth/);
    expect(() => validateGraphqlQuery('{ subscribers { nodes { plan { merchant { subscriptions { nodes { payments(pagination: { limit: 100 }) { id } } } } } } } }'))
      .toThrow(/complexity.*exceeds maximum/);
  });
  it('allows a higher GraphQL budget for an internal service token', () => {
    const source = '{ subscribers { nodes { plan { merchant { subscriptions { nodes { payments { id } } } } } } } }';
    expect(validateGraphqlQuery(source, { internalService: true }).cost).toBeGreaterThan(0);
  });
  it('requires a verified merchant identity', async () => {
    const response = await request(app).post('/graphql').send({ query: '{ subscribers { total } }' });
    expect(response.status).toBe(401);
  });
  it('serves nested merchant/subscriber/plan queries with one batched plan lookup', async () => {
    const result = await gql('query($id: ID!) { merchant(id: $id) { name subscriptions { nodes { id plan { name merchant { id } } payments { id } } total } } }', { id: merchantId });
    expect(result.body.errors).toBeUndefined();
    expect(result.body.data.merchant.subscriptions.nodes).toHaveLength(2);
    expect(queries.filter((q) => q.table === 'plans')).toHaveLength(1);
    expect(supabase.rpc).toHaveBeenCalledWith('graphql_subscription_payments', expect.objectContaining({ p_merchant_id: merchantId, p_requests: expect.any(Array) }));
    expect(supabase.rpc.mock.calls[0][1].p_requests).toHaveLength(2);
    expect(queries.find((q) => q.table === 'subscriptions').filters).toContainEqual(['eq', 'plans.merchant_id', merchantId]);
  });
  it('filters and bounds pagination at the database, with stable ordering', async () => {
    const result = await gql('{ subscribers(filter: { status: "past_due" }, pagination: { limit: 10, offset: 20 }) { total limit offset nodes { status } } }');
    expect(result.body.errors).toBeUndefined();
    expect(result.body.data.subscribers).toMatchObject({ limit: 10, offset: 20 });
    expect(queries.find((q) => q.table === 'subscriptions').filters).toEqual(expect.arrayContaining([
      ['range', 20, 29], ['eq', 'status', 'past_due'], ['order', 'id'],
    ]));
    expect((await gql('{ subscribers(pagination: { limit: 101 }) { total } }')).body.errors[0].extensions.code).toBe('BAD_USER_INPUT');
  });
  it('isolates merchants in direct queries and federation entity references', async () => {
    expect((await gql('query($id: ID!) { merchant(id: $id) { name } }', { id: otherId })).body.data.merchant).toBeNull();
    const result = await gql('query($refs: [_Any!]!) { _entities(representations: $refs) { ... on Merchant { id } } }', { refs: [{ __typename: 'Merchant', id: otherId }] });
    expect(result.body.errors).toBeUndefined(); expect(result.body.data._entities).toEqual([null]);
    const service = await gql('{ _service { sdl } }');
    expect(service.body.data._service.sdl).toContain('@key');
  });
  it('never shares DataLoader caches between requests', async () => {
    await gql('query($id: ID!) { merchant(id: $id) { name } }', { id: merchantId });
    await gql('query($id: ID!) { merchant(id: $id) { name } }', { id: merchantId });
    expect(queries.filter((q) => q.table === 'merchants')).toHaveLength(2);
  });
  it('also caches repeated nested merchant collections instead of querying once per subscriber', async () => {
    const result = await gql('{ subscribers { nodes { plan { merchant { plans { name } payrollSplits { amount } subscriptions { total } } } } } }');
    expect(result.body.errors).toBeUndefined();
    expect(queries.filter((q) => q.table === 'plans')).toHaveLength(2); // one ID batch, one collection page
    expect(queries.filter((q) => q.table === 'tax_transactions')).toHaveLength(1);
    expect(queries.filter((q) => q.table === 'subscriptions')).toHaveLength(1);
  });
  it('aggregates time-bounded analytics in the database', async () => {
    const response = await gql('{ analytics(timeframe: { from: "2026-10-01", to: "2026-11-01" }) { activeSubscribers settledPayments settledAmount } }');
    expect(response.body.errors).toBeUndefined();
    expect(response.body.data.analytics.settledAmount).toBe('123000000');
    expect(supabase.rpc).toHaveBeenCalledWith('merchant_analytics', { p_merchant_id: merchantId, p_from: '2026-10-01T00:00:00.000Z', p_to: '2026-11-01T00:00:00.000Z' });
    expect((await gql('{ analytics(timeframe: { from: "invalid", to: "2026-11-01" }) { settledPayments } }')).body.errors[0].extensions.code).toBe('BAD_USER_INPUT');
  });
  it('creates a merchant session from a signed Stellar wallet challenge and rejects challenge replay', async () => {
    const challenge = await request(app).post('/auth/wallet/challenge').send({ address: wallet.publicKey() });
    const signature = Buffer.from(wallet.signMessage(challenge.body.message)).toString('base64');
    const verified = await request(app).post('/auth/wallet/verify')
      .send({ nonce: challenge.body.nonce, signature });
    expect(verified.status).toBe(200);
    expect(verified.body.user.id).toBe(merchantId);
    expect(verified.body.token).toMatch(/^oms_[0-9a-f]{64}$/);
    const response = await gql('{ subscribers { total } }', null, `Bearer ${verified.body.token}`);
    expect(response.body.errors).toBeUndefined(); expect(response.status).toBe(200);
    expect((await request(app).post('/auth/wallet/verify')
      .send({ nonce: challenge.body.nonce, signature })).status).toBe(401);
  });
  it('rejects a wallet challenge signed by another key or used after expiry', async () => {
    const challenge = await request(app).post('/auth/wallet/challenge').send({ address: wallet.publicKey() });
    const forged = Buffer.from(Keypair.random().signMessage(challenge.body.message)).toString('base64');
    expect((await request(app).post('/auth/wallet/verify')
      .send({ nonce: challenge.body.nonce, signature: forged })).status).toBe(401);
    const expiring = await request(app).post('/auth/wallet/challenge').send({ address: wallet.publicKey() });
    walletChallenges.find((row) => row.nonce === expiring.body.nonce).expires_at = new Date(Date.now() - 1000).toISOString();
    const signature = Buffer.from(wallet.signMessage(expiring.body.message)).toString('base64');
    expect((await request(app).post('/auth/wallet/verify')
      .send({ nonce: expiring.body.nonce, signature })).status).toBe(401);
  });
});
