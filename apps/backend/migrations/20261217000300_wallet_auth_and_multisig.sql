-- Shared, single-use merchant wallet challenges and revocable wallet sessions.
-- migrate:up
CREATE TABLE wallet_auth_challenges (
    nonce TEXT PRIMARY KEY,
    address VARCHAR(56) NOT NULL,
    message TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX wallet_auth_challenges_expiry_idx ON wallet_auth_challenges (expires_at);
ALTER TABLE wallet_auth_challenges ENABLE ROW LEVEL SECURITY;

CREATE TABLE merchant_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    merchant_id UUID NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
    token_hash CHAR(64) NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX merchant_sessions_merchant_idx ON merchant_sessions (merchant_id, expires_at);
ALTER TABLE merchant_sessions ENABLE ROW LEVEL SECURITY;

CREATE TABLE multisig_proposals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    merchant_id UUID NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
    title VARCHAR(255) NOT NULL,
    unsigned_envelope_xdr TEXT NOT NULL,
    signed_envelope_xdr TEXT,
    signers JSONB NOT NULL,
    threshold INTEGER NOT NULL CHECK (threshold > 0),
    collected_weight INTEGER NOT NULL DEFAULT 0 CHECK (collected_weight >= 0),
    status VARCHAR(32) NOT NULL DEFAULT 'collecting'
        CHECK (status IN ('collecting', 'ready', 'pending', 'broadcast', 'failed')),
    tx_hash VARCHAR(128),
    result JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX multisig_proposals_merchant_idx ON multisig_proposals (merchant_id, created_at DESC);
ALTER TABLE multisig_proposals ENABLE ROW LEVEL SECURITY;

CREATE TABLE multisig_proposal_signatures (
    proposal_id UUID NOT NULL REFERENCES multisig_proposals(id) ON DELETE CASCADE,
    wallet_address VARCHAR(56) NOT NULL,
    signature TEXT NOT NULL,
    hint VARCHAR(8) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (proposal_id, wallet_address)
);
ALTER TABLE multisig_proposal_signatures ENABLE ROW LEVEL SECURITY;

CREATE TABLE payroll_batches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    merchant_id UUID NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
    contract_id VARCHAR(56) NOT NULL,
    token_id VARCHAR(56) NOT NULL,
    recipients JSONB NOT NULL,
    total_amount NUMERIC NOT NULL CHECK (total_amount > 0),
    status VARCHAR(32) NOT NULL CHECK (status IN ('pending', 'confirmed', 'failed')),
    tx_hash VARCHAR(128),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    confirmed_at TIMESTAMPTZ
);
CREATE INDEX payroll_batches_merchant_idx ON payroll_batches (merchant_id, created_at DESC);
CREATE UNIQUE INDEX payroll_batches_merchant_tx_hash_idx ON payroll_batches (merchant_id, tx_hash) WHERE tx_hash IS NOT NULL;
ALTER TABLE payroll_batches ENABLE ROW LEVEL SECURITY;

-- migrate:down
DROP TABLE IF EXISTS payroll_batches;
DROP TABLE IF EXISTS multisig_proposal_signatures;
DROP TABLE IF EXISTS multisig_proposals;
DROP TABLE IF EXISTS merchant_sessions;
DROP TABLE IF EXISTS wallet_auth_challenges;
