-- Persist subscriber churn survey responses for merchant analytics (#402).
-- migrate:up
CREATE TABLE IF NOT EXISTS churn_survey_responses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    merchant_id UUID NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
    subscriber_wallet VARCHAR(255) NOT NULL,
    plan_id UUID REFERENCES plans(id) ON DELETE SET NULL,
    reason VARCHAR(255) NOT NULL,
    comment TEXT,
    retention_accepted BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_churn_survey_responses_merchant_created
    ON churn_survey_responses (merchant_id, created_at DESC);

-- migrate:down
DROP TABLE IF EXISTS churn_survey_responses;
