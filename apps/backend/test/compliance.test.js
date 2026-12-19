import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createRequire } from 'node:module';
import { createFakeSupabase } from './fakeSupabase.js';

const require = createRequire(import.meta.url);
const { registerComplianceRoutes } = require('../compliance.js');

function buildApp(supabase, { authed = true } = {}) {
  const app = express();
  const authenticateMerchant = (req, res, next) => {
    if (!authed) return res.status(401).json({ error: 'Unauthorized' });
    req.merchant = { id: 'merch-1' };
    next();
  };
  registerComplianceRoutes(app, () => supabase, authenticateMerchant);
  return app;
}

describe('compliance', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const app = buildApp(createFakeSupabase({}), { authed: false });
    const res = await request(app).get('/compliance/tax-export?year=2026');
    expect(res.status).toBe(401);
  });

  it('validates year and format query parameters', async () => {
    const app = buildApp(createFakeSupabase({ tax_transactions: [] }));
    const badYear = await request(app).get('/compliance/tax-export?year=1999');
    expect(badYear.status).toBe(400);

    const badFormat = await request(app).get('/compliance/tax-export?year=2026&format=xml');
    expect(badFormat.status).toBe(400);
  });

  it('exports year-scoped records as JSON and CSV', async () => {
    const base = createFakeSupabase({
      tax_transactions: [
        {
          id: 't1',
          merchant_id: 'merch-1',
          recipient_wallet: 'GW1',
          amount: '100',
          currency: 'USDC',
          tax_type: 'vat',
          created_at: '2026-03-10T00:00:00.000Z',
        },
        {
          id: 't2',
          merchant_id: 'merch-1',
          recipient_wallet: 'GW2',
          amount: '200',
          currency: 'USDC',
          tax_type: 'vat',
          created_at: '2025-12-31T23:59:59.000Z',
        },
      ],
    });
    const supabase = {
      from: (table) => {
        const b = base.from(table);
        b.lt = (col, val) => b.lte(col, val);
        return b;
      },
    };
    const app = buildApp(supabase);

    const jsonRes = await request(app).get('/compliance/tax-export?year=2026');
    expect(jsonRes.status).toBe(200);
    expect(jsonRes.body.year).toBe(2026);
    expect(jsonRes.body.records).toHaveLength(1);

    const csvRes = await request(app).get('/compliance/tax-export?year=2026&format=csv');
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(csvRes.text).toContain('recipient_wallet,amount,currency,tax_type,created_at');
    expect(csvRes.text).toContain('"GW1"');
  });
});
