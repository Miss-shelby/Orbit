'use strict';

const { Horizon, Keypair, Networks, TransactionBuilder, xdr } = require('@stellar/stellar-sdk');

const networkPassphrase = () => process.env.STELLAR_NETWORK_PASSPHRASE || Networks.TESTNET;
const horizonServer = () => new Horizon.Server(
    process.env.HORIZON_URL || 'https://horizon-testnet.stellar.org',
);

function registerMultisigRoutes(app, getSupabase, authenticateMerchant, getSorobanServer) {
    app.get('/multisig/proposals', authenticateMerchant, async (req, res) => {
        try {
            const supabase = getSupabase();
            const { data: proposals, error } = await supabase.from('multisig_proposals')
                .select('*')
                .eq('merchant_id', req.merchant.id)
                .order('created_at', { ascending: false });
            if (error) throw error;
            const ids = (proposals || []).map((proposal) => proposal.id);
            const { data: signatures, error: signatureError } = ids.length
                ? await supabase.from('multisig_proposal_signatures')
                    .select('proposal_id,wallet_address,signature,hint,created_at')
                    .in('proposal_id', ids)
                : { data: [], error: null };
            if (signatureError) throw signatureError;
            res.json({
                proposals: (proposals || []).map((proposal) => {
                    const collected = (signatures || []).filter((signature) => signature.proposal_id === proposal.id);
                    const weight = collected.reduce((sum, signature) => sum + (
                        proposal.signers.find((signer) => signer.wallet_address === signature.wallet_address)?.weight || 0
                    ), 0);
                    return {
                        ...proposal,
                        collected_weight: weight,
                        signatures: collected,
                        signed_envelope_xdr: mergeSignatures(proposal.unsigned_envelope_xdr, collected),
                    };
                }),
            });
        } catch (error) {
            console.error('Failed to list multisig proposals:', error);
            res.status(500).json({ error: 'Failed to load multisig proposals' });
        }
    });

    app.post('/multisig/proposals', authenticateMerchant, async (req, res) => {
        const { title, unsigned_envelope_xdr } = req.body || {};
        if (typeof title !== 'string' || !title.trim() || title.length > 255 ||
            typeof unsigned_envelope_xdr !== 'string' || unsigned_envelope_xdr.length > 200000) {
            return res.status(400).json({ error: 'title and unsigned_envelope_xdr are required' });
        }
        try {
            const transaction = TransactionBuilder.fromXDR(unsigned_envelope_xdr, networkPassphrase());
            if (transaction.signatures.length) return res.status(400).json({ error: 'Proposal envelope must be unsigned' });
            if (transaction.source !== req.merchant.wallet_address) {
                return res.status(403).json({ error: 'Transaction source must be the authenticated merchant wallet' });
            }
            const account = await horizonServer().loadAccount(transaction.source);
            const signers = account.signers
                .filter((signer) => signer.type === 'ed25519_public_key' && Number(signer.weight) > 0)
                .map((signer) => ({ wallet_address: signer.key, weight: Number(signer.weight) }));
            const threshold = Number(account.thresholds.high);
            if (!signers.length || !Number.isInteger(threshold) || threshold < 1) {
                return res.status(400).json({ error: 'Source account has no usable weighted signer threshold' });
            }
            const { data, error } = await getSupabase().from('multisig_proposals')
                .insert({
                    merchant_id: req.merchant.id,
                    title: title.trim(),
                    unsigned_envelope_xdr,
                    signers,
                    threshold,
                })
                .select('*')
                .single();
            if (error) throw error;
            res.status(201).json({ proposal: data });
        } catch (error) {
            console.error('Failed to create multisig proposal:', error);
            res.status(400).json({ error: `Could not create multisig proposal: ${error.message}` });
        }
    });

    app.post('/multisig/:id/signatures', authenticateMerchant, async (req, res) => {
        const { signed_envelope_xdr } = req.body || {};
        if (typeof signed_envelope_xdr !== 'string' || signed_envelope_xdr.length > 200000) {
            return res.status(400).json({ error: 'signed_envelope_xdr is required' });
        }
        try {
            const supabase = getSupabase();
            const { data: proposal, error } = await supabase.from('multisig_proposals')
                .select('*')
                .eq('id', req.params.id)
                .eq('merchant_id', req.merchant.id)
                .maybeSingle();
            if (error) throw error;
            if (!proposal) return res.status(404).json({ error: 'Multisig proposal not found' });
            const roster = await refreshSignerRoster(supabase, proposal);
            if (roster.changed) {
                return res.status(409).json({ error: 'Stellar signer weights changed; collected signatures were reset. Reload and sign again.' });
            }
            proposal.signers = roster.signers;
            proposal.threshold = roster.threshold;
            if (proposal.status === 'broadcast') return res.status(409).json({ error: 'Proposal has already been broadcast' });
            if (proposal.status === 'pending' || proposal.status === 'failed') {
                return res.status(409).json({ error: `Cannot add signatures to a ${proposal.status} proposal` });
            }

            const base = TransactionBuilder.fromXDR(proposal.unsigned_envelope_xdr, networkPassphrase());
            const submitted = TransactionBuilder.fromXDR(signed_envelope_xdr, networkPassphrase());
            if (!base.hash().equals(submitted.hash())) {
                return res.status(400).json({ error: 'Signed envelope does not match the proposal transaction' });
            }
            const validNewSignatures = [];
            for (const decorated of submitted.signatures) {
                const hint = decorated.hint().toString('base64');
                for (const signer of proposal.signers) {
                    const keypair = Keypair.fromPublicKey(signer.wallet_address);
                    if (keypair.signatureHint().toString('base64') !== hint) continue;
                    if (!keypair.verify(submitted.hash(), decorated.signature())) continue;
                    validNewSignatures.push({
                        proposal_id: proposal.id,
                        wallet_address: signer.wallet_address,
                        signature: decorated.signature().toString('base64'),
                        hint,
                    });
                    break;
                }
            }
            if (!validNewSignatures.length) {
                return res.status(400).json({ error: 'Envelope contains no valid signature from a listed signer' });
            }
            const { error: insertError } = await supabase.from('multisig_proposal_signatures')
                .upsert(validNewSignatures, { onConflict: 'proposal_id,wallet_address', ignoreDuplicates: true });
            if (insertError) throw insertError;

            const { data: signatures, error: listError } = await supabase.from('multisig_proposal_signatures')
                .select('wallet_address,signature,hint')
                .eq('proposal_id', proposal.id);
            if (listError) throw listError;
            const weight = (signatures || []).reduce((sum, signature) => sum + (
                proposal.signers.find((signer) => signer.wallet_address === signature.wallet_address)?.weight || 0
            ), 0);
            const status = weight >= proposal.threshold ? 'ready' : 'collecting';
            const { error: updateError } = await supabase.from('multisig_proposals')
                .update({
                    collected_weight: weight,
                    status,
                    signed_envelope_xdr: mergeSignatures(proposal.unsigned_envelope_xdr, signatures || []),
                    updated_at: new Date().toISOString(),
                })
                .eq('id', proposal.id)
                .eq('merchant_id', req.merchant.id);
            if (updateError) throw updateError;
            res.json({
                collected_weight: weight,
                threshold: proposal.threshold,
                status,
                signed_envelope_xdr: mergeSignatures(proposal.unsigned_envelope_xdr, signatures || []),
            });
        } catch (error) {
            console.error('Failed to validate multisig signature:', error);
            res.status(400).json({ error: `Could not validate signature: ${error.message}` });
        }
    });

    app.post('/multisig/:id/broadcast', authenticateMerchant, async (req, res) => {
        try {
            const supabase = getSupabase();
            const { data: proposal, error } = await supabase.from('multisig_proposals')
                .select('*')
                .eq('id', req.params.id)
                .eq('merchant_id', req.merchant.id)
                .maybeSingle();
            if (error) throw error;
            if (!proposal) return res.status(404).json({ error: 'Multisig proposal not found' });
            if (proposal.status === 'broadcast') return res.json({ status: proposal.status, tx_hash: proposal.tx_hash, result: proposal.result });
            if (proposal.status === 'pending' && proposal.tx_hash) {
                const server = getSorobanServer(process.env.SOROBAN_RPC_URL || 'https://soroban-testnet.stellar.org');
                if (!server) return res.status(503).json({ error: 'Soroban RPC is not configured' });
                const pending = await server.getTransaction(proposal.tx_hash);
                if (pending.status === 'SUCCESS') {
                    await updateProposalResult(supabase, proposal, 'broadcast', proposal.tx_hash, pending);
                    return res.json({ status: 'broadcast', tx_hash: proposal.tx_hash, result: pending });
                }
                if (pending.status === 'FAILED') {
                    await updateProposalResult(supabase, proposal, 'failed', proposal.tx_hash, pending);
                    return res.status(502).json({ error: 'On-chain transaction failed', tx_hash: proposal.tx_hash, result: pending });
                }
                return res.status(202).json({ status: 'pending', tx_hash: proposal.tx_hash });
            }
            const roster = await refreshSignerRoster(supabase, proposal);
            if (roster.changed) {
                return res.status(409).json({ error: 'Stellar signer weights changed; collected signatures were reset. Reload and sign again.' });
            }
            proposal.signers = roster.signers;
            proposal.threshold = roster.threshold;

            const { data: signatures, error: signatureError } = await supabase.from('multisig_proposal_signatures')
                .select('wallet_address,signature,hint')
                .eq('proposal_id', proposal.id);
            if (signatureError) throw signatureError;
            const weight = (signatures || []).reduce((sum, signature) => sum + (
                proposal.signers.find((signer) => signer.wallet_address === signature.wallet_address)?.weight || 0
            ), 0);
            if (weight < proposal.threshold) {
                return res.status(409).json({ error: 'Weighted signer threshold has not been met', collected_weight: weight, threshold: proposal.threshold });
            }
            if (proposal.status === 'failed') return res.status(409).json({ error: 'Failed proposals cannot be broadcast again' });
            const server = getSorobanServer(process.env.SOROBAN_RPC_URL || 'https://soroban-testnet.stellar.org');
            if (!server) return res.status(503).json({ error: 'Soroban RPC is not configured' });
            const envelope = mergeSignatures(proposal.unsigned_envelope_xdr, signatures || []);
            const submitted = await server.sendTransaction(TransactionBuilder.fromXDR(envelope, networkPassphrase()));
            if (submitted.status === 'ERROR') {
                await updateProposalResult(supabase, proposal, 'failed', submitted.hash, submitted);
                return res.status(502).json({ error: `Soroban rejected the envelope: ${submitted.errorResult || submitted.status}`, tx_hash: submitted.hash });
            }
            for (let attempt = 0; attempt < 30; attempt++) {
                const result = await server.getTransaction(submitted.hash);
                if (result.status === 'SUCCESS') {
                    await updateProposalResult(supabase, proposal, 'broadcast', submitted.hash, result);
                    return res.json({ status: 'broadcast', tx_hash: submitted.hash, result });
                }
                if (result.status === 'FAILED') {
                    await updateProposalResult(supabase, proposal, 'failed', submitted.hash, result);
                    return res.status(502).json({ error: 'On-chain transaction failed', tx_hash: submitted.hash, result });
                }
                await new Promise((resolve) => setTimeout(resolve, 1000));
            }
            await updateProposalResult(supabase, proposal, 'pending', submitted.hash, { status: submitted.status });
            return res.status(202).json({ status: 'pending', tx_hash: submitted.hash });
        } catch (error) {
            console.error('Failed to broadcast multisig proposal:', error);
            res.status(502).json({ error: `Could not broadcast proposal: ${error.message}` });
        }
    });
}

function mergeSignatures(unsignedXdr, signatures) {
    const transaction = TransactionBuilder.fromXDR(unsignedXdr, networkPassphrase());
    for (const signature of signatures) {
        transaction.signatures.push(new xdr.DecoratedSignature({
            hint: Buffer.from(signature.hint, 'base64'),
            signature: Buffer.from(signature.signature, 'base64'),
        }));
    }
    return transaction.toXDR();
}

async function refreshSignerRoster(supabase, proposal) {
    const transaction = TransactionBuilder.fromXDR(proposal.unsigned_envelope_xdr, networkPassphrase());
    const account = await horizonServer().loadAccount(transaction.source);
    const signers = account.signers
        .filter((signer) => signer.type === 'ed25519_public_key' && Number(signer.weight) > 0)
        .map((signer) => ({ wallet_address: signer.key, weight: Number(signer.weight) }))
        .sort((left, right) => left.wallet_address.localeCompare(right.wallet_address));
    const threshold = Number(account.thresholds.high);
    const previous = [...proposal.signers].sort((left, right) => left.wallet_address.localeCompare(right.wallet_address));
    const changed = threshold !== Number(proposal.threshold) || JSON.stringify(signers) !== JSON.stringify(previous);
    if (changed) {
        const { error: deleteError } = await supabase.from('multisig_proposal_signatures')
            .delete()
            .eq('proposal_id', proposal.id);
        if (deleteError) throw deleteError;
        const { error: updateError } = await supabase.from('multisig_proposals')
            .update({
                signers,
                threshold,
                collected_weight: 0,
                status: 'collecting',
                signed_envelope_xdr: null,
                updated_at: new Date().toISOString(),
            })
            .eq('id', proposal.id)
            .eq('merchant_id', proposal.merchant_id);
        if (updateError) throw updateError;
    }
    return { changed, signers, threshold };
}

async function updateProposalResult(supabase, proposal, status, txHash, result) {
    const storedResult = JSON.parse(JSON.stringify(result, (_key, value) =>
        typeof value === 'bigint' ? value.toString() : value));
    const { error } = await supabase.from('multisig_proposals')
        .update({
            status,
            tx_hash: txHash,
            result: storedResult,
            updated_at: new Date().toISOString(),
        })
        .eq('id', proposal.id)
        .eq('merchant_id', proposal.merchant_id);
    if (error) throw error;
}

module.exports = { registerMultisigRoutes, mergeSignatures };
