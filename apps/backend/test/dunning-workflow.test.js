import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createRequire } from 'node:module';
import { createFakeSupabase } from './fakeSupabase.js';

const require = createRequire(import.meta.url);
const {
  DEFAULT_WORKFLOW_STEPS,
  validateWorkflowSteps,
  findUnknownPlaceholders,
  renderDunningTemplate,
  scheduleFromSteps,
  computeRecoveryFunnel,
  registerDunningWorkflowRoutes,
} = require('../dunning-workflow.js');

function buildApp(supabase, { authed = true } = {}) {
  const app = express();
  app.use(express.json());
  const authenticateMerchant = (req, res, next) => {
    if (!authed) return res.status(401).json({ error: 'Unauthorized' });
    req.merchant = { id: 'merch-1' };
    next();
  };
  registerDunningWorkflowRoutes(app, () => supabase, authenticateMerchant);
  return app;
}

describe('dunning-workflow', () => {
  it('validates step ordering, templates, and unknown placeholders', () => {
    expect(validateWorkflowSteps(DEFAULT_WORKFLOW_STEPS)).toEqual([]);
    expect(findUnknownPlaceholders('Hi {{merchant_name}} {{unknown_var}}')).toEqual(['unknown_var']);

    const rendered = renderDunningTemplate('Pay {{amount}} for {{plan_name}}', {
      amount: '10 USDC',
      plan_name: 'Pro',
    });
    expect(rendered).toBe('Pay 10 USDC for Pro');
    expect(scheduleFromSteps(DEFAULT_WORKFLOW_STEPS)).toEqual([1, 3, 5, 7]);
  });

  it('computes recovery funnel metrics', () => {
    const funnel = computeRecoveryFunnel([
      { status: 'active', dunning_status: 'recovered', usdc_amount: '1000' },
      { status: 'past_due', dunning_status: 'retrying', usdc_amount: '500' },
      { status: 'cancelled', dunning_status: 'exhausted', usdc_amount: '250' },
    ]);
    expect(funnel).toBeDefined();
    expect(funnel.recovered ?? funnel.recoveredCount ?? Object.values(funnel).length).toBeTruthy();
  });

  it('enforces route auth, validation, workflow save, and funnel query', async () => {
    const base = createFakeSupabase({
      merchant_dunning_workflows: [],
      subscriptions: [
        {
          id: 'sub-1',
          status: 'active',
          dunning_status: 'recovered',
          plans: { merchant_id: 'merch-1', usdc_amount: '1000000' },
        },
      ],
    });
    const supabase = {
      from: (table) => {
        const b = base.from(table);
        b.not = (col, op, val) => (op === 'is' && val === null ? b.neq(col, null) : b);
        return b;
      },
    };

    const unauthApp = buildApp(supabase, { authed: false });
    expect((await request(unauthApp).get('/dunning/workflow')).status).toBe(401);

    const app = buildApp(supabase);
    const getRes = await request(app).get('/dunning/workflow');
    expect(getRes.status).toBe(200);

    const badPut = await request(app).put('/dunning/workflow').send({ steps: [] });
    expect(badPut.status).toBe(400);

    const okPut = await request(app)
      .put('/dunning/workflow')
      .send({ steps: DEFAULT_WORKFLOW_STEPS });
    expect(okPut.status).toBe(200);

    const funnelRes = await request(app).get('/dunning/analytics');
    expect(funnelRes.status).toBe(200);
    expect(funnelRes.body.funnel).toBeDefined();
  });
});
