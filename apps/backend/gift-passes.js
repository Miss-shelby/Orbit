const { randomBytes, createHash } = require('crypto');
const { z } = require('zod');

const GiftPassBatchSchema = z.object({
    merchant_id: z.string().uuid(),
    plan_id: z.string().uuid().optional(),
    quantity: z.number().int().min(1).max(100),
    months: z.number().int().min(1).max(60),
    unit_price: z.number().positive(),
});

const ClaimCodeSchema = z.object({
    code: z.string().min(16).max(32),
    batch_id: z.string().uuid(),
});

function generateSecureClaimCode() {
    const bytes = randomBytes(16);
    return bytes.toString('hex').toUpperCase();
}

function hashClaimCode(code) {
    return createHash('sha256').update(code).digest('hex');
}

function getClaimCodePrefix(code) {
    return code.substring(0, 4);
}

const RATE_LIMIT_CONFIG = {
    maxAttemptsPerIp: 5,
    maxAttemptsPerCodePrefix: 20,
    windowSeconds: 3600,
};

async function createGiftPassBatch(db, { merchantId, planId, quantity, months, unitPrice }) {
    const totalAmount = unitPrice * quantity;

    const { data, error } = await db
        .from('gift_pass_batches')
        .insert({
            merchant_id: merchantId,
            plan_id: planId,
            quantity,
            months,
            unit_price: unitPrice,
            total_amount: totalAmount,
            payment_status: 'pending',
            created_by_wallet: 'pending',
        })
        .select();

    if (error) throw error;
    return data[0];
}

async function generateClaimCodes(db, { batchId, merchantId, planId, quantity, months, amount, origin }) {
    const codes = [];
    const codeInserts = [];

    for (let i = 0; i < quantity; i++) {
        const code = generateSecureClaimCode();
        const codeHash = hashClaimCode(code);
        const expiresAt = new Date();
        expiresAt.setMonth(expiresAt.getMonth() + Math.max(months, 12));

        codeInserts.push({
            batch_id: batchId,
            code_hash: codeHash,
            claim_url: buildClaimUrl(code, origin),
            merchant_id: merchantId,
            plan_id: planId,
            months,
            amount,
            state: 'unclaimed',
            expires_at: expiresAt.toISOString(),
        });

        codes.push({ code, hash: codeHash });
    }

    const { error } = await db
        .from('gift_pass_codes')
        .insert(codeInserts);

    if (error) throw error;
    return codes;
}

function buildClaimUrl(code, origin = 'https://orbit.network') {
    const base = origin || 'https://orbit.network';
    return `${base.replace(/\/$/, '')}/claim/${code}`;
}

async function recordPaymentTransaction(db, batchId, txHash) {
    const { error } = await db
        .from('gift_pass_batches')
        .update({
            payment_tx_hash: txHash,
            payment_status: 'confirmed',
            paid_at: new Date().toISOString(),
        })
        .eq('id', batchId);

    if (error) throw error;
}

async function checkClaimRateLimit(db, codeHash, ipAddress) {
    const codePrefix = getClaimCodePrefix(codeHash.substring(0, 4));
    const windowStart = new Date(Date.now() - RATE_LIMIT_CONFIG.windowSeconds * 1000);

    const { data: ipAttempts, error: ipError } = await db
        .from('gift_pass_claim_rate_limits')
        .select('attempt_count')
        .eq('code_prefix', codePrefix)
        .eq('ip_address', ipAddress)
        .gte('first_attempt_at', windowStart.toISOString())
        .single();

    if (ipError && ipError.code !== 'PGRST116') throw ipError;

    if (ipAttempts && ipAttempts.attempt_count >= RATE_LIMIT_CONFIG.maxAttemptsPerIp) {
        throw new Error('rate_limit_exceeded');
    }

    const { data: codeAttempts, error: codeError } = await db
        .from('gift_pass_claim_rate_limits')
        .select('attempt_count')
        .eq('code_prefix', codePrefix)
        .gte('first_attempt_at', windowStart.toISOString())
        .single();

    if (codeError && codeError.code !== 'PGRST116') throw codeError;

    if (codeAttempts && codeAttempts.attempt_count >= RATE_LIMIT_CONFIG.maxAttemptsPerCodePrefix) {
        throw new Error('code_rate_limit_exceeded');
    }

    return { ipAttempts: ipAttempts?.attempt_count || 0, codeAttempts: codeAttempts?.attempt_count || 0 };
}

async function recordClaimAttempt(db, codeHash, ipAddress) {
    const codePrefix = getClaimCodePrefix(codeHash.substring(0, 4));

    await db
        .from('gift_pass_claim_rate_limits')
        .upsert(
            {
                code_prefix: codePrefix,
                ip_address: ipAddress,
                attempt_count: 1,
                first_attempt_at: new Date().toISOString(),
            },
            { onConflict: 'code_prefix,ip_address' }
        );

    // Increment existing records
    const { data: existing } = await db
        .from('gift_pass_claim_rate_limits')
        .select('attempt_count')
        .eq('code_prefix', codePrefix)
        .eq('ip_address', ipAddress)
        .single();

    if (existing) {
        await db
            .from('gift_pass_claim_rate_limits')
            .update({ attempt_count: existing.attempt_count + 1 })
            .eq('code_prefix', codePrefix)
            .eq('ip_address', ipAddress);
    }
}

async function claimPass(db, codeHash, walletAddress) {
    const { data: pass, error: fetchError } = await db
        .from('gift_pass_codes')
        .select('*')
        .eq('code_hash', codeHash)
        .single();

    if (fetchError) throw fetchError;

    if (!pass) throw new Error('invalid_code');
    if (pass.state !== 'unclaimed') throw new Error('code_already_claimed');
    if (new Date(pass.expires_at) < new Date()) throw new Error('code_expired');

    // Atomically claim the pass
    const { data: updated, error: updateError } = await db
        .from('gift_pass_codes')
        .update({
            state: 'claimed',
            claimed_by_wallet: walletAddress,
            claimed_at: new Date().toISOString(),
            claim_attempts: (pass.claim_attempts || 0) + 1,
            last_attempt_at: new Date().toISOString(),
        })
        .eq('code_hash', codeHash)
        .eq('state', 'unclaimed')
        .select();

    if (updateError) throw updateError;
    if (!updated || updated.length === 0) throw new Error('code_already_claimed');

    return updated[0];
}

async function listMerchantPasses(db, merchantId, limit = 50, offset = 0) {
    const { data, error, count } = await db
        .from('gift_pass_codes')
        .select('*, batch_id, state, claimed_by_wallet, claimed_at', { count: 'exact' })
        .eq('merchant_id', merchantId)
        .order('created_at', { ascending: false })
        .range(offset, offset + limit - 1);

    if (error) throw error;
    return { passes: data || [], total: count || 0 };
}

async function revokePasses(db, merchantId, batchId) {
    const { data: batch, error: batchError } = await db
        .from('gift_pass_batches')
        .select('*')
        .eq('id', batchId)
        .eq('merchant_id', merchantId)
        .single();

    if (batchError) throw batchError;
    if (!batch) throw new Error('batch_not_found');

    const { data: passes, error: passError } = await db
        .from('gift_pass_codes')
        .select('*')
        .eq('batch_id', batchId)
        .eq('state', 'unclaimed');

    if (passError) throw passError;

    // Update unclaimed passes to revoked
    const { error: updateError } = await db
        .from('gift_pass_codes')
        .update({ state: 'revoked' })
        .eq('batch_id', batchId)
        .eq('state', 'unclaimed');

    if (updateError) throw updateError;

    return {
        revokedCount: (passes || []).length,
        refundAmount: batch.total_amount,
    };
}

function registerGiftPassRoutes(app, db) {
    // Create gift pass batch and payment
    app.post('/api/gift-passes/create', async (req, res) => {
        try {
            const { merchant_id, plan_id, quantity, months, unit_price, origin } = req.body;

            // Validate
            GiftPassBatchSchema.parse({ merchant_id, plan_id, quantity, months, unit_price });

            // Create batch
            const batch = await createGiftPassBatch(db, {
                merchantId: merchant_id,
                planId: plan_id,
                quantity,
                months,
                unitPrice: unit_price,
            });

            // Generate secure codes
            const codes = await generateClaimCodes(db, {
                batchId: batch.id,
                merchantId: merchant_id,
                planId: plan_id,
                quantity,
                months,
                amount: unit_price * months,
                origin,
            });

            res.json({
                batch: batch,
                codes: codes.map(c => ({ hash: c.hash, url: buildClaimUrl(c.code, origin) })),
            });
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    });

    // Record payment confirmation
    app.post('/api/gift-passes/confirm-payment', async (req, res) => {
        try {
            const { batch_id, tx_hash } = req.body;
            await recordPaymentTransaction(db, batch_id, tx_hash);
            res.json({ success: true });
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    });

    // Public claim endpoint
    app.post('/api/gift-passes/claim', async (req, res) => {
        try {
            const { code, wallet_address } = req.body;
            const ipAddress = req.ip;

            if (!code || !wallet_address) {
                return res.status(400).json({ error: 'missing_parameters' });
            }

            const codeHash = hashClaimCode(code);

            // Check rate limits
            await checkClaimRateLimit(db, codeHash, ipAddress);

            // Attempt to claim
            const claimed = await claimPass(db, codeHash, wallet_address);

            // Record successful attempt
            await recordClaimAttempt(db, codeHash, ipAddress);

            res.json({
                success: true,
                pass: {
                    plan_id: claimed.plan_id,
                    months: claimed.months,
                    amount: claimed.amount,
                    claimed_at: claimed.claimed_at,
                },
            });
        } catch (error) {
            await recordClaimAttempt(db, hashClaimCode(req.body.code), req.ip);

            if (error.message === 'rate_limit_exceeded' || error.message === 'code_rate_limit_exceeded') {
                return res.status(429).json({ error: error.message });
            }
            if (error.message === 'invalid_code' || error.message === 'code_already_claimed' || error.message === 'code_expired') {
                return res.status(400).json({ error: error.message });
            }
            res.status(400).json({ error: error.message });
        }
    });

    // List merchant passes
    app.get('/api/gift-passes', async (req, res) => {
        try {
            const { merchant_id } = req.query;
            const { limit = 50, offset = 0 } = req.query;

            const result = await listMerchantPasses(db, merchant_id, parseInt(limit), parseInt(offset));
            res.json(result);
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    });

    // Revoke unclaimed passes
    app.post('/api/gift-passes/revoke', async (req, res) => {
        try {
            const { merchant_id, batch_id } = req.body;
            const result = await revokePasses(db, merchant_id, batch_id);
            res.json(result);
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    });
}

module.exports = {
    generateSecureClaimCode,
    hashClaimCode,
    getClaimCodePrefix,
    createGiftPassBatch,
    generateClaimCodes,
    recordPaymentTransaction,
    checkClaimRateLimit,
    recordClaimAttempt,
    claimPass,
    listMerchantPasses,
    revokePasses,
    registerGiftPassRoutes,
    buildClaimUrl,
};
