-- Real payment processing and secure claim codes for gift passes (#445).
-- migrate:up
CREATE TABLE IF NOT EXISTS gift_pass_batches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    merchant_id UUID NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
    plan_id UUID REFERENCES plans(id) ON DELETE SET NULL,
    quantity INT NOT NULL,
    months INT NOT NULL,
    unit_price DECIMAL(18, 8) NOT NULL,
    total_amount DECIMAL(18, 8) NOT NULL,
    payment_tx_hash VARCHAR(255),
    payment_status VARCHAR(50) NOT NULL DEFAULT 'pending',
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    paid_at TIMESTAMP WITH TIME ZONE,
    created_by_wallet VARCHAR(255) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_gift_pass_batches_merchant
    ON gift_pass_batches (merchant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_gift_pass_batches_payment_status
    ON gift_pass_batches (payment_status, created_at DESC);

CREATE TABLE IF NOT EXISTS gift_pass_codes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    batch_id UUID NOT NULL REFERENCES gift_pass_batches(id) ON DELETE CASCADE,
    code_hash VARCHAR(255) NOT NULL UNIQUE,
    claim_url VARCHAR(2048) NOT NULL,
    merchant_id UUID NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
    plan_id UUID REFERENCES plans(id) ON DELETE SET NULL,
    months INT NOT NULL,
    amount DECIMAL(18, 8) NOT NULL,
    state VARCHAR(50) NOT NULL DEFAULT 'unclaimed',
    claim_attempts INT NOT NULL DEFAULT 0,
    last_attempt_at TIMESTAMP WITH TIME ZONE,
    claimed_by_wallet VARCHAR(255),
    claimed_at TIMESTAMP WITH TIME ZONE,
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gift_pass_codes_merchant
    ON gift_pass_codes (merchant_id, state, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_gift_pass_codes_batch
    ON gift_pass_codes (batch_id, state);

CREATE INDEX IF NOT EXISTS idx_gift_pass_codes_expires
    ON gift_pass_codes (expires_at);

CREATE TABLE IF NOT EXISTS gift_pass_claim_rate_limits (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code_prefix VARCHAR(10) NOT NULL,
    ip_address VARCHAR(45) NOT NULL,
    attempt_count INT NOT NULL DEFAULT 1,
    first_attempt_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    UNIQUE(code_prefix, ip_address)
);

CREATE INDEX IF NOT EXISTS idx_gift_pass_rate_limits_expiry
    ON gift_pass_claim_rate_limits (first_attempt_at);

-- migrate:down
DROP TABLE IF EXISTS gift_pass_claim_rate_limits;
DROP TABLE IF EXISTS gift_pass_codes;
DROP TABLE IF EXISTS gift_pass_batches;
