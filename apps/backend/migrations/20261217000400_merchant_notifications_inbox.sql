-- Backend notification inbox with real-time delivery for merchant dashboard (#446).
-- migrate:up
CREATE TABLE IF NOT EXISTS merchant_notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    merchant_id UUID NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
    org_member_id UUID REFERENCES organization_members(id) ON DELETE SET NULL,
    event_type VARCHAR(100) NOT NULL,
    title VARCHAR(255) NOT NULL,
    message TEXT NOT NULL,
    metadata JSONB,
    is_read BOOLEAN NOT NULL DEFAULT FALSE,
    read_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_merchant_notifications_merchant_created
    ON merchant_notifications (merchant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_merchant_notifications_unread
    ON merchant_notifications (merchant_id, is_read, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_merchant_notifications_type
    ON merchant_notifications (merchant_id, event_type, created_at DESC);

CREATE TABLE IF NOT EXISTS merchant_notification_preferences (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    merchant_id UUID NOT NULL UNIQUE REFERENCES merchants(id) ON DELETE CASCADE,
    event_types JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
);

-- migrate:down
DROP TABLE IF EXISTS merchant_notification_preferences;
DROP TABLE IF EXISTS merchant_notifications;
