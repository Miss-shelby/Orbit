import { signTransaction } from "@stellar/freighter-api";
import { Address, BASE_FEE, Contract, Networks, TransactionBuilder, nativeToScVal, rpc } from "@stellar/stellar-sdk";

export const CHECKOUT_NETWORK = process.env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE || Networks.TESTNET;
export const CHECKOUT_RPC = process.env.NEXT_PUBLIC_SOROBAN_RPC_URL || "https://soroban-testnet.stellar.org";

async function submit(server: rpc.Server, transaction: ReturnType<TransactionBuilder["build"]>, address: string) {
  const prepared = await server.prepareTransaction(transaction);
  const signed = await signTransaction(prepared.toXDR(), { address, networkPassphrase: CHECKOUT_NETWORK });
  if (!signed.signedTxXdr) throw new Error(signed.error?.message || "Freighter did not sign the transaction.");
  const response = await server.sendTransaction(TransactionBuilder.fromXDR(signed.signedTxXdr, CHECKOUT_NETWORK));
  if (!["PENDING", "SUCCESS"].includes(response.status)) throw new Error(`Transaction rejected (${response.status}).`);
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const result = await server.getTransaction(response.hash);
    if (result.status === "SUCCESS") return response.hash;
    if (result.status === "FAILED") throw new Error("Transaction failed on-chain.");
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error("Transaction confirmation timed out.");
}

/** Signs the backend's challenge, proving control of the wallet to POST /subscriptions (#411). */
export async function proveWallet(apiUrl: string, planId: string, address: string) {
  const response = await fetch(`${apiUrl}/subscriptions/challenge`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ plan_id: planId, customer_wallet_address: address }) });
  const challenge = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(challenge.error || "Could not start wallet verification.");
  // Sequence 0 can never be submitted; refuse to sign anything that could be
  const transaction = TransactionBuilder.fromXDR(challenge.transaction, CHECKOUT_NETWORK);
  if (!("sequence" in transaction) || transaction.sequence !== "0") throw new Error("The wallet verification request is not safe to sign.");
  const signed = await signTransaction(challenge.transaction, { address, networkPassphrase: CHECKOUT_NETWORK });
  if (!signed.signedTxXdr) throw new Error(signed.error?.message || "Freighter did not sign the wallet verification.");
  return { challenge_id: challenge.challenge_id as string, signed_transaction: signed.signedTxXdr };
}

export async function createCheckoutVault(input: { address: string; merchant: string; amount: number; interval: number; cycles?: number }) {
  const orbitId = process.env.NEXT_PUBLIC_ORBIT_CONTRACT_ID;
  const tokenId = process.env.NEXT_PUBLIC_USDC_CONTRACT_ID;
  if (!orbitId || !tokenId) throw new Error("Checkout contracts are not configured.");
  const server = new rpc.Server(CHECKOUT_RPC);
  const account = await server.getAccount(input.address);
  const latest = await server.getLatestLedger();
  const cycles = input.cycles ?? 12;
  const liveUntil = Number(latest.sequence) + Math.max(120960, Math.ceil(input.interval / 5) * cycles + 120960);
  const approve = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: CHECKOUT_NETWORK })
    .addOperation(new Contract(tokenId).call("approve", Address.fromString(input.address).toScVal(), Address.fromString(orbitId).toScVal(), nativeToScVal(BigInt(input.amount) * BigInt(cycles), { type: "i128" }), nativeToScVal(liveUntil, { type: "u32" })))
    .setTimeout(60).build();
  const approvalHash = await submit(server, approve, input.address);
  const refreshed = await server.getAccount(input.address);
  const vault = new TransactionBuilder(refreshed, { fee: BASE_FEE, networkPassphrase: CHECKOUT_NETWORK })
    .addOperation(new Contract(orbitId).call("create_vault", Address.fromString(input.address).toScVal(), Address.fromString(input.merchant).toScVal(), Address.fromString(tokenId).toScVal(), nativeToScVal(BigInt(input.amount), { type: "i128" }), nativeToScVal(BigInt(input.interval), { type: "u64" })))
    .setTimeout(60).build();
  const vaultHash = await submit(server, vault, input.address);
  return { approvalHash, vaultHash };
}
