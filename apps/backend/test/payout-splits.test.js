import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createRequire } from 'node:module';
import { createFakeSupabase } from './fakeSupabase.js';

const require = createRequire(import.meta.url);
const {
  BASIS_POINTS_TOTAL,
  validatePayoutSplits,
  allocatePayoutSplits,
  registerPayoutSplitRoutes,
} = require('../payout-splits.js');

function buildApp(supabase, { authed = true } = {}) {
  const app = express();
  app.use(express.json());
  const authenticateMerchant = (req, res, next) => {
    if (!authed) return res.status(401).json({ error: 'Unauthorized' });
    req.merchant = { id: 'merch-1', wallet_address: 'GMERCHANT' };
    next();
  };
  registerPayoutSplitRoutes(app, () => supabase, authenticateMerchant);
  return app;
}

describe('payout-splits', () => {
  describe('validatePayoutSplits & allocatePayoutSplits', () => {
    it('accepts splits summing to 100% (10000 bps) and rejects > 100%', () => {
      const valid = validatePayoutSplits([
        { recipient_wallet: 'GW1', percentage_basis_points: 7000 },
        { recipient_wallet: 'GW2', percentage_basis_points: 3000 },
      ]);
      expect(valid).toHaveLength(2);

      expect(() =>
        validatePayoutSplits([
          { recipient_wallet: 'GW1', percentage_basis_points: 6000 },
          { recipient_wallet: 'GW2', percentage_basis_points: 4001 },
        ]),
      ).toThrow(`exceeds ${BASIS_POINTS_TOTAL}`);

      expect(() =>
        validatePayoutSplits([
          { recipient_wallet: 'GW1', percentage_basis_points: 1000 },
          { recipient_wallet: 'GW1', percentage_basis_points: 2000 },
        ]),
      ).toThrow('duplicate payout recipient');
    });

    it('allocates stroop-level amounts so parts always sum to total (1 payee, many payees, rounding remainder)', () => {
      const one = allocatePayoutSplits(1_000_007n, [
        { recipient_wallet: 'GW1', percentage_basis_points: 10000 },
      ]);
      expect(one[0].amount_units).toBe(1_000_007n);

      // 101 stroops split 6000 / 3000 / 1000:
      // 60 + 30 + 10 = 100, remainder 1 goes to largest share (6000 bps -> 61)
      const many = allocatePayoutSplits(101n, [
        { recipient_wallet: 'GW_SMALL', percentage_basis_points: 1000 },
        { recipient_wallet: 'GW_LARGE', percentage_basis_points: 6000 },
        { recipient_wallet: 'GW_MID', percentage_basis_points: 3000 },
      ]);
      const sum = many.reduce((acc, item) => acc + item.amount_units, 0n);
      expect(sum).toBe(101n);
      expect(many.find((m) => m.recipient_wallet === 'GW_LARGE').amount_units).toBe(61n);
      expect(many.find((m) => m.recipient_wallet === 'GW_MID').amount_units).toBe(30n);
      expect(many.find((m) => m.recipient_wallet === 'GW_SMALL').amount_units).toBe(10n);
    });

    it('rejects zero or negative settlement amounts', () => {
      expect(() =>
        allocatePayoutSplits(0, [{ recipient_wallet: 'GW1', percentage_basis_points: 5000 }]),
      ).toThrow('amount must be greater than 0');
      expect(() =>
        allocatePayoutSplits(-5n, [{ recipient_wallet: 'GW1', percentage_basis_points: 5000 }]),
      ).toThrow('amount must be greater than 0');
    });
  });

  describe('registerPayoutSplitRoutes', () => {
    it('rejects unauthenticated requests with 401', async () => {
      const supabase = createFakeSupabase({});
      const app = buildApp(supabase, { authed: false });
      const res = await request(app).get('/payout-splits');
      expect(res.status).toBe(401);
    });

    it('creates, lists, updates, deactivates splits and enforces validation', async () => {
      const supabase = createFakeSupabase({
        merchant_payout_splits: [
          {
            id: 'split-seeded',
            merchant_id: 'merch-1',
            recipient_wallet: 'GPARTNER1',
            percentage_basis_points: 7000,
            label: 'Partner',
            is_active: true,
            created_at: new Date().toISOString(),
          },
        ],
        payout_distributions: [],
        audit_logs: [],
      });
      const app = buildApp(supabase);

      // Invalid payload -> 400
      const bad = await request(app)
        .post('/payout-splits')
        .send({ recipient_wallet: '', percentage_basis_points: 0 });
      expect(bad.status).toBe(400);

      // Exceeding 10000 bps total -> 422
      const over = await request(app)
        .post('/payout-splits')
        .send({ recipient_wallet: 'GPARTNER2', percentage_basis_points: 3500 });
      expect(over.status).toBe(422);

      // Valid split 2500 bps -> 201 (total 9500 <= 10000)
      const created = await request(app)
        .post('/payout-splits')
        .send({ recipient_wallet: 'GPARTNER2', percentage_basis_points: 2500, label: 'Partner 2' });
      expect(created.status).toBe(201);

      const listRes = await request(app).get('/payout-splits');
      expect(listRes.status).toBe(200);
      expect(listRes.body.payout_splits).toHaveLength(2);

      const patchRes = await request(app)
        .patch('/payout-splits/split-seeded')
        .send({ percentage_basis_points: 5000 });
      expect(patchRes.status).toBe(200);

      const missingPatch = await request(app)
        .patch('/payout-splits/nonexistent')
        .send({ percentage_basis_points: 5000 });
      expect(missingPatch.status).toBe(404);

      const delRes = await request(app).delete('/payout-splits/split-seeded');
      expect(delRes.status).toBe(200);

      const distRes = await request(app).get('/payout-distributions');
      expect(distRes.status).toBe(200);
      expect(distRes.body.payout_distributions).toEqual([]);
    });
  });
});
