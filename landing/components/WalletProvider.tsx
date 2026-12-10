"use client";

/**
 * Wallet connection through Privy: one modal for email login (Privy creates an embedded wallet for people
 * without one) and for external wallets (MetaMask, Coinbase, Rainbow, Rabby and other detected wallets,
 * WalletConnect). Privy only supplies the wallet. Fedora's own SIWE sign-in and every signature still go
 * through lib/wallet.ts, which this component feeds through setBridge().
 */
import { type ConnectedWallet, PrivyProvider, useConnectWallet, useLogin, useLogout, usePrivy, useWallets } from "@privy-io/react-auth";
import { type ReactNode, useEffect, useRef } from "react";
import { defineChain } from "viem";
import { CHAIN_ID, CHAIN_NAME, EXPLORER } from "@/lib/format";
import { RPC_URL, setBridge, WalletError } from "@/lib/wallet";

const APP_ID = process.env.NEXT_PUBLIC_PRIVY_APP_ID ?? "";
const WC_PROJECT_ID = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID || undefined;

const aevum = defineChain({
  id: CHAIN_ID,
  name: CHAIN_NAME,
  nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 },
  rpcUrls: { default: { http: RPC_URL ? [RPC_URL] : [] } },
  blockExplorers: { default: { name: "QDay explorer", url: EXPLORER } },
  testnet: true,
});

function closedMessage(code: unknown): WalletError {
  if (code === "exited_auth_flow" || code === "exited_link_flow" || code === "user_exited_auth_flow")
    return new WalletError("You closed the wallet window. Nothing was signed.", "REJECTED");
  return new WalletError(`Wallet connection failed (${String(code)}).`, "FAILED");
}

/** Hands Privy's hooks to lib/wallet.ts, which is plain functions used all over the app. */
function Bridge() {
  const { ready, authenticated, user } = usePrivy();
  const { wallets, ready: walletsReady } = useWallets();
  const pending = useRef<{ resolve: (w: ConnectedWallet) => void; reject: (e: Error) => void } | null>(null);
  const live = useRef({ ready, authenticated, user, wallets, walletsReady });
  live.current = { ready, authenticated, user, wallets, walletsReady };

  const fail = (code: unknown) => {
    pending.current?.reject(closedMessage(code));
    pending.current = null;
  };
  const { login } = useLogin({ onError: fail });
  const { connectWallet } = useConnectWallet({ onError: fail });
  const { logout } = useLogout();
  // The latest Privy functions: a click made before Privy was ready must not call a stale copy once it is.
  const fns = useRef({ login, connectWallet });
  fns.current = { login, connectWallet };

  // The person's own wallet first (the one they logged in with, or their email wallet), then any other connected one.
  const active = (): ConnectedWallet | null => {
    const s = live.current;
    if (!s.walletsReady || !s.authenticated) return null;
    const mine = s.user?.wallet?.address?.toLowerCase();
    return s.wallets.find((w) => w.address.toLowerCase() === mine) ?? s.wallets[0] ?? null;
  };

  // Finish a pending connect() once login has completed and a wallet exists (an email wallet appears a moment later).
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run whenever Privy's state changes
  useEffect(() => {
    const w = active();
    if (w && pending.current) {
      pending.current.resolve(w);
      pending.current = null;
    }
  }, [authenticated, user, wallets, walletsReady]);

  useEffect(() => {
    setBridge({
      connect: async () => {
        // A click right after the page loads can come before Privy is ready: wait for it rather than fail.
        for (let waited = 0; !live.current.ready; waited += 100) {
          if (waited >= 15000) throw new WalletError("Wallet sign-in didn't load. Reload the page and try again.", "FAILED");
          await new Promise((r) => setTimeout(r, 100));
        }
        return new Promise<string>((resolve, reject) => {
          const w = active();
          if (w) return resolve(w.address);
          pending.current?.reject(new WalletError("A newer wallet request replaced this one.", "FAILED"));
          pending.current = { resolve: (x) => resolve(x.address), reject };
          if (live.current.authenticated) fns.current.connectWallet();
          else fns.current.login();
        });
      },
      provider: async () => {
        const w = active();
        if (!w) throw new WalletError("No wallet is connected. Sign in again.", "NO_WALLET");
        return w.getEthereumProvider();
      },
      switchChain: async (chainId) => {
        const w = active();
        if (!w) throw new WalletError("No wallet is connected. Sign in again.", "NO_WALLET");
        await w.switchChain(chainId);
      },
      walletName: () => active()?.meta?.name ?? null,
      disconnect: () => logout(),
    });
    return () => setBridge(null);
    // biome-ignore lint/correctness/useExhaustiveDependencies: active() reads refs
  }, [login, connectWallet, logout]);

  return null;
}

export function WalletProvider({ children }: { children: ReactNode }) {
  // Without an app id the site still renders; signing reports that wallets are not configured.
  if (!APP_ID) return <>{children}</>;
  return (
    <PrivyProvider
      appId={APP_ID}
      config={{
        loginMethods: ["email", "wallet"],
        appearance: {
          theme: "dark",
          accentColor: "#6EE7B7",
          landingHeader: "Sign in to Fedora",
          walletChainType: "ethereum-only",
          walletList: ["metamask", "coinbase_wallet", "rainbow", "detected_ethereum_wallets", "wallet_connect"],
        },
        embeddedWallets: { ethereum: { createOnLogin: "users-without-wallets" } },
        defaultChain: aevum,
        supportedChains: [aevum],
        walletConnectCloudProjectId: WC_PROJECT_ID,
      }}
    >
      <Bridge />
      {children}
    </PrivyProvider>
  );
}
