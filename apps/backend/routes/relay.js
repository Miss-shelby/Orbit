const { z } = require('zod');
const { Networks } = require('@stellar/stellar-sdk');
const { executeIdempotently, withBillingLock, sendResult } = require('../idempotency');
const { isRelayerError } = require('../relayer');
const { recordPullFailure } = require('../billing-resolution');
const { triggerPullSchema, formatZodError } = require('./shared');

const relaySubmitPullSchema = z.object({
    subscription_id: z.string().uuid("subscription_id must be a valid UUID"),
    signed_auth_entry_xdr: z.string().min(1, "signed_auth_entry_xdr is required"),
}).strict();

const registerRelayRoutes = (app, {
    getSupabase,
    getRelayer,
    authenticateMerchant,
    relayRateLimit,
    sponsorRateLimit,
    loadPullContext,
    applyPullOutcome,
    waitForTransaction,
    txPollTimeoutMs,
    txPollIntervalMs,
    relayLockTtlSeconds,
}) => {
    // ==========================================
    // ROUTE 4b: Sponsored pulls through the fee-bump relayer
    // ==========================================
    // The merchant signs only the Soroban authorization for pull_funds; the Orbit relayer
    // submits the transaction and pays its fees, so the merchant wallet needs no XLM for fees.

    const relayerErrorResult = (err) => ({
        status: err.status,
        body: { error: err.message, code: err.code },
        headers: err.retryAfter ? { 'Retry-After': String(err.retryAfter) } : undefined,
    });

    const RELAYER_NOT_CONFIGURED = { error: "Gas sponsorship relayer is not configured", code: "relayer_unavailable" };

    app.post('/relay/prepare-pull', authenticateMerchant, relayRateLimit, async (req, res) => {
        const parseResult = triggerPullSchema.safeParse(req.body);
        if (!parseResult.success) return res.status(400).json({ error: formatZodError(parseResult.error) });

        try {
            const { subscription_id } = parseResult.data;
            const supabase = getSupabase();
            if (!supabase) return res.status(500).json({ error: "Supabase client not initialized" });
            const relayer = getRelayer();
            if (!relayer) return res.status(503).json(RELAYER_NOT_CONFIGURED);

            const context = await loadPullContext(supabase, subscription_id, req.merchant);
            if (context.error) return res.status(context.status).json({ error: context.error });
            const { sub, merchant } = context;

            let prepared;
            try {
                prepared = await relayer.preparePullAuthorization({
                    user: sub.customer_wallet_address,
                    merchant: merchant.wallet_address,
                });
            } catch (err) {
                if (isRelayerError(err)) return sendResult(res, relayerErrorResult(err));
                throw err;
            }

            res.status(200).json({
                auth_entry_xdr: prepared.authEntryXdr,
                valid_until_ledger: prepared.validUntilLedger,
                network_passphrase: process.env.STELLAR_NETWORK_PASSPHRASE || Networks.TESTNET,
                merchant_address: merchant.wallet_address,
                sponsor_address: relayer.sponsorAddress,
                subscription_id,
            });
        } catch (err) {
            console.error("Error preparing sponsored pull:", err);
            res.status(500).json({ error: err.message });
        }
    });

    app.post('/relay/submit-pull', authenticateMerchant, relayRateLimit, async (req, res) => {
        const parseResult = relaySubmitPullSchema.safeParse(req.body);
        if (!parseResult.success) return res.status(400).json({ error: formatZodError(parseResult.error) });

        try {
            const { subscription_id, signed_auth_entry_xdr } = parseResult.data;
            const supabase = getSupabase();
            if (!supabase) return res.status(500).json({ error: "Supabase client not initialized" });
            const relayer = getRelayer();
            if (!relayer) return res.status(503).json(RELAYER_NOT_CONFIGURED);

            const context = await loadPullContext(supabase, subscription_id, req.merchant);
            if (context.error) return res.status(context.status).json({ error: context.error });
            const { sub, merchant } = context;

            const pollTimeoutMs = app.locals.txPollTimeoutMs ?? txPollTimeoutMs;
            const pullParties = { user: sub.customer_wallet_address, merchant: merchant.wallet_address };

            const result = await executeIdempotently({
                supabase,
                req,
                label: "relaying pull",
                resolveMerchant: () => ({ merchantId: sub.plans.merchant_id }),
            }, async () => {
                let entry;
                try {
                    entry = await relayer.verifyPullAuthorization({ entryXdr: signed_auth_entry_xdr, ...pullParties });
                } catch (err) {
                    if (isRelayerError(err)) return relayerErrorResult(err);
                    throw err;
                }

                return withBillingLock({
                    supabase,
                    subscriptionId: subscription_id,
                    ttlSeconds: relayLockTtlSeconds(pollTimeoutMs),
                }, async () => {
                    let outcome;
                    // A relayed pull may be fee-bumped and confirmed more than once; time all of it
                    let confirmationNs = 0n;
                    try {
                        outcome = await relayer.relayPull({
                            merchantId: merchant.id,
                            entry,
                            ...pullParties,
                            confirm: async (server, hash) => {
                                const started = process.hrtime.bigint();
                                try {
                                    return await waitForTransaction(server, hash, {
                                        timeoutMs: pollTimeoutMs,
                                        intervalMs: app.locals.txPollIntervalMs ?? txPollIntervalMs,
                                    });
                                } finally {
                                    confirmationNs += process.hrtime.bigint() - started;
                                }
                            },
                        });
                    } catch (err) {
                        if (isRelayerError(err)) return relayerErrorResult(err);
                        throw err;
                    }

                    return applyPullOutcome({
                        supabase, req, sub, merchant, subscription_id,
                        txHash: outcome.txHash,
                        status: outcome.status,
                        confirmationSeconds: Number(confirmationNs) / 1e9,
                        extraBody: {
                            sponsored: true,
                            sponsor_address: relayer.sponsorAddress,
                            fee_charged_stroops: outcome.feeCharged,
                            attempts: outcome.attempts,
                        },
                    });
                });
            });
            if (result.status >= 500 && !result.body?.txHash) await recordPullFailure(supabase, subscription_id, result.body?.error || 'Pull submission failed');
            sendResult(res, result);
        } catch (err) {
            console.error("Error relaying pull:", err);
            res.status(500).json({ error: err.message });
        }
    });

    app.get('/relay/budget', authenticateMerchant, async (req, res) => {
        try {
            if (!getSupabase()) return res.status(500).json({ error: "Supabase client not initialized" });
            const relayer = getRelayer();
            if (!relayer) return res.status(503).json(RELAYER_NOT_CONFIGURED);

            res.status(200).json({ budget: await relayer.budgetStatus(req.merchant.id) });
        } catch (err) {
            console.error("Error fetching relayer budget:", err);
            res.status(500).json({ error: err.message });
        }
    });

    /**
     * POST /api/relayer/sponsor (#297)
     * Wraps a subscriber-signed vault-creation transaction in a fee bump paid by the Orbit
     * relayer, so a subscriber holding USDC but no XLM can onboard. The transaction must pass
     * the sponsorship policy (sponsorship.js) and the relayer's fee caps before anything is
     * signed or spent. Body: { signed_tx_xdr } (`tx_xdr` is accepted for the #169 widget).
     *
     * POST /relay/sponsor-transaction is kept as an alias for existing widgets. It used to
     * fee-bump any transaction it was given; it now enforces the same policy.
     */
    const sponsorSchema = z.object({
        signed_tx_xdr: z.string().min(1).optional(),
        tx_xdr: z.string().min(1).optional(),
        network_passphrase: z.string().optional(),
    }).refine((body) => body.signed_tx_xdr || body.tx_xdr, { message: 'signed_tx_xdr is required' });

    const findMerchantByWallet = async (walletAddress) => {
        const supabase = getSupabase();
        if (!supabase) return null;
        const { data, error } = await supabase
            .from('merchants')
            .select('id')
            .eq('wallet_address', walletAddress)
            .maybeSingle();
        if (error) throw error;
        return data ?? null;
    };

    const SPONSOR_STATUS = { SUCCESS: 200, FAILED: 422, NOT_FOUND: 202 };

    const handleSponsorRequest = async (req, res) => {
        const parsed = sponsorSchema.safeParse(req.body ?? {});
        if (!parsed.success) return res.status(400).json({ error: formatZodError(parsed.error), code: 'invalid_request' });
        const relayer = getRelayer();
        if (!relayer) return res.status(503).json(RELAYER_NOT_CONFIGURED);

        const expectedPassphrase = process.env.STELLAR_NETWORK_PASSPHRASE || Networks.TESTNET;
        if (parsed.data.network_passphrase && parsed.data.network_passphrase !== expectedPassphrase) {
            return res.status(400).json({ error: 'This relayer only sponsors transactions on its own network', code: 'wrong_network' });
        }

        try {
            const outcome = await relayer.sponsorUserTransaction({
                txXdr: parsed.data.signed_tx_xdr || parsed.data.tx_xdr,
                resolveMerchant: findMerchantByWallet,
                confirm: (server, hash) => waitForTransaction(server, hash, {
                    timeoutMs: app.locals.txPollTimeoutMs ?? txPollTimeoutMs,
                    intervalMs: app.locals.txPollIntervalMs ?? txPollIntervalMs,
                }),
            });
            const status = outcome.status === 'NOT_FOUND' ? 'PENDING' : outcome.status;
            return res.status(SPONSOR_STATUS[outcome.status] ?? 502).json({
                status,
                tx_hash: outcome.txHash,
                sponsored: true,
                sponsor_address: relayer.sponsorAddress,
                fee_charged_stroops: outcome.feeCharged,
                max_fee_stroops: outcome.maxFee,
                ...(outcome.status === 'FAILED' ? { error: 'The sponsored transaction failed on-chain', code: 'transaction_failed' } : {}),
            });
        } catch (err) {
            if (isRelayerError(err)) return sendResult(res, relayerErrorResult(err));
            console.error('Error sponsoring transaction:', err);
            return res.status(500).json({ error: 'Fee sponsorship failed', code: 'sponsorship_error' });
        }
    };

    app.post('/api/relayer/sponsor', sponsorRateLimit, handleSponsorRequest);
    app.post('/relay/sponsor-transaction', sponsorRateLimit, handleSponsorRequest);
};

module.exports = { registerRelayRoutes };
