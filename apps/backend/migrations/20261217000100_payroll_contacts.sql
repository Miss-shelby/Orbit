-- Persist merchant payroll contractor address book (#403).
-- migrate:up
CREATE TABLE IF NOT EXISTS payroll_contacts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    merchant_id UUID NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    role VARCHAR(255) NOT NULL DEFAULT '',
    wallet_address VARCHAR(255) NOT NULL,
    amount NUMERIC NOT NULL CHECK (amount > 0),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    UNIQUE (merchant_id, wallet_address)
);

CREATE INDEX IF NOT EXISTS idx_payroll_contacts_merchant
    ON payroll_contacts (merchant_id, created_at DESC);

-- migrate:down
DROP TABLE IF EXISTS payroll_contacts;
