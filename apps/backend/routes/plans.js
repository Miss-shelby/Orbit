const { z } = require('zod');
const { executeIdempotently, sendResult } = require('../idempotency');
const { getClientIp, getActorAddress, writeAuditLog } = require('../audit');
const { isFiatCurrency, getRate, calculateUsdcUnits } = require('../oracle');
const {
    optionalMerchantIdSchema,
    isNoRowsError,
    isForeignKeyError,
    formatZodError,
    merchantMismatch,
    MERCHANT_MISMATCH_ERROR,
} = require('./shared');

// USDC plans store raw token units (USDC has 7 decimals, so 290000000 = 29
// USDC), same as the contract's amount_per_interval. Fiat plans (USD/EUR) store
// a price_amount in that currency, which the exchange rate oracle converts to
// raw USDC units at the moment of pull (#96).
const usdcPlanSchema = z.object({
    merchant_id: optionalMerchantIdSchema,
    name: z.string().trim().min(1, "name cannot be empty"),
    usdc_amount: z.coerce.number()
        .int("usdc_amount must be an integer in raw token units")
        .positive("usdc_amount must be greater than 0"),
    interval_seconds: z.coerce.number().int().positive("interval_seconds must be a positive integer"),
    currency: z.enum(['USDC']).default('USDC'),
});

const fiatPlanSchema = z.object({
    merchant_id: optionalMerchantIdSchema,
    name: z.string().trim().min(1, "name cannot be empty"),
    price_amount: z.coerce.number()
        .positive("price_amount must be greater than 0"),
    interval_seconds: z.coerce.number().int().positive("interval_seconds must be a positive integer"),
    currency: z.enum(['USD', 'EUR']),
});

// Validates the body against the schema for its pricing currency, so a USDC
// plan still requires usdc_amount and a fiat plan still requires price_amount.
const parseCreatePlanBody = (body) => {
    const currencyResult = z
        .object({ currency: z.enum(['USDC', 'USD', 'EUR']) })
        .safeParse({ currency: body?.currency ?? 'USDC' });
    if (!currencyResult.success) return currencyResult;

    return currencyResult.data.currency === 'USDC'
        ? usdcPlanSchema.safeParse(body)
        : fiatPlanSchema.safeParse(body);
};

const getPlanParamsSchema = z.object({
    id: z.string().uuid("id parameter must be a valid UUID"),
});

const registerPlanRoutes = (app, {
    getPrimarySupabase,
    getReadSupabase,
    dbManager,
    authenticateMerchant,
    verifyRequestSignature,
}) => {
    // ==========================================
    // ROUTE 1: POST /plans (Create a new pricing plan)
    // ==========================================
    app.post('/plans', authenticateMerchant, verifyRequestSignature, async (req, res) => {
        const parseResult = parseCreatePlanBody(req.body);
        if (!parseResult.success) {
            return res.status(400).json({ error: formatZodError(parseResult.error) });
        }
        if (merchantMismatch(req, parseResult.data.merchant_id)) return res.status(403).json(MERCHANT_MISMATCH_ERROR);

        const { name, currency, interval_seconds } = parseResult.data;
        const merchant_id = req.merchant.id;
        const supabase = getPrimarySupabase();
        if (!supabase) return res.status(500).json({ error: "Supabase client not initialized" });
        if (!dbManager.isPrimaryHealthy()) {
            return res.status(503).json({ error: "Primary database is currently unavailable; write operations are suspended" });
        }

        const result = await executeIdempotently({
            supabase,
            req,
            label: "creating plan",
            resolveMerchant: () => ({ merchantId: merchant_id }),
        }, async () => {
            // Fiat plans: cache the current USDC equivalent for dashboards. The
            // authoritative amount is always recalculated at the moment of pull;
            // when the cache is cold the placeholder stays 0 until the oracle
            // worker publishes the first rate.
            let usdc_amount = parseResult.data.usdc_amount;
            const price_amount = parseResult.data.price_amount;
            if (isFiatCurrency(currency)) {
                usdc_amount = 0;
                try {
                    const rateInfo = await getRate({
                        supabase,
                        fetchImpl: app.locals.fetchImpl,
                        currency,
                        allowNetwork: false,
                    });
                    if (rateInfo) usdc_amount = calculateUsdcUnits({ amount: price_amount, rate: rateInfo.rate });
                } catch (err) {
                    console.error("Error deriving plan usdc_amount from oracle cache:", err.message);
                }
            }

            const { data, error } = await supabase
                .from('plans')
                .insert([{ merchant_id, name, currency, usdc_amount, price_amount, interval_seconds }])
                .select()
                .single();

            if (isForeignKeyError(error)) return { status: 404, body: { error: "Merchant not found" } };
            if (error) throw error;

            await writeAuditLog(supabase, {
                merchantId: merchant_id,
                actorAddress: getActorAddress(req, null),
                action: 'plan.create',
                resourceType: 'plan',
                resourceId: data.id,
                ipAddress: getClientIp(req),
                changesBefore: null,
                changesAfter: data,
            });

            return { status: 201, body: { message: "Plan created successfully", plan: data } };
        });
        sendResult(res, result);
    });

    // ==========================================
    // ROUTE 1b: GET /plans (List authenticated merchant's plans, newest first) (#401)
    // ==========================================
    app.get('/plans', authenticateMerchant, async (req, res) => {
        try {
            const supabase = getReadSupabase();
            if (!supabase) return res.status(500).json({ error: "Database client not initialized" });

            const { data, error } = await supabase
                .from('plans')
                .select('*')
                .eq('merchant_id', req.merchant.id)
                .order('created_at', { ascending: false });

            if (error) throw error;
            res.status(200).json({ plans: data || [] });
        } catch (err) {
            console.error("Error listing plans:", err);
            res.status(500).json({ error: err.message });
        }
    });

    // ==========================================
    // ROUTE 2: GET /plans/:id (Fetch plan details for Checkout Widget)
    // ==========================================
    app.get('/plans/:id', async (req, res) => {
        const parseResult = getPlanParamsSchema.safeParse(req.params);
        if (!parseResult.success) {
            return res.status(400).json({ error: formatZodError(parseResult.error) });
        }

        try {
            const { id } = parseResult.data;
            const supabase = getReadSupabase();
            if (!supabase) return res.status(500).json({ error: "Database client not initialized" });

            const { data, error } = await supabase
                .from('plans')
                .select('*, merchants(name, wallet_address)') // Also fetch the merchant's details
                .eq('id', id)
                .single();

            if (isNoRowsError(error)) return res.status(404).json({ error: "Plan not found" });
            if (error) throw error;
            if (!data) return res.status(404).json({ error: "Plan not found" });

            res.status(200).json({ plan: data });
        } catch (err) {
            console.error("Error fetching plan:", err);
            res.status(500).json({ error: err.message });
        }
    });
};

module.exports = { registerPlanRoutes };
