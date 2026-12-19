import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createRequire } from 'node:module';
import { createFakeSupabase } from './fakeSupabase.js';

const require = createRequire(import.meta.url);
const { registerSigningSessionRoutes } = require('../signing-sessions.js');

function buildApp(supabase, { authed = true } = {}) {
  const app = express();
  app.use(express.json());
  const authenticateMerchant = (req, res, next) => {
    if (!authed) return res.status(401).json({ error: 'Unauthorized' });
    req.merchant = { id: 'merch-1' };
    next();
  };
  registerSigningSessionRoutes(app, () => supabase, authenticateMerchant);
  return app;
}

describe('signing-sessions', () => {
  it('enforces auth and input validation on session creation and signature submission', async () => {
    const unauthApp = buildApp(createFakeSupabase({ signing_sessions: [] }), { authed: false });
    const unauthRes = await request(unauthApp).post('/signing-sessions').send({ xdr: 'AAAA' });
    expect(unauthRes.status).toBe(401);

    const app = buildApp(createFakeSupabase({ signing_sessions: [] }));
    const badCreate = await request(app)
      .post('/signing-sessions')
      .send({ xdr: '', required_signers: 0 });
    expect(badCreate.status).toBe(400);

    const badSig = await request(app)
      .post('/signing-sessions/missing/signatures')
      .send({ signer: 'GS1' });
    expect(badSig.status).toBe(400);

    const notFound = await request(app)
      .post('/signing-sessions/missing/signatures')
      .send({ signer: 'GS1', signed_xdr: 'SIGNED' });
    expect(notFound.status).toBe(404);
  });

  it('creates a multi-sig session, transitions to ready once threshold is met, and blocks expired sessions', async () => {
    const supabase = createFakeSupabase({
      signing_sessions: [
        {
          id: 'expired-1',
          merchant_id: 'merch-1',
          xdr: 'AAAA',
          required_signers: 1,
          signatures: {},
          status: 'pending',
          expires_at: new Date(Date.now() - 10_000).toISOString(),
        },
      ],
    });
    const app = buildApp(supabase);

    const created = await request(app)
      .post('/signing-sessions')
      .send({ xdr: 'AAAA', required_signers: 2, expires_in_seconds: 600 });
    expect(created.status).toBe(201);
    const sessionId = created.body.session.id;
    expect(created.body.session.status).toBe('pending');

    const sig1 = await request(app)
      .post(`/signing-sessions/${sessionId}/signatures`)
      .send({ signer: 'GS1', signed_xdr: 'SIG1' });
    expect(sig1.status).toBe(200);
    expect(sig1.body.session.status).toBe('pending');

    const sig2 = await request(app)
      .post(`/signing-sessions/${sessionId}/signatures`)
      .send({ signer: 'GS2', signed_xdr: 'SIG2' });
    expect(sig2.status).toBe(200);
    expect(sig2.body.session.status).toBe('ready');

    const expiredRes = await request(app)
      .post('/signing-sessions/expired-1/signatures')
      .send({ signer: 'GS1', signed_xdr: 'SIG1' });
    expect(expiredRes.status).toBe(409);
  });
});
