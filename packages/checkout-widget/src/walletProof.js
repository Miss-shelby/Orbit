import { TransactionBuilder } from '@stellar/stellar-sdk';

/**
 * Signs the backend's challenge so POST /subscriptions can verify that the subscriber
 * controls the wallet (#411). Returns the `wallet_proof` to send with the subscription.
 */
export async function proveWallet({ apiUrl, wallet, address, planId, networkPassphrase, fetchImpl = globalThis.fetch }) {
  const response = await fetchImpl(`${apiUrl}/subscriptions/challenge`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ plan_id: planId, customer_wallet_address: address }),
  });
  const challenge = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(challenge.error || 'Could not start wallet verification.');

  // Sequence 0 can never be submitted. Passkeys sign without showing the transaction,
  // so refuse anything that could move funds.
  if (TransactionBuilder.fromXDR(challenge.transaction, networkPassphrase).sequence !== '0') {
    throw new Error('The wallet verification request is not safe to sign.');
  }
  const { signedTxXdr } = await wallet.signTransaction(challenge.transaction, { address, networkPassphrase });
  return { challenge_id: challenge.challenge_id, signed_transaction: signedTxXdr };
}
