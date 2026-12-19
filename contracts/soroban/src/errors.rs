use soroban_sdk::contracterror;

/// Structured errors for the #300/#302 features. Existing entrypoints keep
/// their historical assertion messages; new guards expose stable codes.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum OrbitContractError {
    InvalidMerkleProof = 300,
    AlreadyClaimed = 301,
    MissingMerkleRoot = 302,
    InvalidRewardAmount = 303,
    UnauthorizedRootUpdate = 304,
    InvalidMerkleRoot = 305,
    VaultExpired = 306,
    LifetimeCapExceeded = 307,
    InvalidVaultLimit = 308,
    /// #223: fund-moving entrypoints are disabled by the circuit breaker.
    EmergencyPaused = 309,
    /// #226: a pull would breach the rolling-window cumulative cap.
    RateLimitExceeded = 310,
    /// #226: invalid window duration or cumulative ceiling.
    InvalidRateLimit = 311,
    /// #224: fee basis points exceed the 10% ceiling.
    InvalidFeeConfig = 312,
    /// #223: caller is not the configured protocol admin.
    UnauthorizedAdmin = 313,
    /// #225: malformed milestone escrow configuration.
    InvalidMilestoneEscrow = 314,
    /// #225: milestone already released or escrow finalized.
    MilestoneAlreadyReleased = 315,
    /// #225: dispute resolution attempted on a non-disputed escrow.
    MilestoneNotDisputed = 316,
    /// #225: dispute splits do not add up to the remaining balance.
    InvalidDisputeSplit = 317,
    /// #353: the vault is frozen, either by its subscriber (`pause_vault`) or by
    /// the merchant (`batch_pause_vaults`). Pulls revert with this code.
    VaultPaused = 318,
    /// #363: revenue split basis points do not add up to exactly 10,000.
    RevenueSplitBpsMismatch = 319,
    /// #363: revenue split list is empty, too long, has a zero share or a
    /// duplicate recipient.
    InvalidRevenueSplit = 320,
    /// #425: address is not a registered shareholder in the revenue pool.
    NotAShareholder = 321,
    /// #425: basket vault token and amount vectors do not match.
    InvalidBasketVault = 322,
}

/// Errors returned by `create_vault_delegated` (#296).
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum DelegatedAuthError {
    /// The subscriber cannot have produced an Ed25519 signature (not an
    /// Ed25519 account address). A signature that fails verification against
    /// the subscriber's key is rejected by the host's Ed25519 check, which
    /// aborts the invocation before this error could be returned.
    InvalidSignature = 1,
    /// `nonce` is not the subscriber's current nonce: replayed or stale.
    InvalidNonce = 2,
    /// The current ledger is past `expiry_ledger`.
    SignatureExpired = 3,
    /// `amount` or `interval_ledgers` is not positive, or the interval overflows.
    InvalidAuthorization = 4,
}
