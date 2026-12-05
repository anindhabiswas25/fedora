import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { type AddressInfo, createServer as createNetServer, type Server } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  type EndpointDenied,
  guardedGet,
  isForbiddenAddress,
  safeGet,
  validateEndpointUrl,
} from "../src/index.ts";

describe("isForbiddenAddress (T-SEC03)", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.31.255.255",
    "192.168.0.1",
    "169.254.169.254", // cloud metadata
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "255.255.255.255",
    "::1",
    "::",
    "fe80::1",
    "fd00::1",
    "::ffff:127.0.0.1", // IPv4-mapped loopback
    "::ffff:169.254.169.254",
    "::ffff:a9fe:a9fe", // hex form of the mapped metadata address
    "0:0:0:0:0:ffff:7f00:1",
    "64:ff9b::a9fe:a9fe", // NAT64 of metadata
    "2001:db8::1",
    "not-an-ip",
  ])("denies %s", (ip) => expect(isForbiddenAddress(ip)).toBe(true));

  it.each(["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"])("allows %s", (ip) =>
    expect(isForbiddenAddress(ip)).toBe(false),
  );
});

describe("validateEndpointUrl", () => {
  const ok = (u: string, allowedHosts: string[] = []) =>
    validateEndpointUrl(u, { allowedHosts }).origin;
  const reason = (u: string, allowedHosts: string[] = []) => {
    try {
      validateEndpointUrl(u, { allowedHosts });
      return "OK";
    } catch (e) {
      return (e as EndpointDenied).reason;
    }
  };

  it("accepts public https hosts and normalizes the origin", () => {
    expect(ok("https://Provider.Example.com/jobs?x=1")).toBe("https://provider.example.com");
    expect(ok("https://a.example.com:443/")).toBe("https://a.example.com");
  });

  it.each([
    ["http://example.com/", "HTTPS_REQUIRED"],
    ["ftp://example.com/", "HTTPS_REQUIRED"],
    ["https://127.0.0.1/", "IP_LITERAL_HOST"],
    ["https://[::1]/", "IP_LITERAL_HOST"],
    ["https://2130706433/", "IP_LITERAL_HOST"], // decimal 127.0.0.1, normalized by the URL parser
    ["https://localhost/", "LOCAL_HOSTNAME"],
    ["https://metadata.google.internal/", "LOCAL_HOSTNAME"],
    ["https://u:p@example.com/", "CREDENTIALS_IN_URL"],
    ["https://example.com:8443/", "NON_STANDARD_PORT"],
    ["not a url", "URL_INVALID"],
  ])("denies %s (%s)", (u, r) => expect(reason(u)).toBe(r));

  it("enforces the host allowlist when one is configured", () => {
    expect(reason("https://evil.example.com/", ["good.example.com"])).toBe("HOST_NOT_ALLOWLISTED");
    expect(reason("https://good.example.com/", ["good.example.com"])).toBe("OK");
  });
});

describe("safeGet", () => {
  it("refuses a host whose DNS answer is private (no request is made)", async () => {
    // localhost.localtest.me style names are not guaranteed offline; use a name that resolves via /etc/hosts.
    await expect(
      safeGet("https://localhost./x", { allowedHosts: [], devRoutes: {} }),
    ).rejects.toMatchObject({
      reason: expect.stringMatching(/LOCAL_HOSTNAME|NON_PUBLIC_ADDRESS|DNS_RESOLUTION_FAILED/),
    });
  });
});

/**
 * T-SEC03 against real sockets: a local "internal" server stands in for a private or metadata address and
 * counts every connection it receives. A guarded request must never reach it.
 */
describe("redirects and DNS rebinding (T-SEC03)", () => {
  let internal: Server;
  let internalPort: number;
  let internalHits = 0;
  let redirector: HttpServer;
  let redirectorUrl: string;

  beforeAll(async () => {
    internal = createNetServer((sock) => {
      internalHits++;
      sock.destroy();
    });
    await new Promise<void>((r) => internal.listen(0, "127.0.0.1", r));
    internalPort = (internal.address() as AddressInfo).port;
    redirector = createHttpServer((req, res) => {
      const to =
        req.url === "/metadata"
          ? "http://169.254.169.254/latest/meta-data/iam/security-credentials/"
          : `http://127.0.0.1:${internalPort}/admin`;
      res.writeHead(302, { location: to }).end();
    });
    await new Promise<void>((r) => redirector.listen(0, "127.0.0.1", r));
    redirectorUrl = `http://127.0.0.1:${(redirector.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    internal.close();
    redirector.close();
  });

  it("guardedGet reports a redirect to a metadata or private address and never follows it", async () => {
    for (const path of ["/metadata", "/internal"]) {
      const r = await guardedGet(`${redirectorUrl}${path}`, {
        timeoutMs: 2_000,
        maxBytes: 1_024,
        allowPrivate: true,
      });
      expect(r).toEqual({ ok: false, error: "REDIRECT" });
    }
    expect(internalHits).toBe(0);
  });

  it("safeGet (endpoint verification) refuses redirects too", async () => {
    const origin = "https://provider.example.com";
    await expect(
      safeGet(`${origin}/internal`, { allowedHosts: [], devRoutes: { [origin]: redirectorUrl } }),
    ).rejects.toMatchObject({ reason: "REDIRECT_NOT_FOLLOWED" });
    expect(internalHits).toBe(0);
  });

  it("an answer that mixes public and private addresses is denied before connecting", async () => {
    const resolve = vi.fn(async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "127.0.0.1", family: 4 },
    ]);
    const r = await guardedGet(`https://rebind.example:${internalPort}/`, {
      timeoutMs: 500,
      maxBytes: 1_024,
      resolve,
    });
    expect(r).toEqual({ ok: false, error: "NON_PUBLIC_ADDRESS" });
    await expect(
      safeGet("https://rebind.example/", { allowedHosts: [], devRoutes: {}, resolve }),
    ).rejects.toMatchObject({ reason: "NON_PUBLIC_ADDRESS" });
    expect(internalHits).toBe(0);
  });

  it("rebinding: a later DNS answer pointing inside is never used; the checked address is pinned", async () => {
    // First answer public (passes the check), every later answer loopback (the attack).
    const resolve = vi
      .fn(async () => [{ address: "127.0.0.1", family: 4 }])
      .mockImplementationOnce(async () => [{ address: "8.8.8.8", family: 4 }]);
    const r = await guardedGet(`https://rebind.example:${internalPort}/`, {
      timeoutMs: 300,
      maxBytes: 1_024,
      resolve,
    });
    expect(r.ok).toBe(false); // nothing answers at 8.8.8.8 on that port within 300 ms
    expect(resolve).toHaveBeenCalledTimes(1); // resolved once, then pinned
    expect(internalHits).toBe(0); // the loopback answer was never used
  });
});
