import { describe, expect, it, vi } from 'vitest';
import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';

vi.mock('@aws-sdk/client-s3', () => ({
  S3Client: vi.fn(),
  PutObjectCommand: vi.fn(),
}));

import { ContractStateExporter } from './contractStateExporter';

const CONTRACT_ID = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4';

function makeContractDataEntry(key: xdr.ScVal, val: xdr.ScVal): xdr.LedgerEntryData {
  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: xdr.ExtensionPoint.v0(),
      contract: Address.fromString(CONTRACT_ID).toScAddress(),
      key,
      durability: xdr.ContractDataDurability.persistent,
      val,
    }),
  );
}

describe('ContractStateExporter parsers', () => {
  const exporter = new ContractStateExporter('https://soroban-testnet.stellar.org', CONTRACT_ID);

  it('decodes Vault, Plan, Admins, and MerchantVolume XDR entries', () => {
    const vaultEntry = makeContractDataEntry(
      nativeToScVal(['Vault', 'GUSER1', 'GMERCHANT1']),
      nativeToScVal({
        user: 'GUSER1',
        merchant: 'GMERCHANT1',
        amount_per_interval: '5000000',
        interval: 2592000,
        status: 'active',
        last_pull_time: 1700000000,
      }),
    );

    const planEntry = makeContractDataEntry(
      nativeToScVal(['Plan', 'plan_pro']),
      nativeToScVal({
        id: 'plan_pro',
        merchant: 'GMERCHANT1',
        name: 'Pro Plan',
        amount: '25000000',
        interval: 2592000,
        active: true,
      }),
    );

    const adminsEntry = makeContractDataEntry(
      xdr.ScVal.scvSymbol('Admins'),
      nativeToScVal(['GADMIN1', 'GADMIN2']),
    );

    const volumeEntry = makeContractDataEntry(
      nativeToScVal(['MerchantVolume', 'GMERCHANT1']),
      nativeToScVal('125000000'),
    );

    const entries = [vaultEntry, planEntry, adminsEntry, volumeEntry];

    expect(exporter.parseVaults(entries)).toEqual([
      {
        user: 'GUSER1',
        merchant: 'GMERCHANT1',
        amountPerInterval: '5000000',
        interval: 2592000,
        status: 'active',
        lastPullTime: 1700000000,
      },
    ]);

    expect(exporter.parsePlans(entries)).toEqual([
      {
        id: 'plan_pro',
        merchant: 'GMERCHANT1',
        name: 'Pro Plan',
        amount: '25000000',
        interval: 2592000,
        active: true,
      },
    ]);

    expect(exporter.parseAdmins(entries)).toEqual(['GADMIN1', 'GADMIN2']);
    expect(exporter.parseMerchantVolumes(entries)).toEqual({ GMERCHANT1: '125000000' });
  });

  it('throws on non-contractData ledger entry so upload is aborted', () => {
    const badEntry = xdr.LedgerEntryData.ttl(
      new xdr.TtlEntry({
        keyHash: Buffer.alloc(32),
        liveUntilLedgerSeq: 1000,
      }),
    );

    expect(() => exporter.parseVaults([badEntry])).toThrow(/Expected contractData/);
  });
});
