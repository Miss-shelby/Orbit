const { z } = require('zod');

const NotificationSchema = z.object({
    merchant_id: z.string().uuid(),
    event_type: z.string().min(1).max(100),
    title: z.string().min(1).max(255),
    message: z.string().min(1),
    metadata: z.record(z.any()).optional(),
});

const MarkReadSchema = z.object({
    notification_id: z.string().uuid().optional(),
    mark_all_read: z.boolean().optional(),
});

async function createNotification(db, { merchantId, eventType, title, message, metadata = {} }) {
    const { data, error } = await db
        .from('merchant_notifications')
        .insert({
            merchant_id: merchantId,
            event_type: eventType,
            title,
            message,
            metadata,
        })
        .select();

    if (error) throw error;
    return data[0];
}

async function listNotifications(db, merchantId, { limit = 50, offset = 0, unreadOnly = false } = {}) {
    let query = db
        .from('merchant_notifications')
        .select('*', { count: 'exact' })
        .eq('merchant_id', merchantId);

    if (unreadOnly) {
        query = query.eq('is_read', false);
    }

    const { data, error, count } = await query
        .order('created_at', { ascending: false })
        .range(offset, offset + limit - 1);

    if (error) throw error;
    return { notifications: data || [], total: count || 0 };
}

async function getUnreadCount(db, merchantId) {
    const { count, error } = await db
        .from('merchant_notifications')
        .select('*', { count: 'exact' })
        .eq('merchant_id', merchantId)
        .eq('is_read', false);

    if (error) throw error;
    return count || 0;
}

async function markAsRead(db, merchantId, notificationId = null) {
    let query = db
        .from('merchant_notifications')
        .update({
            is_read: true,
            read_at: new Date().toISOString(),
        })
        .eq('merchant_id', merchantId);

    if (notificationId) {
        query = query.eq('id', notificationId);
    }

    const { error, data } = await query.select();

    if (error) throw error;
    return { updated: data?.length || 0 };
}

async function deleteNotification(db, merchantId, notificationId) {
    const { error } = await db
        .from('merchant_notifications')
        .delete()
        .eq('id', notificationId)
        .eq('merchant_id', merchantId);

    if (error) throw error;
}

async function getNotificationPreferences(db, merchantId) {
    const { data, error } = await db
        .from('merchant_notification_preferences')
        .select('*')
        .eq('merchant_id', merchantId)
        .single();

    if (error && error.code !== 'PGRST116') throw error;

    return data || {
        merchant_id: merchantId,
        event_types: [
            'payment_failed',
            'dunning_step',
            'dispute_opened',
            'subscription_cancelled',
            'payout_settled',
            'webhook_disabled',
        ],
    };
}

async function updateNotificationPreferences(db, merchantId, eventTypes) {
    const { data, error } = await db
        .from('merchant_notification_preferences')
        .upsert(
            {
                merchant_id: merchantId,
                event_types: eventTypes,
                updated_at: new Date().toISOString(),
            },
            { onConflict: 'merchant_id' }
        )
        .select();

    if (error) throw error;
    return data[0];
}

async function shouldNotifyForEvent(db, merchantId, eventType) {
    const prefs = await getNotificationPreferences(db, merchantId);
    return prefs.event_types.includes(eventType);
}

async function notifyMerchant(db, { merchantId, eventType, title, message, metadata = {} }) {
    const shouldNotify = await shouldNotifyForEvent(db, merchantId, eventType);

    if (!shouldNotify) {
        return null;
    }

    return createNotification(db, {
        merchantId,
        eventType,
        title,
        message,
        metadata,
    });
}

// Notification event emitters for different backend events
function createNotificationEmitters(db) {
    return {
        async onPaymentFailed(merchantId, subscriptionId, reason) {
            return notifyMerchant(db, {
                merchantId,
                eventType: 'payment_failed',
                title: 'Payment Failed',
                message: `Payment failed for subscription ${subscriptionId}: ${reason}`,
                metadata: { subscriptionId, reason },
            });
        },

        async onDunningStep(merchantId, subscriptionId, stepNumber) {
            return notifyMerchant(db, {
                merchantId,
                eventType: 'dunning_step',
                title: `Dunning Step ${stepNumber}`,
                message: `Dunning step ${stepNumber} initiated for subscription ${subscriptionId}`,
                metadata: { subscriptionId, stepNumber },
            });
        },

        async onDisputeOpened(merchantId, subscriptionId, disputeId) {
            return notifyMerchant(db, {
                merchantId,
                eventType: 'dispute_opened',
                title: 'Dispute Opened',
                message: `A dispute has been opened for subscription ${subscriptionId}`,
                metadata: { subscriptionId, disputeId },
            });
        },

        async onSubscriptionCancelled(merchantId, subscriptionId, reason) {
            return notifyMerchant(db, {
                merchantId,
                eventType: 'subscription_cancelled',
                title: 'Subscription Cancelled',
                message: `Subscription ${subscriptionId} was cancelled: ${reason}`,
                metadata: { subscriptionId, reason },
            });
        },

        async onPayoutSettled(merchantId, payoutId, amount) {
            return notifyMerchant(db, {
                merchantId,
                eventType: 'payout_settled',
                title: 'Payout Settled',
                message: `Payout of ${amount} USDC has been settled`,
                metadata: { payoutId, amount },
            });
        },

        async onWebhookDisabled(merchantId, reason) {
            return notifyMerchant(db, {
                merchantId,
                eventType: 'webhook_disabled',
                title: 'Webhook Disabled',
                message: `Your webhook has been disabled due to: ${reason}`,
                metadata: { reason },
            });
        },
    };
}

function registerMerchantNotificationRoutes(app, db) {
    // List notifications
    app.get('/api/notifications', async (req, res) => {
        try {
            const { merchant_id, limit = 50, offset = 0, unread_only = false } = req.query;

            if (!merchant_id) {
                return res.status(400).json({ error: 'merchant_id required' });
            }

            const result = await listNotifications(db, merchant_id, {
                limit: parseInt(limit),
                offset: parseInt(offset),
                unreadOnly: unread_only === 'true',
            });

            res.json(result);
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    });

    // Get unread count
    app.get('/api/notifications/unread-count', async (req, res) => {
        try {
            const { merchant_id } = req.query;

            if (!merchant_id) {
                return res.status(400).json({ error: 'merchant_id required' });
            }

            const count = await getUnreadCount(db, merchant_id);
            res.json({ unread_count: count });
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    });

    // Mark notification as read
    app.post('/api/notifications/mark-read', async (req, res) => {
        try {
            const { merchant_id, notification_id, mark_all_read } = req.body;

            if (!merchant_id) {
                return res.status(400).json({ error: 'merchant_id required' });
            }

            const result = await markAsRead(
                db,
                merchant_id,
                mark_all_read ? null : notification_id
            );

            res.json(result);
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    });

    // Delete notification
    app.delete('/api/notifications/:notification_id', async (req, res) => {
        try {
            const { notification_id } = req.params;
            const { merchant_id } = req.query;

            if (!merchant_id) {
                return res.status(400).json({ error: 'merchant_id required' });
            }

            await deleteNotification(db, merchant_id, notification_id);
            res.json({ success: true });
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    });

    // Get notification preferences
    app.get('/api/notifications/preferences', async (req, res) => {
        try {
            const { merchant_id } = req.query;

            if (!merchant_id) {
                return res.status(400).json({ error: 'merchant_id required' });
            }

            const prefs = await getNotificationPreferences(db, merchant_id);
            res.json(prefs);
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    });

    // Update notification preferences
    app.post('/api/notifications/preferences', async (req, res) => {
        try {
            const { merchant_id, event_types } = req.body;

            if (!merchant_id || !event_types) {
                return res.status(400).json({ error: 'merchant_id and event_types required' });
            }

            const updated = await updateNotificationPreferences(db, merchant_id, event_types);
            res.json(updated);
        } catch (error) {
            res.status(400).json({ error: error.message });
        }
    });
}

module.exports = {
    createNotification,
    listNotifications,
    getUnreadCount,
    markAsRead,
    deleteNotification,
    getNotificationPreferences,
    updateNotificationPreferences,
    shouldNotifyForEvent,
    notifyMerchant,
    createNotificationEmitters,
    registerMerchantNotificationRoutes,
};
