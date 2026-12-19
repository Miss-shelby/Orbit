const { z } = require('zod');
const { executeIdempotently, sendResult } = require('../idempotency');
const { getClientIp, getActorAddress, writeAuditLog } = require('../audit');
const { normalizeCode } = require('../coupons');
const { isFiatCurrency, quoteUsdcAmount } = require('../oracle');
const { dispatchWebhookEvent } = require('../webhooks');
const { generateRecoveryLink } = require('../dunning');
const { issueChallenge, consumeProof } = require('../wallet-proof');
const {
    stellarAddressSchema,
    optionalMerchantIdSchema,
    isNoRowsError,
    isForeignKeyError,
    isUniqueViolation,
    formatZodError,
    merchantMismatch,
    MERCHANT_MISMATCH_ERROR,
} = require('./shared');

const getSubscribersQuerySchema = z.object({
    merchant_id: optionalMerchantIdSchema,
});

const createSubscriptionSchema = z.object({
    plan_id: z.string().uuid("plan_id must be a valid UUID"),
    customer_wallet_address: stellarAddressSchema,
    metadata: z.record(z.any()).optional().default({}),
    coupon_code: z.string().trim().min(3).max(32).regex(/^[A-Za-z0-9_-]+$/).optional(),
});

const subscriptionChallengeSchema = createSubscriptionSchema.pick({ plan_id: true, customer_wallet_address: true });

const registerSubscriptionRoutes = (app, {
    getSupabase,
    getPrimarySupabase,
    dbManager,
    authenticateMerchant,
    subscriptionRateLimit,
    couponFailureLimit,
    getCredentialService,
}) => {
    // ==========================================
    // ROUTE 3: GET /subscribers (Fetch active subscribers for dashboard)
    // ==========================================
    app.get('/subscribers', authenticateMerchant, async (req, res) => {
        const parseResult = getSubscribersQuerySchema.safeParse(req.query);
        if (!parseResult.success) {
            return res.status(400).json({ error: formatZodError(parseResult.error) });
        }
        if (merchantMismatch(req, parseResult.data.merchant_id)) return res.status(403).json(MERCHANT_MISMATCH_ERROR);

        try {
            const merchant_id = req.merchant.id;
            const supabase = getSupabase();
            if (!supabase) return res.status(500).json({ error: "Supabase client not initialized" });

            // Find all subscriptions tied to plans owned by this merchant
            const { data, error } = await supabase
                .from('subscriptions')
                .select(`
                    *,
                    plans!inner(merchant_id, name, usdc_amount)
                `)
                .eq('plans.merchant_id', merchant_id);

            if (error) throw error;

            res.status(200).json({ subscribers: data });
        } catch (err) {
            console.error("Error fetching subscribers:", err);
            res.status(500).json({ error: err.message });
        }
    });

    // ==========================================
    // ROUTE 5: POST /subscriptions (Create Subscription after Handshake)
    // ==========================================
    // The checkout signs the returned transaction and sends it back as `wallet_proof` (#411)
    app.post('/subscriptions/challenge', subscriptionRateLimit, async (req, res) => {
        const parseResult = subscriptionChallengeSchema.safeParse(req.body);
        if (!parseResult.success) {
            return res.status(400).json({ error: formatZodError(parseResult.error) });
        }
        const supabase = getPrimarySupabase();
        if (!supabase) return res.status(500).json({ error: "Supabase client not initialized" });
        try {
            const challenge = await issueChallenge(supabase, {
                wallet: parseResult.data.customer_wallet_address,
                planId: parseResult.data.plan_id,
            });
            res.set('Cache-Control', 'no-store').status(201).json(challenge);
        } catch (err) {
            console.error("Error issuing subscription challenge:", err);
            res.status(500).json({ error: "Could not issue a wallet challenge" });
        }
    });

    app.post('/subscriptions', subscriptionRateLimit, async (req, res) => {
        const parseResult = createSubscriptionSchema.safeParse(req.body);
        if (!parseResult.success) {
            return res.status(400).json({ error: formatZodError(parseResult.error) });
        }

        const { plan_id, customer_wallet_address, metadata, coupon_code } = parseResult.data;
        const supabase = getPrimarySupabase();
        if (!supabase) return res.status(500).json({ error: "Supabase client not initialized" });
        if (!dbManager.isPrimaryHealthy()) {
            return res.status(503).json({ error: "Primary database is currently unavailable; write operations are suspended" });
        }

        try {
            const proven = await consumeProof(supabase, {
                wallet: customer_wallet_address,
                planId: plan_id,
                proof: req.body.wallet_proof,
            });
            if (!proven) {
                return res.status(401).json({ error: "A valid wallet signature is required to subscribe", code: "wallet_proof_required" });
            }
            if (coupon_code && await couponFailureLimit.isBlocked(req.ip)) return couponFailureLimit.reject(res);
        } catch (err) {
            console.error("Error verifying wallet proof:", err);
            return res.status(500).json({ error: "Could not verify the wallet signature" });
        }
        // Each retry signs a new challenge; keep it out of the idempotency request hash
        delete req.body.wallet_proof;

        const result = await executeIdempotently({
            supabase,
            req,
            label: "creating subscription",
            // Idempotency keys are scoped to the merchant that owns the plan
            resolveMerchant: async () => {
                const { data: plan, error } = await supabase
                    .from('plans')
                    .select('merchant_id')
                    .eq('id', plan_id)
                    .single();
                if (isNoRowsError(error) || !plan) return { status: 404, body: { error: "Plan not found" } };
                if (error) throw error;
                return { merchantId: plan.merchant_id };
            },
        }, async () => {
            const nextBillingDate = new Date().toISOString();

            // Look up the plan so fiat plans can capture the oracle rate as their
            // slippage quote. Non-fatal: the insert below still verifies the plan
            // through its foreign key.
            let planRow = null;
            try {
                const { data: planData, error: planLookupError } = await supabase
                    .from('plans')
                    .select('merchant_id, currency, price_amount, usdc_amount')
                    .eq('id', plan_id);
                if (planLookupError) throw planLookupError;
                planRow = Array.isArray(planData) ? planData[0] : planData || null;
            } catch (err) {
                console.error("Error loading plan for subscription:", err.message);
            }

            const insertPayload = {
                plan_id,
                customer_wallet_address,
                next_billing_date: nextBillingDate,
                metadata: metadata || {},
            };

            // Fiat plans: quote the fiat->USDC rate now. The pull flow later
            // rejects settlements whose live rate moves more than 2% from it.
            if (isFiatCurrency(planRow?.currency)) {
                try {
                    const quote = await quoteUsdcAmount({
                        supabase,
                        plan: planRow,
                        fetchImpl: app.locals.fetchImpl,
                        allowNetwork: false,
                        enforceSlippage: false,
                    });
                    insertPayload.quoted_rate = quote.rate;
                } catch (err) {
                    // Cold rate cache: subscribe without a quote; the first pull stores one
                    console.error("Unable to quote subscription exchange rate:", err.message);
                }
            }

            // A SQL function locks the coupon and atomically creates the
            // subscription and increments redemptions_count; no read-then-write race.
            let data, error;
            if (coupon_code) {
                const redeemed = await supabase.rpc('redeem_coupon_subscription', {
                    p_plan_id: plan_id,
                    p_customer_wallet_address: customer_wallet_address,
                    p_metadata: metadata || {},
                    p_code: normalizeCode(coupon_code),
                    p_quoted_rate: insertPayload.quoted_rate ?? null,
                });
                data = Array.isArray(redeemed.data) ? redeemed.data[0] : redeemed.data;
                error = redeemed.error;
                if (error?.code === 'P7501') {
                    await couponFailureLimit.recordFailure(req.ip);
                    return { status: 422, body: { error: 'Coupon invalid or incompatible with plan' } };
                }
                if (error?.code === 'P7502') return { status: 409, body: { error: 'Coupon redemption limit reached' } };
                if (error?.code === 'P7503') return { status: 404, body: { error: 'Plan not found' } };
            } else {
                ({ data, error } = await supabase.from('subscriptions')
                    .insert([insertPayload]).select().single());
            }

            if (isForeignKeyError(error)) return { status: 404, body: { error: "Plan not found" } };
            if (isUniqueViolation(error)) {
                return { status: 409, body: { error: "This wallet is already subscribed to this plan" } };
            }
            if (error) throw error;

            // Fetch merchant id from plan to scope audit & webhook
            const { data: planData } = await supabase
                .from('plans')
                .select('merchant_id')
                .eq('id', plan_id)
                .single();

            const merchantId = planData?.merchant_id;

            await writeAuditLog(supabase, {
                merchantId,
                actorAddress: getActorAddress(req, customer_wallet_address),
                action: 'subscription.create',
                resourceType: 'subscription',
                resourceId: data.id,
                ipAddress: getClientIp(req),
                changesBefore: null,
                changesAfter: data,
            });

            if (merchantId) {
                await dispatchWebhookEvent(supabase, {
                    merchantId,
                    eventType: 'subscription.created',
                    payload: {
                        event: 'subscription.created',
                        subscription_id: data.id,
                        customer_wallet_address,
                        plan_id,
                        next_billing_date: nextBillingDate,
                    },
                    fetchImpl: app.locals.fetchImpl,
                });
            }

            if (merchantId) {
                app.locals.paymentEventBus?.publish('subscriptionCreated', {
                    merchantId, subscriptionId: data.id,
                    id: data.id, status: data.status || 'active',
                }).catch((error) => console.error('Subscription stream publish failed:', error));
            }
            return { status: 201, body: { message: "Subscription created", subscription: data } };
        });
        sendResult(res, result);
    });

    app.post('/subscriptions/:id/recovery-link', authenticateMerchant, async (req, res) => {
        try {
            const { id } = req.params;
            const supabase = getSupabase();
            if (!supabase) return res.status(500).json({ error: "Supabase client not initialized" });

            const { data: sub, error } = await supabase
                .from('subscriptions')
                .select('*, plans(*)')
                .eq('id', id)
                .single();

            if (isNoRowsError(error) || !sub) return res.status(404).json({ error: "Subscription not found" });
            if (error) throw error;
            // Never disclose whether another merchant owns this subscription.
            if (sub.plans?.merchant_id !== req.merchant.id) {
                return res.status(404).json({ error: "Subscription not found" });
            }

            if (sub.plans?.merchant_id !== req.merchant.id) return res.status(404).json({ error: 'Subscription not found' });

            const recovery = generateRecoveryLink(id, { planId: sub.plan_id });
            res.status(200).json(recovery);
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    // ==========================================
    // ROUTE 8: CUSTOMER MANAGEMENT ACTIONS
    // ==========================================
    app.post('/subscriptions/:id/cancel', authenticateMerchant, async (req, res) => {
        try {
            const { id } = req.params;
            const supabase = getSupabase();
            if (!supabase) return res.status(500).json({ error: "Supabase client not initialized" });

            const { data: sub, error } = await supabase
                .from('subscriptions')
                .select('*, plans(*)')
                .eq('id', id)
                .single();

            if (isNoRowsError(error) || !sub) return res.status(404).json({ error: "Subscription not found" });
            if (error) throw error;
            // Never disclose whether another merchant owns this subscription.
            if (sub.plans?.merchant_id !== req.merchant.id) {
                return res.status(404).json({ error: "Subscription not found" });
            }

            const changesBefore = { status: sub.status };
            const changesAfter = { status: 'cancelled', next_dunning_retry_at: null };

            const { data: updated, error: updateErr } = await supabase
                .from('subscriptions')
                .update(changesAfter)
                .eq('id', id)
                .select()
                .single();

            if (updateErr) throw updateErr;

            // Cancelled subscribers lose their verifiable credentials immediately (#132).
            // Verification also re-checks subscription status, so a failure here only
            // delays the revocation record, never access.
            try {
                await getCredentialService().revocations.revokeSubscription(supabase, id, 'subscription_cancelled');
            } catch (revokeErr) {
                console.error("Error revoking credentials for cancelled subscription:", id, revokeErr);
            }

            const merchantId = sub.plans?.merchant_id;
            await writeAuditLog(supabase, {
                merchantId,
                actorAddress: getActorAddress(req, sub.customer_wallet_address),
                action: 'subscription.cancel',
                resourceType: 'subscription',
                resourceId: id,
                ipAddress: getClientIp(req),
                changesBefore,
                changesAfter,
            });

            if (merchantId) {
                await dispatchWebhookEvent(supabase, {
                    merchantId,
                    eventType: 'subscription.cancelled',
                    payload: {
                        event: 'subscription.cancelled',
                        subscription_id: id,
                        customer_wallet_address: sub.customer_wallet_address,
                        reason: req.body?.reason || 'merchant_requested',
                    },
                    fetchImpl: app.locals.fetchImpl,
                });
            }

            if (merchantId) {
                app.locals.paymentEventBus?.publish('vaultCancelled', {
                    merchantId, subscriptionId: id, id, status: 'cancelled',
                }).catch((error) => console.error('Subscription cancellation stream failed:', error));
            }
            res.status(200).json({ message: "Subscription cancelled successfully", subscription: updated });
        } catch (err) {
            console.error("Error cancelling subscription:", err);
            res.status(500).json({ error: err.message });
        }
    });

    app.post('/subscriptions/:id/refund', authenticateMerchant, async (req, res) => {
        try {
            const { id } = req.params;
            const { amount, reason, prorated } = req.body || {};
            const supabase = getSupabase();
            if (!supabase) return res.status(500).json({ error: "Supabase client not initialized" });

            const { data: sub, error } = await supabase
                .from('subscriptions')
                .select('*, plans(*)')
                .eq('id', id)
                .single();

            if (isNoRowsError(error) || !sub) return res.status(404).json({ error: "Subscription not found" });
            if (error) throw error;
            // Never disclose whether another merchant owns this subscription.
            if (sub.plans?.merchant_id !== req.merchant.id) {
                return res.status(404).json({ error: "Subscription not found" });
            }

            const merchantId = sub.plans?.merchant_id;
            const refundAmount = amount ?? sub.plans?.usdc_amount;

            await writeAuditLog(supabase, {
                merchantId,
                actorAddress: getActorAddress(req, sub.customer_wallet_address),
                action: 'subscription.refund',
                resourceType: 'subscription',
                resourceId: id,
                ipAddress: getClientIp(req),
                changesBefore: null,
                changesAfter: { amount: refundAmount, reason, prorated: !!prorated },
            });

            if (merchantId) {
                await dispatchWebhookEvent(supabase, {
                    merchantId,
                    eventType: 'payment.refunded',
                    payload: {
                        event: 'payment.refunded',
                        subscription_id: id,
                        customer_wallet_address: sub.customer_wallet_address,
                        refund_amount: refundAmount,
                        reason: reason || 'Customer refund request',
                        prorated: !!prorated,
                    },
                    fetchImpl: app.locals.fetchImpl,
                });
            }

            res.status(200).json({
                message: "Refund processed successfully",
                refund: {
                    subscription_id: id,
                    amount: refundAmount,
                    reason: reason || 'Customer refund request',
                    prorated: !!prorated,
                },
            });
        } catch (err) {
            console.error("Error processing refund:", err);
            res.status(500).json({ error: err.message });
        }
    });

    app.get('/subscriptions/:id/timeline', authenticateMerchant, async (req, res) => {
        try {
            const { id } = req.params;
            const supabase = getSupabase();
            if (!supabase) return res.status(500).json({ error: "Supabase client not initialized" });

            const { data: sub, error } = await supabase
                .from('subscriptions')
                .select('*, plans(*)')
                .eq('id', id)
                .single();

            if (isNoRowsError(error) || !sub) return res.status(404).json({ error: "Subscription not found" });
            if (error) throw error;
            // Never disclose whether another merchant owns this subscription.
            if (sub.plans?.merchant_id !== req.merchant.id) {
                return res.status(404).json({ error: "Subscription not found" });
            }

            const { data: logs } = await supabase
                .from('audit_logs')
                .select('*')
                .eq('resource_id', id)
                .order('created_at', { ascending: false });

            const timeline = [];

            timeline.push({
                id: `created-${id}`,
                type: 'subscription_created',
                title: 'Vault Handshake Established',
                description: `Subscriber linked Ed25519 wallet to ${sub.plans?.name || 'plan'}`,
                timestamp: sub.created_at || new Date().toISOString(),
                status: 'success',
            });

            if (logs && Array.isArray(logs)) {
                for (const log of logs) {
                    if (log.action === 'pull.execute') {
                        timeline.push({
                            id: log.id,
                            type: 'settled_pull',
                            title: 'Recurring USDC Pull Settled',
                            description: 'Contract executed pull_funds with 1.2s Soroban consensus finality',
                            amount: sub.plans?.usdc_amount,
                            timestamp: log.created_at,
                            status: 'success',
                            txHash: log.changes_after?.txHash,
                        });
                    } else if (log.action === 'subscription.past_due') {
                        timeline.push({
                            id: log.id,
                            type: 'failed_pull',
                            title: 'Pull Attempt Failed',
                            description: 'Account balance insufficient or allowance limit reached. Dunning cycle started.',
                            timestamp: log.created_at,
                            status: 'failed',
                        });
                    } else if (log.action === 'subscription.dunning_retry') {
                        timeline.push({
                            id: log.id,
                            type: 'dunning_retry',
                            title: `Automated Dunning Attempt #${log.changes_after?.retry_count || 1}`,
                            description: 'Smart recovery schedule retry triggered with merchant webhook dispatch.',
                            timestamp: log.created_at,
                            status: 'warning',
                        });
                    } else if (log.action === 'subscription.refund') {
                        timeline.push({
                            id: log.id,
                            type: 'refund',
                            title: 'Prorated Refund Issued',
                            description: `Refund credited back to subscriber (${log.changes_after?.reason || 'merchant initiated'})`,
                            amount: log.changes_after?.amount,
                            timestamp: log.created_at,
                            status: 'info',
                        });
                    } else if (log.action === 'subscription.cancel' || log.action === 'subscription.dunning_cancelled') {
                        timeline.push({
                            id: log.id,
                            type: 'cancelled',
                            title: log.action === 'subscription.dunning_cancelled' ? 'Cancelled (Dunning Expired)' : 'Subscription Cancelled',
                            description: 'Vault allowance revoked and recurrence stopped.',
                            timestamp: log.created_at,
                            status: 'failed',
                        });
                    }
                }
            }

            timeline.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

            res.status(200).json({ timeline, subscription: sub });
        } catch (err) {
            console.error("Error fetching timeline:", err);
            res.status(500).json({ error: err.message });
        }
    });
};

module.exports = { registerSubscriptionRoutes };
