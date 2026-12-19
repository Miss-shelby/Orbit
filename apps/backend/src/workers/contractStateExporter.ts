/**
 * Issue #185: Contract State Snapshot Backup Worker
 * Exports complete on-chain contract state for disaster recovery
 */

import { rpc as SorobanRpc, scValToNative, xdr } from '@stellar/stellar-sdk';
import { createHash } from 'crypto';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { writeFileSync } from 'fs';

export interface ContractSnapshot {
  version: string;
  contractId: string;
  exportedAt: string;
  ledgerSequence: number;
  checksum: string;
  data: {
    vaults: VaultEntry[];
    plans: PlanEntry[];
    admins: string[];
    merchantVolumes: Record<string, string>;
  };
}

export interface VaultEntry {
  user: string;
  merchant: string;
  amountPerInterval: string;
  interval: number;
  status: string;
  lastPullTime: number;
}

export interface PlanEntry {
  id: string;
  merchant: string;
  name: string;
  amount: string;
  interval: number;
  active: boolean;
}

export class ContractStateExporter {
  private rpc: SorobanRpc.Server;
  private s3: S3Client;
  private contractId: string;

  constructor(rpcUrl: string, contractId: string) {
    this.rpc = new SorobanRpc.Server(rpcUrl);
    this.s3 = new S3Client({ region: process.env.AWS_REGION || 'us-east-1' });
    this.contractId = contractId;
  }

  /**
   * Export complete contract state snapshot
   */
  async exportState(): Promise<ContractSnapshot> {
    console.log(`Exporting contract state for ${this.contractId}...`);

    // Get current ledger sequence
    const latestLedger = await this.rpc.getLatestLedger();
    const ledgerSequence = latestLedger.sequence;

    // Fetch all contract entries
    const entries = await this.getAllLedgerEntries();

    // Parse entries into structured data
    const vaults = this.parseVaults(entries);
    const plans = this.parsePlans(entries);
    const admins = this.parseAdmins(entries);
    const merchantVolumes = this.parseMerchantVolumes(entries);

    const snapshot: ContractSnapshot = {
      version: '1.0',
      contractId: this.contractId,
      exportedAt: new Date().toISOString(),
      ledgerSequence,
      checksum: '', // Will be computed below
      data: {
        vaults,
        plans,
        admins,
        merchantVolumes,
      },
    };

    // Compute checksum
    snapshot.checksum = this.computeChecksum(snapshot);

    console.log(`Exported ${vaults.length} vaults, ${plans.length} plans`);
    return snapshot;
  }

  /**
   * Get all ledger entries for the contract
   */
  private async getAllLedgerEntries(): Promise<xdr.LedgerEntryData[]> {
    const entries: xdr.LedgerEntryData[] = [];
    const keys = [
      { key: xdr.ScVal.scvSymbol('Admin'), durability: SorobanRpc.Durability.Instance },
      { key: xdr.ScVal.scvSymbol('Admins'), durability: SorobanRpc.Durability.Instance },
      { key: xdr.ScVal.scvSymbol('Vaults'), durability: SorobanRpc.Durability.Persistent },
      { key: xdr.ScVal.scvSymbol('Plans'), durability: SorobanRpc.Durability.Persistent },
      { key: xdr.ScVal.scvSymbol('MerchantVolumes'), durability: SorobanRpc.Durability.Persistent },
    ];

    let hadError = false;
    let lastError: unknown;

    for (const { key, durability } of keys) {
      try {
        const response = await this.rpc.getContractData(this.contractId, key, durability);
        if (response.val) {
          entries.push(response.val);
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        if (!/not found/i.test(msg)) {
          hadError = true;
          lastError = error;
          console.error('Error fetching ledger entry:', error);
        }
      }
    }

    if (hadError && entries.length === 0) {
      throw lastError instanceof Error
        ? lastError
        : new Error(`Failed to fetch contract ledger entries: ${String(lastError)}`);
    }

    return entries;
  }

  private decodeContractData(entry: xdr.LedgerEntryData): { key: unknown; val: unknown } {
    const anyEntry = entry as unknown as {
      contractData?:
        | { key: xdr.ScVal | (() => xdr.ScVal); val: xdr.ScVal | (() => xdr.ScVal) }
        | (() => { key: xdr.ScVal | (() => xdr.ScVal); val: xdr.ScVal | (() => xdr.ScVal) });
    };
    let data:
      | { key: xdr.ScVal | (() => xdr.ScVal); val: xdr.ScVal | (() => xdr.ScVal) }
      | undefined;
    try {
      data =
        typeof anyEntry?.contractData === 'function'
          ? anyEntry.contractData()
          : anyEntry?.contractData;
    } catch {
      data = undefined;
    }
    if (!data) {
      throw new Error('Expected contractData ledger entry');
    }
    const keyVal = typeof data.key === 'function' ? data.key() : data.key;
    const valVal = typeof data.val === 'function' ? data.val() : data.val;
    return {
      key: scValToNative(keyVal),
      val: scValToNative(valVal),
    };
  }

  /**
   * Parse vault entries from contract storage
   */
  parseVaults(entries: xdr.LedgerEntryData[]): VaultEntry[] {
    const vaults: VaultEntry[] = [];

    for (const entry of entries) {
      const { key, val } = this.decodeContractData(entry);
      const keyTag = Array.isArray(key) ? String(key[0]) : String(key);

      if (keyTag === 'Vault' && val && typeof val === 'object') {
        const v = val as Record<string, unknown>;
        vaults.push({
          user: String(v.user ?? (Array.isArray(key) ? key[1] : '')),
          merchant: String(v.merchant ?? (Array.isArray(key) ? key[2] : '')),
          amountPerInterval: String(v.amount_per_interval ?? v.amountPerInterval ?? '0'),
          interval: Number(v.interval ?? 0),
          status: String(v.status ?? 'active'),
          lastPullTime: Number(v.last_pull_time ?? v.lastPullTime ?? 0),
        });
      } else if (keyTag === 'Vaults' && Array.isArray(val)) {
        for (const item of val as Array<Record<string, unknown>>) {
          vaults.push({
            user: String(item.user ?? ''),
            merchant: String(item.merchant ?? ''),
            amountPerInterval: String(item.amount_per_interval ?? item.amountPerInterval ?? '0'),
            interval: Number(item.interval ?? 0),
            status: String(item.status ?? 'active'),
            lastPullTime: Number(item.last_pull_time ?? item.lastPullTime ?? 0),
          });
        }
      }
    }

    return vaults;
  }

  /**
   * Parse plan catalog from contract storage
   */
  parsePlans(entries: xdr.LedgerEntryData[]): PlanEntry[] {
    const plans: PlanEntry[] = [];

    for (const entry of entries) {
      const { key, val } = this.decodeContractData(entry);
      const keyTag = Array.isArray(key) ? String(key[0]) : String(key);

      if (keyTag === 'Plan' && val && typeof val === 'object') {
        const p = val as Record<string, unknown>;
        plans.push({
          id: String(p.id ?? (Array.isArray(key) ? key[1] : '')),
          merchant: String(p.merchant ?? ''),
          name: String(p.name ?? ''),
          amount: String(p.amount ?? '0'),
          interval: Number(p.interval ?? 0),
          active: Boolean(p.active ?? true),
        });
      } else if (keyTag === 'Plans' && Array.isArray(val)) {
        for (const item of val as Array<Record<string, unknown>>) {
          plans.push({
            id: String(item.id ?? ''),
            merchant: String(item.merchant ?? ''),
            name: String(item.name ?? ''),
            amount: String(item.amount ?? '0'),
            interval: Number(item.interval ?? 0),
            active: Boolean(item.active ?? true),
          });
        }
      }
    }

    return plans;
  }

  /**
   * Parse admin addresses from contract storage
   */
  parseAdmins(entries: xdr.LedgerEntryData[]): string[] {
    const admins: string[] = [];

    for (const entry of entries) {
      const { key, val } = this.decodeContractData(entry);
      const keyTag = Array.isArray(key) ? String(key[0]) : String(key);

      if (keyTag === 'Admin' && typeof val === 'string') {
        admins.push(val);
      } else if (keyTag === 'Admins' && Array.isArray(val)) {
        for (const addr of val) {
          admins.push(String(addr));
        }
      }
    }

    return admins;
  }

  /**
   * Parse merchant cumulative volumes (Issue #184 data)
   */
  parseMerchantVolumes(entries: xdr.LedgerEntryData[]): Record<string, string> {
    const volumes: Record<string, string> = {};

    for (const entry of entries) {
      const { key, val } = this.decodeContractData(entry);
      const keyTag = Array.isArray(key) ? String(key[0]) : String(key);

      if (keyTag === 'MerchantVolume' && Array.isArray(key) && key[1] !== undefined) {
        volumes[String(key[1])] = String(val ?? '0');
      } else if (keyTag === 'MerchantVolumes' && val && typeof val === 'object' && !Array.isArray(val)) {
        for (const [merchant, amount] of Object.entries(val as Record<string, unknown>)) {
          volumes[merchant] = String(amount ?? '0');
        }
      }
    }

    return volumes;
  }

  /**
   * Compute SHA-256 checksum for integrity verification
   */
  private computeChecksum(snapshot: Omit<ContractSnapshot, 'checksum'>): string {
    const data = JSON.stringify(snapshot);
    return createHash('sha256').update(data).digest('hex');
  }

  /**
   * Upload snapshot to S3 with encryption
   */
  async uploadToS3(snapshot: ContractSnapshot): Promise<void> {
    const key = `snapshots/${snapshot.exportedAt}.json`;
    const body = JSON.stringify(snapshot, null, 2);

    try {
      await this.s3.send(
        new PutObjectCommand({
          Bucket: process.env.S3_BACKUP_BUCKET || 'orbit-contract-backups',
          Key: key,
          Body: body,
          ServerSideEncryption: 'AES256',
          Metadata: {
            checksum: snapshot.checksum,
            ledgerSequence: snapshot.ledgerSequence.toString(),
          },
        })
      );

      console.log(`Uploaded snapshot to S3: ${key}`);
    } catch (error) {
      console.error('Failed to upload snapshot to S3:', error);
      throw error;
    }
  }

  /**
   * Save snapshot locally for development/testing
   */
  saveLocally(snapshot: ContractSnapshot, filename?: string): void {
    const path = filename || `./backups/snapshot-${snapshot.exportedAt}.json`;
    writeFileSync(path, JSON.stringify(snapshot, null, 2));
    console.log(`Saved snapshot locally: ${path}`);
  }

  /**
   * Verify snapshot integrity
   */
  verifyChecksum(snapshot: ContractSnapshot): boolean {
    const { checksum, ...snapshotWithoutChecksum } = snapshot;
    const computedChecksum = this.computeChecksum(snapshotWithoutChecksum);
    return computedChecksum === checksum;
  }
}

/**
 * CLI entry point for manual export
 */
export async function runExport() {
  const exporter = new ContractStateExporter(
    process.env.SOROBAN_RPC_URL || 'https://soroban-testnet.stellar.org',
    process.env.ORBIT_CONTRACT_ID!
  );

  const snapshot = await exporter.exportState();
  
  // Save locally
  exporter.saveLocally(snapshot);
  
  // Upload to S3 if configured
  if (process.env.S3_BACKUP_BUCKET) {
    await exporter.uploadToS3(snapshot);
  }

  console.log('✓ Export complete');
  console.log(`  Checksum: ${snapshot.checksum}`);
  console.log(`  Ledger: ${snapshot.ledgerSequence}`);
}

// Run if executed directly
if (require.main === module) {
  runExport().catch(console.error);
}
