const { buildRatePayload } = require('../exchange-rates');
const { getSupportedRates } = require('../oracle');

const registerRateRoutes = (app, { getReadSupabase, getExchangeRateWorker }) => {
    // ==========================================
    // ROUTE: GET /rates (Exchange rate oracle)
    // ==========================================
    // Returns the supported fiat->USDC conversion pairs with their newest cached
    // rate, refreshed from the live feed on a cold cache (#96).
    app.get('/rates', async (req, res) => {
        try {
            const supabase = getReadSupabase();
            if (!supabase) return res.status(500).json({ error: "Database client not initialized" });

            const rates = await getSupportedRates({ supabase, fetchImpl: app.locals.fetchImpl });
            res.status(200).json(rates);
        } catch (err) {
            console.error("Error fetching exchange rates:", err);
            res.status(500).json({ error: err.message });
        }
    });

    // Structured Stellar asset rates (#303). Reads only the worker's cache so a
    // request never waits on an external oracle; stale/fallback data is labelled.
    app.get('/api/rates', async (req, res) => {
        try {
            const snapshot = await getExchangeRateWorker().readSnapshot();
            const payload = buildRatePayload(snapshot);
            res.set('Cache-Control', 'no-store');
            res.set('X-Rate-Cache', payload.cache_status.toUpperCase());
            res.set('X-Rate-Cache-Status', payload.cache_status);
            res.set('X-Rate-Source', payload.rate_source || 'unknown');
            res.set('X-Rate-Freshness', payload.fresh ? 'fresh' : 'stale');
            res.status(200).json(payload);
        } catch (err) {
            console.error("Error fetching Stellar asset rates:", err);
            res.status(500).json({ error: err.message });
        }
    });
};

module.exports = { registerRateRoutes };
