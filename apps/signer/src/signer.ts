import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { fedoraVaultAbi } from "@fedora/qday";
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  defineChain,
  type Hex,
  http,
  type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { decide, type FundRequest, type RefusalReason, type SignerPolicy } from "./policy.ts";

export interface ScopedSignerOptions {
  /** The agent's job-funding key. Nothing else is ever held here. */
  privateKey: Hex;
  rpcUrl: string;
  policy: SignerPolicy;
  /** Structured decision log. Never receives keys or tokens. */
  log?: (msg: string, data?: Record<string, unknown>) => void;
  now?: () => number;
}

export type SignerRefusal = RefusalReason | "SIMULATION_REVERTED";

export type FundResult =
  | { ok: true; txHash: Hex; jobId: Hex; totalBaseUnits: string }
  | { ok: false; reasons: SignerRefusal[]; detail?: string };

export function createScopedSigner(opts: ScopedSignerOptions) {
  const account = privateKeyToAccount(opts.privateKey);
  const chain = defineChain({
    id: opts.policy.chainId,
    name: `chain-${opts.policy.chainId}`,
    nativeCurrency: { name: "native", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [opts.rpcUrl] } },
  });
  const pc = createPublicClient({
    chain,
    transport: http(opts.rpcUrl, { timeout: 10_000 }),
  }) as PublicClient;
  const wallet = createWalletClient({ account, chain, transport: http(opts.rpcUrl) });
  const log = opts.log ?? (() => {});
  const localNow = opts.now ?? (() => Math.floor(Date.now() / 1000));

  async function fund(req: FundRequest): Promise<FundResult> {
    const chainNow = Number((await pc.getBlock({ blockTag: "latest" })).timestamp);
    const d = await decide(opts.policy, req, Math.max(chainNow, localNow()));
    if (!d.allow) {
      log("fund refused", { reasons: d.reasons });
      return { ok: false, reasons: d.reasons };
    }
    const jobId = d.quote.jobId;
    // Simulate first: a call the vault would refuse (cap, mandate, balance) costs no gas and is reported.
    try {
      await pc.simulateContract({
        address: opts.policy.vault,
        abi: fedoraVaultAbi,
        functionName: "fundJob",
        args: [d.quote, d.providerSig],
        account,
      });
    } catch (e) {
      const detail = revertName(e);
      log("fund refused", { jobId, reasons: ["SIMULATION_REVERTED"], detail });
      return { ok: false, reasons: ["SIMULATION_REVERTED"], detail };
    }
    const txHash = await wallet.sendTransaction({
      to: opts.policy.vault,
      data: req.data,
      value: 0n,
    });
    log("fund sent", { jobId, txHash, totalBaseUnits: d.total.toString() });
    return { ok: true, txHash, jobId, totalBaseUnits: d.total.toString() };
  }

  return { address: account.address, fund };
}

function revertName(e: unknown): string {
  if (e instanceof BaseError) {
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (r instanceof ContractFunctionRevertedError)
      return r.data?.errorName ?? r.reason ?? "reverted";
    return e.shortMessage;
  }
  return "simulation failed";
}

/**
 * HTTP front for the signer. One route, one shared bearer token (compared in constant time), JSON bodies
 * of at most 16 KiB. Bind it to localhost or a private network: it is a key holder.
 */
export function signerServer(signer: ReturnType<typeof createScopedSigner>, token: string): Server {
  if (token.length < 32) throw new Error("SIGNER_TOKEN must be at least 32 characters");
  const expected = Buffer.from(`Bearer ${token}`);
  const authorized = (req: IncomingMessage) => {
    const got = Buffer.from(req.headers.authorization ?? "");
    return got.length === expected.length && timingSafeEqual(got, expected);
  };
  return createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    try {
      if (req.method === "GET" && req.url === "/health") {
        return send(200, { ok: true, address: signer.address });
      }
      if (req.method !== "POST" || req.url !== "/v1/fund") {
        return send(404, { code: "NOT_FOUND", message: "unknown route", retryable: false });
      }
      if (!authorized(req)) {
        return send(401, {
          code: "AUTH_REQUIRED",
          message: "bad or missing token",
          retryable: false,
        });
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const c of req) {
        size += (c as Buffer).length;
        if (size > 16 * 1024) {
          return send(413, {
            code: "VALIDATION_FAILED",
            message: "body too large",
            retryable: false,
          });
        }
        chunks.push(c as Buffer);
      }
      let body: { transaction?: FundRequest };
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return send(400, {
          code: "VALIDATION_FAILED",
          message: "malformed JSON",
          retryable: false,
        });
      }
      const r = await signer.fund(body.transaction as FundRequest);
      if (r.ok) return send(200, r);
      return send(403, {
        code: "FORBIDDEN",
        message: "the scoped signer refused this transaction",
        retryable: false,
        details: { reasons: r.reasons, ...(r.detail ? { detail: r.detail } : {}) },
      });
    } catch {
      return send(503, {
        code: "CHAIN_UNAVAILABLE",
        message: "signer could not reach the chain",
        retryable: true,
      });
    }
  });
}

/** The agent-side client: it holds a token for the signer, never the key. */
export function httpFundingSigner(o: {
  url: string;
  token: string;
  fetch?: typeof fetch;
}): FundingSigner {
  const doFetch = o.fetch ?? fetch;
  return {
    async fund(transaction) {
      const r = await doFetch(`${o.url.replace(/\/$/, "")}/v1/fund`, {
        method: "POST",
        headers: { authorization: `Bearer ${o.token}`, "content-type": "application/json" },
        body: JSON.stringify({ transaction }),
      });
      const body = (await r.json().catch(() => null)) as Record<string, unknown> | null;
      if (r.status === 200) return body as FundResult;
      if (r.status === 403) {
        const det = (body?.details ?? {}) as { reasons?: SignerRefusal[]; detail?: string };
        return {
          ok: false,
          reasons: det.reasons ?? [],
          ...(det.detail ? { detail: det.detail } : {}),
        };
      }
      throw new Error(`signer returned ${r.status}`);
    },
  };
}

export interface FundingSigner {
  fund(transaction: FundRequest): Promise<FundResult>;
}
