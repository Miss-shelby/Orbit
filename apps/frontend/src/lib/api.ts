import {
  SubscriberRecord,
  SubscriptionPlan,
  WebhookEndpoint,
  WebhookDeliveryLog,
  PaymentTimelineEvent,
} from "@/components/dashboard/dashboard-types";
import { fromRawUsdc } from "@/lib/usdc";
import type { ApiPaymentLink, ApiPaymentLinkPlan } from "@/lib/payment-links";
import type { ApiOrganizationMember } from "@/lib/team-roles";

export const ORBIT_API_URL =
  process.env.NEXT_PUBLIC_ORBIT_API_URL || "http://localhost:3001";

// Keep the merchant credential in memory; never place a secret in localStorage.
let merchantApiKey = "";
let merchantSessionToken = "";
export function setMerchantApiKey(key: string) { merchantApiKey = key.trim(); }
export function setMerchantSessionToken(token: string) { merchantSessionToken = token.trim(); }
export function merchantRequestHeaders(): Record<string, string> {
  const credential = merchantSessionToken || merchantApiKey;
  return { "Content-Type": "application/json", ...(credential ? { Authorization: `Bearer ${credential}` } : {}) };
}

export interface WalletAuthUser {
  id: string;
  name: string;
  wallet_address: string;
  created_at: string;
}

export async function requestWalletChallenge(address: string): Promise<{ nonce: string; message: string; expires_at: string }> {
  const response = await fetch(new URL("/auth/wallet/challenge", ORBIT_API_URL), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ address }),
  });
  return handleResponse(response, "Could not start wallet sign-in");
}

export async function verifyWalletChallenge(
  nonce: string,
  signature: string,
  name?: string
): Promise<{ token: string; expires_at: string; user: WalletAuthUser }> {
  const response = await fetch(new URL("/auth/wallet/verify", ORBIT_API_URL), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nonce, signature, name }),
  });
  return handleResponse(response, "Could not verify wallet signature");
}

export async function fetchWalletSession(): Promise<{ user: WalletAuthUser }> {
  const response = await fetch(new URL("/auth/wallet/session", ORBIT_API_URL), {
    headers: merchantRequestHeaders(),
  });
  if (response.status === 401) throw new Error("Wallet session expired");
  return handleResponse(response, "Wallet session expired");
}

export async function revokeWalletSession(): Promise<void> {
  const response = await fetch(new URL("/auth/wallet/signout", ORBIT_API_URL), {
    method: "POST",
    headers: merchantRequestHeaders(),
  });
  if (!response.ok) await handleResponse(response, "Could not sign out");
}

export async function recordPayrollBatch(input: {
  contract_id: string;
  token_id: string;
  recipients: Array<{ wallet_address: string; amount: string }>;
  total_amount: string;
  tx_hash: string;
}): Promise<{ batch: { id: string; tx_hash: string } }> {
  const response = await fetch(new URL("/payroll/batches", ORBIT_API_URL), {
    method: "POST",
    headers: merchantRequestHeaders(),
    body: JSON.stringify(input),
  });
  return handleResponse(response, "Could not save confirmed payroll batch");
}

export interface ApiMultisigProposal {
  id: string;
  title: string;
  unsigned_envelope_xdr: string;
  signed_envelope_xdr?: string | null;
  signers: Array<{ wallet_address: string; weight: number }>;
  signatures?: Array<{ wallet_address: string; created_at: string }>;
  threshold: number;
  collected_weight: number;
  status: "collecting" | "ready" | "pending" | "broadcast" | "failed";
  tx_hash?: string | null;
  created_at: string;
  expires_at?: string;
}

export async function fetchMultisigProposals(): Promise<ApiMultisigProposal[]> {
  const response = await fetch(new URL("/multisig/proposals", ORBIT_API_URL), {
    headers: merchantRequestHeaders(),
  });
  const data = await handleResponse<{ proposals: ApiMultisigProposal[] }>(response, "Could not load multisig proposals");
  return data.proposals;
}

export async function createMultisigProposal(title: string, unsigned_envelope_xdr: string): Promise<ApiMultisigProposal> {
  const response = await fetch(new URL("/multisig/proposals", ORBIT_API_URL), {
    method: "POST",
    headers: merchantRequestHeaders(),
    body: JSON.stringify({ title, unsigned_envelope_xdr }),
  });
  const data = await handleResponse<{ proposal: ApiMultisigProposal }>(response, "Could not create multisig proposal");
  return data.proposal;
}

export async function submitMultisigSignature(id: string, signed_envelope_xdr: string): Promise<void> {
  const response = await fetch(new URL(`/multisig/${encodeURIComponent(id)}/signatures`, ORBIT_API_URL), {
    method: "POST",
    headers: merchantRequestHeaders(),
    body: JSON.stringify({ signed_envelope_xdr }),
  });
  await handleResponse(response, "Could not submit multisig signature");
}

export async function broadcastMultisigProposal(id: string): Promise<{ tx_hash: string; status: string }> {
  const response = await fetch(new URL(`/multisig/${encodeURIComponent(id)}/broadcast`, ORBIT_API_URL), {
    method: "POST",
    headers: merchantRequestHeaders(),
    body: JSON.stringify({}),
  });
  return handleResponse(response, "Could not broadcast multisig proposal");
}

export interface ApiSubscriptionItem {
  id: string;
  plan_id: string;
  customer_wallet_address: string;
  status: string;
  next_billing_date: string;
  created_at: string;
  retry_count?: number;
  dunning_status?: string;
  next_dunning_retry_at?: string;
  last_failure?: { code: string; message: string; occurred_at?: string; transaction_hash?: string };
  metadata?: {
    customer_email?: string;
    /** Raw token units, written by the backend pre-billing monitor (#298). */
    liquidity?: { balance?: string | number; allowance?: string | number; checked_at?: string };
    last_balance_reminder_at?: string;
    [key: string]: unknown;
  };
  plans?: {
    merchant_id?: string;
    name?: string;
    usdc_amount?: number | string;
    interval_seconds?: number | string;
  };
}

export interface GetSubscribersResponse {
  subscribers: ApiSubscriptionItem[];
}

/**
 * Helper to parse JSON or fallback error message
 */
async function handleResponse<T>(res: Response, fallbackError: string): Promise<T> {
  if (!res.ok) {
    if (res.status === 401 && merchantSessionToken && typeof window !== "undefined") {
      merchantSessionToken = "";
      window.sessionStorage.removeItem("orbit_merchant_session");
      if (!window.location.pathname.startsWith("/signin")) {
        window.location.assign("/signin?expired=1");
      }
    }
    let errorMsg = `${fallbackError} (${res.status} ${res.statusText})`;
    try {
      const errorJson = await res.json();
      if (errorJson && typeof errorJson.error === "string") {
        errorMsg = errorJson.error;
      }
    } catch {
      // Fallback
    }
    throw new Error(errorMsg);
  }
  return res.json() as Promise<T>;
}

/**
 * Fetches subscribers for a specific merchant from the Merchant API.
 */
export async function fetchSubscribers(
  merchantId: string,
  signal?: AbortSignal
): Promise<ApiSubscriptionItem[]> {
  const url = new URL("/subscribers", ORBIT_API_URL);
  // The API key determines the merchant; dashboard session IDs are local profiles.
  void merchantId;

  const res = await fetch(url.toString(), {
    method: "GET",
    headers: merchantRequestHeaders(),
    signal,
  });

  const data = await handleResponse<GetSubscribersResponse>(res, "Failed to fetch subscribers");
  return data.subscribers || [];
}

/**
 * Maps an API subscription record to the frontend's SubscriberRecord.
 */
export function mapApiSubscriberToRecord(
  item: ApiSubscriptionItem
): SubscriberRecord {
  const now = new Date();
  const nextBilling = new Date(item.next_billing_date);
  const isValidNextBilling = !isNaN(nextBilling.getTime());
  const isDue = isValidNextBilling && nextBilling.getTime() <= now.getTime();

  let status: "active" | "pending_pull" | "past_due" | "cancelled" = "active";
  if (item.status === "cancelled") {
    status = "cancelled";
  } else if (item.status === "past_due") {
    status = "past_due";
  } else if (isDue || item.status === "pending_pull") {
    status = "pending_pull";
  }

  let nextPullDate = "Active";
  if (item.status === "cancelled") {
    nextPullDate = "Cancelled";
  } else if (item.status === "past_due") {
    if (item.next_dunning_retry_at) {
      const retryDate = new Date(item.next_dunning_retry_at);
      const diffMs = retryDate.getTime() - now.getTime();
      const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
      nextPullDate = diffDays <= 0 ? "Retry Due Now" : `Retry in ${diffDays}d`;
    } else {
      nextPullDate = "Past Due";
    }
  } else if (isDue) {
    nextPullDate = "Due Now";
  } else if (isValidNextBilling) {
    const diffMs = nextBilling.getTime() - now.getTime();
    const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
    nextPullDate =
      diffDays > 0 ? `In ${diffDays} ${diffDays === 1 ? "day" : "days"}` : "Due Now";
  }

  const createdDate = new Date(item.created_at);
  const joinedDate = !isNaN(createdDate.getTime())
    ? createdDate.toLocaleDateString("en-US", {
        month: "short",
        day: "2-digit",
        year: "numeric",
      })
    : "Recent";

  const amount = fromRawUsdc(item.plans?.usdc_amount);

  return {
    id: item.id,
    walletAddress: item.customer_wallet_address,
    planId: item.plan_id,
    planName: item.plans?.name || "Subscription Plan",
    amount,
    network: "stellar-testnet",
    status,
    nextPullDate,
    totalSettled: amount,
    joinedDate,
    dunningStatus: item.dunning_status,
    retryCount: item.retry_count,
    nextDunningRetryAt: item.next_dunning_retry_at,
    lastFailure: item.last_failure,
    nextBillingAt: isValidNextBilling ? nextBilling.toISOString() : undefined,
    liquidity: mapLiquidity(item.metadata?.liquidity),
    hasContactEmail: Boolean(item.metadata?.customer_email),
    lastBalanceReminderAt: item.metadata?.last_balance_reminder_at,
  };
}

function mapLiquidity(raw: NonNullable<ApiSubscriptionItem["metadata"]>["liquidity"]) {
  if (!raw || raw.balance === undefined || raw.allowance === undefined) return undefined;
  return {
    balance: fromRawUsdc(raw.balance),
    allowance: fromRawUsdc(raw.allowance),
    checkedAt: raw.checked_at,
  };
}

export interface BalanceReminderResult {
  sent: boolean;
  recipient: string;
  sent_at: string;
  next_allowed_at: string;
}

/**
 * Emails the subscriber a link to top up their wallet or renew their allowance
 * (#298). The API enforces a per-subscription cooldown.
 */
export async function sendBalanceReminder(subscriptionId: string): Promise<BalanceReminderResult> {
  const url = new URL(`/subscriptions/${subscriptionId}/balance-reminder`, ORBIT_API_URL);
  const res = await fetch(url.toString(), {
    method: "POST",
    headers: merchantRequestHeaders(),
    body: JSON.stringify({}),
  });
  return handleResponse<BalanceReminderResult>(res, "Failed to send balance reminder");
}

/**
 * Fetches the chronological payment and audit timeline for a subscription.
 */
export async function fetchSubscriptionTimeline(
  subscriptionId: string
): Promise<{ timeline: PaymentTimelineEvent[]; subscription: ApiSubscriptionItem }> {
  const url = new URL(`/subscriptions/${subscriptionId}/timeline`, ORBIT_API_URL);
  const res = await fetch(url.toString(), {
    headers: merchantRequestHeaders(),
  });
  return handleResponse(res, "Failed to fetch subscription timeline");
}

/**
 * Cancels a subscription and revokes on-chain pull rights.
 */
export async function cancelSubscription(
  subscriptionId: string,
  reason?: string
): Promise<{ message: string; subscription: ApiSubscriptionItem }> {
  const url = new URL(`/subscriptions/${subscriptionId}/cancel`, ORBIT_API_URL);
  const res = await fetch(url.toString(), {
    method: "POST",
    headers: merchantRequestHeaders(),
    body: JSON.stringify({ reason }),
  });
  return handleResponse(res, "Failed to cancel subscription");
}

/**
 * Issues a prorated or custom refund to a subscriber.
 */
export async function refundSubscription(
  subscriptionId: string,
  amount?: number,
  reason?: string
): Promise<{ message: string; refund: Record<string, unknown> }> {
  const url = new URL(`/subscriptions/${subscriptionId}/refund`, ORBIT_API_URL);
  const res = await fetch(url.toString(), {
    method: "POST",
    headers: merchantRequestHeaders(),
    body: JSON.stringify({ amount, reason, prorated: amount === undefined }),
  });
  return handleResponse(res, "Failed to process refund");
}

/**
 * Generates an instant customer self-service recovery link for past-due vaults.
 */
export async function generateRecoveryLink(
  subscriptionId: string
): Promise<{ recovery_url: string; recovery_token: string; expires_at: string }> {
  const url = new URL(`/subscriptions/${subscriptionId}/recovery-link`, ORBIT_API_URL);
  const res = await fetch(url.toString(), {
    method: "POST",
    headers: merchantRequestHeaders(),
  });
  return handleResponse(res, "Failed to generate recovery link");
}

/**
 * Webhook Management
 */
export async function fetchWebhooks(
  merchantId: string
): Promise<WebhookEndpoint[]> {
  const url = new URL("/webhooks", ORBIT_API_URL);
  url.searchParams.set("merchant_id", merchantId);
  const res = await fetch(url.toString(), {
    headers: merchantRequestHeaders(),
  });
  const data = await handleResponse<{ webhooks: WebhookEndpoint[] }>(res, "Failed to fetch webhooks");
  return data.webhooks || [];
}

export async function createWebhook(data: {
  merchant_id: string;
  url: string;
  events?: string[];
  signing_secret?: string;
}): Promise<WebhookEndpoint> {
  const url = new URL("/webhooks", ORBIT_API_URL);
  const res = await fetch(url.toString(), {
    method: "POST",
    headers: merchantRequestHeaders(),
    body: JSON.stringify(data),
  });
  const result = await handleResponse<{ webhook: WebhookEndpoint }>(res, "Failed to create webhook");
  return result.webhook;
}

export async function updateWebhook(
  id: string,
  data: {
    url?: string;
    events?: string[];
    active?: boolean;
    signing_secret?: string;
  }
): Promise<WebhookEndpoint> {
  const url = new URL(`/webhooks/${id}`, ORBIT_API_URL);
  const res = await fetch(url.toString(), {
    method: "PUT",
    headers: merchantRequestHeaders(),
    body: JSON.stringify(data),
  });
  const result = await handleResponse<{ webhook: WebhookEndpoint }>(res, "Failed to update webhook");
  return result.webhook;
}

export async function deleteWebhook(id: string): Promise<void> {
  const url = new URL(`/webhooks/${id}`, ORBIT_API_URL);
  const res = await fetch(url.toString(), {
    method: "DELETE",
    headers: merchantRequestHeaders(),
  });
  await handleResponse(res, "Failed to delete webhook");
}

export async function fetchWebhookDeliveries(
  merchantId: string,
  webhookId?: string,
  limit = 50
): Promise<{ deliveries: WebhookDeliveryLog[]; total: number }> {
  const url = new URL("/webhooks/deliveries", ORBIT_API_URL);
  url.searchParams.set("merchant_id", merchantId);
  if (webhookId) url.searchParams.set("webhook_id", webhookId);
  url.searchParams.set("limit", String(limit));

  const res = await fetch(url.toString(), {
    headers: merchantRequestHeaders(),
  });
  return handleResponse(res, "Failed to fetch webhook deliveries");
}

export async function resendWebhookDelivery(
  deliveryId: string
): Promise<{ message: string; delivery: WebhookDeliveryLog }> {
  const url = new URL(`/webhooks/deliveries/${deliveryId}/resend`, ORBIT_API_URL);
  const res = await fetch(url.toString(), {
    method: "POST",
    headers: merchantRequestHeaders(),
  });
  return handleResponse(res, "Failed to resend webhook delivery");
}

export async function sendTestWebhook(data: {
  merchant_id: string;
  webhook_id?: string;
  event_type?: string;
}): Promise<{ message: string; event: string }> {
  const url = new URL("/webhooks/test", ORBIT_API_URL);
  const res = await fetch(url.toString(), {
    method: "POST",
    headers: merchantRequestHeaders(),
    body: JSON.stringify(data),
  });
  return handleResponse(res, "Failed to trigger test webhook");
}

/**
 * Persists deployed custom contract ID to merchant's profile in Supabase (#143)
 */
export async function updateMerchantContract(
  contractId: string
): Promise<{ merchant: { id: string; name: string; contract_id: string } }> {
  const url = new URL("/merchant/profile", ORBIT_API_URL);
  const res = await fetch(url.toString(), {
    method: "PATCH",
    headers: merchantRequestHeaders(),
    body: JSON.stringify({ contract_id: contractId }),
  });
  return handleResponse(res, "Failed to save contract to merchant profile");
}

/**
 * Fetches merchant profile including custom contract configuration
 */
export async function fetchMerchantProfile(): Promise<{
  merchant: {
    id: string;
    name: string;
    wallet_address: string;
    contract_id?: string;
    tagline?: string | null;
    support_email?: string | null;
    website_url?: string | null;
    logo_url?: string | null;
    banner_url?: string | null;
    accent_color?: string | null;
  };
}> {
  const url = new URL("/merchant/profile", ORBIT_API_URL);
  const res = await fetch(url.toString(), {
    method: "GET",
    headers: merchantRequestHeaders(),
  });
  return handleResponse(res, "Failed to fetch merchant profile");
}

/**
 * Saves brand identity, logo, banner and accent color (#350). Empty strings
 * clear a field. The server returns field-level errors in `fields` on 400.
 */
export async function updateMerchantBrandProfile(patch: Record<string, unknown>): Promise<{
  merchant: { id: string; name: string };
}> {
  const url = new URL("/merchant/profile", ORBIT_API_URL);
  const res = await fetch(url.toString(), {
    method: "PATCH",
    headers: merchantRequestHeaders(),
    body: JSON.stringify(patch),
  });
  return handleResponse(res, "Failed to save brand profile");
}


// ---------------------------------------------------------------------------
// Organizations and team members (apps/backend/organizations.js)
// ---------------------------------------------------------------------------

export interface ApiOrganization {
  id: string;
  merchant_id: string;
  name: string;
  slug: string;
  created_at: string;
}

export type { ApiOrganizationMember } from "@/lib/team-roles";
/** Error carrying the HTTP status, so callers can tell a 403 from an outage. */
export class ApiRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "ApiRequestError";
  }
}

async function organizationRequest<T>(
  path: string,
  init: RequestInit,
  fallbackError: string
): Promise<T> {
  const res = await fetch(new URL(path, ORBIT_API_URL).toString(), {
    ...init,
    headers: merchantRequestHeaders(),
  });
  if (!res.ok) {
    let message = `${fallbackError} (${res.status} ${res.statusText})`;
    try {
      const body = await res.json();
      if (body && typeof body.error === "string") message = body.error;
    } catch {
      // keep the fallback message
    }
    throw new ApiRequestError(message, res.status);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export async function fetchOrganizations(signal?: AbortSignal): Promise<ApiOrganization[]> {
  const data = await organizationRequest<{ organizations?: ApiOrganization[] }>(
    "/organizations",
    { method: "GET", signal },
    "Failed to load organizations"
  );
  return data.organizations || [];
}

export async function createOrganization(input: { name: string; slug: string }): Promise<ApiOrganization> {
  const data = await organizationRequest<{ organization: ApiOrganization }>(
    "/organizations",
    { method: "POST", body: JSON.stringify(input) },
    "Failed to create organization"
  );
  return data.organization;
}

export async function fetchOrganizationMembers(
  organizationId: string,
  signal?: AbortSignal
): Promise<ApiOrganizationMember[]> {
  const data = await organizationRequest<{ members?: ApiOrganizationMember[] }>(
    `/organizations/${encodeURIComponent(organizationId)}/members`,
    { method: "GET", signal },
    "Failed to load team members"
  );
  return data.members || [];
}

export async function addOrganizationMember(
  organizationId: string,
  input: { wallet_address: string; role: string }
): Promise<ApiOrganizationMember> {
  const data = await organizationRequest<{ member: ApiOrganizationMember }>(
    `/organizations/${encodeURIComponent(organizationId)}/members`,
    { method: "POST", body: JSON.stringify(input) },
    "Failed to invite member"
  );
  return data.member;
}

export async function updateOrganizationMemberRole(
  organizationId: string,
  walletAddress: string,
  role: string
): Promise<ApiOrganizationMember> {
  const data = await organizationRequest<{ member: ApiOrganizationMember }>(
    `/organizations/${encodeURIComponent(organizationId)}/members/${encodeURIComponent(walletAddress)}`,
    { method: "PATCH", body: JSON.stringify({ role }) },
    "Failed to change role"
  );
  return data.member;
}

export async function removeOrganizationMember(organizationId: string, walletAddress: string): Promise<void> {
  await organizationRequest<void>(
    `/organizations/${encodeURIComponent(organizationId)}/members/${encodeURIComponent(walletAddress)}`,
    { method: "DELETE" },
    "Failed to remove member"
  );
}

// ---------------------------------------------------------------------------
// Payment links (apps/backend/payment-links.js)
// ---------------------------------------------------------------------------

export type { ApiPaymentLink, ApiPaymentLinkPlan } from "@/lib/payment-links";

export interface CreatePaymentLinkInput {
  plan_id: string;
  title: string;
  headline: string | null;
  logo_url: string | null;
  terms_url: string | null;
  cta_text: string;
  accent_color: string;
  redirect_url: string | null;
  collect_email: boolean;
  collect_discord: boolean;
}

export async function fetchPaymentLinks(signal?: AbortSignal): Promise<ApiPaymentLink[]> {
  const res = await fetch(new URL("/payment-links", ORBIT_API_URL).toString(), {
    method: "GET",
    headers: merchantRequestHeaders(),
    signal,
  });
  const data = await handleResponse<{ links?: ApiPaymentLink[] }>(res, "Failed to load payment links");
  return data.links || [];
}

export async function fetchPaymentLinkPlans(signal?: AbortSignal): Promise<ApiPaymentLinkPlan[]> {
  const res = await fetch(new URL("/payment-links/plans", ORBIT_API_URL).toString(), {
    method: "GET",
    headers: merchantRequestHeaders(),
    signal,
  });
  const data = await handleResponse<{ plans?: ApiPaymentLinkPlan[] }>(
    res,
    "Unable to load merchant plans. Connect a valid merchant API key."
  );
  return data.plans || [];
}

export async function createPaymentLink(input: CreatePaymentLinkInput): Promise<ApiPaymentLink> {
  const res = await fetch(new URL("/payment-links", ORBIT_API_URL).toString(), {
    method: "POST",
    headers: merchantRequestHeaders(),
    body: JSON.stringify(input),
  });
  const data = await handleResponse<{ link: ApiPaymentLink }>(res, "Unable to save payment link");
  return data.link;
}

// ---------------------------------------------------------------------------
// Plans (#401)
// ---------------------------------------------------------------------------

export interface ApiPlan {
  id: string;
  merchant_id: string;
  name: string;
  currency?: string;
  usdc_amount?: number | string;
  price_amount?: number | string;
  interval_seconds: number | string;
  created_at: string;
}

export interface CreatePlanInput {
  name: string;
  currency: "USDC" | "EURC";
  usdc_amount: number;
  interval_seconds: number;
}

export function mapApiPlanToSubscriptionPlan(item: ApiPlan): SubscriptionPlan {
  const rawAmount = Number(item.price_amount ?? item.usdc_amount ?? 0);
  const amount =
    item.price_amount != null
      ? rawAmount
      : Number.isFinite(rawAmount)
        ? rawAmount / 10_000_000
        : 0;
  const intervalSeconds = Number(item.interval_seconds || 2592000);
  return {
    id: item.id,
    name: item.name,
    amount,
    currency: item.currency === "EURC" ? "EURC" : "USDC",
    intervalDays: Math.max(1, Math.round(intervalSeconds / 86400)),
    network: "stellar-testnet",
    activeSubscribers: 0,
    status: "active",
    createdAt: item.created_at || new Date().toISOString(),
  };
}

export async function fetchPlans(signal?: AbortSignal): Promise<SubscriptionPlan[]> {
  const res = await fetch(new URL("/plans", ORBIT_API_URL).toString(), {
    method: "GET",
    headers: merchantRequestHeaders(),
    signal,
  });
  const data = await handleResponse<{ plans?: ApiPlan[] }>(res, "Failed to load plans");
  return (data.plans || []).map(mapApiPlanToSubscriptionPlan);
}

export async function createPlan(input: CreatePlanInput): Promise<SubscriptionPlan> {
  const res = await fetch(new URL("/plans", ORBIT_API_URL).toString(), {
    method: "POST",
    headers: merchantRequestHeaders(),
    body: JSON.stringify(input),
  });
  const data = await handleResponse<{ plan: ApiPlan }>(res, "Failed to create plan");
  return mapApiPlanToSubscriptionPlan(data.plan);
}

// ---------------------------------------------------------------------------
// Churn survey responses (#402)
// ---------------------------------------------------------------------------

export interface ApiChurnSurveyResponse {
  id: string;
  merchant_id: string;
  subscriber_wallet: string;
  plan_id: string | null;
  reason: string;
  comment: string | null;
  retention_accepted: boolean;
  created_at: string;
}

export interface SubmitChurnSurveyInput {
  merchant_id: string;
  subscriber_wallet: string;
  plan_id?: string | null;
  reason: string;
  comment?: string | null;
  retention_accepted?: boolean;
}

export async function submitChurnSurvey(input: SubmitChurnSurveyInput): Promise<ApiChurnSurveyResponse> {
  const res = await fetch(new URL("/churn-surveys", ORBIT_API_URL).toString(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const data = await handleResponse<{ response: ApiChurnSurveyResponse }>(
    res,
    "Failed to submit churn survey"
  );
  return data.response;
}

export async function fetchChurnSurveys(signal?: AbortSignal): Promise<ApiChurnSurveyResponse[]> {
  const res = await fetch(new URL("/churn-surveys", ORBIT_API_URL).toString(), {
    method: "GET",
    headers: merchantRequestHeaders(),
    signal,
  });
  const data = await handleResponse<{ responses?: ApiChurnSurveyResponse[] }>(
    res,
    "Failed to load churn surveys"
  );
  return data.responses || [];
}

// ---------------------------------------------------------------------------
// Payroll contacts (#403)
// ---------------------------------------------------------------------------

export interface ApiPayrollContact {
  id: string;
  merchant_id: string;
  name: string;
  role: string;
  wallet_address: string;
  amount: number | string;
  created_at: string;
}

export async function fetchPayrollContacts(signal?: AbortSignal): Promise<ApiPayrollContact[]> {
  const res = await fetch(new URL("/payroll/contacts", ORBIT_API_URL).toString(), {
    method: "GET",
    headers: merchantRequestHeaders(),
    signal,
  });
  const data = await handleResponse<{ contacts?: ApiPayrollContact[] }>(
    res,
    "Failed to load payroll contacts"
  );
  return data.contacts || [];
}

export async function savePayrollContact(input: {
  name: string;
  role: string;
  wallet_address: string;
  amount: number;
}): Promise<ApiPayrollContact> {
  const res = await fetch(new URL("/payroll/contacts", ORBIT_API_URL).toString(), {
    method: "POST",
    headers: merchantRequestHeaders(),
    body: JSON.stringify(input),
  });
  const data = await handleResponse<{ contact: ApiPayrollContact }>(
    res,
    "Failed to save payroll contact"
  );
  return data.contact;
}

export async function deletePayrollContact(id: string): Promise<void> {
  const res = await fetch(new URL(`/payroll/contacts/${encodeURIComponent(id)}`, ORBIT_API_URL).toString(), {
    method: "DELETE",
    headers: merchantRequestHeaders(),
  });
  await handleResponse<{ deleted?: boolean }>(res, "Failed to delete payroll contact");
}

export async function fetchSettledDisbursements(
  year: number
): Promise<Array<{ id: string; contractorAddress: string; amountUsdc: number; settledAt: string }>> {
  const url = new URL("/api/payroll/disbursements", ORBIT_API_URL);
  url.searchParams.set("year", String(year));
  const res = await fetch(url.toString(), {
    headers: merchantRequestHeaders(),
  });
  const data = await handleResponse<{
    disbursements?: Array<{
      id: string;
      contractorAddress: string;
      amountUsdc: number;
      settledAt: string;
    }>;
  }>(res, "Failed to load settled disbursements");
  return data.disbursements ?? [];
}

export async function fetchPayrollProposal<T = Record<string, unknown>>(
  id: string
): Promise<T | null> {
  const url = new URL(`/api/payroll/proposals/${encodeURIComponent(id)}`, ORBIT_API_URL);
  const res = await fetch(url.toString(), {
    headers: merchantRequestHeaders(),
  });
  if (res.status === 404) {
    return null;
  }
  const data = await handleResponse<{ proposal?: T }>(res, "Failed to load payroll proposal");
  return (data.proposal ?? (data as unknown as T)) || null;
}

export async function submitVaultLifecycleAction(
  action: "pause" | "resume" | "cancel",
  payload: { walletAddress: string; merchantId?: string }
): Promise<{ txHash?: string; status: string }> {
  const url = new URL(`/api/vaults/${action}`, ORBIT_API_URL);
  const res = await fetch(url.toString(), {
    method: "POST",
    headers: merchantRequestHeaders(),
    body: JSON.stringify(payload),
  });
  return handleResponse<{ txHash?: string; status: string }>(
    res,
    `Failed to ${action} vault`
  );
}
