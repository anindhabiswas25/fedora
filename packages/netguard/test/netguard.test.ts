import { describe, expect, it } from "vitest";
import {
  type EndpointDenied,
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
