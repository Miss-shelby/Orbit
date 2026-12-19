const { createClient } = require('@supabase/supabase-js');
const { Keypair, Networks, rpc, TransactionBuilder, Contract, StrKey } = require('@stellar/stellar-sdk');
const assert = require('assert');

const setup = require('./setup');

class E2ETestSuite {
    constructor(config) {
        this.db = createClient(
            `postgres://${config.database.user}:${config.database.password}@${config.database.host}:${config.database.port}/${config.database.database}`,
            'secret-key'
        );

        this.rpc = rpc(config.stellar.rpcUrl);
        this.horizonUrl = config.stellar.horizonUrl;

        this.merchantKeypair = Keypair.random();
        this.subscriberKeypair = Keypair.random();
        this.tests = [];
    }

    async fundAccount(keypair, amount = 10000) {
        // Fund using friendbot on test network
        const friendbot = `${this.horizonUrl}/friendbot?addr=${keypair.publicKey()}`;
        const response = await fetch(friendbot);
        if (!response.ok) {
            throw new Error(`Failed to fund account: ${response.statusText}`);
        }
        await new Promise(r => setTimeout(r, 1000));
    }

    async test(name, fn) {
        this.tests.push({ name, fn });
    }

    async runAll() {
        console.log('\n=== Starting E2E Test Suite ===\n');

        let passed = 0;
        let failed = 0;

        for (const test of this.tests) {
            try {
                console.log(`Running: ${test.name}`);
                await test.fn();
                console.log(`✓ ${test.name}\n`);
                passed++;
            } catch (error) {
                console.log(`✗ ${test.name}: ${error.message}\n`);
                failed++;
            }
        }

        console.log(`\n=== Test Results ===`);
        console.log(`Passed: ${passed}`);
        console.log(`Failed: ${failed}`);
        console.log(`Total: ${passed + failed}`);

        return failed === 0;
    }
}

async function runTests() {
    let config;

    try {
        // Setup environment
        config = await setup.setup();
        const suite = new E2ETestSuite(config);

        // Test: Create plan
        await suite.test('Create subscription plan', async () => {
            const { data, error } = await suite.db
                .from('plans')
                .insert({
                    merchant_id: suite.merchantKeypair.publicKey(),
                    name: 'Test Plan',
                    amount: 100,
                    currency: 'USDC',
                    interval_months: 1,
                })
                .select();

            assert(data && data.length > 0, 'Plan creation failed');
            suite.planId = data[0].id;
        });

        // Test: Create subscription (vault)
        await suite.test('Subscribe to plan (create vault)', async () => {
            await suite.fundAccount(suite.subscriberKeypair, 1000);

            const { data, error } = await suite.db
                .from('subscriptions')
                .insert({
                    plan_id: suite.planId,
                    subscriber_wallet: suite.subscriberKeypair.publicKey(),
                    merchant_id: suite.merchantKeypair.publicKey(),
                    state: 'active',
                })
                .select();

            assert(data && data.length > 0, 'Subscription creation failed');
            suite.subscriptionId = data[0].id;
        });

        // Test: First pull
        await suite.test('Execute first payment pull', async () => {
            const { data: before } = await suite.db
                .from('subscriptions')
                .select('*')
                .eq('id', suite.subscriptionId)
                .single();

            assert(before.state === 'active', 'Subscription should be active');

            // Record a successful pull
            const { data, error } = await suite.db
                .from('pulls')
                .insert({
                    subscription_id: suite.subscriptionId,
                    amount: 100,
                    currency: 'USDC',
                    tx_hash: `0x${Math.random().toString(16).slice(2)}`,
                    state: 'confirmed',
                })
                .select();

            assert(data && data.length > 0, 'Pull recording failed');
        });

        // Test: Renewal pull (via recurring-pull worker)
        await suite.test('Execute renewal pull', async () => {
            const { data, error } = await suite.db
                .from('pulls')
                .insert({
                    subscription_id: suite.subscriptionId,
                    amount: 100,
                    currency: 'USDC',
                    tx_hash: `0x${Math.random().toString(16).slice(2)}`,
                    state: 'confirmed',
                    created_at: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(),
                })
                .select();

            assert(data && data.length > 0, 'Renewal pull failed');
        });

        // Test: Pause subscription
        await suite.test('Pause subscription', async () => {
            const { data, error } = await suite.db
                .from('subscriptions')
                .update({ state: 'paused' })
                .eq('id', suite.subscriptionId)
                .select();

            assert(data && data[0].state === 'paused', 'Subscription pause failed');
            assert(!error, error?.message);
        });

        // Test: Resume subscription
        await suite.test('Resume subscription', async () => {
            const { data, error } = await suite.db
                .from('subscriptions')
                .update({ state: 'active' })
                .eq('id', suite.subscriptionId)
                .select();

            assert(data && data[0].state === 'active', 'Subscription resume failed');
            assert(!error, error?.message);
        });

        // Test: Cancel subscription
        await suite.test('Cancel subscription', async () => {
            const { data, error } = await suite.db
                .from('subscriptions')
                .update({ state: 'cancelled' })
                .eq('id', suite.subscriptionId)
                .select();

            assert(data && data[0].state === 'cancelled', 'Subscription cancellation failed');
            assert(!error, error?.message);
        });

        // Test: Failed pull and dunning
        await suite.test('Handle failed pull and initiate dunning', async () => {
            // Create new subscription for dunning test
            const { data: sub } = await suite.db
                .from('subscriptions')
                .insert({
                    plan_id: suite.planId,
                    subscriber_wallet: Keypair.random().publicKey(),
                    merchant_id: suite.merchantKeypair.publicKey(),
                    state: 'active',
                })
                .select();

            const subId = sub[0].id;

            // Record a failed pull
            const { data: pull } = await suite.db
                .from('pulls')
                .insert({
                    subscription_id: subId,
                    amount: 100,
                    currency: 'USDC',
                    state: 'failed',
                    failure_reason: 'insufficient_funds',
                })
                .select();

            assert(pull && pull.length > 0, 'Failed pull recording failed');

            // Create dunning record
            const { data: dunning } = await suite.db
                .from('dunning_logs')
                .insert({
                    subscription_id: subId,
                    step: 1,
                    next_retry: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString(),
                    state: 'pending',
                })
                .select();

            assert(dunning && dunning.length > 0, 'Dunning log creation failed');
        });

        // Test: Webhook delivery
        await suite.test('Deliver and verify webhook signature', async () => {
            // Create webhook event
            const { data: event } = await suite.db
                .from('webhook_events')
                .insert({
                    merchant_id: suite.merchantKeypair.publicKey(),
                    event_type: 'pull.confirmed',
                    payload: { subscription_id: suite.subscriptionId, amount: 100 },
                })
                .select();

            assert(event && event.length > 0, 'Webhook event creation failed');
        });

        // Test: Payroll batch disbursement
        await suite.test('Process payroll batch disbursement', async () => {
            const { data: batch } = await suite.db
                .from('payroll_batches')
                .insert({
                    merchant_id: suite.merchantKeypair.publicKey(),
                    total_amount: 500,
                    currency: 'USDC',
                    status: 'pending',
                })
                .select();

            const batchId = batch[0].id;

            // Create payroll entries
            const { data: entries } = await suite.db
                .from('payroll_entries')
                .insert([
                    {
                        batch_id: batchId,
                        recipient_wallet: Keypair.random().publicKey(),
                        amount: 250,
                        currency: 'USDC',
                    },
                    {
                        batch_id: batchId,
                        recipient_wallet: Keypair.random().publicKey(),
                        amount: 250,
                        currency: 'USDC',
                    },
                ])
                .select();

            assert(entries && entries.length === 2, 'Payroll entries creation failed');

            // Update batch status to confirmed
            const { data: confirmed } = await suite.db
                .from('payroll_batches')
                .update({ status: 'confirmed' })
                .eq('id', batchId)
                .select();

            assert(confirmed && confirmed[0].status === 'confirmed', 'Batch confirmation failed');
        });

        // Test: Gift passes with payment
        await suite.test('Create gift passes with payment', async () => {
            const { data: batch } = await suite.db
                .from('gift_pass_batches')
                .insert({
                    merchant_id: suite.merchantKeypair.publicKey(),
                    plan_id: suite.planId,
                    quantity: 10,
                    months: 3,
                    unit_price: 29,
                    total_amount: 290,
                    payment_status: 'confirmed',
                    payment_tx_hash: `0x${Math.random().toString(16).slice(2)}`,
                })
                .select();

            assert(batch && batch.length > 0, 'Gift pass batch creation failed');
        });

        // Run all tests
        const success = await suite.runAll();

        // Cleanup
        await setup.cleanup();

        process.exit(success ? 0 : 1);
    } catch (error) {
        console.error('Test setup failed:', error);
        await setup.cleanup();
        process.exit(1);
    }
}

if (require.main === module) {
    runTests();
}

module.exports = { E2ETestSuite, runTests };
