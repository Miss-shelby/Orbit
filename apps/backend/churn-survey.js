const { z } = require('zod');
const { Parser } = require('json2csv');

const ChurnSurveyResponseSchema = z.object({
    merchant_id: z.string().uuid(),
    subscriber_wallet: z.string(),
    plan_id: z.string().uuid().optional(),
    reason: z.string().min(1).max(255),
    comment: z.string().max(5000).optional(),
    retention_accepted: z.boolean().optional(),
});

const SurveyAggregateQuerySchema = z.object({
    merchant_id: z.string().uuid(),
    start_date: z.string().datetime().optional(),
    end_date: z.string().datetime().optional(),
});

async function submitChurnSurveyResponse(db, {
    merchantId,
    subscriberWallet,
    planId,
    reason,
    comment,
    retentionAccepted,
}) {
    const { data, error } = await db
        .from('churn_survey_responses')
        .insert({
            merchant_id: merchantId,
            subscriber_wallet: subscriberWallet,
            plan_id: planId,
            reason,
            comment,
            retention_accepted: retentionAccepted || false,
        })
        .select();

    if (error) throw error;
    return data[0];
}

async function getChurnSurveyAggregates(db, {
    merchantId,
    startDate = null,
    endDate = null,
}) {
    let query = db
        .from('churn_survey_responses')
        .select('reason, retention_accepted, created_at')
        .eq('merchant_id', merchantId);

    if (startDate) {
        query = query.gte('created_at', startDate);
    }

    if (endDate) {
        query = query.lte('created_at', endDate);
    }

    const { data, error } = await query;

    if (error) throw error;

    // Calculate aggregates
    const reasons = {};
    let retentionCount = 0;
    let totalResponses = 0;

    (data || []).forEach(response => {
        totalResponses++;

        reasons[response.reason] = (reasons[response.reason] || 0) + 1;

        if (response.retention_accepted) {
            retentionCount++;
        }
    });

    return {
        total_responses: totalResponses,
        reason_counts: reasons,
        retention_acceptance_rate: totalResponses > 0 ? retentionCount / totalResponses : 0,
        retention_accepted_count: retentionCount,
    };
}

async function getChurnSurveyRawData(db, {
    merchantId,
    startDate = null,
    endDate = null,
    limit = 10000,
}) {
    let query = db
        .from('churn_survey_responses')
        .select('*')
        .eq('merchant_id', merchantId);

    if (startDate) {
        query = query.gte('created_at', startDate);
    }

    if (endDate) {
        query = query.lte('created_at', endDate);
    }

    const { data, error } = await query
        .order('created_at', { ascending: false })
        .limit(limit);

    if (error) throw error;
    return data || [];
}

async function exportChurnSurveyData(db, {
    merchantId,
    startDate = null,
    endDate = null,
}) {
    const data = await getChurnSurveyRawData(db, {
        merchantId,
        startDate,
        endDate,
    });

    if (data.length === 0) {
        return '';
    }

    const fields = ['id', 'subscriber_wallet', 'plan_id', 'reason', 'comment', 'retention_accepted', 'created_at'];
    const parser = new Parser({ fields });

    try {
        return parser.parse(data);
    } catch (error) {
        throw new Error(`CSV export failed: ${error.message}`);
    }
}

async function getChurnSurveyResponsesByReason(db, merchantId, reason) {
    const { data, error } = await db
        .from('churn_survey_responses')
        .select('*')
        .eq('merchant_id', merchantId)
        .eq('reason', reason)
        .order('created_at', { ascending: false });

    if (error) throw error;
    return data || [];
}

function registerChurnSurveyRoutes(app, db) {
    // Submit churn survey response (public endpoint for subscribers)
    app.post('/api/churn-survey/submit', async (req, res) => {
        try {
            const { merchant_id, subscriber_wallet, plan_id, reason, comment, retention_accepted } = req.body;

            ChurnSurveyResponseSchema.parse({
                merchant_id,
                subscriber_wallet,
                plan_id,
                reason,
                comment,
                retention_accepted,
            });

            const response = await submitChurnSurveyResponse(db, {
                merchantId: merchant_id,
                subscriberWallet: subscriber_wallet,
                planId: plan_id,
                reason,
                comment,
                retentionAccepted: retention_accepted,
            });

            res.json({ success: true, id: response.id });
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    });

    // Get survey aggregates (merchant endpoint)
    app.get('/api/churn-survey/aggregates', async (req, res) => {
        try {
            const { merchant_id, start_date, end_date } = req.query;

            if (!merchant_id) {
                return res.status(400).json({ error: 'merchant_id required' });
            }

            const aggregates = await getChurnSurveyAggregates(db, {
                merchantId: merchant_id,
                startDate: start_date ? new Date(start_date).toISOString() : null,
                endDate: end_date ? new Date(end_date).toISOString() : null,
            });

            res.json(aggregates);
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    });

    // Export survey data as CSV
    app.get('/api/churn-survey/export', async (req, res) => {
        try {
            const { merchant_id, start_date, end_date } = req.query;

            if (!merchant_id) {
                return res.status(400).json({ error: 'merchant_id required' });
            }

            const csv = await exportChurnSurveyData(db, {
                merchantId: merchant_id,
                startDate: start_date ? new Date(start_date).toISOString() : null,
                endDate: end_date ? new Date(end_date).toISOString() : null,
            });

            res.setHeader('Content-Type', 'text/csv');
            res.setHeader('Content-Disposition', `attachment; filename="churn-survey-${Date.now()}.csv"`);
            res.send(csv);
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    });

    // Get responses by reason (merchant endpoint)
    app.get('/api/churn-survey/responses-by-reason', async (req, res) => {
        try {
            const { merchant_id, reason } = req.query;

            if (!merchant_id || !reason) {
                return res.status(400).json({ error: 'merchant_id and reason required' });
            }

            const responses = await getChurnSurveyResponsesByReason(db, merchant_id, reason);
            res.json({ responses });
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    });
}

module.exports = {
    submitChurnSurveyResponse,
    getChurnSurveyAggregates,
    getChurnSurveyRawData,
    exportChurnSurveyData,
    getChurnSurveyResponsesByReason,
    registerChurnSurveyRoutes,
};
