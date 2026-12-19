const { StrKey } = require('@stellar/stellar-sdk');
const { z } = require('zod');

const stellarAddressSchema = z.string().refine(
    (val) => StrKey.isValidEd25519PublicKey(val),
    { message: "must be a valid Stellar Ed25519 public address" }
);

// merchant_id is taken from the API key; a client-supplied value is only checked against it
const optionalMerchantIdSchema = z.string().uuid("merchant_id must be a valid UUID").optional();

const triggerPullSchema = z.object({
    subscription_id: z.string().uuid("subscription_id must be a valid UUID"),
}).strict();

// PostgREST reports a .single() lookup that matched no rows as an error, not as empty data
const isNoRowsError = (error) => error?.code === 'PGRST116';

// Postgres foreign key violation, e.g. inserting a subscription for a plan that does not exist
const isForeignKeyError = (error) => error?.code === '23503';

// Postgres unique violation, e.g. the same wallet subscribing to the same plan twice
const isUniqueViolation = (error) => error?.code === '23505';

const formatZodError = (err) => {
    const issue = err.issues[0];
    const field = issue.path.join('.') || 'input';
    return `Invalid input on ${field}: ${issue.message}`;
};

// Rejects a client-supplied merchant_id that names a merchant other than the authenticated one
const merchantMismatch = (req, merchantId) =>
    merchantId !== undefined && merchantId !== req.merchant.id;

const MERCHANT_MISMATCH_ERROR = { error: "merchant_id does not match the authenticated API key" };

module.exports = {
    stellarAddressSchema,
    optionalMerchantIdSchema,
    triggerPullSchema,
    isNoRowsError,
    isForeignKeyError,
    isUniqueViolation,
    formatZodError,
    merchantMismatch,
    MERCHANT_MISMATCH_ERROR,
};
