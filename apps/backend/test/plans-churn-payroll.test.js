import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import app from '../index.js';
import { makeApiKey, withApiKeyRow } from './helpers.js';

describe('Plans list, Churn surveys, and Payroll contacts (#401, #402, #403)', () => {
  const merchantId = '7f8b9a10-b2c3-4d5e-a6f7-112233445566';
  const validWallet = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
  const contactId = 'e0b8e99b-5136-4d1d-9351-91a5db4fb056';

  let apiKey;
  let tableHandlers;
  let mockSupabase;

  beforeEach(() => {
    tableHandlers = {};
    mockSupabase = {
      from: vi.fn((table) => tableHandlers[table]),
    };
    apiKey = makeApiKey({ merchantId, walletAddress: validWallet });
    app.locals.supabase = withApiKeyRow(mockSupabase, apiKey.row);
    app.locals.rateLimiters.ip.reset();
    app.locals.rateLimiters.apiKey.reset();
  });

  describe('GET /plans (#401)', () => {
    it('lists the authenticated merchant plans newest first', async () => {
      const plans = [{ id: 'p2', name: 'New Plan', merchant_id: merchantId }];
      const query = {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        order: vi.fn().mockResolvedValue({ data: plans, error: null }),
      };
      tableHandlers.plans = query;

      const res = await request(app).get('/plans').set('Authorization', apiKey.header);
      expect(res.status).toBe(200);
      expect(res.body.plans).toEqual(plans);
      expect(query.eq).toHaveBeenCalledWith('merchant_id', merchantId);
      expect(query.order).toHaveBeenCalledWith('created_at', { ascending: false });
    });
  });

  describe('POST /churn-surveys and GET /churn-surveys (#402)', () => {
    it('validates and persists a churn survey response', async () => {
      const inserted = { id: 's1', merchant_id: merchantId, reason: 'Too expensive' };
      const query = {
        insert: vi.fn().mockReturnThis(),
        select: vi.fn().mockReturnThis(),
        single: vi.fn().mockResolvedValue({ data: inserted, error: null }),
      };
      tableHandlers.churn_survey_responses = query;

      const res = await request(app).post('/churn-surveys').send({
        merchant_id: merchantId,
        subscriber_wallet: validWallet,
        reason: 'Too expensive',
        comment: 'Need a smaller tier',
        retention_accepted: false,
      });

      expect(res.status).toBe(201);
      expect(res.body.response).toEqual(inserted);
      expect(query.insert).toHaveBeenCalledWith([
        expect.objectContaining({
          merchant_id: merchantId,
          subscriber_wallet: validWallet,
          reason: 'Too expensive',
        }),
      ]);
    });

    it('rejects invalid churn survey payloads with 400', async () => {
      const res = await request(app).post('/churn-surveys').send({
        merchant_id: 'not-a-uuid',
        reason: '',
      });
      expect(res.status).toBe(400);
    });

    it('scopes GET /churn-surveys to the authenticated merchant', async () => {
      const rows = [{ id: 's1', merchant_id: merchantId, reason: 'Missing features' }];
      const query = {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        order: vi.fn().mockResolvedValue({ data: rows, error: null }),
      };
      tableHandlers.churn_survey_responses = query;

      const res = await request(app).get('/churn-surveys').set('Authorization', apiKey.header);
      expect(res.status).toBe(200);
      expect(res.body.responses).toEqual(rows);
      expect(query.eq).toHaveBeenCalledWith('merchant_id', merchantId);
    });
  });

  describe('/payroll/contacts (#403)', () => {
    it('rejects invalid Stellar addresses on POST /payroll/contacts with 400', async () => {
      const res = await request(app)
        .post('/payroll/contacts')
        .set('Authorization', apiKey.header)
        .send({
          name: 'Alice',
          role: 'Engineer',
          wallet_address: 'INVALID_STELLAR_ADDRESS',
          amount: 500,
        });
      expect(res.status).toBe(400);
      expect(res.body.error).toContain('Stellar public key');
    });

    it('saves a valid contractor on POST /payroll/contacts', async () => {
      const saved = { id: contactId, merchant_id: merchantId, name: 'Alice', wallet_address: validWallet, amount: 500 };
      const query = {
        upsert: vi.fn().mockReturnThis(),
        select: vi.fn().mockReturnThis(),
        single: vi.fn().mockResolvedValue({ data: saved, error: null }),
      };
      tableHandlers.payroll_contacts = query;

      const res = await request(app)
        .post('/payroll/contacts')
        .set('Authorization', apiKey.header)
        .send({
          name: 'Alice',
          role: 'Engineer',
          wallet_address: validWallet,
          amount: 500,
        });
      expect(res.status).toBe(201);
      expect(res.body.contact).toEqual(saved);
    });

    it('lists and deletes merchant contacts', async () => {
      const listQuery = {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        order: vi.fn().mockResolvedValue({ data: [{ id: contactId, name: 'Alice' }], error: null }),
      };
      tableHandlers.payroll_contacts = listQuery;
      const listRes = await request(app).get('/payroll/contacts').set('Authorization', apiKey.header);
      expect(listRes.status).toBe(200);
      expect(listRes.body.contacts).toHaveLength(1);

      const delQuery = {
        delete: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        select: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockResolvedValue({ data: { id: contactId }, error: null }),
      };
      tableHandlers.payroll_contacts = delQuery;
      const delRes = await request(app)
        .delete(`/payroll/contacts/${contactId}`)
        .set('Authorization', apiKey.header);
      expect(delRes.status).toBe(200);
      expect(delRes.body.deleted).toBe(true);
    });
  });
});
