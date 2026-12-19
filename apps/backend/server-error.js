const crypto = require('crypto');

function sendServerError(res, err, context) {
    const requestId = crypto.randomUUID();
    console.error('[server-error]', {
        requestId,
        context: context || null,
        message: err && err.message ? err.message : String(err),
        stack: err && err.stack ? err.stack : undefined,
    });
    return res.status(500).json({ error: 'Internal server error', requestId });
}

module.exports = { sendServerError };
