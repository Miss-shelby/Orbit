# Orbit Implementation Status: Issues #183–#186

This document records the shipped implementation status, repository file pointers, rollback notes, and monitoring guidance for issues **#183**, **#184**, **#185**, and **#186** (all four issues are closed on `main`).

---

## Status Summary

| Issue | Feature | Status | Key Files |
|---|---|---|---|
| **#186** | Adaptive network gas fee bump & transaction acceleration modal | **Shipped (differs from initial plan)** | `packages/checkout-widget/src/hooks/useTransactionAccelerator.ts`, `packages/checkout-widget/src/feeEstimation.js`, `packages/checkout-widget/test/feeEstimation.test.js` |
| **#185** | Automated smart contract state snapshot backup & DR sync | **Shipped** | `apps/backend/contract-state-snapshot.js`, `apps/backend/migrations/185-contract-state-snapshots.sql`, `apps/backend/scripts/verify-snapshot.js`, `apps/backend/scripts/restore-from-ledger.js`, `apps/backend/test/contract-state-snapshot.test.js` |
| **#184** | Dynamic volume-based / loyalty & protocol fee tiers | **Shipped (partial / evolved)** | `contracts/soroban/src/lib.rs` (`configure_loyalty_tiers`, `configure_vault_loyalty_schedule`, `set_protocol_fee`, `get_protocol_fee`, `set_subscriber_tier`) |
| **#183** | Automated plan migration & bulk subscriber tier transfer | **Shipped** | `apps/frontend/src/lib/plan-migration.ts`, `apps/frontend/src/components/dashboard/modals/plan-migration-modal.tsx`, `apps/frontend/test/webhook-verifier-and-migration.test.tsx` |

---

## Issue #186: Adaptive Network Gas Fee Bump and Transaction Acceleration

- **Status**: **Shipped (differs from initial plan)** — implemented as a headless hook (`useTransactionAccelerator.ts`) and fee estimation helpers (`feeEstimation.js`) in `packages/checkout-widget` rather than a standalone `TransactionAccelerator.tsx` class/component.
- **Implementation Pointers**:
  - `packages/checkout-widget/src/hooks/useTransactionAccelerator.ts`
  - `packages/checkout-widget/src/feeEstimation.js`
  - `packages/checkout-widget/test/feeEstimation.test.js`
- **Rollback**: Revert the checkout widget package release; standard non-accelerated transaction submission remains unaffected.
- **Monitoring**: Track transaction stall detection rate, fee-bump submission success rate, and confirmation latency.

---

## Issue #185: Automated Smart Contract State Snapshot Backup & Disaster Recovery

- **Status**: **Shipped** — implemented in Express/Node (`apps/backend/contract-state-snapshot.js`) with PostgreSQL persistence (`apps/backend/migrations/185-contract-state-snapshots.sql`), checksum verification (`apps/backend/scripts/verify-snapshot.js`), and ledger restoration (`apps/backend/scripts/restore-from-ledger.js`).
- **Implementation Pointers**:
  - `apps/backend/contract-state-snapshot.js`
  - `apps/backend/migrations/185-contract-state-snapshots.sql`
  - `apps/backend/scripts/verify-snapshot.js`
  - `apps/backend/scripts/restore-from-ledger.js`
  - `apps/backend/test/contract-state-snapshot.test.js`
- **Rollback**: Restore from an earlier verified snapshot row or disable the snapshot cron schedule; no on-chain contract state is altered by snapshots.
- **Monitoring**: Monitor snapshot creation duration, checksum verification failures, and `GET /health/ready` snapshot freshness.

---

## Issue #184: Dynamic Fee Tiers & Protocol Fee Configuration

- **Status**: **Shipped (partial / evolved)** — the Soroban contract implements configurable loyalty/volume discount schedules (`configure_loyalty_tiers`, `configure_vault_loyalty_schedule`, `stake_loyalty_tokens`), subscriber tiers (`set_subscriber_tier`), and capped protocol treasury fees (`set_protocol_fee`, `MAX_PROTOCOL_FEE_BPS = 1000`) in `contracts/soroban/src/lib.rs` (see [CONTRACT_REFERENCE.md](CONTRACT_REFERENCE.md)).
- **Implementation Pointers**:
  - `contracts/soroban/src/lib.rs`
  - `contracts/soroban/src/test.rs`
- **Rollback**: Admin can update or zero `set_protocol_fee` / `configure_loyalty_tiers` without redeploying the contract.
- **Monitoring**: Index `protocol_fee` and `loyalty` contract events to track effective fee bps and discount tier distribution.

---

## Issue #183: Automated Plan Migration and Bulk Subscriber Tier Transfer

- **Status**: **Shipped** — implemented in the Next.js merchant dashboard (`apps/frontend/src/lib/plan-migration.ts` and `apps/frontend/src/components/dashboard/modals/plan-migration-modal.tsx`) with unit tests in `apps/frontend/test/webhook-verifier-and-migration.test.tsx`.
- **Implementation Pointers**:
  - `apps/frontend/src/lib/plan-migration.ts`
  - `apps/frontend/src/components/dashboard/modals/plan-migration-modal.tsx`
  - `apps/frontend/test/webhook-verifier-and-migration.test.tsx`
- **Rollback**: Cancel pending migration batches in the dashboard; existing active vaults remain on their current terms until subscribers accept updated terms.
- **Monitoring**: Track migration batch completion rates, subscriber consent rates, and failed/retried plan transfer notifications.
