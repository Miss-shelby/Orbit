"use client";

import React, { createContext, useContext, useEffect, useState } from "react";
import { setMerchantApiKey } from "@/lib/api";
import { getAddress, getNetwork, isConnected, signMessage } from "@stellar/freighter-api";
import { clearWalletProvider, persistWalletProvider, type WalletProvider } from "@/lib/wallet-adapters";
import { connectFreighter } from "@/lib/freighter";
import {
  fetchWalletSession,
  requestWalletChallenge,
  revokeWalletSession,
  setMerchantSessionToken,
  verifyWalletChallenge,
} from "@/lib/api";

export interface LinkedVaults {
  stellar?: string;
  contract_id?: string;
}

export interface MerchantUser {
  id: string;
  email: string;
  businessName: string;
  walletAddress?: string;
  walletProvider?: WalletProvider;
  customContractId?: string;
  linkedVaults?: LinkedVaults;
  createdAt: string;
}

interface AuthContextType {
  user: MerchantUser | null;
  isLoading: boolean;
  walletNetworkWarning: string | null;
  disconnectWallet: () => void;
  signUp: (data: {
    email: string;
    password?: string;
    businessName: string;
    walletAddress?: string;
  }) => Promise<{ success: boolean; error?: string }>;
  signIn: (
    email: string,
    password?: string,
    businessName?: string
  ) => Promise<{ success: boolean; error?: string }>;
  signInWithWallet: (walletAddress?: string, provider?: WalletProvider, businessName?: string) => Promise<{ success: boolean; error?: string }>;
  updateWallet: (walletAddress: string, provider?: WalletProvider) => void;
  updateVault: (chain: "stellar", address: string) => void;
  updateContractId: (contractId: string) => void;
  updateBusinessName: (businessName: string) => void;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const STORAGE_KEY = "orbit_merchant_session";

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<MerchantUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [walletNetworkWarning, setWalletNetworkWarning] = useState<string | null>(null);
  useEffect(() => { setMerchantApiKey(""); }, [user?.id]);

  // Restore session on mount
  useEffect(() => {
    let active = true;
    const restore = async () => {
      try {
        if (process.env.NEXT_PUBLIC_DEMO_MODE === "true") {
          const stored = localStorage.getItem(STORAGE_KEY);
          if (stored && active) setUser(JSON.parse(stored));
          return;
        }
        const token = sessionStorage.getItem(STORAGE_KEY);
        if (!token) return;
        setMerchantSessionToken(token);
        const { user: merchant } = await fetchWalletSession();
        if (!active) return;
        setUser({
          id: merchant.id,
          email: `merchant_${merchant.wallet_address.toLowerCase()}@orbit.network`,
          businessName: merchant.name,
          walletAddress: merchant.wallet_address,
          walletProvider: "freighter",
          createdAt: merchant.created_at,
        });
      } catch (err) {
        console.error("Failed to restore merchant session:", err);
        if (err instanceof Error && err.message === "Wallet session expired") {
          sessionStorage.removeItem(STORAGE_KEY);
          setMerchantSessionToken("");
          if (!window.location.pathname.startsWith("/signin")) {
            window.location.assign("/signin?expired=1");
          }
        }
      } finally {
        if (active) setIsLoading(false);
      }
    };
    void restore();
    return () => { active = false; };
  }, []);

  // Passive checks never request wallet permissions or trigger a Freighter popup.
  useEffect(() => {
    if (!user?.walletAddress || user.walletProvider !== "freighter") {
      setWalletNetworkWarning(null);
      return;
    }
    let active = true;
    const verify = async () => {
      try {
        const connected = await isConnected();
        if (!active) return;
        if (!connected.isConnected || connected.error) return; // extension temporarily unavailable
        const address = await getAddress();
        if (!active) return;
        if (!address.address) {
          if (!address.error) return;
          if (process.env.NEXT_PUBLIC_DEMO_MODE !== "true") return;
          // An inaccessible/locked wallet is not an authenticated session.
          setUser(current => {
            if (!current || current.walletProvider !== "freighter") return current;
            const next = { ...current, walletAddress: undefined, walletProvider: undefined };
            try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch {}
            return next;
          });
          return;
        }
        if (process.env.NEXT_PUBLIC_DEMO_MODE !== "true" && user?.walletAddress !== address.address) {
          setWalletNetworkWarning("The connected wallet differs from the wallet that authenticated this merchant session.");
          return;
        }
        setUser(current => {
          if (!current || current.walletProvider !== "freighter" || current.walletAddress === address.address) return current;
          const next = { ...current, walletAddress: address.address, linkedVaults: { ...current.linkedVaults, stellar: address.address } };
          try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch {}
          return next;
        });
        const network = await getNetwork();
        if (!active) return;
        const expected = process.env.NEXT_PUBLIC_STELLAR_NETWORK || "TESTNET";
        const actual = network.network || "";
        setWalletNetworkWarning(actual && actual.toUpperCase() !== expected.toUpperCase()
          ? `Freighter is connected to ${actual}, but Orbit expects ${expected}. Switch networks before making payments.`
          : null);
      } catch { /* Transient extension errors must not erase the merchant. */ }
    };
    void verify();
    const interval = setInterval(() => { void verify(); }, 3000);
    const visibility = () => { if (document.visibilityState === "visible") void verify(); };
    document.addEventListener("visibilitychange", visibility);
    return () => { active = false; clearInterval(interval); document.removeEventListener("visibilitychange", visibility); };
  }, [user?.id, user?.walletAddress, user?.walletProvider]);

  const saveUserSession = (userData: MerchantUser) => {
    setUser(userData);
    try {
      if (process.env.NEXT_PUBLIC_DEMO_MODE !== "true") return;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(userData));
    } catch (err) {
      console.error("Failed to save merchant session:", err);
    }
  };

  const signUp = async ({
    email,
    businessName,
    walletAddress,
  }: {
    email: string;
    password?: string;
    businessName: string;
    walletAddress?: string;
  }): Promise<{ success: boolean; error?: string }> => {
    try {
      if (process.env.NEXT_PUBLIC_DEMO_MODE !== "true") {
        return signInWithWallet(walletAddress, "freighter", businessName);
      }
      if (!email || !email.includes("@")) {
        return { success: false, error: "Please enter a valid work email address." };
      }
      if (!businessName || businessName.trim().length < 2) {
        return { success: false, error: "Please provide your business or project name." };
      }

      const newUser: MerchantUser = {
        id: "mch_" + Math.random().toString(36).substring(2, 11),
        email: email.trim().toLowerCase(),
        businessName: businessName.trim(),
        walletAddress: walletAddress?.trim() || undefined,
        createdAt: new Date().toISOString(),
      };

      saveUserSession(newUser);
      return { success: true };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Registration failed";
      return { success: false, error: msg };
    }
  };

  const signIn = async (
    email: string,
    password?: string,
    businessName?: string
  ): Promise<{ success: boolean; error?: string }> => {
    try {
      if (process.env.NEXT_PUBLIC_DEMO_MODE !== "true") {
        return { success: false, error: "Email and password sign-in is unavailable. Please sign in with your Stellar wallet." };
      }
      if (!email || !email.includes("@")) {
        return { success: false, error: "Please enter a valid work email address." };
      }

      // Check if existing user session exists, or initialize merchant profile
      const stored = localStorage.getItem(STORAGE_KEY);
      let userData: MerchantUser;
      const cleanBusiness = businessName?.trim() || "Orbit Merchant";

      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed.email === email.trim().toLowerCase()) {
          userData = {
            ...parsed,
            ...(businessName?.trim() ? { businessName: businessName.trim() } : {}),
          };
        } else {
          userData = {
            id: "mch_" + Math.random().toString(36).substring(2, 11),
            email: email.trim().toLowerCase(),
            businessName: cleanBusiness,
            createdAt: new Date().toISOString(),
          };
        }
      } else {
        userData = {
          id: "mch_" + Math.random().toString(36).substring(2, 11),
          email: email.trim().toLowerCase(),
          businessName: cleanBusiness,
          createdAt: new Date().toISOString(),
        };
      }

      saveUserSession(userData);
      return { success: true };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Sign-in failed";
      return { success: false, error: msg };
    }
  };

  const signInWithWallet = async (
    walletAddress?: string,
    provider: WalletProvider = "freighter",
    businessName?: string
  ): Promise<{ success: boolean; error?: string }> => {
    try {
      if (process.env.NEXT_PUBLIC_DEMO_MODE !== "true") {
        if (provider !== "freighter") {
          return { success: false, error: "Merchant wallet sign-in currently supports Freighter." };
        }
        const connection = await connectFreighter();
        if (!connection.ok) return { success: false, error: connection.error };
        if (walletAddress && walletAddress !== connection.address) {
          return { success: false, error: "The connected wallet does not match the selected address." };
        }
        const challenge = await requestWalletChallenge(connection.address);
        const signed = await signMessage(challenge.message, { address: connection.address });
        if (signed.error || !signed.signedMessage || signed.signerAddress !== connection.address) {
          return { success: false, error: signed.error?.message || "Wallet signature was rejected or returned by a different wallet." };
        }
        const signature = typeof signed.signedMessage === "string"
          ? signed.signedMessage
          : btoa(String.fromCharCode(...signed.signedMessage));
        const session = await verifyWalletChallenge(challenge.nonce, signature, businessName);
        setMerchantApiKey("");
        setMerchantSessionToken(session.token);
        sessionStorage.setItem(STORAGE_KEY, session.token);
        const userData: MerchantUser = {
          id: session.user.id,
          email: `merchant_${session.user.wallet_address.toLowerCase()}@orbit.network`,
          businessName: session.user.name,
          walletAddress: session.user.wallet_address,
          walletProvider: provider,
          createdAt: session.user.created_at,
        };
        setUser(userData);
        persistWalletProvider(provider);
        return { success: true };
      }
      if (!walletAddress || walletAddress.length < 10) return { success: false, error: "Invalid wallet address." };

      const shortAddr = `${walletAddress.slice(0, 4)}...${walletAddress.slice(-4)}`;
      const userData: MerchantUser = {
        id: "mch_" + Math.random().toString(36).substring(2, 11),
        email: `merchant_${shortAddr.toLowerCase()}@orbit.network`,
        businessName: `Merchant (${shortAddr})`,
        walletAddress: walletAddress.trim(),
        walletProvider: provider,
        createdAt: new Date().toISOString(),
      };

      saveUserSession(userData);
      persistWalletProvider(provider);
      return { success: true };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Wallet sign-in failed";
      return { success: false, error: msg };
    }
  };

  const updateWallet = (walletAddress: string, provider: WalletProvider = "freighter") => {
    if (!user) return;
    const trimmed = walletAddress.trim();
    if (process.env.NEXT_PUBLIC_DEMO_MODE !== "true" && trimmed !== user.walletAddress) {
      setWalletNetworkWarning("Sign in again with this wallet to change the merchant identity.");
      return;
    }
    const updated = {
      ...user,
      walletAddress: trimmed,
      walletProvider: provider,
      linkedVaults: {
        ...user.linkedVaults,
        stellar: trimmed,
      },
    };
    saveUserSession(updated);
    persistWalletProvider(provider);
  };

  const updateVault = (chain: "stellar", address: string) => {
    if (!user) return;
    const trimmed = address.trim();
    const updated = {
      ...user,
      walletAddress: user.walletAddress || trimmed,
      linkedVaults: {
        ...user.linkedVaults,
        [chain]: trimmed,
      },
    };
    saveUserSession(updated);
  };

  const updateContractId = (contractId: string) => {
    if (!user) return;
    const trimmed = contractId.trim();
    const updated = {
      ...user,
      customContractId: trimmed,
      linkedVaults: {
        ...user.linkedVaults,
        contract_id: trimmed,
      },
    };
    saveUserSession(updated);
  };

  const updateBusinessName = (businessName: string) => {
    if (!user) return;
    const trimmed = businessName.trim();
    if (!trimmed) return;
    const updated = {
      ...user,
      businessName: trimmed,
    };
    saveUserSession(updated);
  };

  const disconnectWallet = () => {
    if (!user) return;
    if (process.env.NEXT_PUBLIC_DEMO_MODE !== "true") return;
    saveUserSession({ ...user, walletAddress: undefined, walletProvider: undefined, linkedVaults: { ...user.linkedVaults, stellar: undefined } });
    setWalletNetworkWarning(null);
    clearWalletProvider();
  };

  const signOut = async () => {
    try {
      if (process.env.NEXT_PUBLIC_DEMO_MODE !== "true" && sessionStorage.getItem(STORAGE_KEY)) {
        await revokeWalletSession();
      }
    } catch (err) {
      console.error("Failed to revoke merchant session:", err);
    } finally {
      setMerchantSessionToken("");
      setMerchantApiKey("");
      setUser(null);
      clearWalletProvider();
      sessionStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(STORAGE_KEY);
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        isLoading,
        walletNetworkWarning,
        disconnectWallet,
        signUp,
        signIn,
        signInWithWallet,
        updateWallet,
        updateVault,
        updateContractId,
        updateBusinessName,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
