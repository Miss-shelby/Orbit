'use strict';

const { StrKey } = require('@stellar/stellar-sdk');

function registerPayrollBatchRoutes(app, getSupabase, authenticateMerchant, getSorobanServer) {
    app.get('/payroll/batches', authenticateMerchant, async (req, res) => {
        try {
            const { data, error } = await getSupabase().from('payroll_batches')
                .select('id,contract_id,token_id,recipients,total_amount,status,tx_hash,created_at,confirmed_at')
                .eq('merchant_id', req.merchant.id)
                .order('created_at', { ascending: false });
            if (error) throw error;
            res.json({ batches: data || [] });
        } catch (error) {
            console.error('Failed to load payroll batches:', error);
            res.status(500).json({ error: 'Failed to load payroll batches' });
        }
    });

    app.post('/payroll/batches', authenticateMerchant, async (req, res) => {
        const { contract_id, token_id, recipients, total_amount, tx_hash } = req.body || {};
        if (!StrKey.isValidContract(contract_id || '') || !StrKey.isValidContract(token_id || '') ||
            !Array.isArray(recipients) || recipients.length < 1 || recipients.length > 100 ||
            typeof tx_hash !== 'string' || !/^[0-9a-f]{64}$/i.test(tx_hash)) {
            return res.status(400).json({ error: 'Valid contract IDs, recipients and transaction hash are required' });
        }
        if (typeof total_amount !== 'string' || !/^(?:0|[1-9]\d*)(?:\.\d{1,7})?$/.test(total_amount)) {
            return res.status(400).json({ error: 'total_amount must be a positive decimal with at most seven fractional digits' });
        }
        let totalUnits = 0n;
        for (const recipient of recipients) {
            if (!StrKey.isValidEd25519PublicKey(recipient?.wallet_address || '') ||
                typeof recipient.amount !== 'string' || !/^(?:0|[1-9]\d*)(?:\.\d{1,7})?$/.test(recipient.amount) ||
                !Number.isFinite(Number(recipient.amount))) {
                return res.status(400).json({ error: 'Each recipient must have a valid wallet address and positive amount' });
            }
            const [whole, fraction = ''] = recipient.amount.split('.');
            const units = BigInt(whole) * 10_000_000n + BigInt(fraction.padEnd(7, '0'));
            if (units <= 0n) return res.status(400).json({ error: 'Recipient amounts must be positive' });
            totalUnits += units;
        }
        const [totalWhole, totalFraction = ''] = total_amount.split('.');
        const declaredTotal = BigInt(totalWhole) * 10_000_000n + BigInt(totalFraction.padEnd(7, '0'));
        if (totalUnits !== declaredTotal) {
            return res.status(400).json({ error: 'total_amount does not match recipient amounts' });
        }
        try {
            const server = getSorobanServer(process.env.SOROBAN_RPC_URL || 'https://soroban-testnet.stellar.org');
            if (!server) return res.status(503).json({ error: 'Soroban RPC is not configured' });
            const confirmation = await server.getTransaction(tx_hash);
            if (confirmation.status !== 'SUCCESS') {
                return res.status(409).json({ error: 'Payroll transaction has not been confirmed on-chain' });
            }
            const { data, error } = await getSupabase().from('payroll_batches')
                .insert({
                    merchant_id: req.merchant.id,
                    contract_id,
                    token_id,
                    recipients,
                    total_amount: `${totalUnits / 10_000_000n}.${String(totalUnits % 10_000_000n).padStart(7, '0')}`,
                    status: 'confirmed',
                    tx_hash,
                    confirmed_at: new Date().toISOString(),
                })
                .select('id,contract_id,token_id,recipients,total_amount,status,tx_hash,created_at,confirmed_at')
                .single();
            if (error) throw error;
            res.status(201).json({ batch: data });
        } catch (error) {
            console.error('Failed to record confirmed payroll batch:', error);
            res.status(500).json({ error: 'Failed to save confirmed payroll batch' });
        }
    });
}

module.exports = { registerPayrollBatchRoutes };
