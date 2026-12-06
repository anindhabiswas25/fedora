import { randomBytes } from "node:crypto";
import { isAddress } from "@fedora/domain";
import type { Address } from "viem";

/** API configuration (PRD §28 `.env.example`). Parsed once; invalid values fail at startup. */
export interface Config {
  port: number;
  host: string;
  logLevel: string;
  databaseUrl: string;
  rpcUrl: string;
  chainId: number;
  token: Address;
  vaultFactory: Address;
  escrow: Address;
  /** Platform fee recipient; must equal JobEscrow.platform(). */
  platform: Address;
  /** The designated P0 evaluator signer (ADR-002). */
  evaluator: Address;
  evaluatorFee: bigint;
  platformFee: bigint;
  quoteTtlSeconds: number;
  deliveryWindowSeconds: number;
  reviewWindowSeconds: number;
  /** SIWE domain and URI shown in the wallet sign-in message. */
  authDomain: string;
  authUri: string;
  sessionTtlSeconds: number;
  serviceTokenTtlSeconds: number;
  qualificationValiditySeconds: number;
  /** If non-empty, provider endpoints must be on one of these hosts (curated P0 registry). */
  providerAllowedHosts: string[];
  /**
   * DEVELOPMENT ONLY. Maps an https origin used in manifests to a local plain-HTTP base URL, e.g.
   * {"https://provider-a.test":"http://127.0.0.1:43123"}. Lets a local provider prove its endpoint
   * without a public TLS certificate. Refused when chainId is a public chain.
   */
  devProviderRoutes: Record<string, string>;
  /** Root directory of the encrypted artifact store (PRD §17). */
  artifactDir: string;
  /** 32-byte master key for artifact encryption and presigned URLs. */
  artifactMasterKey: Buffer;
  /** Externally reachable base URL of this API, used in presigned artifact URLs. */
  publicBaseUrl: string;
  /**
   * Operator switch (incident response, e.g. evaluator key compromise): refuse new quotes and funding
   * preparation. Jobs already funded continue to settle or expire; nothing on-chain is paused.
   */
  pauseNewJobs: boolean;
  /**
   * Local development only: evidence exports may go to http://127.0.0.1 destinations (Step 13 tests).
   * Refused on a public chain.
   */
  exportAllowLocalHttp: boolean;
  presignTtlSeconds: number;
  /** Provider execution lease length; an un-acked or silent attempt can be re-leased after it. */
  leaseSeconds: number;
  /** Bound on provider attempts per job (AI-T05 spirit: no unbounded retries). */
  maxAttempts: number;
}

/** Chains on which dev-only shortcuts are refused. */
const PUBLIC_CHAIN_IDS = new Set([1, 44005]);

function required(env: NodeJS.ProcessEnv, key: string): string {
  const v = env[key];
  if (v === undefined || v === "") throw new Error(`missing required env ${key}`);
  return v;
}

function address(env: NodeJS.ProcessEnv, key: string): Address {
  const v = required(env, key);
  if (!isAddress(v)) throw new Error(`env ${key} is not an address`);
  return v.toLowerCase() as Address;
}

function int(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 0)
    throw new Error(`env ${key} must be a non-negative integer`);
  return n;
}

function baseUnits(env: NodeJS.ProcessEnv, key: string, fallback: bigint): bigint {
  const raw = env[key];
  if (raw === undefined || raw === "") return fallback;
  if (!/^(0|[1-9][0-9]{0,77})$/.test(raw)) throw new Error(`env ${key} must be base units`);
  return BigInt(raw);
}

/**
 * ARTIFACT_MASTER_KEY (64 hex chars) is required on public chains. On a development chain a missing key
 * gets a random per-process key: artifacts then become unreadable after a restart, which is acceptable
 * only for throwaway local runs.
 */
function artifactKey(env: NodeJS.ProcessEnv, chainId: number): Buffer {
  const raw = env.ARTIFACT_MASTER_KEY;
  if (raw === undefined || raw === "") {
    if (PUBLIC_CHAIN_IDS.has(chainId)) throw new Error("missing required env ARTIFACT_MASTER_KEY");
    return randomBytes(32);
  }
  if (!/^(0x)?[0-9a-fA-F]{64}$/.test(raw))
    throw new Error("ARTIFACT_MASTER_KEY must be 32 bytes hex");
  return Buffer.from(raw.replace(/^0x/, ""), "hex");
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const chainId = int(env, "CHAIN_ID", 44005);
  const devProviderRoutes = env.DEV_PROVIDER_ROUTES
    ? (JSON.parse(env.DEV_PROVIDER_ROUTES) as Record<string, string>)
    : {};
  if (Object.keys(devProviderRoutes).length > 0 && PUBLIC_CHAIN_IDS.has(chainId)) {
    throw new Error("DEV_PROVIDER_ROUTES is development-only and refused on a public chain");
  }
  const exportAllowLocalHttp = env.EXPORT_ALLOW_LOCAL_HTTP === "1";
  if (exportAllowLocalHttp && PUBLIC_CHAIN_IDS.has(chainId))
    throw new Error("EXPORT_ALLOW_LOCAL_HTTP is development-only and refused on a public chain");
  const config: Config = {
    exportAllowLocalHttp,
    port: int(env, "PORT", 8080),
    host: env.HOST ?? "127.0.0.1",
    logLevel: env.LOG_LEVEL ?? "info",
    databaseUrl: required(env, "DATABASE_URL"),
    rpcUrl: required(env, "QDAY_RPC_URL"),
    chainId,
    token: address(env, "TOKEN_ADDRESS"),
    vaultFactory: address(env, "VAULT_FACTORY_ADDRESS"),
    escrow: address(env, "ESCROW_ADDRESS"),
    platform: address(env, "PLATFORM_FEE_ADDRESS"),
    evaluator: address(env, "EVALUATOR_ADDRESS"),
    evaluatorFee: baseUnits(env, "EVALUATOR_FEE_BASE_UNITS", 250_000n),
    platformFee: baseUnits(env, "PLATFORM_FEE_BASE_UNITS", 150_000n),
    quoteTtlSeconds: int(env, "QUOTE_TTL_SECONDS", 120),
    deliveryWindowSeconds: int(env, "DELIVERY_WINDOW_SECONDS", 300),
    reviewWindowSeconds: int(env, "REVIEW_WINDOW_SECONDS", 600),
    authDomain: env.AUTH_DOMAIN ?? "localhost",
    authUri: env.AUTH_URI ?? "http://localhost",
    sessionTtlSeconds: int(env, "SESSION_TTL_SECONDS", 12 * 3600),
    serviceTokenTtlSeconds: int(env, "SERVICE_TOKEN_TTL_SECONDS", 15 * 60),
    qualificationValiditySeconds: int(env, "QUALIFICATION_VALIDITY_SECONDS", 30 * 86_400),
    providerAllowedHosts: (env.PROVIDER_ALLOWED_HOSTS ?? "")
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
    devProviderRoutes,
    artifactDir: env.ARTIFACT_DIR ?? ".data/artifacts",
    artifactMasterKey: artifactKey(env, chainId),
    publicBaseUrl: (env.PUBLIC_BASE_URL ?? `http://127.0.0.1:${int(env, "PORT", 8080)}`).replace(
      /\/$/,
      "",
    ),
    pauseNewJobs: env.PAUSE_NEW_JOBS === "1",
    presignTtlSeconds: int(env, "PRESIGN_TTL_SECONDS", 300),
    leaseSeconds: int(env, "LEASE_SECONDS", 120),
    maxAttempts: int(env, "MAX_ATTEMPTS", 3),
  };
  if (config.presignTtlSeconds < 10 || config.presignTtlSeconds > 3600) {
    throw new Error("PRESIGN_TTL_SECONDS must be between 10 and 3600");
  }
  if (config.maxAttempts < 1 || config.maxAttempts > 10) {
    throw new Error("MAX_ATTEMPTS must be between 1 and 10");
  }
  if (config.serviceTokenTtlSeconds > 15 * 60) {
    throw new Error("SERVICE_TOKEN_TTL_SECONDS may not exceed 900 (ADR-002)");
  }
  if (!(config.quoteTtlSeconds < config.deliveryWindowSeconds)) {
    throw new Error("QUOTE_TTL_SECONDS must be shorter than DELIVERY_WINDOW_SECONDS");
  }
  if (!(config.deliveryWindowSeconds < config.reviewWindowSeconds)) {
    throw new Error("DELIVERY_WINDOW_SECONDS must be shorter than REVIEW_WINDOW_SECONDS");
  }
  return config;
}
