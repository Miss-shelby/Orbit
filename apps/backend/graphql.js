const crypto = require('crypto');
const { ApolloServer } = require('@apollo/server');
const { expressMiddleware } = require('@as-integrations/express5');
const { buildSubgraphSchema } = require('@apollo/subgraph');
const { parse, GraphQLError } = require('graphql');
const DataLoader = require('dataloader');
const { Keypair, StrKey } = require('@stellar/stellar-sdk');
const { parseApiKey, hashApiKey } = require('./apiKeys');
const { createRateLimiter } = require('./rateLimit');

const typeDefs = parse(`
  extend schema @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key"])
  type Merchant @key(fields: "id") {
    id: ID!
    name: String!
    walletAddress: String!
    plans(pagination: Pagination): [Plan!]!
    subscriptions(filter: SubscriberFilter, pagination: Pagination): SubscriptionPage!
    payrollSplits(pagination: Pagination): [PayrollSplit!]!
  }
  type Plan @key(fields: "id") {
    id: ID!
    name: String!
    amount: String!
    currency: String!
    intervalSeconds: String!
    merchant: Merchant
  }
  type Subscription @key(fields: "id") {
    id: ID!
    customerWalletAddress: String!
    status: String!
    nextBillingDate: String!
    plan: Plan
    payments(pagination: Pagination): [Payment!]!
  }
  type Payment {
    id: ID!
    amount: String
    transactionHash: String
    createdAt: String!
  }
  type PayrollSplit {
    id: ID!
    recipientWallet: String!
    amount: String!
    currency: String!
    createdAt: String!
  }
  input SubscriberFilter { status: String, planId: ID, walletAddress: String }
  input Pagination { limit: Int = 50, offset: Int = 0 }
  input Timeframe { from: String!, to: String! }
  type SubscriptionPage { nodes: [Subscription!]!, total: Int!, limit: Int!, offset: Int! }
  type Analytics { activeSubscribers: Int!, settledPayments: Int!, settledAmount: String!, from: String!, to: String! }
  type PaymentSettlement {
    id: ID!
    merchantId: ID!
    subscriptionId: ID
    amount: String
    txHash: String
    status: String
    eventType: String!
    settledAt: String!
  }
  schema {
    query: Query
    subscription: SubscriptionFeed
  }
  type SubscriptionFeed {
    subscriptionSettlementFeed(merchantId: ID!): PaymentSettlement!
  }
  type Query {
    merchant(id: ID!): Merchant
    subscribers(filter: SubscriberFilter, pagination: Pagination): SubscriptionPage!
    analytics(timeframe: Timeframe!): Analytics!
  }
`);

const badInput = (message) => { throw new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } }); };
const GRAPHQL_MAX_DEPTH = 8;
const GRAPHQL_INTERNAL_MAX_DEPTH = 12;
const GRAPHQL_MAX_COMPLEXITY = 1000;
const GRAPHQL_INTERNAL_MAX_COMPLEXITY = 10000;

function extractLimit(args) {
    for (const arg of args || []) {
        if (arg.name?.value === 'pagination') {
            for (const field of arg.value?.fields || []) {
                if (field.name?.value === 'limit') return Number(field.value?.value) || 1;
            }
        }
    }
    return 1;
}

function queryValidation(document, options = {}) {
    const fragments = new Map(document.definitions.filter((d) => d.kind === 'FragmentDefinition')
        .map((d) => [d.name.value, d]));
    let totalCost = 0;
    const fieldWeights = { payments: 25, payrollSplits: 20, subscriptions: 15, plans: 10 };
    const maxDepth = options.internalService ? GRAPHQL_INTERNAL_MAX_DEPTH : GRAPHQL_MAX_DEPTH;
    function walk(selectionSet, depth = 1, seen = new Set()) {
        if (!selectionSet) return;
        if (depth > maxDepth) {
            throw new GraphQLError(`GraphQL query depth exceeds maximum of ${maxDepth}`, {
                extensions: { code: 'GRAPHQL_DEPTH_EXCEEDED' },
            });
        }
        for (const selection of selectionSet.selections) {
            if (selection.kind === 'FragmentSpread') {
                if (seen.has(selection.name.value)) continue;
                const fragment = fragments.get(selection.name.value);
                walk(fragment?.selectionSet, depth + 1, new Set([...seen, selection.name.value]));
                continue;
            }
            if (selection.kind === 'InlineFragment') {
                walk(selection.selectionSet, depth + 1, seen);
                continue;
            }
            const name = selection.name?.value || '';
            const argumentsCost = selection.arguments?.length ? 2 : 0;
            const limit = extractLimit(selection.arguments);
            totalCost += 1 + argumentsCost + ((fieldWeights[name] || 0) * limit);
            let limitMultiplier = 1;
            const paginationArg = selection.arguments?.find((a) => a.name?.value === 'pagination');
            if (paginationArg?.value?.fields) {
                const limitField = paginationArg.value.fields.find((f) => f.name?.value === 'limit');
                if (limitField?.value?.value) {
                    limitMultiplier = Math.max(1, parseInt(limitField.value.value, 10) || 1);
                }
            }
            totalCost += (1 + argumentsCost + (fieldWeights[name] || 0)) * limitMultiplier;
            if (selection.selectionSet) walk(selection.selectionSet, depth + 1, seen);
        }
    }
    for (const operation of document.definitions.filter((d) => d.kind === 'OperationDefinition')) {
        walk(operation.selectionSet);
    }
    return totalCost;
}

function validateGraphqlQuery(source, options = {}) {
    if (typeof source !== 'string') throw new GraphQLError('GraphQL query must be a string');
    let document;
    try { document = parse(source); }
    catch (error) { throw new GraphQLError(error.message, { extensions: { code: 'GRAPHQL_PARSE_FAILED' } }); }
    const cost = queryValidation(document, options);
    const maxCost = options.internalService ? GRAPHQL_INTERNAL_MAX_COMPLEXITY : GRAPHQL_MAX_COMPLEXITY;
    if (cost > maxCost) {
        throw new GraphQLError(`GraphQL query complexity ${cost} exceeds maximum budget ${maxCost}`, {
            extensions: { code: 'GRAPHQL_COMPLEXITY_EXCEEDED' },
        });
    }
    return { document, cost };
}

const uuid = (value) => {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) badInput('Invalid identifier');
    return value;
};
function pagination(input) {
    const limit = input?.limit ?? 50, offset = input?.offset ?? 0;
    if (limit < 1 || limit > 100 || offset < 0 || offset > 100000) badInput('Pagination requires limit 1–100 and offset 0–100000');
    return { limit, offset };
}
async function rows(query) {
    const result = await query;
    if (result.error) throw new GraphQLError('Analytics database query failed', { extensions: { code: 'INTERNAL_SERVER_ERROR' } });
    return result;
}

// Every loader is scoped to one authenticated merchant AND one request.
function createLoaders(supabase, merchant) {
    const byId = (table, scope, columns = '*') => new DataLoader(async (ids) => {
        const { data } = await rows(scope(supabase.from(table).select(columns).in('id', ids)));
        const found = new Map((data || []).map((row) => [row.id, row]));
        return ids.map((id) => found.get(id) || null);
    });
    return {
        merchant: byId('merchants', (q) => q.eq('id', merchant.id)),
        plan: byId('plans', (q) => q.eq('merchant_id', merchant.id), 'id,merchant_id,name,currency,usdc_amount::text,price_amount::text,interval_seconds::text'),
        subscription: new DataLoader(async (ids) => {
            const { data } = await rows(supabase.from('subscriptions').select('*, plans!inner(merchant_id)')
                .in('id', ids).eq('plans.merchant_id', merchant.id));
            const found = new Map((data || []).map((row) => [row.id, row]));
            return ids.map((id) => found.get(id) || null);
        }),
        merchantPlans: new DataLoader((pages) => Promise.all(pages.map(async ({ limit, offset }) =>
            (await rows(supabase.from('plans').select('id,merchant_id,name,currency,usdc_amount::text,price_amount::text,interval_seconds::text')
                .eq('merchant_id', merchant.id).order('id').range(offset, offset + limit - 1))).data || [])), { cacheKeyFn: JSON.stringify }),
        payroll: new DataLoader((pages) => Promise.all(pages.map(async ({ limit, offset }) =>
            (await rows(supabase.from('tax_transactions').select('id,recipient_wallet,amount::text,currency,created_at')
                .eq('merchant_id', merchant.id).order('created_at', { ascending: false }).order('id')
                .range(offset, offset + limit - 1))).data || [])), { cacheKeyFn: JSON.stringify }),
        subscriberPages: new DataLoader((pages) => Promise.all(pages.map((args) => querySubscribers(null, args, { supabase, merchant }))), { cacheKeyFn: JSON.stringify }),
        // Batch all nested payment lists into a single RPC with per-parent limits.
        // A SQL window handles limits without truncating another subscriber's history.
        payments: new DataLoader(async (keys) => {
            const { data } = await rows(supabase.rpc('graphql_subscription_payments', {
                p_merchant_id: merchant.id, p_requests: keys,
            }));
            return keys.map((key, index) => (data || []).filter((row) => row.request_index === index).map((row) => row.payment));
        }, { cacheKeyFn: JSON.stringify }),
    };
}

async function querySubscribers(_, { filter, pagination: input }, ctx) {
    const { limit, offset } = pagination(input);
    let query = ctx.supabase.from('subscriptions').select('*, plans!inner(merchant_id)', { count: 'exact' })
        .eq('plans.merchant_id', ctx.merchant.id);
    if (filter?.status) {
        if (!['active', 'past_due', 'cancelled', 'pending_pull'].includes(filter.status)) badInput('Invalid subscription status');
        query = query.eq('status', filter.status);
    }
    if (filter?.planId) query = query.eq('plan_id', uuid(filter.planId));
    if (filter?.walletAddress) {
        if (!StrKey.isValidEd25519PublicKey(filter.walletAddress)) badInput('Invalid wallet address');
        query = query.eq('customer_wallet_address', filter.walletAddress);
    }
    const { data, count } = await rows(query.order('created_at', { ascending: false }).order('id').range(offset, offset + limit - 1));
    return { nodes: data || [], total: count || 0, limit, offset };
}

const subscribers = (_, { filter, pagination: input }, ctx) => ctx.loaders.subscriberPages.load({
    filter: { status: filter?.status, planId: filter?.planId, walletAddress: filter?.walletAddress }, pagination: pagination(input),
});

const resolvers = {
    SubscriptionFeed: {
        subscriptionSettlementFeed: {
            subscribe: (_, { merchantId }, ctx) => {
                if (!ctx.merchant || ctx.merchant.id !== merchantId) {
                    throw new GraphQLError('Forbidden merchant stream', { extensions: { code: 'FORBIDDEN' } });
                }
                return ctx.eventBus.subscribe(merchantId);
            },
            resolve: (source) => source.subscriptionSettlementFeed,
        },
    },
    Query: {
        merchant: (_, { id }, ctx) => ctx.loaders.merchant.load(uuid(id)),
        subscribers,
        analytics: async (_, { timeframe }, ctx) => {
            const from = new Date(timeframe.from), to = new Date(timeframe.to);
            if (!Number.isFinite(+from) || !Number.isFinite(+to) || from >= to || +to - +from > 366 * 86400000) {
                badInput('Timeframe must be an increasing date range of at most 366 days');
            }
            const { data } = await rows(ctx.supabase.rpc('merchant_analytics', {
                p_merchant_id: ctx.merchant.id, p_from: from.toISOString(), p_to: to.toISOString(),
            }));
            return { ...data, from: from.toISOString(), to: to.toISOString() };
        },
    },
    Merchant: {
        __resolveReference: ({ id }, ctx) => ctx.loaders.merchant.load(uuid(id)),
        walletAddress: (row) => row.wallet_address,
        plans: (_, { pagination: input }, ctx) => ctx.loaders.merchantPlans.load(pagination(input)),
        subscriptions: subscribers,
        payrollSplits: (_, { pagination: input }, ctx) => ctx.loaders.payroll.load(pagination(input)),
    },
    Plan: {
        __resolveReference: ({ id }, ctx) => ctx.loaders.plan.load(uuid(id)),
        amount: (row) => String(row.price_amount ?? row.usdc_amount),
        currency: (row) => row.currency || 'USDC',
        intervalSeconds: (row) => String(row.interval_seconds),
        merchant: (row, args, ctx) => ctx.loaders.merchant.load(row.merchant_id),
    },
    Subscription: {
        __resolveReference: ({ id }, ctx) => ctx.loaders.subscription.load(uuid(id)),
        customerWalletAddress: (row) => row.customer_wallet_address,
        nextBillingDate: (row) => row.next_billing_date,
        plan: (row, args, ctx) => ctx.loaders.plan.load(row.plan_id),
        payments: (row, { pagination: input }, ctx) => ctx.loaders.payments.load({ id: row.id, ...pagination(input) }),
    },
    Payment: {
        amount: (row) => row.changes_after?.amount == null ? null : String(row.changes_after.amount),
        transactionHash: (row) => row.changes_after?.txHash,
        createdAt: (row) => row.created_at,
    },
    PayrollSplit: { recipientWallet: (row) => row.recipient_wallet, amount: (row) => String(row.amount), createdAt: (row) => row.created_at },
};

function registerGraphql(app, getSupabase, authenticateMerchant) {
    const sharedRateLimitStore = app.locals.rateLimiters?.ip?.store;
    const walletChallengeIpLimit = createRateLimiter({
        name: 'wallet-challenge-ip',
        store: sharedRateLimitStore,
        windowMs: 5 * 60 * 1000,
        limit: Number(process.env.WALLET_CHALLENGE_IP_LIMIT) || 10,
        keyGenerator: (req) => req.ip,
    });
    const walletChallengeAddressLimit = createRateLimiter({
        name: 'wallet-challenge-address',
        store: sharedRateLimitStore,
        windowMs: 5 * 60 * 1000,
        limit: Number(process.env.WALLET_CHALLENGE_ADDRESS_LIMIT) || 5,
        keyGenerator: (req) => req.body?.address?.toUpperCase(),
    });
    app.post('/auth/wallet/challenge', walletChallengeIpLimit, walletChallengeAddressLimit, async (req, res) => {
        const address = req.body?.address;
        if (!StrKey.isValidEd25519PublicKey(address || '')) return res.status(400).json({ error: 'Invalid wallet address' });
        const supabase = getSupabase();
        if (!supabase) return res.status(503).json({ error: 'Authentication service unavailable' });
        const nonce = crypto.randomBytes(32).toString('hex');
        const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
        const message = `Orbit merchant sign-in\nWallet: ${address}\nNonce: ${nonce}\nExpires: ${expiresAt}`;
        try {
            const { error } = await supabase.from('wallet_auth_challenges').insert({
                nonce, address, message, expires_at: expiresAt,
            });
            if (error) throw error;
            res.json({ nonce, message, expires_at: expiresAt });
        } catch (error) {
            console.error('Failed to create wallet authentication challenge:', error);
            res.status(500).json({ error: 'Failed to create wallet authentication challenge' });
        }
    });
    app.post('/auth/wallet/verify', async (req, res) => {
        const { nonce, signature, name } = req.body || {};
        if (typeof nonce !== 'string' || typeof signature !== 'string' || signature.length > 512) {
            return res.status(400).json({ error: 'nonce and signature are required' });
        }
        if (name !== undefined && (typeof name !== 'string' || (name.trim() && name.trim().length < 2))) {
            return res.status(400).json({ error: 'Merchant name must contain at least two characters' });
        }
        const supabase = getSupabase();
        if (!supabase) return res.status(503).json({ error: 'Authentication service unavailable' });
        try {
            const { data: challenge, error: challengeError } = await supabase
                .from('wallet_auth_challenges')
                .select('nonce, address, message')
                .eq('nonce', nonce)
                .is('used_at', null)
                .gt('expires_at', new Date().toISOString())
                .maybeSingle();
            if (challengeError) throw challengeError;
            let validSignature = false;
            try {
                validSignature = Boolean(challenge && Keypair.fromPublicKey(challenge.address)
                    .verifyMessage(challenge.message, Buffer.from(signature, 'base64')));
            } catch {
                validSignature = false;
            }
            if (!validSignature) {
                return res.status(401).json({ error: 'Invalid or expired wallet proof' });
            }

            const usedAt = new Date().toISOString();
            const { data: consumed, error: consumeError } = await supabase
                .from('wallet_auth_challenges')
                .update({ used_at: usedAt })
                .eq('nonce', nonce)
                .is('used_at', null)
                .gt('expires_at', usedAt)
                .select('nonce')
                .maybeSingle();
            if (consumeError) throw consumeError;
            if (!consumed) return res.status(401).json({ error: 'Wallet challenge has already been used or expired' });

            const merchantName = typeof name === 'string' ? name.trim().slice(0, 255) : '';
            const { data: existingMerchant, error: existingError } = await supabase.from('merchants')
                .select('id,name,wallet_address,created_at')
                .eq('wallet_address', challenge.address)
                .maybeSingle();
            if (existingError) throw existingError;
            const { data: merchant, error: merchantError } = await supabase.from('merchants')
                .upsert({
                    wallet_address: challenge.address,
                    name: merchantName || existingMerchant?.name || `Merchant ${challenge.address.slice(0, 8)}`,
                }, { onConflict: 'wallet_address' })
                .select('id,name,wallet_address,created_at')
                .single();
            if (merchantError) throw merchantError;

            const token = `oms_${crypto.randomBytes(32).toString('hex')}`;
            const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString();
            const { error: sessionError } = await supabase.from('merchant_sessions').insert({
                merchant_id: merchant.id,
                token_hash: hashApiKey(token),
                expires_at: expiresAt,
            });
            if (sessionError) throw sessionError;
            res.json({
                token,
                expires_at: expiresAt,
                user: {
                    id: merchant.id,
                    name: merchant.name,
                    wallet_address: merchant.wallet_address,
                    created_at: merchant.created_at,
                },
            });
        } catch (error) {
            console.error('Wallet authentication failed:', error);
            res.status(500).json({ error: 'Wallet authentication failed' });
        }
    };
    app.get('/auth/wallet/session', authenticateMerchant, (req, res) => {
        if (req.apiKey?.authType !== 'wallet_session') return res.status(401).json({ error: 'Wallet session required' });
        res.json({ user: req.merchant });
    });
    app.post('/auth/wallet/signout', authenticateMerchant, async (req, res) => {
        if (req.apiKey?.authType !== 'wallet_session' || !req.merchantSession?.id) {
            return res.status(401).json({ error: 'Wallet session required' });
        }
        const { error } = await getSupabase().from('merchant_sessions')
            .update({ revoked_at: new Date().toISOString() })
            .eq('id', req.merchantSession.id)
            .is('revoked_at', null);
        if (error) {
            console.error('Failed to revoke wallet session:', error);
            return res.status(500).json({ error: 'Failed to revoke wallet session' });
        }
        res.status(204).end();
    });
    const challengeCleanup = setInterval(async () => {
        try {
            const supabase = getSupabase();
            if (!supabase) return;
            const { error } = await supabase.from('wallet_auth_challenges')
                .delete()
                .lt('expires_at', new Date().toISOString());
            if (error) console.error('Failed to clean up expired wallet challenges:', error);
        } catch (error) {
            console.error('Failed to clean up expired wallet challenges:', error);
        }
    }, 60 * 1000);
    challengeCleanup.unref?.();

    const authenticate = async (req, res, next) => {
        const run = (index) => {
            if (index >= authenticateMerchant.length) return next();
            return authenticateMerchant[index](req, res, () => run(index + 1));
        };
        run(0);
    };
    const schema = buildSubgraphSchema([{ typeDefs, resolvers }]);
    const server = new ApolloServer({ schema,
        includeStacktraceInErrorResponses: false,
        plugins: [{
            async requestDidStart({ request }) {
                const headers = request.http?.headers;
                const internalToken = headers?.get?.('x-orbit-service-token');
                const configuredToken = process.env.ORBIT_INTERNAL_SERVICE_TOKEN;
                const internalService = Boolean(configuredToken && internalToken === configuredToken);
                return {
                    async didResolveOperation({ document }) {
                        const cost = queryValidation(document, { internalService });
                        const maxCost = internalService ? GRAPHQL_INTERNAL_MAX_COMPLEXITY : GRAPHQL_MAX_COMPLEXITY;
                        if (cost > maxCost) {
                            throw new GraphQLError(`GraphQL query complexity ${cost} exceeds maximum budget ${maxCost}`, {
                                extensions: { code: 'GRAPHQL_COMPLEXITY_EXCEEDED' },
                            });
                        }
                    },
                };
            },
        }],
    });
    let middleware;
    const ready = server.start().then(() => { middleware = expressMiddleware(server, { context: async ({ req }) => ({
        merchant: req.merchant, walletAddress: req.merchant.wallet_address, apiKey: req.apiKey || null,
        supabase: getSupabase(), loaders: createLoaders(getSupabase(), req.merchant),
    }) }); });
    app.use('/graphql', async (req, res, next) => {
        if (typeof req.body?.query === 'string') {
            const internalToken = req.get('X-Orbit-Service-Token');
            const configuredToken = process.env.ORBIT_INTERNAL_SERVICE_TOKEN;
            const internalService = Boolean(configuredToken && internalToken === configuredToken);
            try {
                validateGraphqlQuery(req.body.query, { internalService });
            } catch (error) {
                if (error instanceof GraphQLError) {
                    return res.status(400).json({
                        errors: [{ message: error.message, extensions: error.extensions }],
                    });
                }
                throw error;
            }
        }
        next();
    }, authenticate, async (req, res, next) => {
        try { await ready; return middleware(req, res, next); } catch (error) { next(error); }
    });
    // Authentication is required at WebSocket connect time, before any
    // subscription operation can receive merchant events.
    server.attachWebsocket = (httpServer) => {
        const { WebSocketServer } = require('ws');
        const { useServer } = require('graphql-ws/use/ws');
        const wsServer = new WebSocketServer({ server: httpServer, path: '/graphql' });
        const cleanup = useServer({
            schema,
            keepAlive: 12000,
            onConnect: async (ctx) => {
                const header = ctx.connectionParams?.authorization || ctx.connectionParams?.Authorization;
                const token = typeof header === 'string' && /^Bearer\s+(\S+)$/i.exec(header)?.[1];
                const parsed = token && parseApiKey(token);
                const supabase = getSupabase();
                if (!supabase) throw new Error('Authentication service unavailable');
                if (!parsed && /^oms_[0-9a-f]{64}$/.test(token || '')) {
                    const { data: session, error } = await supabase.from('merchant_sessions')
                        .select('expires_at,revoked_at,merchants(id,name,wallet_address)')
                        .eq('token_hash', hashApiKey(token))
                        .maybeSingle();
                    if (error || !session || session.revoked_at ||
                        new Date(session.expires_at).getTime() <= Date.now() || !session.merchants) {
                        throw new Error('Invalid or expired wallet session');
                    }
                    ctx.extra.merchant = session.merchants;
                    return;
                }
                if (!parsed) throw new Error('Authentication required');
                const { data: key, error } = await supabase.from('api_keys')
                    .select('key_prefix,environment,revoked_at,merchants(id,name,wallet_address)')
                    .eq('key_hash', hashApiKey(token)).maybeSingle();
                if (error || !key || key.revoked_at || !key.merchants ||
                    key.key_prefix !== parsed.prefix || key.environment !== parsed.environment) {
                    throw new Error('Invalid or revoked API key');
                }
                ctx.extra.merchant = key.merchants;
            },
            context: (ctx) => ({
                merchant: ctx.extra.merchant,
                eventBus: app.locals.paymentEventBus,
            }),
        }, wsServer);
        server.closeWebsocket = async () => {
            await cleanup.dispose();
            await new Promise((resolve) => wsServer.close(resolve));
        };
        return wsServer;
    };
    return server;
}

module.exports = { registerGraphql, createLoaders, validateGraphqlQuery, queryValidation };
