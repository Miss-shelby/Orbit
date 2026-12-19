import { Keypair, Networks, TransactionBuilder } from '@stellar/stellar-sdk';

export const SESSION_KEY_STORAGE = 'orbit:session-key';
export const SMART_WALLET_ID = 'orbit:smart-wallet-session';
export const DEFAULT_SESSION_DURATION_MS = 15 * 60 * 1000; // 15 minutes
export const DEFAULT_MAX_SPEND_USDC = 100;

// Delegated session keys are kept in memory only (never persisted to localStorage/sessionStorage)
// so page scripts/XSS cannot read raw Stellar secrets across reloads.
let memorySession = null;

/**
 * Checks whether the current runtime can create in-memory Stellar session keys.
 */
export function isSessionKeySupported() {
  return typeof window !== 'undefined';
}

/**
 * Migration: removes any legacy delegated session key previously stored in Web Storage.
 */
export function clearLegacyStoredSessionKey() {
  if (typeof globalThis === 'undefined') return;
  for (const storageName of ['localStorage', 'sessionStorage']) {
    try {
      const storage = globalThis[storageName] ?? globalThis.window?.[storageName];
      storage?.removeItem?.(SESSION_KEY_STORAGE);
    } catch {
      // Ignore restricted storage access
    }
  }
}

clearLegacyStoredSessionKey();

function normalizeMaxSpendUsdc(rawLimit) {
  const limit = Number(rawLimit);
  if (!Number.isFinite(limit) || limit <= 0) {
    throw new Error('Delegated session requires a finite positive maxSpendUsdc limit.');
  }
  return limit;
}

/**
 * Retrieves the currently active in-memory delegated session key if it exists and has not expired.
 */
export function getActiveSessionKey() {
  clearLegacyStoredSessionKey();
  if (!memorySession) return null;

  if (memorySession.expiresAt && Date.now() > memorySession.expiresAt) {
    memorySession = null;
    return null;
  }

  return {
    ...memorySession,
    address: memorySession.keypair.publicKey(),
  };
}

/**
 * Creates an in-memory delegated session key with finite spend limit and short lifetime.
 *
 * @param {Object} options
 * @param {string} [options.delegatedBy] - The master wallet address or user ID delegating authority.
 * @param {number} [options.validDurationMs] - Session validity duration in milliseconds (default 15m).
 * @param {Object} [options.permissions] - Fine-grained capability permissions.
 */
export function createDelegatedSessionKey({
  delegatedBy = null,
  validDurationMs = DEFAULT_SESSION_DURATION_MS,
  permissions = { maxSpendUsdc: DEFAULT_MAX_SPEND_USDC, autoRenew: false },
} = {}) {
  if (!isSessionKeySupported()) {
    throw new Error('Session keys require a browser window environment.');
  }
  if (!Number.isFinite(validDurationMs) || validDurationMs <= 0) {
    throw new Error('Delegated session requires a positive validDurationMs.');
  }

  clearLegacyStoredSessionKey();
  const maxSpendUsdc = normalizeMaxSpendUsdc(
    permissions?.maxSpendUsdc ?? DEFAULT_MAX_SPEND_USDC,
  );

  const keypair = Keypair.random();
  const now = Date.now();
  memorySession = {
    address: keypair.publicKey(),
    keypair,
    delegatedBy,
    createdAt: now,
    expiresAt: now + validDurationMs,
    spentUsdc: 0,
    permissions: {
      ...permissions,
      maxSpendUsdc,
      autoRenew: Boolean(permissions?.autoRenew),
    },
  };

  return { ...memorySession };
}

/**
 * Revokes the in-memory delegated session key and clears any legacy stored entry.
 */
export function revokeSessionKey() {
  memorySession = null;
  clearLegacyStoredSessionKey();
}

/**
 * Wallet Adapter for Smart Wallet Session Keys.
 * Enforces session expiry and finite `maxSpendUsdc` before signing.
 */
export class SessionWalletAdapter {
  constructor(session) {
    if (!session?.keypair && !session?.secret) {
      throw new Error('Invalid delegated session.');
    }
    this.session = session;
    this.keypair = session.keypair || Keypair.fromSecret(session.secret);
    this.name = 'Smart Wallet Session';
    this.id = SMART_WALLET_ID;
    this.isSessionKey = true;
  }

  async getAddress() {
    return { address: this.keypair.publicKey() };
  }

  async signTransaction(xdr, { networkPassphrase = Networks.TESTNET, amountUsdc = 0 } = {}) {
    if (this.session.expiresAt && Date.now() > this.session.expiresAt) {
      revokeSessionKey();
      throw new Error('Delegated session key has expired.');
    }

    const spend = Number(amountUsdc);
    if (!Number.isFinite(spend) || spend < 0) {
      throw new Error('Invalid transaction spend amount.');
    }

    const maxSpend = normalizeMaxSpendUsdc(this.session.permissions?.maxSpendUsdc);
    const currentSpent = Number(this.session.spentUsdc || 0);
    if (currentSpent + spend > maxSpend) {
      throw new Error(
        `Transaction amount (${spend} USDC) exceeds remaining session spend limit (${maxSpend - currentSpent} USDC).`,
      );
    }

    const tx = TransactionBuilder.fromXDR(xdr, networkPassphrase);
    tx.sign(this.keypair);
    this.session.spentUsdc = currentSpent + spend;
    if (memorySession && memorySession.address === this.session.address) {
      memorySession.spentUsdc = this.session.spentUsdc;
    }
    return { signedTxXdr: tx.toXDR() };
  }

  async disconnect() {
    revokeSessionKey();
    return true;
  }
}
