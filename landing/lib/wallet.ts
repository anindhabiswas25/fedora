"use client";

/**
 * The person's wallet, as an EIP-1193 provider supplied by Privy (components/WalletProvider.tsx): an
 * external wallet (MetaMask, WalletConnect…) or an embedded wallet Privy created at email login.
 * Fedora never sees a key: the wallet signs or sends exactly the request shown, after the person confirms it.
 */
import { CHAIN_ID, CHAIN_NAME } from "./format";

interface Eip1193 {
  request(args: { method: string; params?: unknown[] | object }): Promise<unknown>;
  on?(event: string, fn: (...a: unknown[]) => void): void;
  removeListener?(event: string, fn: (...a: unknown[]) => void): void;
}

export class WalletError extends Error {
  constructor(
    message: string,
    readonly kind: "NO_WALLET" | "REJECTED" | "WRONG_CHAIN" | "FAILED",
  ) {
    super(message);
  }
}

export const RPC_URL = process.env.NEXT_PUBLIC_QDAY_RPC_URL ?? "";
export const FAUCET_URL = "https://faucet.qday.info/";

/** Filled in by components/WalletProvider.tsx, which owns the Privy hooks. */
export interface WalletBridge {
  connect(): Promise<string>;
  provider(): Promise<Eip1193>;
  switchChain(chainId: number): Promise<void>;
  walletName(): string | null;
  disconnect(): Promise<void> | void;
}
let bridge: WalletBridge | null = null;
export function setBridge(b: WalletBridge | null): void {
  bridge = b;
}

function need(): WalletBridge {
  if (typeof window === "undefined" || !process.env.NEXT_PUBLIC_PRIVY_APP_ID)
    throw new WalletError("Wallet sign-in is not configured on this site (NEXT_PUBLIC_PRIVY_APP_ID is unset).", "NO_WALLET");
  if (!bridge) throw new WalletError("Wallet sign-in is still loading. Try again in a moment.", "FAILED");
  return bridge;
}

async function provider(): Promise<Eip1193> {
  return need().provider();
}

/** True when the site can offer sign-in (email or any wallet); no extension is needed for email. */
export const hasWallet = () => !!process.env.NEXT_PUBLIC_PRIVY_APP_ID;

/** Ends the Privy session too, so the next sign-in can pick a different wallet or email. */
export async function disconnectWallet(): Promise<void> {
  try {
    await bridge?.disconnect();
  } catch {
    /* already disconnected */
  }
}

function wrap(e: unknown): WalletError {
  const err = e as { code?: number; message?: string };
  if (err?.code === 4001) return new WalletError("You declined the request in your wallet. Nothing was signed or sent.", "REJECTED");
  if (e instanceof WalletError) return e;
  return new WalletError(err?.message ?? "The wallet returned an error.", "FAILED");
}

export async function connect(): Promise<`0x${string}`> {
  try {
    const a = await need().connect();
    if (!a) throw new WalletError("The wallet returned no account.", "FAILED");
    return a.toLowerCase() as `0x${string}`;
  } catch (e) {
    throw wrap(e);
  }
}

export async function currentChainId(): Promise<number> {
  const id = (await (await provider()).request({ method: "eth_chainId" })) as string;
  return Number.parseInt(id, 16);
}

/** Asks the wallet to switch to Aevum (Privy adds the network to external wallets that lack it). */
export async function ensureChain(chainId = CHAIN_ID): Promise<void> {
  if ((await currentChainId()) === chainId) return;
  try {
    await need().switchChain(chainId);
  } catch (e) {
    if ((e as { code?: number }).code === 4001) throw wrap(e);
    const name = need().walletName() ?? "This wallet";
    throw new WalletError(
      `${name} could not switch to ${CHAIN_NAME} (chain ${chainId}). Some wallets, such as Phantom, only support their own built-in networks: use MetaMask, another EVM wallet, or email sign-in.`,
      "WRONG_CHAIN",
    );
  }
  if ((await currentChainId()) !== chainId) throw new WalletError(`Switch your wallet to ${CHAIN_NAME} (chain ${chainId}).`, "WRONG_CHAIN");
}

/** EIP-191 personal_sign of an exact message (used for sign-in; it moves no funds). */
export async function signMessage(address: string, message: string): Promise<`0x${string}`> {
  try {
    return (await (await provider()).request({ method: "personal_sign", params: [message, address] })) as `0x${string}`;
  } catch (e) {
    throw wrap(e);
  }
}

/** EIP-712 signature of exact typed data the server prepared (e.g. a reviewer's verdict). */
const DOMAIN_FIELDS: [string, string][] = [
  ["name", "string"],
  ["version", "string"],
  ["chainId", "uint256"],
  ["verifyingContract", "address"],
  ["salt", "bytes32"],
];

/** viem-style typed data leaves out EIP712Domain; wallets need it listed, in this canonical field order. */
function withDomainType(td: unknown): unknown {
  const t = td as { domain?: Record<string, unknown>; types?: Record<string, unknown> };
  if (!t?.types || !t.domain || t.types.EIP712Domain) return td;
  const fields = DOMAIN_FIELDS.filter(([k]) => t.domain?.[k] !== undefined).map(([name, type]) => ({ name, type }));
  return { ...t, types: { EIP712Domain: fields, ...t.types } };
}

export async function signTypedData(address: string, typedData: unknown): Promise<`0x${string}`> {
  typedData = withDomainType(typedData);
  try {
    return (await (await provider()).request({
      method: "eth_signTypedData_v4",
      params: [address, JSON.stringify(typedData, (_k, v) => (typeof v === "bigint" ? v.toString() : v))],
    })) as `0x${string}`;
  } catch (e) {
    throw wrap(e);
  }
}

export interface TxRequest {
  chainId: number;
  to: string;
  data: string;
  value: string;
  description?: string;
}

/** Sends one prepared transaction from `from`, after checking the chain it is meant for. Returns the hash. */
export async function sendTransaction(from: string, tx: TxRequest): Promise<`0x${string}`> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(tx.to) || !/^0x[0-9a-fA-F]*$/.test(tx.data))
    throw new WalletError("The prepared transaction is malformed; it was not sent.", "FAILED");
  if (tx.value !== "0") throw new WalletError("The prepared transaction carries native value; Fedora never asks for that. Not sent.", "FAILED");
  await ensureChain(tx.chainId);
  try {
    return (await (await provider()).request({
      method: "eth_sendTransaction",
      params: [{ from, to: tx.to, data: tx.data, value: "0x0" }],
    })) as `0x${string}`;
  } catch (e) {
    throw wrap(e);
  }
}

/** Polls the wallet's node for a receipt. Resolves with the status, or null when it is still pending. */
export async function waitForReceipt(hash: string, timeoutMs = 120_000): Promise<"success" | "reverted" | null> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const r = (await (await provider()).request({ method: "eth_getTransactionReceipt", params: [hash] })) as { status?: string } | null;
    if (r?.status) return r.status === "0x1" ? "success" : "reverted";
    await new Promise((res) => setTimeout(res, 2000));
  }
  return null;
}
