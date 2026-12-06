import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { Agent, request } from "undici";

/**
 * SSRF-safe outbound fetch for provider endpoint verification (PRD §07 FR-02, T-SEC03).
 *
 *   - https only (a dev route map may point one https origin at a local plain-HTTP port; see config)
 *   - the host is resolved once; every resolved address must be public unicast, otherwise denied
 *   - the connection is pinned to the checked address, so a second DNS answer (rebinding) is never used
 *   - redirects are never followed; bodies are capped; the whole request has a deadline
 */

const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, including cloud metadata 169.254.169.254
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  blocked.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["64:ff9b::", 96], // NAT64
  ["100::", 64],
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16], // 6to4
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  blocked.addSubnet(net, prefix, "ipv6");
}

/**
 * True when the address is loopback, private, link-local, reserved, multicast or otherwise non-public.
 * IPv4-mapped IPv6 (::ffff:a.b.c.d, in dotted or hex form) is unwrapped and checked as IPv4. It is not in
 * the IPv6 block list because Node's BlockList matches plain IPv4 addresses against ::ffff:0:0/96.
 */
export function isForbiddenAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  if (family === 4) return blocked.check(address, "ipv4");
  const normalized = new URL(`http://[${address}]/`).hostname.slice(1, -1).toLowerCase();
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(normalized);
  if (mapped) {
    const hi = Number.parseInt(mapped[1]!, 16);
    const lo = Number.parseInt(mapped[2]!, 16);
    return isForbiddenAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  return blocked.check(normalized, "ipv6");
}

export class EndpointDenied extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.name = "EndpointDenied";
    this.reason = reason;
  }
}

/** Host resolution: every address a name resolves to. Injectable for tests; defaults to the system. */
export type Resolver = (host: string) => Promise<{ address: string; family: number }[]>;
const systemResolver: Resolver = (host) => lookup(host, { all: true, verbatim: true });

export interface SafeFetchOptions {
  allowedHosts: string[];
  devRoutes: Record<string, string>;
  timeoutMs?: number;
  maxBytes?: number;
  resolve?: Resolver;
}

/**
 * Validates a provider endpoint URL without fetching it. Returns the normalized https origin.
 * Throws EndpointDenied with a non-sensitive reason.
 */
export function validateEndpointUrl(
  raw: string,
  opts: Pick<SafeFetchOptions, "allowedHosts">,
): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new EndpointDenied("URL_INVALID");
  }
  if (url.protocol !== "https:") throw new EndpointDenied("HTTPS_REQUIRED");
  if (url.username || url.password) throw new EndpointDenied("CREDENTIALS_IN_URL");
  if (url.port && url.port !== "443") throw new EndpointDenied("NON_STANDARD_PORT");
  const host = url.hostname.toLowerCase();
  if (isIP(host.replace(/^\[|\]$/g, "")) !== 0) throw new EndpointDenied("IP_LITERAL_HOST");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal"))
    throw new EndpointDenied("LOCAL_HOSTNAME");
  if (opts.allowedHosts.length > 0 && !opts.allowedHosts.includes(host))
    throw new EndpointDenied("HOST_NOT_ALLOWLISTED");
  return url;
}

/** GET with every SSRF guard above. Returns status and (truncated) body text. */
export async function safeGet(
  rawUrl: string,
  opts: SafeFetchOptions,
): Promise<{ status: number; body: string }> {
  const url = validateEndpointUrl(rawUrl, opts);
  const timeoutMs = opts.timeoutMs ?? 5_000;
  const maxBytes = opts.maxBytes ?? 4_096;

  const devBase = opts.devRoutes[url.origin];
  let target: URL;
  let pinned: { address: string; family: 4 | 6 } | null = null;
  if (devBase !== undefined) {
    // Development only (refused on public chains by config): a local plain-HTTP stand-in.
    target = new URL(url.pathname + url.search, devBase);
  } else {
    let addrs: { address: string; family: number }[];
    try {
      addrs = await (opts.resolve ?? systemResolver)(url.hostname);
    } catch {
      throw new EndpointDenied("DNS_RESOLUTION_FAILED");
    }
    if (addrs.length === 0) throw new EndpointDenied("DNS_RESOLUTION_FAILED");
    if (addrs.some((a) => isForbiddenAddress(a.address)))
      throw new EndpointDenied("NON_PUBLIC_ADDRESS");
    const first = addrs[0]!;
    pinned = { address: first.address, family: first.family === 6 ? 6 : 4 };
    target = url;
  }

  const dispatcher = new Agent({
    connect: {
      timeout: timeoutMs,
      ...(pinned
        ? {
            lookup: (_host: string, _opts: unknown, cb: (...args: unknown[]) => void) => {
              const p = pinned!;
              // Node may ask for all addresses; answer in the shape it asked for.
              const o = _opts as { all?: boolean } | undefined;
              if (o?.all) cb(null, [{ address: p.address, family: p.family }]);
              else cb(null, p.address, p.family);
            },
          }
        : {}),
    },
  });
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const res = await request(target, {
      method: "GET",
      dispatcher,
      signal,
      // undici's request() never follows redirects unless a redirect interceptor is installed.
      headers: {
        "user-agent": "fedora-endpoint-verifier/1",
        accept: "text/plain, application/json",
      },
    });
    if (res.statusCode >= 300 && res.statusCode < 400) {
      await res.body.dump();
      throw new EndpointDenied("REDIRECT_NOT_FOLLOWED");
    }
    let body = "";
    let size = 0;
    for await (const chunk of res.body) {
      size += (chunk as Buffer).length;
      if (size > maxBytes) {
        res.body.destroy();
        throw new EndpointDenied("RESPONSE_TOO_LARGE");
      }
      body += (chunk as Buffer).toString("utf8");
    }
    return { status: res.statusCode, body };
  } catch (err) {
    if (err instanceof EndpointDenied) throw err;
    throw new EndpointDenied(signal.aborted ? "TIMEOUT" : "CONNECTION_FAILED");
  } finally {
    await dispatcher.close().catch(() => {});
  }
}

// ---------------------------------------------------------------- test-target requests

export type FetchFailure =
  | "URL_INVALID"
  | "SCHEME_NOT_ALLOWED"
  | "DNS_RESOLUTION_FAILED"
  | "NON_PUBLIC_ADDRESS"
  | "REDIRECT"
  | "RESPONSE_TOO_LARGE"
  | "TIMEOUT"
  | "CONNECTION_FAILED";

export type GuardedResponse =
  | { ok: true; status: number; body: Buffer }
  | { ok: false; error: FetchFailure };

/**
 * One bounded GET against an approved test target (PRD §16 "constrained HTTP client"): no redirects,
 * capped body, hard deadline, and public addresses only with the connection pinned to the checked IP.
 * `allowPrivate` is for fixture or customer-hosted targets whose scope explicitly allows a private or
 * loopback address; plain HTTP is accepted only then. Failures are returned, not thrown, because a
 * timeout or refused connection is an observation the evaluator compares.
 */
export interface GuardedOptions {
  timeoutMs: number;
  maxBytes: number;
  allowPrivate?: boolean;
  headers?: Record<string, string>;
  resolve?: Resolver;
}

export async function guardedGet(rawUrl: string, opts: GuardedOptions): Promise<GuardedResponse> {
  return guardedRequest("GET", rawUrl, opts);
}

/**
 * One bounded POST with the same guarantees as guardedGet (no redirects, pinned public address, capped
 * answer, hard deadline). Used to deliver evidence exports to tenant-approved destinations only.
 */
export async function guardedPost(
  rawUrl: string,
  body: Uint8Array,
  opts: GuardedOptions & { contentType: string },
): Promise<GuardedResponse> {
  return guardedRequest("POST", rawUrl, opts, { body, contentType: opts.contentType });
}

async function guardedRequest(
  method: "GET" | "POST",
  rawUrl: string,
  opts: GuardedOptions,
  payload?: { body: Uint8Array; contentType: string },
): Promise<GuardedResponse> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, error: "URL_INVALID" };
  }
  if (url.username || url.password) return { ok: false, error: "URL_INVALID" };
  if (url.protocol !== "https:" && !(url.protocol === "http:" && opts.allowPrivate)) {
    return { ok: false, error: "SCHEME_NOT_ALLOWED" };
  }
  let pinned: { address: string; family: 4 | 6 } | null = null;
  if (!opts.allowPrivate) {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    let addrs: { address: string; family: number }[];
    try {
      addrs = isIP(host)
        ? [{ address: host, family: isIP(host) }]
        : await (opts.resolve ?? systemResolver)(host);
    } catch {
      return { ok: false, error: "DNS_RESOLUTION_FAILED" };
    }
    if (addrs.length === 0) return { ok: false, error: "DNS_RESOLUTION_FAILED" };
    if (addrs.some((a) => isForbiddenAddress(a.address)))
      return { ok: false, error: "NON_PUBLIC_ADDRESS" };
    const first = addrs[0] as { address: string; family: number };
    pinned = { address: first.address, family: first.family === 6 ? 6 : 4 };
  }
  const p = pinned;
  const dispatcher = new Agent({
    connect: {
      timeout: opts.timeoutMs,
      ...(p
        ? {
            lookup: (_h: string, o: unknown, cb: (...args: unknown[]) => void) => {
              if ((o as { all?: boolean } | undefined)?.all)
                cb(null, [{ address: p.address, family: p.family }]);
              else cb(null, p.address, p.family);
            },
          }
        : {}),
    },
  });
  const signal = AbortSignal.timeout(opts.timeoutMs);
  try {
    const res = await request(url, {
      method,
      dispatcher,
      signal,
      headers: {
        "user-agent": "fedora-replay/1",
        accept: "application/json",
        ...(payload ? { "content-type": payload.contentType } : {}),
        ...opts.headers,
      },
      ...(payload ? { body: payload.body } : {}),
    });
    if (res.statusCode >= 300 && res.statusCode < 400) {
      await res.body.dump();
      return { ok: false, error: "REDIRECT" };
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += (chunk as Buffer).length;
      if (size > opts.maxBytes) {
        res.body.destroy();
        return { ok: false, error: "RESPONSE_TOO_LARGE" };
      }
      chunks.push(chunk as Buffer);
    }
    return { ok: true, status: res.statusCode, body: Buffer.concat(chunks) };
  } catch {
    return { ok: false, error: signal.aborted ? "TIMEOUT" : "CONNECTION_FAILED" };
  } finally {
    await dispatcher.close().catch(() => {});
  }
}
