import { quoteFromAgreement, quoteTypedData, termsHash } from "@fedora/qday";
import type { Agreement } from "@fedora/schemas";
import { sampleDocuments, TEST_ACCOUNTS } from "@fedora/test-fixtures";
import { type Hex, keccak256, recoverTypedDataAddress, toBytes } from "viem";
import { describe, expect, it } from "vitest";
import { createProvider } from "../src/index.ts";

// The fixture's provider key (public by construction; test-only, never funded).
const PROVIDER_KEY = keccak256(toBytes("fedora.test-vector.provider"));

function world(agreements: Agreement[], tamper: (q: Record<string, unknown>) => void = () => {}) {
  const signed: { quoteId: string; signature: Hex }[] = [];
  const declined: string[] = [];
  const fetchFake = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    const reply = (status: number, body: unknown) =>
      new Response(body === null ? null : JSON.stringify(body), { status });
    if (path === "/v1/auth/token")
      return reply(201, { token: "t", expiresAt: "2999-01-01T00:00:00Z" });
    if (path === "/v1/provider/quotes") {
      const data = agreements.map((a, i) => {
        const q: Record<string, unknown> = {
          quoteId: `qt_${i}`,
          termsHash: termsHash(a),
          agreement: a,
          // A hostile API's typed data: the SDK must not sign this.
          typedData: { message: { workerFee: "999999999" } },
        };
        tamper(q);
        return q;
      });
      return reply(200, { data, nextCursor: null });
    }
    const m = path.match(/^\/v1\/quotes\/(qt_\d+)\/(signature|decline)$/);
    const [, quoteId = "", action] = m ?? [];
    if (m && init?.method === "POST") {
      if (action === "signature")
        signed.push({ quoteId, signature: JSON.parse(String(init.body)).signature });
      else declined.push(quoteId);
      return reply(200, {});
    }
    return reply(404, { error: { code: "NOT_FOUND" } });
  }) as typeof fetch;
  return { fetchFake, signed, declined };
}

const docs = sampleDocuments();
const future = Math.floor(Date.now() / 1000) + 600;
const base: Agreement = {
  ...docs.agreement,
  quoteExpiry: future,
  deliveryDeadline: future + 300,
  reviewDeadline: future + 900,
};

function provider(fetchFake: typeof fetch, prices: Record<string, string>) {
  return createProvider({
    apiUrl: "https://fedora.example.test",
    principalId: "prn_x",
    clientSecret: "fk_x",
    privateKey: PROVIDER_KEY,
    rpcUrl: "http://127.0.0.1:1",
    chainId: base.chainId,
    escrow: "0x0000000000000000000000000000000000000001",
    handler: async () => ({ refuse: ["unused"] }),
    quotes: { serviceVersions: prices },
    fetch: fetchFake,
  });
}

describe("provider SDK quoting", () => {
  it("signs a quote for its own terms, built locally from the agreement", async () => {
    expect(TEST_ACCOUNTS.provider.address).toBe(base.provider);
    const w = world([base]);
    const out = await provider(w.fetchFake, {
      [base.serviceVersionHash]: "1600000",
    }).signPendingQuotes();
    expect(out).toEqual({ signed: ["qt_0"], declined: [] });
    const [sent] = w.signed;
    if (!sent) throw new Error("nothing was signed");
    const recovered = await recoverTypedDataAddress({
      ...quoteTypedData(base.chainId, quoteFromAgreement(base)),
      signature: sent.signature,
    });
    expect(recovered).toBe(base.provider);
  });

  it.each([
    ["an unknown service version", {}, (a: Agreement) => a, "UNKNOWN_SERVICE_VERSION"],
    ["a different worker price", "1500000", (a: Agreement) => a, "PRICE_MISMATCH"],
    [
      "another provider's address",
      "1600000",
      (a: Agreement) => ({ ...a, provider: TEST_ACCOUNTS.agent.address }),
      "NOT_MY_ADDRESS",
    ],
    ["another chain", "1600000", (a: Agreement) => ({ ...a, chainId: 1 }), "CHAIN_MISMATCH"],
    [
      "an expired quote",
      "1600000",
      (a: Agreement) => ({ ...a, quoteExpiry: 1_000 }),
      "QUOTE_EXPIRED",
    ],
  ] as const)("declines %s", async (_label, price, change, reason) => {
    const a = change(base);
    const w = world([a]);
    const prices = typeof price === "string" ? { [base.serviceVersionHash]: price } : price;
    const out = await provider(w.fetchFake, prices).signPendingQuotes();
    expect(out.signed).toEqual([]);
    expect(out.declined[0]?.reasons).toContain(reason);
    expect(w.declined).toEqual(["qt_0"]);
    expect(w.signed).toEqual([]);
  });

  it("declines when the listed terms hash is not the agreement's", async () => {
    const w = world([base], (q) => {
      q.termsHash = `0x${"ab".repeat(32)}`;
    });
    const out = await provider(w.fetchFake, {
      [base.serviceVersionHash]: "1600000",
    }).signPendingQuotes();
    expect(out.declined[0]?.reasons).toContain("TERMS_HASH_MISMATCH");
    expect(w.signed).toEqual([]);
  });
});
