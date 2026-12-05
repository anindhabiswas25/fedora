import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { createServer as netServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { sha256Label } from "@fedora/domain";
import type { Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProvider } from "../../../packages/provider-sdk-ts/src/index.ts";
import { referenceHandler } from "../../../providers/reference-api/src/index.ts";
import { GOLD_CASES, qualifyPending } from "../../evaluator/src/index.ts";
import { type Platform, startPlatform } from "../../orchestrator/test-integration/platform.ts";
import { createScopedSigner, signerServer } from "../../signer/src/index.ts";
import { runCli } from "../src/main.ts";

/**
 * Step 6 exit gate: the full demo flow from the CLI, on a private Anvil chain with the whole platform
 * running (API, indexer, orchestrator, evaluator, keeper, the SDK reference provider and a scoped signer):
 *   register → worker credentials → qualify (the real runner, on the provider's own worker) →
 *   targets/discover → quote → fund (scoped signer) → receipt
 *   agent: request → human approval → funded, evaluated, paid → report
 *   readable denials (agent budget, signer ceiling) and a permissionless `expire --claim` refund.
 */
const ORIGIN = "https://provider-cli.test";
let P: Platform;
let dir: string;
let servePort: number;
let env: Record<string, string>;
let svId: string;
let customer: {
  mandateId: Hex;
  vault: Hex;
  agent: { principalId: string; clientSecret: string; token: string };
};
let signerHttp: Server;
let tightSignerHttp: Server;
let pump: ReturnType<Platform["runInBackground"]>;
let providerPaused = false;

async function freePort(): Promise<number> {
  const srv = netServer();
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as { port: number }).port;
  await new Promise((r) => srv.close(r));
  return port;
}

async function cli(args: string[], extraEnv: Record<string, string> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(
    args,
    { ...env, ...extraEnv },
    { out: (l) => out.push(l), err: (l) => err.push(l) },
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const json = (r: { out: string }) => JSON.parse(r.out);

beforeAll(async () => {
  servePort = await freePort();
  P = await startPlatform({ origin: ORIGIN, route: `http://127.0.0.1:${servePort}` });
  dir = await mkdtemp(path.join(tmpdir(), "fedora-cli-"));
  env = {
    FEDORA_API_URL: P.baseUrl,
    QDAY_RPC_URL: P.s.rpcUrl,
    CHAIN_ID: "31337",
    ESCROW_ADDRESS: P.s.escrow,
    EXPLORER_URL: "https://explorer.example.test",
  };
}, 180_000);

afterAll(async () => {
  await pump?.stop();
  signerHttp?.close();
  tightSignerHttp?.close();
  await P?.stop();
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe("Step 6 exit gate: the demo flow runs from the CLI", () => {
  it("fedora register: provider onboarding with endpoint proof and a signed manifest", async () => {
    const manifest = path.join(dir, "manifest.json");
    await writeFile(
      manifest,
      JSON.stringify({
        version: "1.0.0",
        capability: "api_validation",
        endpoint: `${ORIGIN}/jobs`,
        inputSchemaRef: sha256Label("api-replay-v1-input"),
        outputSchemaRef: sha256Label("api-replay-v1-output"),
        evaluationProfile: "api-replay-v1",
        runtimeTier: "managed",
        priceBaseUnits: "1600000",
        maxRuntimeSeconds: 120,
        maxConcurrency: 10,
        dataClassMax: "public",
        retentionDays: 7,
        trainingOnCustomerData: false,
        modelConfigDeclared: null,
      }),
    );
    const state = path.join(dir, "provider.json");
    const providerEnv = { FEDORA_WALLET_KEY: P.s.accounts.providerP.privateKey };
    const args = [
      "register",
      "--manifest",
      manifest,
      "--slug",
      "ref-cli",
      "--name",
      "Reference (CLI)",
      "--serve",
      String(servePort),
      "--state",
      state,
    ];
    const r = await cli(args, providerEnv);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/endpoint https:\/\/provider-cli\.test verified/);
    expect(r.out).toMatch(/Next: fedora qualify --version sv_/);
    const saved = JSON.parse(await readFile(state, "utf8"));
    svId = saved.serviceVersionId;
    expect(svId).toMatch(/^sv_/);
    // Resumable: a rerun does nothing new.
    const again = await cli(args, providerEnv);
    expect(again.code, again.err).toBe(0);
    expect(JSON.parse(await readFile(state, "utf8"))).toEqual(saved);
  });

  it("fedora principal: the worker's own credentials; the worker starts", async () => {
    // Quotes are signed by the SDK for the registered version and price only (no test helper signs
    // anything), and the same worker runs qualification trials and paid jobs.
    const creds = path.join(dir, "worker.env");
    const made = await cli(
      [
        "principal",
        "--name",
        "reference worker",
        "--scopes",
        "provider:jobs,provider:quotes:sign,jobs:read",
        "--out",
        creds,
      ],
      { FEDORA_WALLET_KEY: P.s.accounts.providerP.privateKey },
    );
    expect(made.code, made.err).toBe(0);
    expect((await stat(creds)).mode & 0o777).toBe(0o600);
    const sp = Object.fromEntries(
      (await readFile(creds, "utf8"))
        .trim()
        .split("\n")
        .map((l) => l.split("=") as [string, string]),
    );
    const state = JSON.parse(await readFile(path.join(dir, "provider.json"), "utf8"));
    expect(state.priceBaseUnits).toBe("1600000");
    const provider = createProvider({
      apiUrl: P.baseUrl,
      principalId: sp.FEDORA_PRINCIPAL_ID as string,
      clientSecret: sp.FEDORA_CLIENT_SECRET as string,
      privateKey: P.s.accounts.providerP.privateKey,
      rpcUrl: P.s.rpcUrl,
      chainId: 31337,
      escrow: P.s.escrow,
      handler: referenceHandler({ allowPrivate: true }),
      quotes: { serviceVersions: { [state.serviceVersionHash]: state.priceBaseUnits } },
    });
    pump = P.runInBackground(async () => {
      await provider.signPendingQuotes();
      if (providerPaused) return;
      if ((await provider.pollOnce()).kind === "idle") await provider.pollTrialOnce();
    });
  });

  it("fedora qualify --wait --publish: the platform measures the provider's own worker", async () => {
    const pending = cli(["qualify", "--version", svId, "--wait", "--publish"], {
      FEDORA_WALLET_KEY: P.s.accounts.providerP.privateKey,
    });
    // The real platform runner: every worker case is a trial the provider's worker leases and runs.
    const runner = {
      get: (url: string) => P.call("GET", url, { token: P.platformToken }),
      post: (url: string, body: unknown) => P.call("POST", url, { token: P.platformToken, body }),
    };
    await P.until(
      async () => (await runner.get("/v1/qualifications")).body.data.length > 0,
      "a qualification request",
    );
    const done = await qualifyPending(runner, {
      assessorKey: generatePrivateKey(),
      assessorOrganization: "Fedora platform (first-party assessor)",
      cases: GOLD_CASES,
      chainId: 31337,
      trialPollMs: 100,
    });
    expect(done).toEqual([
      expect.objectContaining({ serviceVersionId: svId, recorded: "QUALIFIED" }),
    ]);
    const r = await pending;
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/Passport \(cases run by your worker, through unfunded trials\)/);
    expect(r.out).toMatch(/valid deliveries\s+(\d+)\/\1/);
    expect(r.out).toMatch(/known defects\s+(\d+)\/\1 reported, 0 false reports/);
    expect(r.out).toMatch(/QUALIFIED/);
    expect(r.out).toMatch(/is ACTIVE and discoverable/);
  }, 300_000);

  it("owner: fedora org, target and mandate (prepared transactions checked before signing)", async () => {
    const owner = {
      FEDORA_WALLET_KEY: P.s.accounts.ownerA.privateKey,
      VAULT_FACTORY_ADDRESS: P.s.factory,
    };
    const o = await cli(["org", "--name", "Customer"], owner);
    expect(o.code, o.err).toBe(0);
    expect(o.out).toMatch(/organization org_\w+ \(customer\)/);

    const t = await cli(
      [
        "target",
        "--name",
        "staging fixture",
        "--url",
        P.fixture.baseUrl,
        "--suite",
        "api-suite-v1",
      ],
      owner,
    );
    expect(t.code, t.err).toBe(0);
    expect(t.out).toContain(`revision ${P.fixture.revision} (reported by the target)`);

    const args = [
      "mandate",
      "--agent",
      P.s.accounts.agentA.address,
      "--service",
      svId,
      "--total",
      "20",
      "--per-job",
      "2",
      "--json",
    ];
    // A hostile API: the prepared createMandate names another agent. Nothing is signed.
    const swapped = P.s.accounts.agentA.address.slice(2).toLowerCase();
    const evil = P.s.accounts.platform.address.slice(2).toLowerCase();
    const tamper = (async (url: string, init?: RequestInit) => {
      const r = await fetch(url, init);
      if (!String(url).endsWith("/v1/mandates/prepare")) return r;
      const body = (await r.text()).replaceAll(swapped, evil);
      return new Response(body, { status: r.status, headers: r.headers });
    }) as typeof fetch;
    const nonce = await P.s.publicClient.getTransactionCount({
      address: P.s.accounts.ownerA.address,
    });
    const errs: string[] = [];
    const refused = await runCli(
      args,
      { ...env, ...owner },
      { out: () => {}, err: (l) => errs.push(l) },
      tamper,
    );
    expect(refused).toBe(64);
    expect(errs.join("\n")).toMatch(/refused: transaction \d+: agent 0x/i);
    expect(errs.join("\n")).toMatch(/nothing was signed/);
    expect(
      await P.s.publicClient.getTransactionCount({ address: P.s.accounts.ownerA.address }),
    ).toBe(nonce);

    // A hostile API repeats the deposit: each amount matches --deposit, but the set would deposit twice.
    const doubled = (async (url: string, init?: RequestInit) => {
      const r = await fetch(url, init);
      if (!String(url).endsWith("/v1/mandates/prepare")) return r;
      const body = (await r.json()) as { transactions: { data: string }[] };
      const dep = body.transactions.find((t) => t.data.startsWith("0xb6b55f25")); // deposit(uint256)
      if (dep) body.transactions.push({ ...dep });
      return new Response(JSON.stringify(body), { status: r.status, headers: r.headers });
    }) as typeof fetch;
    const errs2: string[] = [];
    expect(
      await runCli(
        args,
        { ...env, ...owner },
        { out: () => {}, err: (l) => errs2.push(l) },
        doubled,
      ),
    ).toBe(64);
    expect(errs2.join("\n")).toMatch(/refused: 1 approve and 2 deposit transactions/);
    expect(
      await P.s.publicClient.getTransactionCount({ address: P.s.accounts.ownerA.address }),
    ).toBe(nonce);

    const m = await cli(args, owner);
    expect(m.code, m.err).toBe(0);
    const made = json(m);
    expect(made.status).toBe("ACTIVE");
    expect(made.evaluators).toEqual([P.s.accounts.evaluator.address.toLowerCase()]);

    // The agent's own credentials: buyer scopes only.
    const creds = path.join(dir, "agent.env");
    const a = await cli(
      [
        "principal",
        "--name",
        "buyer agent",
        "--scopes",
        "quotes:create,quotes:read,jobs:prepare,jobs:fund,jobs:read",
        "--out",
        creds,
      ],
      owner,
    );
    expect(a.code, a.err).toBe(0);
    const sp = Object.fromEntries(
      (await readFile(creds, "utf8"))
        .trim()
        .split("\n")
        .map((l) => l.split("=") as [string, string]),
    ) as Record<string, string>;
    const token = await P.call("POST", "/v1/auth/token", {
      body: { principalId: sp.FEDORA_PRINCIPAL_ID, clientSecret: sp.FEDORA_CLIENT_SECRET },
    });
    customer = {
      mandateId: made.mandateId,
      vault: made.vault,
      agent: {
        principalId: sp.FEDORA_PRINCIPAL_ID as string,
        clientSecret: sp.FEDORA_CLIENT_SECRET as string,
        token: token.body.token,
      },
    };
  }, 120_000);

  it("the scoped signer comes up", async () => {
    const signerToken = randomBytes(24).toString("hex");
    const policy = { chainId: 31337, vault: customer.vault, mandateIds: [customer.mandateId] };
    const listen = async (srv: Server) => {
      await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
      return `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    };
    signerHttp = signerServer(
      createScopedSigner({
        privateKey: P.s.accounts.agentA.privateKey,
        rpcUrl: P.s.rpcUrl,
        policy: { ...policy, maxTotalBaseUnits: 2_000_000n },
      }),
      signerToken,
    );
    tightSignerHttp = signerServer(
      createScopedSigner({
        privateKey: P.s.accounts.agentA.privateKey,
        rpcUrl: P.s.rpcUrl,
        policy: { ...policy, maxTotalBaseUnits: 1_000_000n },
      }),
      signerToken,
    );
    env = {
      ...env,
      FEDORA_PRINCIPAL_ID: customer.agent.principalId,
      FEDORA_CLIENT_SECRET: customer.agent.clientSecret,
      FEDORA_MANDATE_ID: customer.mandateId,
      VAULT_ADDRESS: customer.vault,
      FEDORA_MAX_PER_JOB: "2",
      FEDORA_SIGNER_URL: await listen(signerHttp),
      FEDORA_SIGNER_TOKEN: signerToken,
      TIGHT_SIGNER_URL: await listen(tightSignerHttp),
    };
  });

  it("fedora targets and discover", async () => {
    const t = await cli(["targets"]);
    expect(t.code, t.err).toBe(0);
    expect(t.out).toMatch(/staging fixture/);
    expect(t.out).toMatch(/suite api-suite-v1/);
    const d = await cli(["discover"]);
    expect(d.code, d.err).toBe(0);
    expect(d.out).toContain(svId);
    expect(d.out).toMatch(/price 1\.6 tUSD8/);
  });

  let jobId: Hex;
  it("fedora quote → fund (scoped signer) → receipt", async () => {
    const q = await cli(["quote", "--target", "staging fixture", "--max", "2"]);
    expect(q.code, q.err).toBe(0);
    expect(q.out).toMatch(/SIGNED/);
    expect(q.out).toMatch(/total\s+2 tUSD8/);
    const quoteId = /Quote (quote_\w+)/.exec(q.out)?.[1] as string;
    expect(q.out).toContain(`Next: fedora fund --quote ${quoteId}`);

    const f = await cli(["fund", "--quote", quoteId, "--json"]);
    expect(f.code, f.err).toBe(0);
    const job = json(f);
    jobId = job.jobId;
    expect(job.status).not.toBe("FUNDING_PENDING");
    expect(job.chain.fundedTx).toMatch(/^0x[0-9a-f]{64}$/);

    await P.until(
      async () => {
        const r = await P.call("GET", `/v1/jobs/${jobId}/receipt`, { token: customer.agent.token });
        return (
          r.body.final &&
          r.body.claims.length === 3 &&
          r.body.claims.every((c: { paid: boolean }) => c.paid)
        );
      },
      "settled and paid",
      90_000,
    );
    const r = await cli(["receipt", "--job", jobId]);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/verdict\s+ACCEPT/);
    expect(r.out).toMatch(/outcome\s+DEFECT_FOUND/);
    expect(r.out).toMatch(
      /provider\s+1\.6 tUSD8 .* paid .*https:\/\/explorer\.example\.test\/tx\/0x/,
    );
    expect(r.out).toMatch(/Execution \(did the provider deliver work that reproduced\?\)/);
    expect(r.out).toMatch(/Findings \(what the tests found in your application\)/);
  }, 120_000);

  it("fedora agent: proposes, waits for a human, then funds once and reports", async () => {
    const run = await cli(["agent", "validate the staging fixture api, at most 2 tUSD8", "--json"]);
    expect(run.code, run.err).toBe(10);
    const first = json(run);
    expect(first.status).toBe("NEEDS_HUMAN");
    expect(first.quote.check).toMatchObject({ valid: true, problems: [] });
    const human = await cli(["agent", "validate the staging fixture api, at most 2 tUSD8"]);
    expect(human.out).toMatch(/To approve:\s+fedora agent --approve quote_\w+ --as <your name>/);

    const done = await cli([
      "agent",
      "--approve",
      first.quote.quoteId,
      "--as",
      "Owner A",
      "--poll-ms",
      "200",
      "--json",
    ]);
    expect(done.code, done.err).toBe(0);
    const out = json(done);
    expect(out.status).toBe("COMPLETED");
    const rep = out.report;
    expect(rep.run.approvedBy).toBe("Owner A");
    expect(rep.executionValidity.verdict).toBe("ACCEPT");
    expect(rep.executionValidity.evidenceFiles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "results.json", verifiedByAgent: true }),
      ]),
    );
    expect(rep.applicationFindings.subjectOutcome).toBe("DEFECT_FOUND");
    expect(
      rep.applicationFindings.counts.failed + rep.applicationFindings.counts.errors,
    ).toBeGreaterThan(0);
    expect(rep.payment.state).toBe("PAID");
    expect(rep.payment.claims.every((c: { paid: boolean }) => c.paid)).toBe(true);
    expect(rep.run.log.filter((l: { tool: string }) => l.tool === "request_funding")).toHaveLength(
      1,
    );
  }, 120_000);

  it("denials are readable: agent budget and the signer's own ceiling", async () => {
    const a = await cli(["agent", "validate the staging fixture api, budget $50"]);
    expect(a.code).toBe(3);
    expect(a.out).toMatch(/blocked at policy: BUDGET_EXCEEDED/);
    expect(a.out).toMatch(/at most 2 tUSD8 per job/);

    const q = await cli(["quote", "--target", "staging fixture", "--max", "2", "--json"]);
    const quoteId = json(q).quoteId;
    const f = await cli(["fund", "--quote", quoteId], {
      FEDORA_SIGNER_URL: env.TIGHT_SIGNER_URL as string,
    });
    expect(f.code).toBe(3);
    expect(f.err).toMatch(/LOCAL_CAP_EXCEEDED: the scoped signer's own per-job ceiling/);
  });

  it("fedora expire --claim: permissionless refund straight from the contract", async () => {
    providerPaused = true;
    const q = await cli(["quote", "--target", "staging fixture", "--max", "2", "--json"]);
    const f = await cli(["fund", "--quote", json(q).quoteId, "--json"]);
    expect(f.code, f.err).toBe(0);
    const job = json(f);
    await pump.stop(); // no keeper from here on: the CLI does the expiry

    const anyone = { FEDORA_WALLET_KEY: P.s.accounts.platform.privateKey };
    const early = await cli(["expire", "--job", job.jobId], anyone);
    expect(early.code).toBe(2);
    expect(early.err).toMatch(/not yet: the delivery deadline is in \d+s/);

    const now = Number((await P.s.publicClient.getBlock()).timestamp);
    await P.rpc("evm_increaseTime", [job.deliveryDeadline - now + 1]);
    await P.mine();
    const before = await P.balance(customer.vault);
    const r = await cli(["expire", "--job", job.jobId, "--claim"], anyone);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toMatch(/Expired job/);
    expect(r.out).toMatch(/Paid 2 tUSD8 to vault/);
    expect((await P.balance(customer.vault)) - before).toBe(2_000_000n);

    for (let i = 0; i < 3; i++) await P.turn();
    const rc = await cli(["receipt", "--job", job.jobId]);
    expect(rc.out).toMatch(/EXPIRED/);
    expect(rc.out).toMatch(/refund\s+2 tUSD8 .* paid/);
  }, 120_000);
});
