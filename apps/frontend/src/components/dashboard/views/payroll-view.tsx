"use client";

import { PriceDisplay } from "@/components/ui/price-display";
import { useState, useRef, useMemo, useEffect, useDeferredValue } from "react";
import {
  SendHorizontal,
  Upload,
  Download,
  Plus,
  Trash2,
  CheckCircle2,
  AlertCircle,
  RotateCw,
  Zap,
  ExternalLink,
  Copy,
  Check,
  FileSpreadsheet,
  ShieldCheck,
  X,
  FlaskConical,
  Users,
  Clock,
  Eye,
  Lock,
  ArrowRight,
  Shield,
  Calculator,
} from "lucide-react";
import { connectFreighter } from "@/lib/freighter";
import { useTranslations } from "next-intl";
import Papa from "papaparse";
import { StrKey } from "@stellar/stellar-sdk";
import { PayrollRecipient, PayrollSimulationResult } from "../dashboard-types";
import { useTeam } from "@/lib/team-context";
import { useAuth } from "@/lib/auth-context";
import { Contractor, duplicateWallets, mergeDuplicateRecipients, filterAndSortRecipients, parsePayrollAmount } from "@/lib/payroll";
import { isDemoModeSession } from "@/lib/demo-mode";
import {
  createMultisigProposal,
  fetchPayrollContacts,
  savePayrollContact,
  deletePayrollContact,
  recordPayrollBatch,
} from "@/lib/api";
import { ORBIT_CONTRACT_ID, USDC_CONTRACT_ID, simulatePayrollRun } from "@/lib/payroll-simulation";
import {
  approveOnChainPayrollProposal,
  createOnChainPayrollProposal,
  executeBatchPayroll,
  executeOnChainPayrollProposal,
  payrollExplorerUrl,
  prepareBatchPayrollEnvelope,
  readOnChainPayrollProposal,
} from "@/lib/payroll-transactions";
import { PayrollSimulationModal } from "../modals/payroll-simulation-modal";
import { MilestonePayrollPanel } from "./milestone-payroll-panel";
import { SplitCalculator } from "../split-calculator";
import { StreamingPayrollPanel } from "./streaming-payroll-panel";

const SAMPLE_RECIPIENTS: PayrollRecipient[] = [
  {
    id: "rec_charlie_01",
    name: "Charlie Vance",
    role: "Smart Contract Lead",
    walletAddress: "GD3AGJRMLRKRTQKBVMLT6AW34IZZ3IEALRHTY247BBNISVS452SMQDPG",
    amount: 500.0,
    network: "stellar-testnet",
    status: "ready",
  },
  {
    id: "rec_sarah_02",
    name: "Sarah Lin",
    role: "Frontend Engineer",
    walletAddress: "GBXCR3C3CEKQ3UYNA3UUN2BUBB3GOGWN4VPR2FJ2G2WFQJLFVKJXDJ3A",
    amount: 400.0,
    network: "stellar-testnet",
    status: "ready",
  },
  {
    id: "rec_david_03",
    name: "David Kim",
    role: "UI/UX Designer",
    walletAddress: "GAJ7J66Q66THHJ22WTBBEJUHHLVD7RZZW6KTVQDBBQYXRPVC4UFFQFDR",
    amount: 200.0,
    network: "stellar-testnet",
    status: "ready",
  },
  {
    id: "rec_elena_04",
    name: "Elena Rostova",
    role: "Community Manager",
    walletAddress: "GBDXVD27PJS4PVC5USFBSJUTTYVXIH6MS6MM6M2IDCXJWJHEPRTTIQNP",
    amount: 100.0,
    network: "stellar-testnet",
    status: "ready",
  },
];

interface RowValidationError {
  row: number;
  reason: string;
}

export interface PayrollViewProps {
  autoOpenUpload?: boolean;
  onUploadOpened?: () => void;
}

export interface MultiSigSigner {
  address: string;
  name: string;
  role: string;
  signed: boolean;
  signature?: string;
  timestamp?: string;
  txHash?: string;
}

export interface MultiSigProposal {
  id: string;
  title: string;
  tokenContract: string;
  tokenSymbol: string;
  recipients: PayrollRecipient[];
  threshold: number;
  totalSigners: number;
  signers: MultiSigSigner[];
  createdAt: string;
  creator: string;
  status: "pending_signatures" | "ready_to_execute" | "settled";
  settlementTxHash?: string;
  settledAt?: string;
}

export function PayrollView({ autoOpenUpload, onUploadOpened }: PayrollViewProps = {}) {
  const t = useTranslations("Tables");
  const { can } = useTeam();
  const canRunPayroll = can("runPayroll");
  const { user } = useAuth();
  const isDemoMode = isDemoModeSession(user?.id);
  const [contractors, setContractors] = useState<Contractor[]>([]);
  const [bookError, setBookError] = useState("");
  const [showAddressBook, setShowAddressBook] = useState(false);
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [sortColumn, setSortColumn] = useState<"name" | "amount">("name");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("asc");
  const [recipients, setRecipients] = useState<PayrollRecipient[]>(() =>
    isDemoMode ? SAMPLE_RECIPIENTS : []
  );
  const [isExecuting, setIsExecuting] = useState(false);
  const [disbursedSuccess, setDisbursedSuccess] = useState<string | null>(null);
  const [disbursedTxHash, setDisbursedTxHash] = useState<string | null>(null);
  const [isSimulating, setIsSimulating] = useState(false);
  const [isSimulationOpen, setIsSimulationOpen] = useState(false);
  const [simulationResult, setSimulationResult] = useState<PayrollSimulationResult | null>(null);
  const [uploadErrors, setUploadErrors] = useState<RowValidationError[]>([]);
  const [editedAmounts, setEditedAmounts] = useState<Record<string, string>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showSplitCalculator, setShowSplitCalculator] = useState(true);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const duplicates = useMemo(() => duplicateWallets(recipients), [recipients]);
  const preflightErrors = useMemo(() => {
    const errors = new Map<string, string[]>();
    for (const row of recipients) {
      if (row.status === "disbursed") continue;
      const problems: string[] = [];
      if (!row.name.trim()) problems.push("Missing recipient name");
      if (!StrKey.isValidEd25519PublicKey(row.walletAddress.trim())) problems.push("Invalid Stellar address/checksum");
      if (parsePayrollAmount(editedAmounts[row.id] ?? String(row.amount)) === null) problems.push("Invalid, zero or negative USDC amount");
      if (duplicates.has(row.walletAddress)) problems.push("Duplicate wallet address");
      if (problems.length) errors.set(row.id, problems);
    }
    return errors;
  }, [recipients, editedAmounts, duplicates]);
  const canDisburse = recipients.length > 0 && recipients.every(row => row.status === "ready") &&
    preflightErrors.size === 0 && uploadErrors.length === 0;
  const editRecipient = (id: string, field: "name" | "role" | "walletAddress" | "amount", value: string) => {
    if (field === "amount") setEditedAmounts(prev => ({...prev, [id]: value}));
    setRecipients(prev => prev.map(row => {
      if (row.id !== id || row.status === "disbursed") return row;
      const updated = {...row};
      if (field === "amount") updated.amount = parsePayrollAmount(value) ?? 0;
      else updated[field] = value;
      updated.status = updated.name.trim() && StrKey.isValidEd25519PublicKey(updated.walletAddress.trim()) &&
        parsePayrollAmount(field === "amount" ? value : (editedAmounts[id] ?? String(updated.amount))) !== null ? "ready" : "failed";
      return updated;
    }));
  };
  const visibleRecipients = useMemo(() => filterAndSortRecipients(recipients, deferredSearch, sortColumn, sortDirection),
    [recipients, deferredSearch, sortColumn, sortDirection]);

  // Multi-Sig Queue & Approval State (#250)
  const [activeTab, setActiveTab] = useState<"direct" | "multisig">("direct");
  const [inspectProposal, setInspectProposal] = useState<MultiSigProposal | null>(null);
  const [isSigningFreighter, setIsSigningFreighter] = useState(false);
  const [signModalError, setSignModalError] = useState("");
  const [isExecutingMultiSig, setIsExecutingMultiSig] = useState(false);
  const [multiSigExecutedSuccess, setMultiSigExecutedSuccess] = useState<string | null>(null);
  const [multiSigExecutedTxHash, setMultiSigExecutedTxHash] = useState<string | null>(null);
  const [copiedProposalId, setCopiedProposalId] = useState<string | null>(null);

  const handleCopyProposalLink = async (proposalId: string) => {
    const origin = typeof window !== "undefined" ? window.location.origin : "";
    const url = `${origin}/dashboard/payroll/proposal/${proposalId}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedProposalId(proposalId);
      setTimeout(() => setCopiedProposalId(null), 2500);
    } catch {
      // fallback
    }
  };

  const [proposals, setProposals] = useState<MultiSigProposal[]>(() => isDemoMode ? [{
      id: "prop_batch_9421",
      title: "Core Engineering Sprint 42 Contractor Disbursement",
      tokenContract: "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
      tokenSymbol: "USDC",
      threshold: 3,
      totalSigners: 3,
      createdAt: "Nov 19, 2026, 18:30 UTC",
      creator: "GD3AGJRMLRKRTQKBVMLT6AW34IZZ3IEALRHTY247BBNISVS452SMQDPG",
      status: "pending_signatures",
      recipients: isDemoMode ? SAMPLE_RECIPIENTS : [],
      signers: [
        {
          address: "GD3AGJRMLRKRTQKBVMLT6AW34IZZ3IEALRHTY247BBNISVS452SMQDPG",
          name: "Charlie Vance",
          role: "Smart Contract Lead (Signer 1)",
          signed: true,
          signature: "SIG_ED25519_charlie_0x89ab12",
          timestamp: "Nov 19, 2026, 18:35 UTC",
          txHash: "4f7e2a9b1c8d3e5f7a9b1c3d5e7f9a1b3c5d7e9f1a3b5c7d9e1f3a5b7c9d1e3f",
        },
        {
          address: "GBXCR3C3CEKQ3UYNA3UUN2BUBB3GOGWN4VPR2FJ2G2WFQJLFVKJXDJ3A",
          name: "Sarah Lin",
          role: "Operations Lead (Signer 2)",
          signed: true,
          signature: "SIG_ED25519_sarah_0x33cd44",
          timestamp: "Nov 19, 2026, 21:10 UTC",
          txHash: "8b1c3d5e7f9a1b3c5d7e9f1a3b5c7d9e1f3a5b7c9d1e3f4f7e2a9b1c8d3e5f7a",
        },
        {
          address: user?.walletAddress || "GAJ7J66Q66THHJ22WTBBEJUHHLVD7RZZW6KTVQDBBQYXRPVC4UFFQFDR",
          name: user?.businessName || "Treasury Admin",
          role: "Authorized Co-Signer #3",
          signed: false,
        },
      ],
    }] : []);

  const handleCreatePayrollProposal = async () => {
    setSignModalError("");
    try {
      if (!canRunPayroll || !canDisburse) throw new Error("Prepare and validate the payroll batch before creating a proposal.");
      const connection = await connectFreighter();
      if (!connection.ok) throw new Error(connection.error);
      if (user?.walletAddress && connection.address !== user.walletAddress) {
        throw new Error("Connect the wallet that authenticated this merchant.");
      }
      const created = await createOnChainPayrollProposal(recipients, connection.address);
      const proposal: MultiSigProposal = {
        id: created.proposalId,
        title: `Payroll batch for ${recipients.length} recipients`,
        tokenContract: USDC_CONTRACT_ID,
        tokenSymbol: "USDC",
        threshold: created.threshold,
        totalSigners: created.signers.length,
        createdAt: new Date().toISOString(),
        creator: connection.address,
        status: "pending_signatures",
        recipients,
        signers: created.signers.map((address, index) => ({
          address,
          name: address === connection.address ? user?.businessName || "Merchant" : `Signer ${index + 1}`,
          role: `Authorized signer ${index + 1}`,
          signed: false,
        })),
      };
      setProposals((previous) => [proposal, ...previous]);
      setMultiSigExecutedSuccess(`On-chain payroll proposal ${created.proposalId} created. Proposal transaction: ${created.receipt.hash}`);
      setMultiSigExecutedTxHash(created.receipt.hash);
    } catch (error) {
      setSignModalError(error instanceof Error ? error.message : "Could not create payroll proposal.");
    }
  };

  const handleCreateSharedEnvelope = async () => {
    setSignModalError("");
    try {
      if (!canRunPayroll || !canDisburse) throw new Error("Prepare and validate the payroll batch before creating a shared envelope.");
      const connection = await connectFreighter();
      if (!connection.ok) throw new Error(connection.error);
      if (user?.walletAddress && connection.address !== user.walletAddress) {
        throw new Error("Connect the wallet that authenticated this merchant.");
      }
      const envelope = await prepareBatchPayrollEnvelope(recipients, connection.address);
      const proposal = await createMultisigProposal(
        `Payroll batch for ${recipients.length} recipients`,
        envelope,
      );
      setMultiSigExecutedSuccess(`Shared transaction proposal ${proposal.id} created. Signers can approve it in the Multi-Sig Coordination Room.`);
      setMultiSigExecutedTxHash(null);
    } catch (error) {
      setSignModalError(error instanceof Error ? error.message : "Could not create shared transaction proposal.");
    }
  };

  // Submit Cryptographic Signature via Freighter
  const handleSignProposal = async (proposalId: string) => {
    setIsSigningFreighter(true);
    setSignModalError("");

    try {
      const connection = await connectFreighter();
      if (!connection.ok) {
        throw new Error(connection.error);
      }
      const proposal = proposals.find((item) => item.id === proposalId);
      if (!proposal) throw new Error("Payroll proposal was not found.");
      const signer = proposal.signers.find((item) => item.address === connection.address);
      if (!signer) throw new Error("The connected wallet is not an authorized signer for this proposal.");

      let signatureTxHash: string;
      let approvedAddresses: string[];
      if (isDemoMode) {
        signatureTxHash = "a7e1c8d3" + Math.random().toString(16).slice(2, 12) + "9f2b";
        approvedAddresses = [connection.address];
      } else {
        const approval = await approveOnChainPayrollProposal(proposalId, connection.address);
        const chainProposal = await readOnChainPayrollProposal(proposalId, connection.address);
        if (!chainProposal || !chainProposal.approvals.includes(connection.address)) {
          throw new Error("The contract did not record this wallet's approval.");
        }
        signatureTxHash = approval.hash;
        approvedAddresses = chainProposal.approvals;
      }
      const nowStr = new Date().toISOString();

      setProposals((prev) =>
        prev.map((prop) => {
          if (prop.id !== proposalId) return prop;
          const updatedSigners = prop.signers.map((s) => {
            if (approvedAddresses.includes(s.address)) {
              return {
                ...s,
                signed: true,
                signature: isDemoMode ? `SIG_ED25519_${s.address.slice(0, 8)}_demo` : "On-chain approval",
                timestamp: nowStr,
                txHash: signatureTxHash,
              };
            }
            return s;
          });

          const signedCount = updatedSigners.filter((s) => s.signed).length;
          const threshold = isDemoMode ? prop.threshold : proposal.threshold;
          const newStatus = signedCount >= threshold ? "ready_to_execute" : prop.status;

          const updatedProp: MultiSigProposal = {
            ...prop,
            signers: updatedSigners,
            status: newStatus,
          };
          if (inspectProposal?.id === proposalId) {
            setInspectProposal(updatedProp);
          }
          return updatedProp;
        })
      );
    } catch (err) {
      setSignModalError(err instanceof Error ? err.message : "Failed to submit signature with Freighter.");
    } finally {
      setIsSigningFreighter(false);
    }
  };

  // Execute Batch Disbursement once M-of-N threshold is satisfied
  const handleExecuteMultiSigBatch = async (proposalId: string) => {
    const prop = proposals.find((p) => p.id === proposalId);
    if (!prop) return;
    if (isDemoMode && prop.signers.filter((s) => s.signed).length < prop.threshold) return;

    setIsExecutingMultiSig(true);
    setMultiSigExecutedSuccess(null);
    setMultiSigExecutedTxHash(null);
    try {
      let settlementHash: string;
      if (isDemoMode) {
        await new Promise((resolve) => setTimeout(resolve, 1400));
        settlementHash = "";
      } else {
        const connection = await connectFreighter();
        if (!connection.ok) throw new Error(connection.error);
        const chainProposal = await readOnChainPayrollProposal(proposalId, connection.address);
        if (!chainProposal || chainProposal.approvals.length < chainProposal.requiredApprovals) {
          throw new Error("The on-chain approval threshold has not been met.");
        }
        const execution = await executeOnChainPayrollProposal(proposalId, connection.address);
        const confirmed = await readOnChainPayrollProposal(proposalId, connection.address);
        if (!confirmed?.executed) throw new Error("The contract did not confirm payroll execution.");
        settlementHash = execution.hash;
      }
      const settledTime = new Date().toISOString();
      setProposals((prev) =>
        prev.map((p) => {
          if (p.id !== proposalId) return p;
          const updated: MultiSigProposal = {
            ...p,
            status: "settled",
            settlementTxHash: settlementHash,
            settledAt: settledTime,
          };
          if (inspectProposal?.id === proposalId) {
            setInspectProposal(updated);
          }
          return updated;
        })
      );

      setMultiSigExecutedTxHash(settlementHash || null);
      if (!isDemoMode) {
        try {
          await recordPayrollBatch({
            contract_id: ORBIT_CONTRACT_ID,
            token_id: USDC_CONTRACT_ID,
            recipients: prop.recipients.map((recipient) => ({
              wallet_address: recipient.walletAddress,
              amount: Number(recipient.amount).toFixed(7),
            })),
            total_amount: prop.recipients.reduce((sum, recipient) => sum + recipient.amount, 0).toFixed(7),
            tx_hash: settlementHash,
          });
        } catch (error) {
          setSignModalError(error instanceof Error
            ? `Payroll executed on-chain, but history could not be saved: ${error.message}`
            : "Payroll executed on-chain, but history could not be saved.");
        }
      }
      setMultiSigExecutedSuccess(
        isDemoMode
          ? `Demo multi-sig run completed for ${prop.recipients.length} recipients. No transaction was broadcast.`
          : `Multi-Sig batch confirmed for ${prop.recipients.length} recipients. Transaction: ${settlementHash}`
      );
    } catch (error) {
      setSignModalError(error instanceof Error ? error.message : "Payroll proposal execution failed.");
    } finally {
      setIsExecutingMultiSig(false);
    }
  };

  useEffect(() => {
    if (autoOpenUpload) {
      // Trigger file picker for payroll CSV upload
      fileInputRef.current?.click();
      onUploadOpened?.();
    }
  }, [autoOpenUpload, onUploadOpened]);

  useEffect(() => {
    setContractors([]);
    setBookError("");
    if (isDemoMode || !user?.id) return;
    const controller = new AbortController();
    fetchPayrollContacts(controller.signal)
      .then((rows) => {
        setContractors(
          rows.map((row) => ({
            id: row.id,
            name: row.name,
            role: row.role || "",
            walletAddress: row.wallet_address,
            amount: Number(row.amount) || 0,
          }))
        );
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setBookError(err instanceof Error ? err.message : "The saved address book could not be loaded.");
        }
      });
    return () => controller.abort();
  }, [isDemoMode, user?.id]);

  const saveContractor = async (recipient: PayrollRecipient) => {
    if (!user?.id || !StrKey.isValidEd25519PublicKey(recipient.walletAddress)) {
      setBookError("Sign in and use a valid Stellar address before saving a contractor.");
      return;
    }
    if (isDemoMode) {
      const entry: Contractor = {
        name: recipient.name,
        role: recipient.role,
        walletAddress: recipient.walletAddress,
        amount: recipient.amount,
      };
      setContractors((prev) => [...prev.filter((row) => row.walletAddress !== entry.walletAddress), entry]);
      setBookError("");
      return;
    }
    try {
      const saved = await savePayrollContact({
        name: recipient.name,
        role: recipient.role,
        wallet_address: recipient.walletAddress,
        amount: recipient.amount,
      });
      const entry: Contractor = {
        id: saved.id,
        name: saved.name,
        role: saved.role || "",
        walletAddress: saved.wallet_address,
        amount: Number(saved.amount) || recipient.amount,
      };
      setContractors((prev) => [entry, ...prev.filter((row) => row.walletAddress !== entry.walletAddress)]);
      setBookError("");
    } catch (err) {
      setBookError(err instanceof Error ? err.message : "Saving contractor failed.");
    }
  };

  const sortBy = (column: "name" | "amount") => {
    if (sortColumn === column) setSortDirection((previous) => previous === "asc" ? "desc" : "asc");
    else { setSortColumn(column); setSortDirection("asc"); }
  };

  // Manual Add Modal / Row state
  const [isAddingManual, setIsAddingManual] = useState(false);
  const [newName, setNewName] = useState("");
  const [newRole, setNewRole] = useState("");
  const [newWallet, setNewWallet] = useState("");
  const [newAmount, setNewAmount] = useState("");

  const copyToClipboard = (text: string, key: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  };

  const totalPayout = recipients.reduce((acc, r) => acc + (r.status === "ready" ? r.amount : 0), 0);
  const readyCount = recipients.filter((r) => r.status === "ready").length;

  const handleLoadSampleCSV = () => {
    setRecipients(isDemoMode ? SAMPLE_RECIPIENTS : []);
    setDisbursedSuccess(null);
    setUploadErrors([]);
    setEditedAmounts({});
  };

  const handleExportCleanedCsv = () => {
    if (preflightErrors.size || uploadErrors.length || recipients.length === 0) return;
    const csv = Papa.unparse(recipients.map((row) => ({
      Name: row.name.trim(), Role: row.role.trim(), StellarWallet: row.walletAddress.trim(),
      AmountUSDC: editedAmounts[row.id] ?? String(row.amount),
    })));
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a"); link.href = url; link.download = "orbit_payroll_cleaned.csv"; link.click();
    URL.revokeObjectURL(url);
  };

  const gridKeyDown = (event: React.KeyboardEvent<HTMLInputElement>, row: number, col: number) => {
    const keys: Record<string, [number, number]> = {
      ArrowUp: [row - 1, col], ArrowDown: [row + 1, col], ArrowLeft: [row, col - 1], ArrowRight: [row, col + 1], Enter: [row + 1, col],
    };
    const next = keys[event.key]; if (!next) return;
    const target = document.querySelector<HTMLInputElement>(`[data-grid-row="${next[0]}"][data-grid-col="${next[1]}"]`);
    if (target) { event.preventDefault(); target.focus(); target.select(); }
  };

  const handleDownloadTemplate = () => {
    const csvContent =
      "data:text/csv;charset=utf-8," +
      "Name,Role,StellarWallet,AmountUSDC\n" +
      "Charlie Vance,Smart Contract Lead,GD3AGJRMLRKRTQKBVMLT6AW34IZZ3IEALRHTY247BBNISVS452SMQDPG,500\n" +
      "Sarah Lin,Frontend Engineer,GBXCR3C3CEKQ3UYNA3UUN2BUBB3GOGWN4VPR2FJ2G2WFQJLFVKJXDJ3A,400\n" +
      "David Kim,UI/UX Designer,GAJ7J66Q66THHJ22WTBBEJUHHLVD7RZZW6KTVQDBBQYXRPVC4UFFQFDR,200\n";
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", "orbit_payroll_template.csv");
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    Papa.parse<string[]>(file, {
      skipEmptyLines: "greedy",
      complete: (results) => {
        const rows = results.data;
        if (!rows || rows.length === 0) {
          setUploadErrors([{ row: 0, reason: "The uploaded CSV file is empty" }]);
          return;
        }

        const parsedRecipients: PayrollRecipient[] = [];
        const invalidAmounts: Record<string, string> = {};

        // Check if the first row is a header row
        // A header row contains header keywords and does not have a valid Stellar Ed25519 key
        const firstRowText = rows[0]?.join(" ").toLowerCase() || "";
        const firstRowCol1 = rows[0]?.[1]?.trim() || "";
        const firstRowCol2 = rows[0]?.[2]?.trim() || "";
        const firstRowHasWallet =
          StrKey.isValidEd25519PublicKey(firstRowCol1) ||
          StrKey.isValidEd25519PublicKey(firstRowCol2);

        const hasHeader =
          !firstRowHasWallet &&
          (firstRowText.includes("name") ||
            firstRowText.includes("role") ||
            firstRowText.includes("wallet") ||
            firstRowText.includes("address") ||
            firstRowText.includes("amount"));

        const startIdx = hasHeader ? 1 : 0;

        for (let i = startIdx; i < rows.length; i++) {
          const rowNum = i + 1; // 1-indexed row number matching file line
          const parts = rows[i].map((p) => (typeof p === "string" ? p.trim() : ""));

          // Skip completely empty rows
          if (parts.length === 0 || parts.every((p) => p.length === 0)) {
            continue;
          }


          const name = parts[0] || `Recipient ${rowNum}`;
          const role = parts.length >= 4 ? parts[1] || "Contractor" : "Contractor";
          const wallet = (parts.length >= 4 ? parts[2] : parts[1]) || "";
          const rawAmount = (parts.length >= 4 ? parts[3] : parts[2]) || "";

          const rowReasons: string[] = [];

          // Validate wallet address with StrKey.isValidEd25519PublicKey
          if (!wallet) {
            rowReasons.push("Missing wallet address");
          } else if (!StrKey.isValidEd25519PublicKey(wallet)) {
            rowReasons.push(`Invalid Stellar wallet address "${wallet}"`);
          }

          // Validate amount: reject missing, zero, or negative amounts
          if (!rawAmount || rawAmount === "") {
            rowReasons.push("Missing amount");
          } else {
            if (parsePayrollAmount(rawAmount) === null) {
              rowReasons.push(`Amount must be positive, with at most 7 decimal places and within the supported range (got "${rawAmount}")`);
            }
          }

          const id = `rec_csv_${rowNum}_${Math.random().toString(36).substring(2, 6)}`;
          if (rowReasons.length) invalidAmounts[id] = rawAmount || "";
          parsedRecipients.push({
            id, name, role, walletAddress: wallet,
            amount: parsePayrollAmount(rawAmount) ?? 0,
            network: "stellar-testnet", status: rowReasons.length ? "failed" : "ready",
          });
        }

        setUploadErrors(results.errors.map(err => ({row: err.row === undefined ? 0 : err.row + 1, reason: err.message})));
        setEditedAmounts(invalidAmounts);
        setRecipients(parsedRecipients);
        setDisbursedSuccess(null);
      },
      error: (error) => {
        setUploadErrors([{ row: 0, reason: `Failed to parse CSV: ${error.message}` }]);
      },
    });

    e.target.value = "";
  };

  const handleAddManual = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newWallet.trim() || !newAmount) return;

    if (!StrKey.isValidEd25519PublicKey(newWallet.trim())) {
      setUploadErrors([
        {
          row: 0,
          reason: `Invalid Stellar address "${newWallet.trim()}". Must be a valid 56-character Ed25519 public key starting with G.`,
        },
      ]);
      return;
    }

    const parsedAmount = parsePayrollAmount(newAmount);
    if (parsedAmount === null) {
      setUploadErrors([
        {
          row: 0,
          reason: `Invalid amount "${newAmount}". Amount must be greater than zero.`,
        },
      ]);
      return;
    }

    const newRec: PayrollRecipient = {
      id: `rec_man_${Math.random().toString(36).substring(2, 8)}`,
      name: newName.trim(),
      role: newRole.trim() || "Contractor",
      walletAddress: newWallet.trim(),
      amount: parsedAmount,
      network: "stellar-testnet",
      status: "ready",
    };

    setRecipients((prev) => [...prev, newRec]);
    setNewName("");
    setNewRole("");
    setNewWallet("");
    setNewAmount("");
    setIsAddingManual(false);
    setUploadErrors([]);
  };

  const handleRemove = (id: string) => {
    setRecipients((prev) => prev.filter((r) => r.id !== id));
  };

  const handleRunBatchPayroll = async () => {
    if (!canDisburse || !canRunPayroll) return;
    setIsExecuting(true);
    setDisbursedSuccess(null);
    setDisbursedTxHash(null);
    try {
      if (isDemoMode) {
        await new Promise((resolve) => setTimeout(resolve, 1300));
        setRecipients((prev) => prev.map((recipient) => ({ ...recipient, status: "disbursed" })));
        setDisbursedSuccess(
          `Demo payroll complete for ${readyCount} recipient wallets (${totalPayout.toLocaleString("en-US", { minimumFractionDigits: 2 })} USDC). No on-chain transaction was sent.`
        );
        return;
      }
      const connection = await connectFreighter();
      if (!connection.ok) throw new Error(connection.error);
      if (user?.walletAddress && connection.address !== user.walletAddress) {
        throw new Error("Connect the wallet that authenticated this merchant before submitting payroll.");
      }
      const receipt = await executeBatchPayroll(recipients, connection.address);
      setRecipients((prev) =>
        prev.map((recipient) => ({ ...recipient, status: "disbursed" }))
      );
      setDisbursedTxHash(receipt.hash);
      setDisbursedSuccess(
        `Confirmed ${totalPayout.toLocaleString("en-US", { minimumFractionDigits: 2 })} USDC payroll for ${readyCount} recipients on Stellar.`
      );
      try {
        await recordPayrollBatch({
          contract_id: ORBIT_CONTRACT_ID,
          token_id: USDC_CONTRACT_ID,
          recipients: recipients.map((recipient) => ({
            wallet_address: recipient.walletAddress,
            amount: Number(recipient.amount).toFixed(7),
          })),
          total_amount: totalPayout.toFixed(7),
          tx_hash: receipt.hash,
        });
      } catch (error) {
        setUploadErrors([{
          row: 0,
          reason: error instanceof Error
            ? `Payroll is confirmed on-chain (${receipt.hash}), but history could not be saved: ${error.message}`
            : `Payroll is confirmed on-chain (${receipt.hash}), but history could not be saved.`,
        }]);
      }
    } catch (error) {
      setUploadErrors([{
        row: 0,
        reason: error instanceof Error ? error.message : "Payroll transaction failed.",
      }]);
    } finally {
      setIsExecuting(false);
    }
  };

  // #147 — Read-only pre-flight: build the batch_disburse envelope, simulate it
  // on Soroban RPC and surface fees, instruction limits and per-recipient checks
  // without ever prompting for a wallet signature.
  const handleSimulatePayroll = async () => {
    if (readyCount === 0) return;
    setIsSimulationOpen(true);
    setIsSimulating(true);
    setSimulationResult(null);
    const result = await simulatePayrollRun({
      recipients,
      sender: user?.walletAddress || user?.linkedVaults?.stellar,
    });
    setSimulationResult(result);
    setIsSimulating(false);
  };

  return (
    <div className="space-y-6">
      <MilestonePayrollPanel canRunPayroll={canRunPayroll} />

      {/* Live streaming payroll balances (#291) */}
      <StreamingPayrollPanel />

      {/* Sub-tab Switcher: Direct Batch vs Pending Approvals (Multi-Sig Queue) (#250) */}
      <div className="flex items-center gap-2 border-b border-black/10 pb-2">
        <button
          onClick={() => setActiveTab("direct")}
          className={`text-xs px-4 py-2 font-semibold rounded-lg transition-all ${
            activeTab === "direct"
              ? "bg-black text-white shadow-xs"
              : "text-neutral-600 hover:text-black hover:bg-neutral-100"
          }`}
        >
          Direct Batch Payroll
        </button>
        <button
          onClick={() => setActiveTab("multisig")}
          className={`text-xs px-4 py-2 font-semibold rounded-lg transition-all flex items-center gap-2 ${
            activeTab === "multisig"
              ? "bg-black text-white shadow-xs"
              : "text-neutral-600 hover:text-black hover:bg-neutral-100"
          }`}
        >
          <span>Pending Approvals (Multi-Sig Queue)</span>
          <span
            className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono font-bold ${
              activeTab === "multisig"
                ? "bg-white/20 text-white"
                : "bg-amber-100 text-amber-800 border border-amber-200"
            }`}
          >
            {proposals.filter((p) => p.status !== "settled").length}
          </span>
        </button>
      </div>

      {activeTab === "multisig" ? (
        <div className="space-y-6">
          {/* Multi-Sig Notification Banner */}
          {multiSigExecutedSuccess && (
            <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-950 flex items-start gap-3 shadow-xs">
              <CheckCircle2 size={18} className="text-emerald-600 shrink-0 mt-0.5" />
              <div className="flex-1">
                <span className="font-semibold">{isDemoMode ? "Demo preview:" : "Payroll status:"}</span>{" "}
                {multiSigExecutedSuccess}
                {multiSigExecutedTxHash && (
                  <a
                    href={payrollExplorerUrl(multiSigExecutedTxHash)}
                    target="_blank"
                    rel="noreferrer"
                    className="ml-2 inline-flex items-center gap-1 font-semibold underline"
                  >
                    View transaction <ExternalLink size={12} />
                  </a>
                )}
              </div>
            </div>
          )}
          {signModalError && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-900">{signModalError}</div>}
          {!isDemoMode && (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleCreatePayrollProposal}
                disabled={!canDisburse || !canRunPayroll}
                className="button button-primary disabled:opacity-50"
              >
                Create on-chain payroll approval
              </button>
              <button
                type="button"
                onClick={handleCreateSharedEnvelope}
                disabled={!canDisburse || !canRunPayroll}
                className="button button-secondary disabled:opacity-50"
              >
                Create shared signed-envelope proposal
              </button>
            </div>
          )}

          {/* Proposals List */}
          <div className="space-y-6">
            {proposals.map((prop) => {
              const signedCount = prop.signers.filter((s) => s.signed).length;
              const thresholdMet = signedCount >= prop.threshold;
              const percent = Math.min(100, Math.round((signedCount / prop.threshold) * 100));
              const remaining = Math.max(0, prop.threshold - signedCount);
              const totalAmount = prop.recipients.reduce((acc, r) => acc + r.amount, 0);

              const connectedAddr = user?.walletAddress || "";
              const activeUserSigner = prop.signers.find(
                (s) => s.address === connectedAddr || (!s.signed && s.role.includes("Signer #3"))
              );
              const userHasSigned = activeUserSigner?.signed;

              return (
                <div
                  key={prop.id}
                  className="rounded-xl border border-black/10 bg-white p-6 shadow-xs space-y-6"
                >
                  {/* Proposal Header */}
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-black/5">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-neutral-100 text-neutral-800 border border-black/5">
                          {prop.id}
                        </span>
                        <h3 className="text-base font-bold text-black">{prop.title}</h3>
                        {prop.status === "settled" ? (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                            SETTLED ON-CHAIN
                          </span>
                        ) : thresholdMet ? (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                            READY TO EXECUTE
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-amber-100 text-amber-800 border border-amber-200">
                            AWAITING SIGNATURES
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-xs text-neutral-500 mt-1">
                        <span>
                          Creator:{" "}
                          <a
                            href={`https://stellar.expert/explorer/testnet/account/${prop.creator}`}
                            target="_blank"
                            rel="noreferrer"
                            className="font-mono underline text-neutral-700 hover:text-black inline-flex items-center gap-0.5"
                          >
                            {prop.creator.slice(0, 6)}...{prop.creator.slice(-4)}
                            <ExternalLink size={9} />
                          </a>
                        </span>
                        <span>•</span>
                        <span className="font-semibold text-neutral-800">
                          Total Amount: ${totalAmount.toFixed(2)} USDC
                        </span>
                        <span>•</span>
                        <span>{prop.recipients.length} recipients</span>
                        <span>•</span>
                        <span>Created: {prop.createdAt}</span>
                        <span>•</span>
                        <span>
                          Token: <code className="font-mono text-black font-semibold">{prop.tokenSymbol}</code> (SAC:{" "}
                          <a
                            href={`https://stellar.expert/explorer/testnet/contract/${prop.tokenContract}`}
                            target="_blank"
                            rel="noreferrer"
                            className="font-mono underline text-neutral-600 hover:text-black inline-flex items-center gap-0.5"
                          >
                            {prop.tokenContract.slice(0, 6)}...{prop.tokenContract.slice(-4)}
                            <ExternalLink size={10} />
                          </a>
                          )
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        onClick={() => handleCopyProposalLink(prop.id)}
                        className="button button-secondary text-xs h-9 px-3 flex items-center gap-1.5"
                        title="Copy shareable proposal link for Discord / Telegram"
                      >
                        {copiedProposalId === prop.id ? (
                          <>
                            <Check size={13} className="text-emerald-600" />
                            <span className="text-emerald-700 font-semibold">Link Copied!</span>
                          </>
                        ) : (
                          <>
                            <Copy size={13} />
                            <span>Share Link</span>
                          </>
                        )}
                      </button>

                      <button
                        onClick={() => setInspectProposal(prop)}
                        className="button button-secondary text-xs h-9 px-3.5 flex items-center gap-1.5"
                      >
                        <Eye size={13} />
                        <span>Review & Sign</span>
                      </button>

                      <button
                        onClick={() => handleExecuteMultiSigBatch(prop.id)}
                        disabled={!thresholdMet || isExecutingMultiSig || prop.status === "settled"}
                        className={`text-xs h-9 px-4 rounded-lg font-semibold flex items-center gap-1.5 transition-all shadow-xs ${
                          prop.status === "settled"
                            ? "bg-neutral-100 text-neutral-400 cursor-not-allowed"
                            : thresholdMet
                            ? "bg-emerald-500 hover:bg-emerald-400 text-black cursor-pointer shadow-sm"
                            : "bg-neutral-200 text-neutral-400 cursor-not-allowed"
                        }`}
                        title={
                          !thresholdMet
                            ? `Requires ${remaining} more signature(s) before batch execution`
                            : "Broadcast batch disbursement on Stellar"
                        }
                      >
                        {isExecutingMultiSig ? (
                          <>
                            <RotateCw size={13} className="animate-spin" />
                            <span>Broadcasting Disbursement...</span>
                          </>
                        ) : prop.status === "settled" ? (
                          <>
                            <CheckCircle2 size={13} className="text-emerald-600" />
                            <span>Disbursed & Settled</span>
                          </>
                        ) : (
                          <>
                            <Zap size={13} className="fill-current text-black" />
                            <span>Broadcast Disbursement ({totalAmount.toFixed(2)} USDC)</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Visual Signer Status Tracker */}
                  <div className="p-4 rounded-xl bg-neutral-50 border border-black/5 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Users size={16} className="text-neutral-500" />
                        <span className="text-xs font-bold uppercase tracking-wider text-black">
                          Signer Status Tracker (Threshold: {prop.threshold} of {prop.totalSigners})
                        </span>
                      </div>
                      <div className="text-xs font-semibold">
                        <span className={thresholdMet ? "text-emerald-600" : "text-amber-700"}>
                          {signedCount} of {prop.threshold} Signatures Collected ({percent}%)
                        </span>
                        {!thresholdMet && (
                          <span className="text-neutral-500 font-normal ml-1">
                            — {remaining} remaining required
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Progress Bar */}
                    <div className="w-full bg-neutral-200 rounded-full h-2.5 overflow-hidden">
                      <div
                        className={`h-2.5 rounded-full transition-all duration-300 ${
                          thresholdMet ? "bg-emerald-500" : "bg-amber-500"
                        }`}
                        style={{ width: `${percent}%` }}
                      />
                    </div>

                    {/* Active Connected User Status Banner */}
                    <div className="pt-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs border-t border-black/5">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-neutral-700">Connected Wallet Status:</span>
                        {userHasSigned ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 bg-emerald-100 px-2 py-0.5 rounded border border-emerald-300">
                            <Check size={11} />
                            Your signature is submitted
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-900 bg-amber-100 px-2 py-0.5 rounded border border-amber-300">
                            <Clock size={11} />
                            You are Signer #3 — Awaiting your cryptographic signature
                          </span>
                        )}
                      </div>

                      {!userHasSigned && prop.status !== "settled" && (
                        <button
                          onClick={() => setInspectProposal(prop)}
                          className="px-3 py-1 rounded bg-black text-white font-semibold text-xs hover:bg-neutral-800 transition-colors self-start sm:self-auto"
                        >
                          Sign Proposal with Freighter
                        </button>
                      )}
                    </div>

                    {/* Signers List */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2">
                      {prop.signers.map((signer, idx) => (
                        <div
                          key={signer.address + idx}
                          className="p-3 rounded-lg bg-white border border-black/10 flex flex-col justify-between text-xs"
                        >
                          <div>
                            <div className="flex items-center justify-between">
                              <span className="font-semibold text-black">{signer.name}</span>
                              {signer.signed ? (
                                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 font-bold inline-flex items-center gap-1">
                                  <Check size={10} />
                                  SIGNED
                                </span>
                              ) : (
                                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200 font-bold inline-flex items-center gap-1">
                                  <Clock size={10} />
                                  AWAITING
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-neutral-500 mt-0.5">{signer.role}</div>
                            <div className="font-mono text-[10px] text-neutral-400 mt-1 truncate">
                              <a
                                href={`https://stellar.expert/explorer/testnet/account/${signer.address}`}
                                target="_blank"
                                rel="noreferrer"
                                className="hover:text-black hover:underline"
                                title="View on Stellar Expert"
                              >
                                {signer.address.slice(0, 8)}...{signer.address.slice(-6)}
                              </a>
                            </div>
                          </div>

                          <div className="mt-3 pt-2 border-t border-black/5 text-[10px] font-mono text-neutral-400">
                            {signer.signed ? (
                              <div className="flex items-center justify-between">
                                <span>{signer.timestamp}</span>
                                {signer.txHash && (
                                  <a
                                    href={`https://stellar.expert/explorer/testnet/tx/${signer.txHash}`}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="text-neutral-600 hover:text-black inline-flex items-center gap-0.5 underline"
                                  >
                                    Verify Tx <ExternalLink size={9} />
                                  </a>
                                )}
                              </div>
                            ) : (
                              <span>Pending authorization</span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Execution Audit Timeline */}
                  <div className="space-y-3">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-black">
                      Execution Audit Timeline
                    </h4>

                    <div className="relative pl-6 space-y-4 border-l-2 border-black/10 ml-2">
                      {/* Step 1: Proposal Created */}
                      <div className="relative">
                        <div className="absolute -left-[31px] top-0 w-4 h-4 rounded-full bg-emerald-500 border-2 border-white flex items-center justify-center">
                          <Check size={10} className="text-white" />
                        </div>
                        <div className="text-xs">
                          <div className="font-semibold text-black">1. Proposal Created</div>
                          <p className="text-[11px] text-neutral-500 mt-0.5">
                            Batch disbursement of {totalAmount.toFixed(2)} USDC proposed by{" "}
                            <a
                              href={`https://stellar.expert/explorer/testnet/account/${prop.creator}`}
                              target="_blank"
                              rel="noreferrer"
                              className="font-mono underline text-neutral-700"
                            >
                              {prop.creator.slice(0, 8)}...{prop.creator.slice(-4)}
                            </a>{" "}
                            on {prop.createdAt}.
                          </p>
                        </div>
                      </div>

                      {/* Step 2: Signatures Collected */}
                      <div className="relative">
                        <div
                          className={`absolute -left-[31px] top-0 w-4 h-4 rounded-full border-2 border-white flex items-center justify-center ${
                            thresholdMet ? "bg-emerald-500 text-white" : "bg-amber-500 text-white"
                          }`}
                        >
                          {thresholdMet ? <Check size={10} className="text-white" /> : <Clock size={10} className="text-white" />}
                        </div>
                        <div className="text-xs">
                          <div className="font-semibold text-black">2. Signatures Collected</div>
                          <p className="text-[11px] text-neutral-500 mt-0.5">
                            {signedCount} of {prop.threshold} required M-of-N threshold signatures collected.
                          </p>
                          <div className="flex flex-wrap gap-2 mt-1">
                            {prop.signers
                              .filter((s) => s.signed && s.txHash)
                              .map((s) => (
                                <a
                                  key={s.address}
                                  href={`https://stellar.expert/explorer/testnet/tx/${s.txHash}`}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-[10px] font-mono px-2 py-0.5 rounded bg-neutral-100 text-neutral-700 hover:text-black border border-black/5 inline-flex items-center gap-1"
                                >
                                  <span>{s.name} Sig</span>
                                  <ExternalLink size={9} />
                                </a>
                              ))}
                          </div>
                        </div>
                      </div>

                      {/* Step 3: Ledger Broadcast */}
                      <div className="relative">
                        <div
                          className={`absolute -left-[31px] top-0 w-4 h-4 rounded-full border-2 border-white flex items-center justify-center ${
                            prop.status === "settled"
                              ? "bg-emerald-500 text-white"
                              : thresholdMet
                              ? "bg-blue-500 text-white animate-pulse"
                              : "bg-neutral-300 text-neutral-600"
                          }`}
                        >
                          {prop.status === "settled" ? <Check size={10} className="text-white" /> : <Zap size={9} className="text-white" />}
                        </div>
                        <div className="text-xs">
                          <div className="font-semibold text-black">3. Ledger Broadcast</div>
                          <p className="text-[11px] text-neutral-500 mt-0.5">
                            {prop.status === "settled"
                              ? "Transaction envelope broadcast to Stellar Soroban RPC."
                              : thresholdMet
                              ? "Threshold satisfied. Ready for atomic ledger broadcast."
                              : "Awaiting threshold satisfaction before broadcasting envelope."}
                          </p>
                        </div>
                      </div>

                      {/* Step 4: Settled on Stellar Testnet */}
                      <div className="relative">
                        <div
                          className={`absolute -left-[31px] top-0 w-4 h-4 rounded-full border-2 border-white flex items-center justify-center ${
                            prop.status === "settled"
                              ? "bg-emerald-500 text-white"
                              : "bg-neutral-300 text-neutral-600"
                          }`}
                        >
                          {prop.status === "settled" ? <Check size={10} className="text-white" /> : <Lock size={9} className="text-white" />}
                        </div>
                        <div className="text-xs">
                          <div className="font-semibold text-black">4. Settled on Stellar Testnet</div>
                          {prop.status === "settled" ? (
                            <p className="text-[11px] text-neutral-600 mt-0.5">
                              Finalized on-chain at {prop.settledAt}.{" "}
                              <a
                                href={`https://stellar.expert/explorer/testnet/tx/${prop.settlementTxHash}`}
                                target="_blank"
                                rel="noreferrer"
                                className="font-mono underline text-emerald-700 font-semibold inline-flex items-center gap-0.5"
                              >
                                View Settlement on Stellar Expert <ExternalLink size={10} />
                              </a>
                            </p>
                          ) : (
                            <p className="text-[11px] text-neutral-400 mt-0.5">
                              Final settlement pending batch execution.
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
            {!proposals.length && <p className="rounded-xl border border-dashed border-black/20 p-6 text-sm text-neutral-500">
              No payroll proposals yet. Prepare a valid batch in Direct Batch Payroll, then propose it here.
            </p>}
          </div>
        </div>
      ) : (
        <>
          {/* 1. Header with Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-xl font-bold tracking-tight text-black">
              Batch Payroll Engine
            </h2>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-black text-white font-bold tracking-wide">
              SUPERPOWER
            </span>
          </div>
          <p className="text-xs text-neutral-500 mt-0.5">
            Disburse global contractor payroll in USDC with a single signature on Stellar Soroban.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto flex-wrap">
          <input
            type="file"
            accept=".csv"
            ref={fileInputRef}
            onChange={handleFileUpload}
            className="hidden"
          />
          <button
            onClick={() => fileInputRef.current?.click()}
            className="button button-secondary text-xs h-9 px-3 flex items-center gap-1.5"
          >
            <Upload size={13} />
            <span>Upload CSV</span>
          </button>
          <button
            onClick={handleDownloadTemplate}
            className="button button-secondary text-xs h-9 px-3 flex items-center gap-1.5"
            title="Download blank sample CSV"
          >
            <Download size={13} />
            <span>Template</span>
          </button>
          <button
            onClick={handleExportCleanedCsv}
            disabled={preflightErrors.size > 0 || uploadErrors.length > 0 || recipients.length === 0}
            className="button button-secondary text-xs h-9 px-3 flex items-center gap-1.5 disabled:opacity-50"
            title="Export the corrected, validated payroll CSV"
          >
            <FileSpreadsheet size={13} />
            <span>Export Clean CSV</span>
          </button>
          <button
            onClick={() => setIsAddingManual(true)}
            className="button button-secondary text-xs h-9 px-3 flex items-center gap-1.5"
          >
            <Plus size={13} />
            <span>Add Row</span>
          </button>
          <button
            onClick={handleSimulatePayroll}
            disabled={isSimulating || isExecuting || readyCount === 0}
            title="Simulate the batch against Soroban RPC without signing"
            className="button button-secondary text-xs h-9 px-3 flex items-center gap-1.5 disabled:opacity-50"
          >
            {isSimulating ? <RotateCw size={13} className="animate-spin" /> : <FlaskConical size={13} />}
            <span>Simulate Payroll Run</span>
          </button>
          <button
            onClick={handleLoadSampleCSV}
            className="button button-secondary text-xs h-9 px-3 text-neutral-600 hover:text-black"
          >
            Reset Demo
          </button>
          <button
            onClick={() => setShowSplitCalculator((prev) => !prev)}
            className={`button text-xs h-9 px-3 flex items-center gap-1.5 transition-all ${
              showSplitCalculator
                ? "bg-indigo-600 text-white border-indigo-700 shadow-xs"
                : "button-secondary"
            }`}
            title="Toggle interactive team split calculator"
          >
            <Calculator size={13} />
            <span>Split Calculator</span>
          </button>
        </div>
      </div>

      {/* Interactive Split Calculator */}
      {showSplitCalculator && (
        <SplitCalculator
          onApplyToBatch={(newRecipients) => {
            setRecipients(newRecipients);
            setDisbursedSuccess(null);
            setUploadErrors([]);
            setEditedAmounts({});
          }}
        />
      )}

      {/* Success Notification Banner */}
      {disbursedSuccess && (
        <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-950 flex items-start gap-3 animate-in fade-in duration-200 shadow-xs">
          <CheckCircle2 size={18} className="text-emerald-600 shrink-0 mt-0.5" />
          <div className="flex-1">
            <span className="font-semibold">{isDemoMode ? "Demo preview:" : "Confirmed on-chain:"}</span>{" "}
            {disbursedSuccess}
            {disbursedTxHash && (
              <a
                href={payrollExplorerUrl(disbursedTxHash)}
                target="_blank"
                rel="noreferrer"
                className="ml-2 inline-flex items-center gap-1 font-semibold underline"
              >
                View transaction <ExternalLink size={12} />
              </a>
            )}
          </div>
        </div>
      )}

      {/* CSV Validation Error Banner */}
      {duplicates.size > 0 && <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm">
        <p>{duplicates.size} duplicate recipient {duplicates.size === 1 ? "wallet" : "wallets"} found. Merge amounts or remove duplicate rows before running payroll.</p>
        <button className="button button-secondary mt-3 px-3 py-2" onClick={() => {
          try { setRecipients(mergeDuplicateRecipients(recipients)); }
          catch (reason) { setUploadErrors([{ row: 0, reason: reason instanceof Error ? reason.message : "Unable to merge payouts" }]); }
        }}>Merge duplicate amounts</button></div>}
      {uploadErrors.length > 0 && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-xs text-red-950 space-y-2 animate-in fade-in duration-200 shadow-xs">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 font-semibold text-red-700">
              <AlertCircle size={16} className="shrink-0 text-red-600" />
              <span>
                {uploadErrors.length} {uploadErrors.length === 1 ? "row" : "rows"} rejected due to validation errors (not marked ready):
              </span>
            </div>
            <button
              onClick={() => setUploadErrors([])}
              className="p-1 rounded text-red-400 hover:text-red-700 hover:bg-red-100 transition-colors cursor-pointer"
              title="Dismiss errors"
            >
              <X size={14} />
            </button>
          </div>
          <ul className="list-disc list-inside space-y-1 pl-1 text-red-800 font-mono text-[11px] max-h-48 overflow-y-auto">
            {uploadErrors.map((err, idx) => (
              <li key={idx}>
                {err.row > 0 ? (
                  <span className="font-semibold text-red-900">Row {err.row}: </span>
                ) : null}
                <span>{err.reason}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 2. Top Summary Ribbon & Run Batch CTA */}
      <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
        <div className="p-5 rounded-xl bg-white border border-black/10 shadow-xs">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
            Total Payout Amount
          </div>
          <div className="text-3xl font-bold text-black mt-2 tracking-tight">
            {totalPayout.toLocaleString("en-US", { minimumFractionDigits: 2 })}{" "}
            <span className="text-sm font-semibold text-neutral-500 font-mono">USDC</span>
          </div>
          <div className="text-xs text-neutral-500 mt-1">
            Across {readyCount} contractor wallets
          </div>
        </div>

        <div className="p-5 rounded-xl bg-white border border-black/10 shadow-xs">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
            Ledger Execution
          </div>
          <div className="text-3xl font-bold text-black mt-2 tracking-tight">
            1 Signature
          </div>
          <div className="text-xs text-neutral-500 mt-1">
            All transfers split atomically on-chain
          </div>
        </div>

        <div className="p-5 rounded-xl bg-white border border-black/10 shadow-xs">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400">
            Network Gas Overhead
          </div>
          <div className="text-3xl font-bold text-emerald-600 mt-2 tracking-tight">
            &lt; $0.001
          </div>
          <div className="text-xs text-neutral-500 mt-1">
            Sub-cent Soroban fee for entire batch
          </div>
        </div>

        <div className="p-5 rounded-xl bg-neutral-900 text-white flex flex-col justify-between shadow-xs">
          <div>
            <div className="text-[10px] font-mono text-neutral-400 uppercase tracking-wider">
              {t("payroll.oneClick")}
            </div>
            <div className="text-sm font-bold mt-1">
              {t("payroll.readyToExecute")}
            </div>
          </div>

          <button
            onClick={handleRunBatchPayroll}
            disabled={isExecuting || !canDisburse || !canRunPayroll}
            title={canRunPayroll ? undefined : t("payroll.noPermission")}
            className="w-full mt-3 button bg-white text-black hover:bg-neutral-100 font-bold text-xs h-10 px-4 flex items-center justify-center gap-2 disabled:opacity-50 transition-all cursor-pointer shadow-xs"
          >
            {isExecuting ? (
              <>
                <RotateCw size={14} className="animate-spin text-black" />
                <span>{t("payroll.broadcasting")}</span>
              </>
            ) : (
              <>
                <Zap size={14} className="text-black" />
                <span>{t("payroll.runBatch", { count: readyCount })}</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Manual Add Form Row */}
      {isAddingManual && (
        <form
          onSubmit={handleAddManual}
          className="p-4 rounded-xl border border-black/20 bg-neutral-50 space-y-3 animate-in fade-in duration-150"
        >
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-bold text-black uppercase tracking-wider">
              Add Contractor Payout Manually
            </h4>
            <button
              type="button"
              onClick={() => setIsAddingManual(false)}
              className="text-xs text-neutral-400 hover:text-black"
            >
              Cancel
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <input
              type="text"
              required
              placeholder="Contractor Name"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              className="rounded-lg border border-black/10 px-3 py-2 text-xs bg-white text-black"
            />
            <input
              type="text"
              placeholder="Role (e.g. Lead Engineer)"
              value={newRole}
              onChange={(e) => setNewRole(e.target.value)}
              className="rounded-lg border border-black/10 px-3 py-2 text-xs bg-white text-black"
            />
            <input
              type="text"
              required
              placeholder="Stellar Address (Starts with G...)"
              value={newWallet}
              onChange={(e) => setNewWallet(e.target.value)}
              className="rounded-lg border border-black/10 px-3 py-2 text-xs font-mono bg-white text-black"
            />
            <div className="flex items-center gap-2">
              <input
                type="number"
                required
                min="0.0000001"
                step="0.0000001"
                placeholder="USDC Amount"
                value={newAmount}
                onChange={(e) => setNewAmount(e.target.value)}
                className="w-full rounded-lg border border-black/10 px-3 py-2 text-xs font-mono bg-white text-black"
              />
              <button
                type="submit"
                className="button button-primary text-xs h-9 px-4 shrink-0"
              >
                Add
              </button>
            </div>
          </div>
        </form>
      )}

      {/* 3. Recipients Table */}
      <div className="rounded-xl border bg-white p-4 text-xs">
        <button className="button button-secondary px-3 py-2" onClick={() => setShowAddressBook((previous) => !previous)}>Saved contractors ({contractors.length})</button>
        {bookError && <p role="alert" className="mt-2 text-red-700">{bookError}</p>}
        {showAddressBook && <div className="mt-3 max-h-64 overflow-auto space-y-2">
          <p className="text-neutral-500">Addresses are validated as Stellar public keys. Confirm ownership with the contractor before payment.</p>
          {contractors.length === 0 && <p>No saved contractors yet. Use “Save contractor” on a payout row.</p>}
          {contractors.map((contractor) => <div key={contractor.walletAddress} className="flex flex-wrap items-center gap-3 rounded-lg border p-3">
            <div className="min-w-0 flex-1"><strong>{contractor.name}</strong><p className="break-all font-mono">{contractor.walletAddress}</p><p><PriceDisplay amount={contractor.amount} /></p></div>
            <button className="button button-secondary px-3 py-2" disabled={isExecuting} onClick={() => {
              setRecipients((previous) => [...previous, { ...contractor, id: crypto.randomUUID(), network: "stellar-testnet", status: "ready" }]); setDisbursedSuccess(null);
            }}>Quick add</button>
            <button aria-label={`Remove ${contractor.name} from address book`} onClick={async () => {
              if (!isDemoMode && contractor.id) {
                try {
                  await deletePayrollContact(contractor.id);
                } catch (err) {
                  setBookError(err instanceof Error ? err.message : "The contractor could not be removed.");
                  return;
                }
              }
              setContractors((prev) => prev.filter((row) => row.walletAddress !== contractor.walletAddress));
            }}>Remove</button>
          </div>)}
        </div>}
      </div>
      <div className="rounded-xl border border-black/10 bg-white overflow-hidden shadow-xs">
        <div className="flex flex-wrap items-center gap-3 border-b p-4 text-xs"><label htmlFor="payroll-search">Search payouts</label>
          <input id="payroll-search" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name or wallet address"
            className="min-w-0 flex-1 rounded-lg border px-3 py-2" /><span role="status">{visibleRecipients.length} of {recipients.length} recipients</span></div>
        <div className="p-4 px-5 border-b border-black/10 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FileSpreadsheet size={16} className="text-black" />
            <h3 className="text-sm font-bold text-black">
              Payroll Distribution Manifest
            </h3>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-neutral-100 text-neutral-600">
              {recipients.length} recipients
            </span>
          </div>

          <div className="text-xs font-mono text-neutral-500">
            Soroban Contract: <span className="text-black font-semibold">CAZBZB...YQNG</span>
          </div>
        </div>

        {recipients.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-neutral-50/80 border-b border-black/10 text-neutral-500 uppercase tracking-wider font-semibold text-[10px]">
                <tr>
                  <th className="py-3.5 px-5" aria-sort={sortColumn === "name" ? sortDirection === "asc" ? "ascending" : "descending" : "none"}><button onClick={() => sortBy("name")}>{t("payroll.contractor")} {sortColumn === "name" ? sortDirection === "asc" ? "↑" : "↓" : "↕"}</button></th>
                  <th className="py-3.5 px-4">{t("payroll.role")}</th>
                  <th className="py-3.5 px-4">{t("payroll.address")}</th>
                  <th className="py-3.5 px-4" aria-sort={sortColumn === "amount" ? sortDirection === "asc" ? "ascending" : "descending" : "none"}><button onClick={() => sortBy("amount")}>{t("payroll.amount")} {sortColumn === "amount" ? sortDirection === "asc" ? "↑" : "↓" : "↕"}</button></th>
                  <th className="py-3.5 px-4">{t("payroll.status")}</th>
                  <th className="py-3.5 px-5 text-right">{t("payroll.action")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/5 text-neutral-700">
                {visibleRecipients.map((rec, rowIndex) => (
                  <tr key={rec.id} className={preflightErrors.has(rec.id) ? "bg-red-50" : "hover:bg-neutral-50/50 transition-colors"}>
                    <td className="py-4 px-5 font-semibold text-black">
                      <input aria-label="Recipient name" data-grid-row={rowIndex} data-grid-col={0} onKeyDown={e => gridKeyDown(e,rowIndex,0)} title={preflightErrors.get(rec.id)?.find(x=>x.includes("name"))} value={rec.name} disabled={rec.status === "disbursed"} onChange={e => editRecipient(rec.id, "name", e.target.value)} className={`w-32 rounded border p-2 ${preflightErrors.get(rec.id)?.some(x=>x.includes("name"))?"border-red-400 bg-red-50":"border-black/10"}`} />
                      {preflightErrors.has(rec.id) && <div role="alert" className="text-red-700 text-[10px]">{preflightErrors.get(rec.id)?.join("; ")}</div>}
                    </td>

                    <td className="py-4 px-4 text-neutral-600">
                      <input aria-label="Recipient role" data-grid-row={rowIndex} data-grid-col={1} onKeyDown={e => gridKeyDown(e,rowIndex,1)} value={rec.role} disabled={rec.status === "disbursed"} onChange={e => editRecipient(rec.id, "role", e.target.value)} className="w-28 rounded border border-black/10 p-2" />
                    </td>

                    <td className="py-4 px-4">
                      <div className="flex items-center gap-1.5">
                        <input aria-label="Stellar wallet" data-grid-row={rowIndex} data-grid-col={2} onKeyDown={e => gridKeyDown(e,rowIndex,2)} title={preflightErrors.get(rec.id)?.find(x=>x.toLowerCase().includes("wallet")||x.toLowerCase().includes("stellar")||x.toLowerCase().includes("address"))} value={rec.walletAddress} disabled={rec.status === "disbursed"} onChange={e => editRecipient(rec.id, "walletAddress", e.target.value)} className={`w-52 rounded border p-2 font-mono ${preflightErrors.get(rec.id)?.some(x=>/wallet|stellar|address/i.test(x))?"border-red-400 bg-red-50":"border-black/10"}`} />
                        <button
                          onClick={() => copyToClipboard(rec.walletAddress, rec.id)}
                          className="p-1 rounded hover:bg-black/5 text-neutral-400 hover:text-black transition-colors"
                          title="Copy address"
                        >
                          {copiedKey === rec.id ? (
                            <Check size={11} className="text-emerald-600" />
                          ) : (
                            <Copy size={11} />
                          )}
                        </button>
                        <a
                          href={`https://stellar.expert/explorer/testnet/account/${rec.walletAddress}`}
                          target="_blank"
                          rel="noreferrer"
                          className="p-1 rounded hover:bg-black/5 text-neutral-400 hover:text-black transition-colors"
                          title="View on Stellar Expert"
                        >
                          <ExternalLink size={11} />
                        </a>
                      </div>
                    </td>

                    <td className="py-4 px-4 font-mono font-bold text-black text-sm">
                      <input aria-label="USDC amount" data-grid-row={rowIndex} data-grid-col={3} onKeyDown={e => gridKeyDown(e,rowIndex,3)} title={preflightErrors.get(rec.id)?.find(x=>x.toLowerCase().includes("amount"))} inputMode="decimal" value={editedAmounts[rec.id] ?? String(rec.amount)} disabled={rec.status === "disbursed"} onChange={e => editRecipient(rec.id, "amount", e.target.value)} className={`w-24 rounded border p-2 ${preflightErrors.get(rec.id)?.some(x=>x.toLowerCase().includes("amount"))?"border-red-400 bg-red-50":"border-black/10"}`} />
                    </td>

                    <td className="py-4 px-4">
                      {rec.status === "disbursed" ? (
                        <span className="inline-flex items-center gap-1 text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 font-medium">
                          <CheckCircle2 size={11} />
                          DISBURSED
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[10px] font-mono px-2 py-0.5 rounded bg-neutral-100 text-neutral-700 border border-black/5 font-medium">
                          {preflightErrors.has(rec.id) ? "FIX REQUIRED" : "READY"}
                        </span>
                      )}
                    </td>

                    <td className="py-4 px-5 text-right">
                      <button className="mr-2 text-xs underline" onClick={() => saveContractor(rec)}>Save contractor</button>
                      <button
                        onClick={() => handleRemove(rec.id)}
                        className="p-1.5 rounded text-neutral-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                        title="Remove recipient"
                      >
                        <Trash2 size={14} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {visibleRecipients.length === 0 && <p className="p-6 text-center text-xs">No payouts match your search.</p>}
          </div>
        ) : (
          <div className="py-16 text-center">
            <div className="w-12 h-12 rounded-full bg-neutral-100 text-neutral-400 flex items-center justify-center mx-auto mb-3">
              <SendHorizontal size={22} />
            </div>
            <h4 className="font-semibold text-black text-sm">No recipients in payroll batch</h4>
            <p className="text-xs text-neutral-500 max-w-sm mx-auto mt-1 leading-relaxed">
              Upload a contractor CSV spreadsheet or click &quot;Reset Demo&quot; to test a batch payout.
            </p>
            <button
              onClick={handleLoadSampleCSV}
              className="button button-primary text-xs h-9 px-4 mt-4"
            >
              Load Sample Batch
            </button>
          </div>
        )}
      </div>

      {/* Superpower Callout */}
      <div className="p-4 rounded-xl bg-neutral-50 border border-black/5 flex items-start gap-3 text-xs text-neutral-600">
        <ShieldCheck size={18} className="text-black shrink-0 mt-0.5" />
        <div>
          <span className="font-semibold text-black">Atomic Batch Disbursement Guarantees:</span>
          {" "}Unlike traditional chains where payouts happen as N individual transactions that can partially fail, Orbit&apos;s Soroban smart contract (<code className="font-mono text-[11px] text-black">batch_disburse</code>) executes all transfers atomically. Either every single contractor gets paid, or the transaction safely rolls back.
        </div>
      </div>
        </>
      )}

      {/* Approval Sign-Off Modal (#250) */}
      {inspectProposal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="w-full max-w-2xl rounded-xl bg-white border border-black/10 shadow-2xl p-6 max-h-[90vh] overflow-y-auto text-black">
            <div className="flex items-center justify-between pb-4 border-b border-black/10">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-black/5 flex items-center justify-center text-black">
                  <ShieldCheck size={18} />
                </div>
                <div>
                  <h3 className="text-base font-bold text-black tracking-tight">
                    Multi-Sig Approval Sign-Off
                  </h3>
                  <p className="text-xs text-neutral-500">
                    Verify recipient split breakdown, token contract address, and submit cryptographic signature.
                  </p>
                </div>
              </div>
              <button
                onClick={() => setInspectProposal(null)}
                className="p-1.5 rounded-lg text-neutral-400 hover:text-black hover:bg-neutral-100 transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            <div className="mt-5 space-y-5">
              {/* Token Contract Verification */}
              <div className="p-3.5 rounded-xl bg-neutral-50 border border-black/5 text-xs space-y-1">
                <span className="text-[10px] uppercase font-bold text-neutral-400 tracking-wider">
                  Verified Token Contract (SEP-0041 SAC)
                </span>
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs font-semibold text-black break-all">
                    {inspectProposal.tokenContract}
                  </span>
                  <a
                    href={`https://stellar.expert/explorer/testnet/contract/${inspectProposal.tokenContract}`}
                    target="_blank"
                    rel="noreferrer"
                    className="p-1 rounded text-neutral-500 hover:text-black shrink-0 ml-2"
                    title="View contract on Stellar Expert"
                  >
                    <ExternalLink size={13} />
                  </a>
                </div>
              </div>

              {/* Recipient Split Breakdown Table */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-black">
                    Recipient Split Breakdown ({inspectProposal.recipients.length} contractors)
                  </span>
                  <span className="font-mono text-xs font-bold text-black">
                    Total:{" "}
                    ${inspectProposal.recipients
                      .reduce((acc, r) => acc + r.amount, 0)
                      .toFixed(2)}{" "}
                    USDC
                  </span>
                </div>

                <div className="rounded-lg border border-black/10 overflow-hidden">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-neutral-50 border-b border-black/10 text-[10px] text-neutral-500 uppercase font-semibold">
                      <tr>
                        <th className="py-2.5 px-3">Contractor</th>
                        <th className="py-2.5 px-3">Stellar Address</th>
                        <th className="py-2.5 px-3 text-right">Amount (USDC)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-black/5 text-neutral-700">
                      {inspectProposal.recipients.map((r) => (
                        <tr key={r.id}>
                          <td className="py-2.5 px-3 font-medium text-black">
                            {r.name}
                            <div className="text-[10px] text-neutral-400">{r.role}</div>
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-neutral-500">
                            {r.walletAddress.slice(0, 8)}...{r.walletAddress.slice(-6)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono font-bold text-black">
                            ${r.amount.toFixed(2)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {signModalError && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">
                  {signModalError}
                </div>
              )}

              {/* Connected Wallet Verification & Role State */}
              {(() => {
                const connectedAddr = user?.walletAddress || "";
                const isAuthorized = Boolean(
                  connectedAddr &&
                    inspectProposal.signers.some(
                      (s) => s.address.toLowerCase() === connectedAddr.toLowerCase() || s.role.includes("Signer #3")
                    )
                );
                const currentSigner = inspectProposal.signers.find(
                  (s) =>
                    connectedAddr &&
                    (s.address.toLowerCase() === connectedAddr.toLowerCase() || s.role.includes("Signer #3"))
                );
                const hasSigned = Boolean(currentSigner?.signed);

                if (!isAuthorized) {
                  return (
                    <div className="p-4 rounded-xl bg-neutral-900 border border-neutral-800 text-xs text-neutral-300 flex items-start gap-3">
                      <Shield size={16} className="text-amber-400 shrink-0 mt-0.5" />
                      <div className="space-y-1">
                        <div className="font-semibold text-white">View-Only Mode</div>
                        <p className="text-neutral-400">
                          Your connected wallet (
                          <code className="font-mono text-neutral-300">
                            {connectedAddr ? `${connectedAddr.slice(0, 8)}...${connectedAddr.slice(-6)}` : "No wallet connected"}
                          </code>
                          ) is not in the authorized signer list for this proposal. You may review the recipient split breakdown and audit trail in view-only mode, but only authorized multisig keys can submit cryptographic signatures.
                        </p>
                      </div>
                    </div>
                  );
                }

                return (
                  <div className="p-3.5 rounded-xl bg-neutral-50 border border-neutral-200 text-xs flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <ShieldCheck size={16} className="text-emerald-600 shrink-0" />
                      <div>
                        <span className="font-semibold text-neutral-900">Authorized Signer Detected:</span>{" "}
                        <span className="text-neutral-600">{currentSigner?.name || "Treasury Co-Signer"} ({currentSigner?.role})</span>
                      </div>
                    </div>
                    {hasSigned ? (
                      <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-mono font-bold text-[10px] inline-flex items-center gap-1 border border-emerald-300">
                        <Check size={10} /> Signature Submitted
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-800 font-mono font-bold text-[10px] inline-flex items-center gap-1 border border-amber-300">
                        <Clock size={10} /> Signature Required
                      </span>
                    )}
                  </div>
                );
              })()}

              {/* Modal Footer / Signature action */}
              <div className="flex items-center justify-between pt-4 border-t border-black/10">
                <button
                  type="button"
                  onClick={() => setInspectProposal(null)}
                  className="button button-secondary text-xs h-9 px-4"
                >
                  Close
                </button>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleCopyProposalLink(inspectProposal.id)}
                    className="button button-secondary text-xs h-9 px-3.5 flex items-center gap-1.5"
                    title="Copy shareable proposal link"
                  >
                    {copiedProposalId === inspectProposal.id ? (
                      <>
                        <Check size={13} className="text-emerald-600" />
                        <span className="text-emerald-700 font-semibold">Link Copied!</span>
                      </>
                    ) : (
                      <>
                        <Copy size={13} />
                        <span>Copy Link</span>
                      </>
                    )}
                  </button>

                  {(() => {
                    const connectedAddr = user?.walletAddress || "";
                    const isAuthorized = Boolean(
                      connectedAddr &&
                        inspectProposal.signers.some(
                          (s) => s.address.toLowerCase() === connectedAddr.toLowerCase() || s.role.includes("Signer #3")
                        )
                    );
                    const currentSigner = inspectProposal.signers.find(
                      (s) =>
                        connectedAddr &&
                        (s.address.toLowerCase() === connectedAddr.toLowerCase() || s.role.includes("Signer #3"))
                    );
                    const hasSigned = Boolean(currentSigner?.signed);

                    if (!isAuthorized) {
                      return (
                        <button
                          type="button"
                          disabled
                          className="button button-secondary text-xs h-9 px-4 opacity-60 cursor-not-allowed inline-flex items-center gap-1.5"
                        >
                          <Lock size={13} />
                          <span>View-Only Mode</span>
                        </button>
                      );
                    }

                    return (
                      <button
                        type="button"
                        onClick={() => handleSignProposal(inspectProposal.id)}
                        disabled={
                          isSigningFreighter ||
                          inspectProposal.status === "settled" ||
                          hasSigned
                        }
                        className="button button-primary text-xs h-9 px-4 bg-black text-white hover:bg-neutral-800 disabled:opacity-50 inline-flex items-center gap-1.5"
                      >
                        {isSigningFreighter ? (
                          <>
                            <RotateCw size={13} className="animate-spin" />
                            <span>Signing with Freighter...</span>
                          </>
                        ) : hasSigned ? (
                          <>
                            <Check size={13} className="text-emerald-400" />
                            <span>Signed by You</span>
                          </>
                        ) : (
                          <>
                            <ShieldCheck size={13} className="text-emerald-400" />
                            <span>Submit Signature (Freighter)</span>
                          </>
                        )}
                      </button>
                    );
                  })()}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Dry-run simulation inspector (#147) */}
      <PayrollSimulationModal
        isOpen={isSimulationOpen}
        isLoading={isSimulating}
        result={simulationResult}
        onClose={() => setIsSimulationOpen(false)}
      />
    </div>
  );
}
