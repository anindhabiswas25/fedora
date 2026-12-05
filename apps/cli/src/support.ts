import { createBuyerClient, FedoraApiError } from "@fedora/buyer-sdk";
import { formatTokenAmount, TUSD8_DECIMALS } from "@fedora/domain";
import type { Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

/** Where output goes; tests capture it. */
export interface Io {
  out(line: string): void;
  err(line: string): void;
}

export class UsageError extends Error {}

export type Flags = Record<string, string | boolean | undefined>;

export interface Ctx {
  env: Record<string, string | undefined>;
  flags: Flags;
  positionals: string[];
  io: Io;
  json: boolean;
  fetch: typeof fetch;
}

export function flag(ctx: Ctx, name: string, envName?: string): string | undefined {
  const v = ctx.flags[name];
  if (typeof v === "string") return v;
  return envName ? ctx.env[envName] : undefined;
}

export function need(ctx: Ctx, name: string, envName?: string): string {
  const v = flag(ctx, name, envName);
  if (!v) throw new UsageError(`missing --${name}${envName ? ` (or ${envName})` : ""}`);
  return v;
}

export const apiUrl = (ctx: Ctx) => need(ctx, "api", "FEDORA_API_URL");

/** Signs in with a wallet (EIP-4361 challenge) and returns a session token. The key stays local. */
export async function walletSession(ctx: Ctx, key: Hex): Promise<string> {
  const account = privateKeyToAccount(key);
  const base = `${apiUrl(ctx).replace(/\/$/, "")}/v1`;
  const post = async (path: string, body: unknown) => {
    const r = await ctx.fetch(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
      body: JSON.stringify(body),
    });
    const b = await r.json().catch(() => null);
    if (r.status >= 400) throw new FedoraApiError(r.status, b);
    return b as Record<string, string>;
  };
  const ch = await post("/auth/wallet/challenge", { address: account.address });
  const signature = await account.signMessage({ message: ch.message as string });
  const v = await post("/auth/wallet/verify", { challengeId: ch.challengeId, signature });
  return v.token as string;
}

/**
 * API client from the environment, in order of preference: FEDORA_TOKEN, a service principal
 * (FEDORA_PRINCIPAL_ID + FEDORA_CLIENT_SECRET), or a wallet sign-in with FEDORA_WALLET_KEY.
 */
export async function client(ctx: Ctx) {
  const apiUrlValue = apiUrl(ctx);
  const token = flag(ctx, "token", "FEDORA_TOKEN");
  if (token) return createBuyerClient({ apiUrl: apiUrlValue, token, fetch: ctx.fetch });
  const principalId = ctx.env.FEDORA_PRINCIPAL_ID;
  const clientSecret = ctx.env.FEDORA_CLIENT_SECRET;
  if (principalId && clientSecret) {
    return createBuyerClient({ apiUrl: apiUrlValue, principalId, clientSecret, fetch: ctx.fetch });
  }
  const key = ctx.env.FEDORA_WALLET_KEY as Hex | undefined;
  if (key)
    return createBuyerClient({
      apiUrl: apiUrlValue,
      token: await walletSession(ctx, key),
      fetch: ctx.fetch,
    });
  throw new UsageError(
    "no credentials: set FEDORA_TOKEN, FEDORA_PRINCIPAL_ID + FEDORA_CLIENT_SECRET, or FEDORA_WALLET_KEY",
  );
}

export const tusd8 = (baseUnits: string | bigint) =>
  `${formatTokenAmount(BigInt(baseUnits), TUSD8_DECIMALS)} tUSD8`;

/** Plain-language explanations of policy denial codes (PRD §09: every denial has a readable reason). */
const REASONS: Record<string, string> = {
  MANDATE_NOT_FOUND: "the mandate does not exist on-chain",
  MANDATE_INACTIVE: "the mandate has been revoked",
  MANDATE_NOT_YET_VALID: "the mandate is not valid yet",
  MANDATE_EXPIRED: "the mandate has expired",
  CALLER_NOT_AUTHORIZED: "this key is neither the mandate's agent nor the vault owner",
  TUPLE_NOT_APPROVED: "the mandate does not approve this service version, provider and evaluator",
  TUPLE_NOT_APPROVED_BY_MANDATE:
    "the mandate does not approve this service version, provider and evaluator",
  ZERO_TOTAL: "the job total is zero",
  PER_JOB_CAP_EXCEEDED: "the job total is above the mandate's per-job cap",
  TOTAL_CAP_EXCEEDED: "the mandate's total cap would be exceeded (refunds still count against it)",
  DAILY_CAP_EXCEEDED: "the mandate's daily cap (UTC day) would be exceeded",
  INSUFFICIENT_VAULT_BALANCE: "the vault does not hold enough available tUSD8",
  DEADLINE_ORDER_INVALID: "the quote's deadlines are out of order for the mandate",
  JOB_DURATION_EXCEEDED: "the job would run longer than the mandate's maximum job duration",
  OVER_BUDGET: "the service costs more than the budget you gave",
  AT_CAPACITY: "the provider has no free capacity",
  PLATFORM_PAUSED:
    "the platform operator has paused new jobs; jobs already funded still settle or refund",
  QUALIFICATION_MISSING_OR_EXPIRED: "the service version is not (or no longer) qualified",
  DATA_CLASS_EXCEEDS_SERVICE_LIMIT: "the target's data class is above what the service accepts",
  SERVICE_NOT_ACTIVE: "the service version is not active",
  PROFILE_MISMATCH: "the service does not offer the required evaluation profile",
  CAPABILITY_MISMATCH: "the service does not offer this capability",
  LOCAL_CAP_EXCEEDED: "the scoped signer's own per-job ceiling is lower than this total",
  EXPECTED_TERMS_MISMATCH: "the transaction is not the agreement that was validated",
  PREPARED_TX_MISMATCH: "the API's prepared transaction does not match the validated agreement",
  MANDATE_NOT_ALLOWED: "the scoped signer is not configured for this mandate",
  DESTINATION_NOT_ALLOWED: "the transaction is not addressed to the configured vault",
  FUNCTION_NOT_ALLOWED: "the scoped signer only sends fundJob",
  QUOTE_EXPIRED: "the quote has expired; request a new one",
  PROVIDER_SIGNATURE_INVALID: "the quote is not signed by its provider",
  SIMULATION_REVERTED: "the vault would refuse this funding (simulated before sending)",
  AGENT_PER_JOB_LIMIT: "the agent's per-job limit is lower than the requested budget",
};

export const explain = (code: string) => (REASONS[code] ? `${code}: ${REASONS[code]}` : code);

/** Prints an error the way a human needs it: what failed, why, and the request ID to quote. */
export function reportError(io: Io, e: unknown): number {
  if (e instanceof UsageError) {
    io.err(`error: ${e.message}`);
    io.err("run `fedora help` for usage");
    return 64;
  }
  if (e instanceof FedoraApiError) {
    io.err(`error: ${e.code}: ${e.message}`);
    for (const r of e.reasons) io.err(`  - ${explain(r)}`);
    const d = e.details && Object.keys(e.details).filter((k) => k !== "reasons");
    if (d?.length)
      io.err(`  details: ${JSON.stringify(Object.fromEntries(d.map((k) => [k, e.details?.[k]])))}`);
    if (e.requestId) io.err(`  request: ${e.requestId}`);
    return e.status === 403 || e.status === 422 ? 3 : 1;
  }
  io.err(`error: ${(e as Error).message ?? String(e)}`);
  return 1;
}

export function explorerTx(ctx: Ctx, hash: string | null | undefined): string {
  if (!hash) return "-";
  const base = ctx.env.EXPLORER_URL?.replace(/\/$/, "");
  return base ? `${hash}  ${base}/tx/${hash}` : hash;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
