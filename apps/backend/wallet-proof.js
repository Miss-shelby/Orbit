'use strict';

const crypto = require('node:crypto');
const { Account, BASE_FEE, Keypair, Networks, Operation, TransactionBuilder } = require('@stellar/stellar-sdk');

/**
 * Proof that a checkout controls the wallet it subscribes (#411).
 *
 * The challenge is a transaction, as in SEP-10, because signTransaction is the one method
 * every checkout wallet (browser wallets, passkeys, session keys) supports. Its sequence
 * number is 0, so it can never be submitted. It names one wallet and one plan, and can be
 * used once. Rows live in customer_portal_challenges; a portal sign-in message is not a
 * transaction and a challenge transaction is not a portal message, so neither passes as the other.
 */

// Signed before the on-chain handshake, so it must outlive slow hardware wallet approvals
const CHALLENGE_TTL_MS = 15 * 60 * 1000;

const networkPassphrase = () => process.env.STELLAR_NETWORK_PASSPHRASE || Networks.TESTNET;
const operationName = (planId) => `orbit subscribe ${planId.toLowerCase()}`;

const buildChallenge = (wallet, planId) =>
    // TransactionBuilder increments the sequence, so -1 yields 0
    new TransactionBuilder(new Account(wallet, '-1'), { fee: BASE_FEE, networkPassphrase: networkPassphrase() })
        .addOperation(Operation.manageData({
            name: operationName(planId),
            value: crypto.randomBytes(32).toString('base64'),
        }))
        .setTimeout(CHALLENGE_TTL_MS / 1000)
        .build()
        .toXDR();

const issueChallenge = async (supabase, { wallet, planId }) => {
    const id = crypto.randomUUID();
    const transaction = buildChallenge(wallet, planId);
    const expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS).toISOString();
    const { error } = await supabase.from('customer_portal_challenges')
        .insert({ id, wallet_address: wallet, message: transaction, expires_at: expiresAt });
    if (error) throw error;
    return { challenge_id: id, transaction, network_passphrase: networkPassphrase(), expires_at: expiresAt };
};

// True when signedXdr is the challenge we issued, for this plan, signed by this wallet
const isSignedChallenge = ({ challengeXdr, signedXdr, wallet, planId }) => {
    try {
        const challenge = TransactionBuilder.fromXDR(challengeXdr, networkPassphrase());
        const signed = TransactionBuilder.fromXDR(signedXdr, networkPassphrase());
        const hash = Buffer.from(challenge.hash());
        const keypair = Keypair.fromPublicKey(wallet);
        return challenge.operations[0].name === operationName(planId)
            && hash.equals(signed.hash())
            && signed.signatures.some((signature) => keypair.verify(hash, signature.signature));
    } catch {
        return false;
    }
};

// Checks and consumes a proof. Resolves false for anything but a valid, unused one.
const consumeProof = async (supabase, { wallet, planId, proof }) => {
    const { challenge_id: id, signed_transaction: signedXdr } = proof || {};
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id) || typeof signedXdr !== 'string') return false;

    const now = new Date().toISOString();
    const { data: challenge, error } = await supabase.from('customer_portal_challenges')
        .select('id,message').eq('id', id).eq('wallet_address', wallet)
        .is('used_at', null).gt('expires_at', now).maybeSingle();
    if (error) throw error;
    if (!challenge || !isSignedChallenge({ challengeXdr: challenge.message, signedXdr, wallet, planId })) return false;

    // Conditional update, so concurrent requests cannot both spend the same challenge
    const { data: consumed, error: consumeError } = await supabase.from('customer_portal_challenges')
        .update({ used_at: now }).eq('id', id)
        .is('used_at', null).gt('expires_at', now).select('id').maybeSingle();
    if (consumeError) throw consumeError;
    return Boolean(consumed);
};

module.exports = { issueChallenge, consumeProof };
