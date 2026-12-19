import {
  Address,
  BASE_FEE,
  Contract,
  Horizon,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { getWalletAdapter, type WalletProvider } from "@/lib/wallet-adapters";
import type { PayrollRecipient } from "@/components/dashboard/dashboard-types";
import {
  ORBIT_CONTRACT_ID,
  SIMULATION_NETWORK_PASSPHRASE,
  SOROBAN_RPC_URL,
  USDC_CONTRACT_ID,
  encodeSplits,
} from "@/lib/payroll-simulation";

const HORIZON_URL = process.env.NEXT_PUBLIC_HORIZON_URL || "https://horizon-testnet.stellar.org";
const EXPLORER_URL = process.env.NEXT_PUBLIC_STELLAR_NETWORK === "PUBLIC"
  ? "https://stellar.expert/explorer/public"
  : "https://stellar.expert/explorer/testnet";

export interface PayrollReceipt {
  hash: string;
  explorerUrl: string;
}

export interface PayrollChainProposal {
  id: string;
  approvals: string[];
  requiredApprovals: number;
  executed: boolean;
}

function requirePayrollContracts(): void {
  if (!ORBIT_CONTRACT_ID || !USDC_CONTRACT_ID) {
    throw new Error("Set NEXT_PUBLIC_ORBIT_CONTRACT_ID and NEXT_PUBLIC_USDC_CONTRACT_ID before submitting payroll.");
  }
}

function requireWalletAddress(address: string): void {
  if (!address) throw new Error("Connect the merchant wallet first.");
}

async function submitContractCall(method: string, args: xdr.ScVal[], address: string, provider: WalletProvider): Promise<{ receipt: PayrollReceipt; returnValue?: unknown }> {
  requirePayrollContracts();
  requireWalletAddress(address);
  const server = new rpc.Server(SOROBAN_RPC_URL);
  const account = await server.getAccount(address);
  const transaction = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: SIMULATION_NETWORK_PASSPHRASE,
  })
    .addOperation(new Contract(ORBIT_CONTRACT_ID).call(method, ...args))
    .setTimeout(90)
    .build();

  const simulation = await server.simulateTransaction(transaction);
  if (rpc.Api.isSimulationError(simulation)) {
    throw new Error(`Payroll transaction simulation failed: ${simulation.error}`);
  }
  const prepared = await server.prepareTransaction(transaction);
  const signedXdr = await getWalletAdapter(provider).signTransaction(prepared.toXDR(), {
    address,
    networkPassphrase: SIMULATION_NETWORK_PASSPHRASE,
  });
  const submitted = await server.sendTransaction(TransactionBuilder.fromXDR(signedXdr, SIMULATION_NETWORK_PASSPHRASE));
  if (submitted.status === "ERROR") {
    throw new Error(`Soroban rejected the payroll transaction: ${submitted.errorResult || submitted.status}`);
  }

  for (let attempt = 0; attempt < 40; attempt++) {
    const result = await server.getTransaction(submitted.hash);
    if (result.status === "SUCCESS") {
      return {
        receipt: { hash: submitted.hash, explorerUrl: `${EXPLORER_URL}/tx/${submitted.hash}` },
        returnValue: result.returnValue ? scValToNative(result.returnValue) : undefined,
      };
    }
    if (result.status === "FAILED") throw new Error(`Payroll transaction ${submitted.hash} failed on-chain.`);
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  throw new Error(`Payroll transaction ${submitted.hash} is still pending. Check the explorer before retrying.`);
}

export async function executeBatchPayroll(
  recipients: PayrollRecipient[],
  address: string,
  provider: WalletProvider = "freighter"
): Promise<PayrollReceipt> {
  const result = await submitContractCall("batch_disburse", [
    Address.fromString(address).toScVal(),
    Address.fromString(USDC_CONTRACT_ID).toScVal(),
    encodeSplits(recipients),
  ], address, provider);
  return result.receipt;
}

export async function prepareBatchPayrollEnvelope(recipients: PayrollRecipient[], address: string): Promise<string> {
  requirePayrollContracts();
  requireWalletAddress(address);
  const server = new rpc.Server(SOROBAN_RPC_URL);
  const account = await server.getAccount(address);
  const transaction = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: SIMULATION_NETWORK_PASSPHRASE,
  })
    .addOperation(new Contract(ORBIT_CONTRACT_ID).call(
      "batch_disburse",
      Address.fromString(address).toScVal(),
      Address.fromString(USDC_CONTRACT_ID).toScVal(),
      encodeSplits(recipients),
    ))
    .setTimeout(90)
    .build();
  const simulation = await server.simulateTransaction(transaction);
  if (rpc.Api.isSimulationError(simulation)) {
    throw new Error(`Payroll transaction simulation failed: ${simulation.error}`);
  }
  return (await server.prepareTransaction(transaction)).toXDR();
}

export async function createOnChainPayrollProposal(
  recipients: PayrollRecipient[],
  address: string,
  provider: WalletProvider = "freighter"
): Promise<{ proposalId: string; signers: string[]; threshold: number; receipt: PayrollReceipt }> {
  requirePayrollContracts();
  const account = await new Horizon.Server(HORIZON_URL).loadAccount(address);
  const signers = account.signers
    .filter((signer) => signer.type === "ed25519_public_key" && Number(signer.weight) > 0)
    .map((signer) => signer.key);
  if (!signers.includes(address)) throw new Error("Connected merchant wallet is not a signer on its Stellar account.");
  if (!signers.length || signers.length > 10) throw new Error("The merchant account must have between one and ten Ed25519 signers.");

  const rpcServer = new rpc.Server(SOROBAN_RPC_URL);
  const ledger = await rpcServer.getLatestLedger();
  const result = await submitContractCall("propose_batch_disburse_multisig", [
    Address.fromString(address).toScVal(),
    Address.fromString(USDC_CONTRACT_ID).toScVal(),
    encodeSplits(recipients),
    nativeToScVal(signers.length, { type: "u32" }),
    xdr.ScVal.scvVec(signers.map((signer) => Address.fromString(signer).toScVal())),
    nativeToScVal(ledger.sequence + 10000, { type: "u32" }),
  ], address, provider);
  const proposalId = String(result.returnValue);
  if (!/^\d+$/.test(proposalId)) throw new Error("The contract did not return a valid payroll proposal ID.");
  return { proposalId, signers, threshold: signers.length, receipt: result.receipt };
}

export async function approveOnChainPayrollProposal(
  proposalId: string,
  address: string,
  provider: WalletProvider = "freighter"
): Promise<PayrollReceipt> {
  return (await submitContractCall("approve_payroll_proposal", [
    Address.fromString(address).toScVal(),
    nativeToScVal(BigInt(proposalId), { type: "u64" }),
  ], address, provider)).receipt;
}

export async function executeOnChainPayrollProposal(
  proposalId: string,
  address: string,
  provider: WalletProvider = "freighter"
): Promise<PayrollReceipt> {
  return (await submitContractCall("execute_payroll_proposal", [
    nativeToScVal(BigInt(proposalId), { type: "u64" }),
  ], address, provider)).receipt;
}

export async function readOnChainPayrollProposal(proposalId: string, address: string): Promise<PayrollChainProposal | null> {
  requirePayrollContracts();
  const server = new rpc.Server(SOROBAN_RPC_URL);
  const account = await server.getAccount(address);
  const transaction = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: SIMULATION_NETWORK_PASSPHRASE,
  })
    .addOperation(new Contract(ORBIT_CONTRACT_ID).call(
      "get_payroll_proposal",
      nativeToScVal(BigInt(proposalId), { type: "u64" }),
    ))
    .setTimeout(60)
    .build();
  const response = await server.simulateTransaction(transaction);
  if (rpc.Api.isSimulationError(response)) {
    throw new Error(`Could not read payroll proposal from Soroban: ${response.error}`);
  }
  const value = response.result?.retval ? scValToNative(response.result.retval) : null;
  if (!value) return null;
  const record = value as Record<string, unknown>;
  const toAddress = (entry: unknown) => typeof entry === "string" ? entry : String(entry);
  const approvals = Array.isArray(record.approvals) ? record.approvals.map(toAddress) : [];
  return {
    id: String(record.id ?? proposalId),
    approvals,
    requiredApprovals: Number(record.required_approvals ?? record.requiredApprovals ?? 0),
    executed: Boolean(record.executed),
  };
}

export function payrollExplorerUrl(hash: string): string {
  return `${EXPLORER_URL}/tx/${hash}`;
}

export function payrollNetworkPassphrase(): string {
  return SIMULATION_NETWORK_PASSPHRASE || Networks.TESTNET;
}
