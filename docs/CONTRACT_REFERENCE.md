# Orbit Soroban Contract Entrypoint Reference

Generated from [`contracts/soroban/src/lib.rs`](../contracts/soroban/src/lib.rs). Covers all **159** public contract functions.

Run `node scripts/check-contract-docs.mjs` to verify this reference stays in sync with `contracts/soroban/src/lib.rs`.

## Contents

- [Vaults, Subscriptions & Pulls](#vaults-subscriptions-pulls) (39)
- [Batch Payroll & Streams](#batch-payroll-streams) (15)
- [Escrow, Milestones, Bounties & Disputes](#escrow-milestones-bounties-disputes) (20)
- [Fees, Tiers, Loyalty, Yield & Revenue Splits](#fees-tiers-loyalty-yield-revenue-splits) (24)
- [Admin, Governance & Emergency Controls](#admin-governance-emergency-controls) (13)
- [Read-Only Queries & Digest Helpers](#read-only-queries-digest-helpers) (48)

## Vaults, Subscriptions & Pulls

| Function & Signature | Authorization (`require_auth`) | Events | Errors / Panics |
|---|---|---|---|
| `deposit_to_pool(env: Env, sender: Address, pool_id: u64, token: Address, amount: i128)` | `sender.require_auth` | None | None / standard Soroban host traps |
| `claim_shareholder_dividends(env: Env, shareholder: Address, pool_id: u64) -> i128` | `shareholder.require_auth` | None | None / standard Soroban host traps |
| `create_sponsored_vault( env: Env, user: Address, merchant: Address, token: Address, amount_per_interval: i128, interval_seconds: u64, subsidy_amount: i128, nonce: u64, )` | `user.require_auth`, `pool.sponsor.require_auth` | None | None / standard Soroban host traps |
| `create_vault( env: Env, user: Address, merchant: Address, token: Address, amount_per_interval: i128, interval_seconds: u64, )` | None (read-only / pure) | None | None / standard Soroban host traps |
| `create_vault_with_grace_period( env: Env, user: Address, merchant: Address, token: Address, amount_per_interval: i128, interval_seconds: u64, grace_period_seconds: u64, )` | `user.require_auth` | None | None / standard Soroban host traps |
| `create_vault_with_limits( env: Env, user: Address, merchant: Address, token: Address, amount_per_interval: i128, interval_seconds: u64, expiration_ledger: u32, lifetime_cap_amount: i128, )` | `user.require_auth` | None | None / standard Soroban host traps |
| `configure_vault_limits( env: Env, user: Address, merchant: Address, expiration_ledger: u32, lifetime_cap_amount: i128, )` | `user.require_auth` | None | `ContractError::VaultExpired`; `ContractError::InvalidVaultLimit` |
| `create_vault_with_trial( env: Env, user: Address, merchant: Address, token: Address, amount_per_interval: i128, interval_seconds: u64, trial_duration_seconds: u64, )` | `user.require_auth` | None | None / standard Soroban host traps |
| `create_vault_with_recovery( env: Env, user: Address, merchant: Address, token: Address, amount_per_interval: i128, interval_seconds: u64, recovery_address: Address, )` | `user.require_auth` | None | None / standard Soroban host traps |
| `initiate_vault_recovery( env: Env, recovery_address: Address, user: Address, merchant: Address, )` | `recovery_address.require_auth` | None | None / standard Soroban host traps |
| `cancel_recovery(env: Env, user: Address, merchant: Address)` | `user.require_auth` | None | None / standard Soroban host traps |
| `execute_vault_recovery( env: Env, recovery_address: Address, user: Address, merchant: Address, )` | `recovery_address.require_auth` | None | None / standard Soroban host traps |
| `mark_subscription_default(env: Env, user: Address, merchant: Address) -> bool` | None (read-only / pure) | None | None / standard Soroban host traps |
| `cancel_vault(env: Env, user: Address, merchant: Address)` | `user.require_auth` | None | None / standard Soroban host traps |
| `prune_vault(env: Env, user: Address, merchant: Address, caller: Address)` | `caller.require_auth` | None | None / standard Soroban host traps |
| `configure_cancellation_terms( env: Env, user: Address, merchant: Address, min_commitment_ledgers: u64, early_cancellation_fee: i128, )` | `user.require_auth`, `merchant.require_auth` | None | None / standard Soroban host traps |
| `merchant_cancel_vault(env: Env, merchant: Address, user: Address)` | `merchant.require_auth` | None | None / standard Soroban host traps |
| `refund_subscriber( env: Env, merchant: Address, user: Address, token: Address, refund_amount: i128, )` | `merchant.require_auth` | None | None / standard Soroban host traps |
| `record_failed_pull(env: Env, merchant: Address, user: Address)` | `merchant.require_auth` | None | None / standard Soroban host traps |
| `update_vault_terms( env: Env, user: Address, merchant: Address, new_amount: i128, new_interval_seconds: u64, )` | `user.require_auth` | None | None / standard Soroban host traps |
| `update_vault( env: Env, user: Address, merchant: Address, new_amount: i128, new_interval_ledgers: u64, )` | `user.require_auth`, `merchant.require_auth` | `v_upd` | None / standard Soroban host traps |
| `resume_vault(env: Env, user: Address, merchant: Address)` | `user.require_auth` | None | None / standard Soroban host traps |
| `pull_funds(env: Env, user: Address, merchant: Address)` | `merchant.require_auth` | None | `ContractError::VaultExpired`; `ContractError::LifetimeCapExceeded` |
| `batch_pull_funds( env: Env, merchant: Address, subscribers: Vec<Address>, ) -> Vec<BatchPullResult>` | `merchant.require_auth` | None | None / standard Soroban host traps |
| `create_metered_vault( env: Env, user: Address, merchant: Address, token: Address, max_amount_per_interval: i128, interval_seconds: u64, )` | `user.require_auth` | None | None / standard Soroban host traps |
| `create_elastic_metered_vault( env: Env, user: Address, merchant: Address, token: Address, max_amount_per_interval: i128, interval_seconds: u64, overdraft_percentage: u32, )` | None (read-only / pure) | None | None / standard Soroban host traps |
| `pull_metered_funds(env: Env, user: Address, merchant: Address, amount: i128)` | `merchant.require_auth` | None | None / standard Soroban host traps |
| `register_plan( env: Env, merchant: Address, plan_id: String, token: Address, amount_per_interval: i128, interval_seconds: u64, name: String, )` | `merchant.require_auth` | None | None / standard Soroban host traps |
| `deactivate_plan(env: Env, merchant: Address, plan_id: String)` | `merchant.require_auth` | None | None / standard Soroban host traps |
| `create_vault_from_plan(env: Env, user: Address, plan_id: String)` | `user.require_auth` | None | None / standard Soroban host traps |
| `deploy_idle_capital(env: Env, token: Address)` | None (read-only / pure) | None | None / standard Soroban host traps |
| `create_basket_vault( env: Env, user: Address, merchant: Address, tokens: Vec<Address>, amounts: Vec<i128>, interval_seconds: u64, )` | `user.require_auth` | None | None / standard Soroban host traps |
| `pull_basket_funds(env: Env, user: Address, merchant: Address)` | `merchant.require_auth` | None | None / standard Soroban host traps |
| `create_vault_with_signature( env: Env, user: Address, merchant: Address, token: Address, amount_per_interval: i128, interval_seconds: u64, deadline: u64, signature: BytesN<64>, )` | None (read-only / pure) | None | None / standard Soroban host traps |
| `cancel_vault_with_signature( env: Env, user: Address, merchant: Address, deadline: u64, signature: BytesN<64>, )` | None (read-only / pure) | None | None / standard Soroban host traps |
| `create_vault_delegated( env: Env, authorization: DelegatedVaultAuthorization, signature: BytesN<64>, ) -> Result<(), DelegatedAuthError>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `batch_create_vaults_delegated( env: Env, authorizations: Vec<DelegatedVaultAuth>, ) -> Result<u32, DelegatedAuthError>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `bump_vault_ttl(env: Env, user: Address, merchant: Address)` | None (read-only / pure) | None | None / standard Soroban host traps |
| `batch_renew_vaults( env: Env, user: Address, merchants: Vec<Address>, extension_ledgers: u64, )` | `user.require_auth` | None | None / standard Soroban host traps |

## Batch Payroll & Streams

| Function & Signature | Authorization (`require_auth`) | Events | Errors / Panics |
|---|---|---|---|
| `create_stream( env: Env, sender: Address, recipient: Address, token: Address, deposit_amount: i128, start_time: u64, stop_time: u64, ) -> u64` | `sender.require_auth` | None | None / standard Soroban host traps |
| `withdraw_from_stream(env: Env, stream_id: u64, amount: i128)` | `stream.recipient.require_auth` | None | None / standard Soroban host traps |
| `cancel_stream(env: Env, stream_id: u64)` | `stream.sender.require_auth`, `stream.recipient.require_auth` | None | None / standard Soroban host traps |
| `batch_disburse(env: Env, sender: Address, token: Address, splits: Vec<PaymentSplit>)` | `sender.require_auth` | None | None / standard Soroban host traps |
| `batch_disburse_delegated( env: Env, sender: Address, token: Address, nonce: u64, deadline_ledger: u32, signature: Bytes, public_key: Bytes, splits: Vec<PaymentSplit>, )` | None (read-only / pure) | None | None / standard Soroban host traps |
| `propose_batch_disburse( env: Env, sender: Address, token: Address, splits: Vec<PaymentSplit>, required_approvals: u32, approvers: Vec<Address>, ) -> u64` | `sender.require_auth` | None | None / standard Soroban host traps |
| `approve_payroll_proposal(env: Env, approver: Address, proposal_id: u64)` | `approver.require_auth` | None | None / standard Soroban host traps |
| `execute_payroll_proposal(env: Env, proposal_id: u64)` | None (read-only / pure) | None | None / standard Soroban host traps |
| `propose_batch_disburse_multisig( env: Env, sender: Address, token: Address, splits: Vec<PaymentSplit>, required_approvals: u32, approvers: Vec<Address>, expiration_ledger: u32, ) -> u64` | None (read-only / pure) | None | None / standard Soroban host traps |
| `batch_disburse_multisig(env: Env, batch_id: u64, signatures: Vec<SignerSignature>)` | None (read-only / pure) | None | None / standard Soroban host traps |
| `reclaim_unclaimed_payroll(env: Env, sender: Address, payroll_id: u64) -> i128` | `sender.require_auth` | None | None / standard Soroban host traps |
| `cancel_batch_payroll(env: Env, sender: Address, batch_id: u64) -> i128` | `sender.require_auth` | None | None / standard Soroban host traps |
| `create_merkle_payroll( env: Env, sender: Address, token: Address, merkle_root: BytesN<32>, total_amount: i128, duration_seconds: u64, ) -> u64` | `sender.require_auth` | None | None / standard Soroban host traps |
| `claim_merkle_payroll( env: Env, claim_id: u64, recipient: Address, amount: i128, proof: Vec<BytesN<32>>, )` | None (read-only / pure) | None | None / standard Soroban host traps |
| `reclaim_merkle_payroll(env: Env, sender: Address, claim_id: u64) -> i128` | `sender.require_auth` | None | None / standard Soroban host traps |

## Escrow, Milestones, Bounties & Disputes

| Function & Signature | Authorization (`require_auth`) | Events | Errors / Panics |
|---|---|---|---|
| `configure_escrow( env: Env, user: Address, merchant: Address, arbitrator: Address, escrow_window_seconds: u64, dispute_timeout_ledgers: u32, )` | `user.require_auth`, `merchant.require_auth` | None | None / standard Soroban host traps |
| `raise_dispute(env: Env, user: Address, merchant: Address, pull_id: u64)` | `user.require_auth` | None | None / standard Soroban host traps |
| `resolve_pull_dispute( env: Env, arbitrator: Address, pull_id: u64, refund_percentage: u32, )` | `arbitrator.require_auth` | None | None / standard Soroban host traps |
| `claim_escrow_funds(env: Env, merchant: Address, pull_id: u64)` | `merchant.require_auth` | None | None / standard Soroban host traps |
| `claim_expired_dispute(env: Env, escrow_id: u64, caller: Address)` | `caller.require_auth` | None | None / standard Soroban host traps |
| `create_bounty( env: Env, creator: Address, token: Address, amount: i128, proof_hash: BytesN<32>, expires_at_ledger: u32, ) -> u64` | `creator.require_auth` | None | None / standard Soroban host traps |
| `commit_bounty_claim( env: Env, claimant: Address, bounty_id: u64, commitment_hash: BytesN<32>, )` | `claimant.require_auth` | None | None / standard Soroban host traps |
| `reveal_bounty_claim( env: Env, claimant: Address, bounty_id: u64, proof: Bytes, secret_salt: BytesN<32>, )` | `claimant.require_auth` | None | None / standard Soroban host traps |
| `reclaim_expired_bounty(env: Env, bounty_id: u64)` | `bounty.creator.require_auth` | None | None / standard Soroban host traps |
| `create_milestone_project( env: Env, merchant: Address, contractor: Address, token: Address, input_stages: Vec<MilestoneInput>, ) -> u64` | `merchant.require_auth` | None | None / standard Soroban host traps |
| `submit_milestone_deliverable( env: Env, contractor: Address, project_id: u64, stage_index: u32, proof_url: String, )` | `contractor.require_auth` | None | None / standard Soroban host traps |
| `request_milestone_changes( env: Env, merchant: Address, project_id: u64, stage_index: u32, feedback: String, )` | `merchant.require_auth` | None | None / standard Soroban host traps |
| `approve_and_release_milestone( env: Env, merchant: Address, project_id: u64, stage_index: u32, )` | `merchant.require_auth` | None | None / standard Soroban host traps |
| `create_payroll_escrow( env: Env, sender: Address, recipient: Address, token: Address, amount: i128, expiration_timestamp: u64, ) -> u64` | `sender.require_auth` | None | None / standard Soroban host traps |
| `claim_payroll_escrow(env: Env, recipient: Address, payroll_id: u64, amount: i128)` | `recipient.require_auth` | None | None / standard Soroban host traps |
| `create_milestone_escrow( env: Env, employer: Address, contractor: Address, arbiter: Address, token: Address, total_amount: i128, milestone_amounts: Vec<i128>, ) -> u64` | `employer.require_auth` | None | `ContractError::InvalidMilestoneEscrow` |
| `approve_milestone(env: Env, employer: Address, escrow_id: u64, milestone_index: u32)` | `employer.require_auth` | None | `ContractError::InvalidMilestoneEscrow`; `ContractError::MilestoneAlreadyReleased` |
| `dispute_milestone_escrow(env: Env, caller: Address, escrow_id: u64)` | `caller.require_auth` | None | None / standard Soroban host traps |
| `resolve_dispute_with_ruling( env: Env, arbiter: Address, escrow_id: u64, employer_split: i128, contractor_split: i128, frivolous: bool, )` | `arbiter.require_auth` | None | `ContractError::InvalidMilestoneEscrow`; `ContractError::MilestoneNotDisputed`; `ContractError::InvalidDisputeSplit` |
| `resolve_dispute( env: Env, arbiter: Address, escrow_id: u64, employer_split: i128, contractor_split: i128, )` | `escrow.employer.require_auth`, `escrow.contractor.require_auth` | None | `ContractError::InvalidDisputeSplit` |

## Fees, Tiers, Loyalty, Yield & Revenue Splits

| Function & Signature | Authorization (`require_auth`) | Events | Errors / Panics |
|---|---|---|---|
| `create_revenue_pool( env: Env, owner: Address, pool_id: u64, token: Address, shareholders: Vec<(Address, u32)>, )` | `owner.require_auth` | None | None / standard Soroban host traps |
| `configure_gas_subsidy( env: Env, merchant: Address, native_token: Address, sponsor: Address, max_subsidy_per_handshake: i128, )` | `merchant.require_auth` | None | None / standard Soroban host traps |
| `deposit_gas_subsidy(env: Env, merchant: Address, amount: i128)` | `merchant.require_auth` | None | None / standard Soroban host traps |
| `withdraw_gas_subsidy(env: Env, merchant: Address, amount: i128)` | `merchant.require_auth` | None | None / standard Soroban host traps |
| `create_vault_with_setup_fee( env: Env, user: Address, merchant: Address, token: Address, amount_per_interval: i128, interval_seconds: u64, setup_fee: i128, )` | `user.require_auth` | None | None / standard Soroban host traps |
| `create_vault_trial_setup_fee( env: Env, user: Address, merchant: Address, token: Address, amount_per_interval: i128, interval_seconds: u64, trial_duration_seconds: u64, setup_fee: i128, )` | `user.require_auth` | None | None / standard Soroban host traps |
| `set_subscriber_tier(env: Env, user: Address, merchant: Address, tier: u32)` | `merchant.require_auth` | None | None / standard Soroban host traps |
| `configure_swap( env: Env, user: Address, merchant: Address, payment_token: Address, router: Address, max_input_amount: i128, )` | `user.require_auth`, `merchant.require_auth` | None | None / standard Soroban host traps |
| `clear_swap(env: Env, user: Address, merchant: Address)` | `user.require_auth` | None | None / standard Soroban host traps |
| `approve_swap_router(env: Env, merchant: Address, router: Address)` | `merchant.require_auth` | None | None / standard Soroban host traps |
| `revoke_swap_router(env: Env, merchant: Address, router: Address)` | `merchant.require_auth` | None | None / standard Soroban host traps |
| `create_vault_with_swap( env: Env, user: Address, merchant: Address, payment_token: Address, settlement_token: Address, router: Address, amount_per_interval: i128, interval_seconds: u64, max_input_amount: i128, payment_allowance: i128, allowance_live_until_ledger: u32, )` | `user.require_auth` | None | None / standard Soroban host traps |
| `configure_vault_loyalty_schedule( env: Env, user: Address, merchant: Address, tiers: Vec<LoyaltyDiscountTier>, )` | `merchant.require_auth` | None | None / standard Soroban host traps |
| `set_revenue_splits(env: Env, merchant: Address, splits: Vec<RevenueSplit>)` | `merchant.require_auth` | None | None / standard Soroban host traps |
| `clear_revenue_splits(env: Env, merchant: Address)` | `merchant.require_auth` | None | None / standard Soroban host traps |
| `set_reward_root(env: Env, admin: Address, token: Address, root: BytesN<32>)` | `admin.require_auth` | None | `ContractError::InvalidMerkleRoot`; `ContractError::UnauthorizedRootUpdate` |
| `claim_reward(env: Env, claimant: Address, amount: i128, proof: Vec<BytesN<32>>)` | `claimant.require_auth` | None | `ContractError::InvalidRewardAmount`; `ContractError::MissingMerkleRoot`; `ContractError::InvalidMerkleProof`; `ContractError::AlreadyClaimed` |
| `configure_yield_strategy( env: Env, admin: Address, yield_pool: Address, token: Address, liquidity_buffer: i128, )` | `admin.require_auth` | None | None / standard Soroban host traps |
| `redeem_yield_principal(env: Env, token: Address, amount: i128)` | None (read-only / pure) | None | None / standard Soroban host traps |
| `emergency_unwind_yield(env: Env, admin: Address)` | `admin.require_auth` | None | None / standard Soroban host traps |
| `configure_loyalty_tiers(env: Env, merchant: Address, tiers: Vec<LoyaltyTier>)` | `merchant.require_auth` | None | None / standard Soroban host traps |
| `stake_loyalty_tokens( env: Env, user: Address, token: Address, amount: i128, lock_duration_seconds: u64, )` | `user.require_auth` | None | None / standard Soroban host traps |
| `unstake_loyalty_tokens(env: Env, user: Address)` | `user.require_auth` | None | None / standard Soroban host traps |
| `set_protocol_fee(env: Env, caller: Address, fee_bps: u32, treasury: Address)` | None (read-only / pure) | None | None / standard Soroban host traps |

## Admin, Governance & Emergency Controls

| Function & Signature | Authorization (`require_auth`) | Events | Errors / Panics |
|---|---|---|---|
| `pause_vault(env: Env, user: Address, merchant: Address)` | `user.require_auth` | None | None / standard Soroban host traps |
| `batch_pause_vaults(env: Env, merchant: Address, subscribers: Vec<Address>) -> u32` | `merchant.require_auth` | None | None / standard Soroban host traps |
| `batch_unpause_vaults(env: Env, merchant: Address, subscribers: Vec<Address>) -> u32` | `merchant.require_auth` | None | None / standard Soroban host traps |
| `propose_admin(env: Env, current_admin: Address, new_admin: Address)` | `current_admin.require_auth` | None | None / standard Soroban host traps |
| `claim_admin(env: Env, new_admin: Address)` | `new_admin.require_auth` | None | None / standard Soroban host traps |
| `queue_param_update(env: Env, admin: Address, param_name: Symbol, new_value: Bytes)` | `admin.require_auth` | None | None / standard Soroban host traps |
| `execute_param_update(env: Env, admin: Address, param_name: Symbol)` | `admin.require_auth` | None | None / standard Soroban host traps |
| `set_admin(env: Env, caller: Address)` | None (read-only / pure) | None | None / standard Soroban host traps |
| `upgrade(env: Env, caller: Address, new_wasm_hash: BytesN<32>)` | None (read-only / pure) | None | None / standard Soroban host traps |
| `pause(env: Env, caller: Address)` | None (read-only / pure) | None | None / standard Soroban host traps |
| `unpause(env: Env, caller: Address)` | None (read-only / pure) | `unpaused` | None / standard Soroban host traps |
| `reclaim_paused_vault(env: Env, user: Address, merchant: Address)` | `user.require_auth` | None | None / standard Soroban host traps |
| `configure_vault_rate_limit( env: Env, user: Address, merchant: Address, window_duration_ledgers: u32, max_cumulative_amount: i128, )` | `user.require_auth` | None | None / standard Soroban host traps |

## Read-Only Queries & Digest Helpers

| Function & Signature | Authorization (`require_auth`) | Events | Errors / Panics |
|---|---|---|---|
| `calculate_ttl_params(interval_seconds: u64) -> (u32, u32)` | None (read-only / pure) | None | None / standard Soroban host traps |
| `bounty_claim_digest( env: &Env, claimant: &Address, bounty_id: u64, proof: &Bytes, salt: &BytesN<32>, ) -> BytesN<32>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_revenue_pool(env: Env, pool_id: u64) -> Option<RevenuePoolState>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_gas_subsidy_pool(env: Env, merchant: Address) -> Option<GasSubsidyPool>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_vault_recovery( env: Env, user: Address, merchant: Address, ) -> Option<VaultRecoveryRequest>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_subscriber_badge(env: Env, user: Address, merchant: Address) -> Option<BadgeData>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `is_subscriber_active(env: Env, user: Address, merchant: Address) -> bool` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_subscriber_bitmap_chunk( env: Env, merchant: Address, chunk_index: u32, ) -> BytesN<32>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_escrow(env: Env, pull_id: u64) -> Option<EscrowHold>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_vault(env: Env, user: Address, merchant: Address) -> Option<VaultData>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_vaults_batch( env: Env, user: Address, merchants: Vec<Address>, ) -> Vec<Option<VaultData>>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_merchant_vaults_batch( env: Env, merchant: Address, users: Vec<Address>, ) -> Vec<Option<VaultData>>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_revenue_splits(env: Env, merchant: Address) -> Vec<RevenueSplit>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_metered_elasticity( env: Env, user: Address, merchant: Address, ) -> Option<ElasticityData>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_metered_vault( env: Env, user: Address, merchant: Address, ) -> Option<MeteredVaultData>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_payroll_proposal(env: Env, proposal_id: u64) -> Option<PayrollProposal>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_bounty(env: Env, bounty_id: u64) -> Option<CompetitiveBounty>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_milestone_project(env: Env, project_id: u64) -> Option<MilestoneProject>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_payroll_escrow(env: Env, payroll_id: u64) -> Option<PayrollEscrow>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_merkle_payroll(env: Env, claim_id: u64) -> Option<MerklePayrollData>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `is_merkle_leaf_claimed( env: Env, claim_id: u64, recipient: Address, amount: i128, ) -> bool` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_reward_root(env: Env) -> Option<BytesN<32>>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_reward_admin(env: Env) -> Option<Address>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `is_reward_claimed(env: Env, claimant: Address) -> bool` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_plan(env: Env, plan_id: String) -> Option<PlanData>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_yield_strategy(env: Env) -> Option<YieldStrategyConfig>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_basket_vault(env: Env, user: Address, merchant: Address) -> Option<BasketVaultData>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_loyalty_tiers(env: Env, merchant: Address) -> Option<Vec<LoyaltyTier>>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_loyalty_stake(env: Env, user: Address) -> Option<LoyaltyStake>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_user_nonce(env: Env, user: Address) -> u64` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_admin(env: Env) -> Option<Address>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_queued_param(env: Env, param_name: Symbol) -> Option<TimelockEntry>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `is_paused(env: Env) -> bool` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_pause_state(env: Env) -> PauseState` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_protocol_fee(env: Env) -> Option<ProtocolFeeConfig>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_milestone_dispute_bond(env: Env, escrow_id: u64) -> Option<DisputeBondRecord>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_milestone_escrow(env: Env, escrow_id: u64) -> Option<MilestoneEscrow>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `get_vault_rate_limit( env: Env, user: Address, merchant: Address, ) -> Option<VaultRateLimit>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `create_vault_meta_digest( env: &Env, user: &Address, merchant: &Address, token: &Address, amount_per_interval: i128, interval_seconds: u64, nonce: u64, deadline: u64, ) -> BytesN<32>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `cancel_vault_meta_digest( env: &Env, user: &Address, merchant: &Address, nonce: u64, deadline: u64, ) -> BytesN<32>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `delegated_vault_digest( env: &Env, authorization: &DelegatedVaultAuthorization, ) -> BytesN<32>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `delegated_batch_disburse_digest( env: &Env, sender: &Address, token: &Address, nonce: u64, deadline_ledger: u32, splits: &Vec<PaymentSplit>, ) -> BytesN<32>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `multisig_batch_disburse_digest( env: &Env, batch_id: u64, sender_vault: &Address, token: &Address, splits: &Vec<PaymentSplit>, nonce: u64, expiration_ledger: u32, ) -> BytesN<32>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `batch_disburse_multisig_digest( env: &Env, batch_id: u64, sender_vault: &Address, token: &Address, splits: &Vec<PaymentSplit>, nonce: u64, expiration_ledger: u32, ) -> BytesN<32>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `delegated_batch_vault_digest( env: &Env, authorization: &DelegatedVaultAuth, ) -> BytesN<32>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `reward_leaf(env: &Env, claimant: &Address, amount: i128) -> BytesN<32>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `merkle_leaf(env: &Env, recipient: &Address, amount: i128) -> BytesN<32>` | None (read-only / pure) | None | None / standard Soroban host traps |
| `merkle_hash_pair(env: &Env, a: &BytesN<32>, b: &BytesN<32>) -> BytesN<32>` | None (read-only / pure) | None | None / standard Soroban host traps |
