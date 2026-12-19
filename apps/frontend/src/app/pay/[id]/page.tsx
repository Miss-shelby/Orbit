"use client";

import { use, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { CheckCircle2, ExternalLink, Lock, ShieldCheck, Wallet } from "lucide-react";
import { Brand } from "@/components/layout/brand";
import { connectFreighter } from "@/lib/freighter";
import { ORBIT_API_URL } from "@/lib/api";
import { LocaleSwitcher } from "@/components/layout/locale-switcher";
import { createCheckoutVault, proveWallet } from "@/lib/checkout-soroban";
import { DunningGraceBanner } from "@/components/dashboard/dunning-grace-banner";

interface HostedLinkOptions {
  cta_text: string;
  accent_color: string;
  redirect_url: string | null;
  collect_email: boolean;
  collect_discord: boolean;
  title: string;
  logo_url?: string | null;
  headline?: string | null;
  terms_url?: string | null;
}
interface Plan {
  id: string; name: string; description?: string; usdc_amount: number; interval_seconds: number;
  active?: boolean; type?: "recurring" | "one_time"; return_url?: string; merchants: { name: string; wallet_address: string; active?: boolean };
}

export default function HostedCheckoutPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const t = useTranslations("Checkout");
  const [plan, setPlan] = useState<Plan | null>(null);
  const [hostedLink, setHostedLink] = useState<HostedLinkOptions | null>(null);
  const [customerEmail, setCustomerEmail] = useState("");
  const [discordHandle, setDiscordHandle] = useState("");
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [address, setAddress] = useState("");
  const [error, setError] = useState("");
  const [processing, setProcessing] = useState(false);
  const [txHash, setTxHash] = useState("");
  const [termsAgreed, setTermsAgreed] = useState(false);
  const [redirectCountdown, setRedirectCountdown] = useState<number | null>(null);
  const [imageError, setImageError] = useState(false);
  const [isRecovery, setIsRecovery] = useState(false);
  const [graceUntil, setGraceUntil] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window !== "undefined") {
      const sp = new URLSearchParams(window.location.search);
      if (sp.get("recovery") === "true" || sp.get("past_due") === "true") {
        setIsRecovery(true);
        const customExpiry = sp.get("grace_until") || sp.get("expires_at");
        setGraceUntil(
          customExpiry || new Date(Date.now() + 3 * 86400 * 1000).toISOString()
        );
      }
    }
  }, []);

  // Compute final redirect URL with vault_id and tx_hash
  const getSuccessRedirectUrl = useCallback(() => {
    const targetBase = hostedLink?.redirect_url || plan?.return_url;
    if (!targetBase || !txHash) return null;
    try {
      const u = new URL(targetBase);
      u.searchParams.set("vault_id", txHash);
      u.searchParams.set("tx_hash", txHash);
      return u.toString();
    } catch {
      const sep = targetBase.includes("?") ? "&" : "?";
      return `${targetBase}${sep}vault_id=${encodeURIComponent(txHash)}&tx_hash=${encodeURIComponent(txHash)}`;
    }
  }, [hostedLink?.redirect_url, plan?.return_url, txHash]);

  // Automatic post-settlement redirect countdown
  useEffect(() => {
    if (!txHash) return;
    const finalUrl = getSuccessRedirectUrl();
    if (!finalUrl) return;

    setRedirectCountdown(5);
    const interval = setInterval(() => {
      setRedirectCountdown((prev) => {
        if (prev === null || prev <= 1) {
          clearInterval(interval);
          if (typeof window !== "undefined") {
            window.location.href = finalUrl;
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(interval);
  }, [txHash, getSuccessRedirectUrl]);

  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      const response = await fetch(`${ORBIT_API_URL}/payment-links/${encodeURIComponent(id)}`, { signal: controller.signal });
      if (response.ok) {
        const data = await response.json();
        if (data?.link?.plans) {
          setHostedLink(data.link);
          setPlan(data.link.plans as Plan);
          return;
        }
      }
      // Preserve existing direct plan checkout URLs during migration.
      if (response.status === 404) {
        const legacy = await fetch(`${ORBIT_API_URL}/plans/${encodeURIComponent(id)}`, { signal: controller.signal });
        if (legacy.status === 404) { setNotFound(true); return; }
        if (!legacy.ok) throw new Error("Checkout could not be loaded.");
        const data = await legacy.json();
        if (data.plan) { setPlan(data.plan); return; }
      }
      throw new Error("Checkout could not be loaded.");
    })().catch(reason => { if (reason.name !== "AbortError") setError(reason.message); })
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, [id]);

  const connect = async () => {
    setError(""); const result = await connectFreighter();
    if (result.ok) setAddress(result.address); else setError(result.error);
  };

  const authorize = async () => {
    if (!plan) return;
    setProcessing(true); setError("");
    try {
      const recurring = plan.type !== "one_time";
      // Signed before any payment, so declining it costs the customer nothing (#411)
      const walletProof = await proveWallet(ORBIT_API_URL, plan.id, address);
      const result = await createCheckoutVault({ address, merchant: plan.merchants.wallet_address,
        amount: Number(plan.usdc_amount), interval: Number(plan.interval_seconds), cycles: recurring ? 12 : 1 });
      const recordSubscription = (proof: typeof walletProof) => fetch(`${ORBIT_API_URL}/subscriptions`, { method: "POST", headers: { "content-type": "application/json" },
        // The email was collected but never sent, so merchants had no way to reach the
        // subscriber; it now backs the dashboard's balance reminders (#298).
        body: JSON.stringify({ plan_id: plan.id, customer_wallet_address: address, wallet_proof: proof,
          ...(customerEmail.trim() ? { metadata: { customer_email: customerEmail.trim() } } : {}) }) });
      let response = await recordSubscription(walletProof);
      // The proof can expire during a slow on-chain handshake; the vault already exists, so sign again
      if (response.status === 401) response = await recordSubscription(await proveWallet(ORBIT_API_URL, plan.id, address));
      const recovering = new URLSearchParams(window.location.search).get("recovery") === "true";
      // Recovery renews an existing allowance; the subscription stays past_due
      // until the merchant settles a real pull. An existing record is expected.
      if (!response.ok && !(recovering && response.status === 409)) throw new Error((await response.json()).error || "The subscription could not be recorded.");
      setTxHash(result.vaultHash);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Authorization failed."); }
    finally { setProcessing(false); }
  };

  if (loading) return <main className="min-h-screen grid place-items-center">{t("loading")}</main>;
  if (notFound || !plan || plan.active === false || plan.merchants?.active === false) return <main className="min-h-screen grid place-items-center p-6"><div className="text-center"><h1 className="text-2xl font-bold">{t("unavailableTitle")}</h1><p className="mt-2 text-neutral-500">{t("unavailableBody")}</p></div></main>;
  const recurring = plan.type !== "one_time";
  const amount = Number(plan.usdc_amount) / 10_000_000;

  return <div className="min-h-screen bg-[#fafafb] text-[#09090b]">
    <header className="h-16 px-6 sm:px-12 border-b border-black/10 bg-white flex items-center justify-between"><Brand variant="black" /><div className="flex items-center gap-4 text-xs text-neutral-600"><LocaleSwitcher /><span className="flex items-center gap-2"><Lock size={13} /> {t("secured")}</span></div></header>
    <main className="p-5 sm:p-10 grid place-items-center"><section className="w-full max-w-lg bg-white border border-black/10 rounded-2xl shadow-xl overflow-hidden">
      <div className="p-6 border-b bg-neutral-50 flex items-center gap-3">
        {hostedLink?.logo_url && !imageError ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={hostedLink.logo_url}
            alt="Merchant Logo"
            className="w-10 h-10 rounded-full object-cover border border-black/10 shrink-0"
            onError={() => setImageError(true)}
          />
        ) : (
          <div
            className="w-10 h-10 rounded-full flex items-center justify-center text-white text-xs font-bold shrink-0"
            style={{ backgroundColor: hostedLink?.accent_color || "#111827" }}
          >
            {(hostedLink?.title || plan.merchants.name).slice(0, 1).toUpperCase()}
          </div>
        )}
        <div className="min-w-0">
          <p className="text-[10px] uppercase tracking-wider text-neutral-400">
            {t("merchant")}
          </p>
          <h1 className="font-bold text-sm sm:text-base text-black truncate">
            {hostedLink?.headline || plan.merchants.name}
          </h1>
        </div>
      </div>
      <div className="p-7 space-y-6">
        {isRecovery && graceUntil && (
          <DunningGraceBanner
            subscriptionId={id}
            planName={hostedLink?.title || plan.name}
            merchantName={hostedLink?.headline || plan.merchants.name}
            amountUsdc={amount.toFixed(2)}
            expiresAt={graceUntil}
            onRetry={address ? authorize : connect}
          />
        )}
        {txHash ? (
          <div className="text-center space-y-4">
            <CheckCircle2 className="mx-auto text-emerald-600" size={52} />
            <h2 className="text-xl font-bold">{t("confirmedTitle")}</h2>
            <p className="text-sm text-neutral-500">
              {recurring ? t("confirmedRecurring") : t("confirmedOneTime")}
            </p>

            {redirectCountdown !== null && redirectCountdown > 0 && getSuccessRedirectUrl() && (
              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-900 font-medium">
                Redirecting back to merchant in {redirectCountdown} second{redirectCountdown > 1 ? "s" : ""}...
              </div>
            )}

            <div className="flex flex-col gap-2 pt-2">
              <a
                className="button button-primary inline-flex items-center justify-center gap-2"
                target="_blank"
                rel="noreferrer"
                href={`https://stellar.expert/explorer/testnet/tx/${txHash}`}
              >
                {t("viewTx")} <ExternalLink size={14} />
              </a>
              <a
                className="text-sm font-semibold underline text-black hover:text-neutral-700 py-1"
                href={getSuccessRedirectUrl() || hostedLink?.redirect_url || plan.return_url || "/"}
              >
                {t("returnToMerchant")}
              </a>
            </div>
          </div>
        ) : (
          <>
            <div>
              <h2 className="text-xl font-bold">{hostedLink?.title || plan.name}</h2>
              <p className="text-sm text-neutral-500 mt-1">{plan.description || t("defaultDescription")}</p>
            </div>
            <div className="flex justify-between items-end border-y py-4">
              <span className="text-xs uppercase text-neutral-500">{recurring ? t("recurring") : t("oneTime")}</span>
              <strong className="font-mono text-2xl">${amount.toFixed(2)} USDC</strong>
            </div>
            <div className="p-4 rounded-xl bg-neutral-50 text-xs text-neutral-600">
              <p className="font-bold text-black flex gap-2">
                <ShieldCheck size={16} className="text-emerald-600 shrink-0" /> {t("nonCustodialTitle")}
              </p>
              <p className="mt-2">{t("nonCustodialBody")}</p>
            </div>
            {hostedLink?.collect_email && (
              <label className="block text-sm">
                Email
                <input
                  type="email"
                  value={customerEmail}
                  onChange={(e) => setCustomerEmail(e.target.value)}
                  className="mt-1 block w-full rounded border p-2"
                  autoComplete="email"
                />
              </label>
            )}
            {hostedLink?.collect_discord && (
              <label className="block text-sm">
                Discord handle
                <input
                  value={discordHandle}
                  onChange={(e) => setDiscordHandle(e.target.value)}
                  className="mt-1 block w-full rounded border p-2"
                />
              </label>
            )}

            {/* Terms and conditions agreement checkbox gate */}
            {hostedLink?.terms_url && (
              <label className="flex items-start gap-2.5 text-xs text-neutral-700 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={termsAgreed}
                  onChange={(e) => setTermsAgreed(e.target.checked)}
                  className="mt-0.5 rounded border-black/20 text-black focus:ring-black cursor-pointer"
                />
                <span>
                  I have read and agree to the{" "}
                  <a
                    href={hostedLink.terms_url}
                    target="_blank"
                    rel="noreferrer"
                    className="font-semibold underline text-black hover:text-neutral-700"
                  >
                    Terms and Conditions
                  </a>
                </span>
              </label>
            )}

            {!address ? (
              <button onClick={connect} className="button button-primary w-full h-12 flex items-center justify-center gap-2">
                <Wallet size={16} /> {t("connectFreighter")}
              </button>
            ) : (
              <>
                <p className="text-xs text-neutral-500">
                  {t("connected")} <span className="font-mono text-black">{address.slice(0, 8)}…{address.slice(-5)}</span>
                </p>
                <button
                  disabled={processing || Boolean(hostedLink?.terms_url && !termsAgreed)}
                  onClick={authorize}
                  style={{ backgroundColor: hostedLink?.accent_color || undefined }}
                  className="button button-primary w-full h-12 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {processing
                    ? t("processing")
                    : hostedLink?.terms_url && !termsAgreed
                    ? "Accept Terms to Authorize"
                    : hostedLink?.cta_text || t("approve")}
                </button>
              </>
            )}
            {error && <p role="alert" className="text-sm text-red-600 text-center">{error}</p>}
          </>
        )}
      </div></section></main>
  </div>;
}
