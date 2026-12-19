import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createRequire } from 'node:module';
import { createFakeSupabase } from './fakeSupabase.js';

const require = createRequire(import.meta.url);
const {
  createPriceScheduleSchema,
  daysUntil,
  isWithinNoticeWindow,
  buildReauthorizationUrl,
  authorizePriceChange,
  registerPriceIndexationRoutes,
} = require('../price-indexation.js');

function buildApp(supabase, { authed = true } = {}) {
  const app = express();
  app.use(express.json());
  const authenticateMerchant = (req, res, next) => {
    if (!authed) return res.status(401).json({ error: 'Unauthorized' });
    req.merchant = { id: 'merch-1' };
    next();
  };
  registerPriceIndexationRoutes(app, () => supabase, authenticateMerchant);
  return app;
}

describe('price-indexation', () => {
  it('validates schedule schema, notice windows, and reauthorization URLs', () => {
    const future = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
    expect(daysUntil(future)).toBeGreaterThanOrEqual(9);
    expect(
      isWithinNoticeWindow({
        status: 'scheduled',
        effective_date: future,
        advance_notice_days: 30,
      }),
    ).toBe(true);
    expect(
      buildReauthorizationUrl('sub-1', 'tok-123', { frontendUrl: 'https://app.orbit.xyz' }),
    ).toContain('tok-123');

    const bad = createPriceScheduleSchema.safeParse({
      effective_date: 'not-a-date',
      new_usdc_amount: -5,
    });
    expect(bad.success).toBe(false);
  });

  it('handles authorizePriceChange for missing/expired/valid tokens', async () => {
    const supabase = createFakeSupabase({
      plan_price_reauthorizations: [
        {
          id: 'r1',
          token: 'valid-tok',
          subscription_id: 'sub-1',
          schedule_id: 'sched-1',
          status: 'pending',
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          plan_price_schedules: { id: 'sched-1', plan_id: 'plan-1', new_usdc_amount: 2000000 },
        },
        {
          id: 'r2',
          token: 'expired-tok',
          subscription_id: 'sub-1',
          schedule_id: 'sched-1',
          status: 'pending',
          expires_at: new Date(Date.now() - 60_000).toISOString(),
          plan_price_schedules: { id: 'sched-1', plan_id: 'plan-1', new_usdc_amount: 2000000 },
        },
      ],
      plans: [{ id: 'plan-1', merchant_id: 'merch-1', currency: 'USDC', interval_seconds: 2592000 }],
      audit_logs: [],
    });

    const missing = await authorizePriceChange(supabase, 'nope');
    expect(missing.status).toBe(404);

    const expired = await authorizePriceChange(supabase, 'expired-tok');
    expect(expired.status).toBe(410);

    const ok = await authorizePriceChange(supabase, 'valid-tok');
    expect(ok.status).toBe(200);
  });

  it('enforces auth and validation on price schedule routes', async () => {
    const supabase = createFakeSupabase({
      plans: [{ id: 'plan-1', merchant_id: 'merch-1', usdc_amount: 1000000 }],
      plan_price_schedules: [],
      price_reauthorizations: [],
      audit_logs: [],
    });

    const unauthApp = buildApp(supabase, { authed: false });
    expect(
      (await request(unauthApp).post('/plans/plan-1/price-schedules').send({})).status,
    ).toBe(401);

    const app = buildApp(supabase);
    const badRes = await request(app)
      .post('/plans/plan-1/price-schedules')
      .send({ effective_date: 'invalid', new_usdc_amount: 0 });
    expect(badRes.status).toBe(400);

    const okRes = await request(app)
      .post('/plans/plan-1/price-schedules')
      .send({
        effective_date: new Date(Date.now() + 45 * 86400 * 1000).toISOString(),
        new_usdc_amount: 1500000,
        advance_notice_days: 30,
      });
    expect(okRes.status).toBe(201);

    const publicAuth = await request(app).post('/price-reauthorizations/missing/authorize');
    expect(publicAuth.status).toBe(404);
  });
});
