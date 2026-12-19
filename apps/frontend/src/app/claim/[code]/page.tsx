'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { Loader2, CheckCircle2, AlertCircle, Wallet } from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { giftPassesApi } from '@/lib/api-client';

export default function ClaimPage() {
  const params = useParams();
  const { user } = useAuth();
  const code = params.code as string;

  const [state, setState] = useState<'initial' | 'claiming' | 'success' | 'error'>('initial');
  const [error, setError] = useState('');
  const [claimedPass, setClaimedPass] = useState<any>(null);
  const [connectingWallet, setConnectingWallet] = useState(false);

  const handleClaim = async () => {
    if (!user?.walletAddress) {
      setError('Please connect a wallet first');
      return;
    }

    setState('claiming');
    setError('');

    const response = await giftPassesApi.claim(code, user.walletAddress);

    if (!response.success) {
      setState('error');
      setError(
        response.error === 'invalid_code'
          ? 'Invalid claim code'
          : response.error === 'code_already_claimed'
            ? 'This pass has already been claimed'
            : response.error === 'code_expired'
              ? 'This pass has expired'
              : response.error === 'rate_limit_exceeded'
                ? 'Too many attempts. Please try again later.'
                : response.error || 'Failed to claim pass'
      );
      return;
    }

    setState('success');
    setClaimedPass(response.data?.pass);
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-black to-neutral-900 flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        {state === 'initial' && (
          <div className="bg-white rounded-2xl shadow-2xl p-8 space-y-6">
            <div className="text-center">
              <h1 className="text-2xl font-bold text-black mb-2">Claim Your Pass</h1>
              <p className="text-sm text-neutral-500">
                Connect your wallet to claim your pre-paid subscription pass
              </p>
            </div>

            <div className="p-4 rounded-lg bg-neutral-50 border border-black/10">
              <p className="text-xs font-mono text-neutral-600 break-all">
                Code: <span className="font-bold text-black">{code}</span>
              </p>
            </div>

            {!user?.walletAddress ? (
              <div className="p-4 rounded-lg bg-amber-50 border border-amber-200 flex items-start gap-3">
                <AlertCircle size={18} className="text-amber-600 shrink-0 mt-0.5" />
                <p className="text-xs text-amber-900">
                  Connect a wallet to proceed with claiming your pass
                </p>
              </div>
            ) : (
              <div className="p-4 rounded-lg bg-emerald-50 border border-emerald-200 flex items-start gap-3">
                <CheckCircle2 size={18} className="text-emerald-600 shrink-0 mt-0.5" />
                <div>
                  <p className="text-xs font-semibold text-emerald-900">Wallet connected</p>
                  <p className="text-[11px] text-emerald-700 mt-0.5 font-mono">{user.walletAddress}</p>
                </div>
              </div>
            )}

            <button
              onClick={handleClaim}
              disabled={!user?.walletAddress}
              className="w-full button button-primary h-11 flex items-center justify-center gap-2 disabled:opacity-60"
            >
              <Wallet size={16} />
              <span>Claim Pass</span>
            </button>
          </div>
        )}

        {state === 'claiming' && (
          <div className="bg-white rounded-2xl shadow-2xl p-8 space-y-6 text-center">
            <Loader2 size={32} className="animate-spin mx-auto text-black" />
            <div>
              <h2 className="text-lg font-bold text-black">Claiming your pass...</h2>
              <p className="text-sm text-neutral-500 mt-2">Please wait while we process your claim</p>
            </div>
          </div>
        )}

        {state === 'success' && (
          <div className="bg-white rounded-2xl shadow-2xl p-8 space-y-6">
            <div className="text-center">
              <div className="w-16 h-16 rounded-full bg-emerald-100 flex items-center justify-center mx-auto mb-4">
                <CheckCircle2 size={32} className="text-emerald-600" />
              </div>
              <h2 className="text-2xl font-bold text-black">Pass Claimed!</h2>
              <p className="text-sm text-neutral-500 mt-2">
                Your pre-paid subscription is ready to use
              </p>
            </div>

            {claimedPass && (
              <div className="p-4 rounded-lg bg-neutral-50 border border-black/10 space-y-3">
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400">Duration</p>
                  <p className="text-sm font-bold text-black mt-1">
                    {claimedPass.months === 12 ? '1 year' : `${claimedPass.months} months`}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-neutral-400">Amount</p>
                  <p className="text-sm font-bold text-black mt-1">
                    {claimedPass.amount} USDC
                  </p>
                </div>
              </div>
            )}

            <button
              onClick={() => window.location.href = '/dashboard'}
              className="w-full button button-primary h-11"
            >
              Go to Dashboard
            </button>
          </div>
        )}

        {state === 'error' && (
          <div className="bg-white rounded-2xl shadow-2xl p-8 space-y-6">
            <div className="text-center">
              <div className="w-16 h-16 rounded-full bg-red-100 flex items-center justify-center mx-auto mb-4">
                <AlertCircle size={32} className="text-red-600" />
              </div>
              <h2 className="text-2xl font-bold text-black">Claim Failed</h2>
            </div>

            <div className="p-4 rounded-lg bg-red-50 border border-red-200">
              <p className="text-sm text-red-900">{error}</p>
            </div>

            <button
              onClick={() => {
                setState('initial');
                setError('');
              }}
              className="w-full button button-secondary h-11"
            >
              Try Again
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
