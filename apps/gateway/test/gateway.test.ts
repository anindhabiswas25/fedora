import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  PAYROLL_INPUT,
  SYNTHETIC_PAYROLL,
  TENANT_POLICY_V1,
  tenantPolicyPlugin,
} from "@fedora/category-enterprise-private";
import type { Hex32 } from "@fedora/domain";
import { evaluateWithProfile, profileRefOf } from "@fedora/plugin-sdk";
import { termsHash } from "@fedora/qday";
import type { AgreementV2 } from "@fedora/schemas";
import { keccak256, toBytes, toHex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { buildGatewayEvidence } from "../../../categories/enterprise-private/src/evidence.ts";
import {
  auditChainIntact,
  createGatewayHandler,
  type GatewayPolicy,
  policyHashOf,
  readAudit,
} from "../src/index.ts";

/** E-02 and the gateway's local guarantees, without a chain: refusals before any data access. */
const dir = mkdtempSync(path.join(tmpdir(), "fedora-gateway-"));
const dataDir = path.join(dir, "data");
const retentionDir = path.join(dir, "retained");
const auditPath = path.join(dir, "audit.jsonl");

const POLICY: GatewayPolicy = {
  type: "fedora.gateway-policy",
  schemaVersion: "1.0",
  gatewayId: "acme-hr-gateway",
  connectors: {
    "hr-warehouse": {
      kind: "csv-file",
      allowedOperations: ["aggregate"],
      datasets: { "payroll-2026": "payroll.csv" },
    },
  },
  minGroupSize: 3,
  egress: [],
};
const key = generatePrivateKey();
const gatewayAddress = privateKeyToAccount(key).address;
const fixed = (l: string) => keccak256(toBytes(`gw-test.${l}`));
const addr = (l: string) => toHex(toBytes(fixed(l)).slice(12));

function job(input: Record<string, unknown>) {
  const agreement: AgreementV2 = {
    type: "fedora.agreement",
    schemaVersion: "2.0",
    termsVersion: "fedora-v2-terms-1",
    settlementMode: "fixed-job-v1",
    chainId: 31337,
    token: addr("token"),
    vault: addr("vault"),
    mandateId: fixed("mandate"),
    jobId: fixed(`job-${JSON.stringify(input).length}-${Math.random()}`),
    quoteId: "quote_test",
    provider: addr("provider"),
    evaluator: addr("evaluator"),
    platform: addr("platform"),
    serviceVersionHash: fixed("sv"),
    categoryId: "enterprise.private",
    capability: "private.service",
    profile: profileRefOf(TENANT_POLICY_V1),
    input: input as never,
    acceptance: {},
    outputSchemaRef: TENANT_POLICY_V1.schemas.output,
    requiredArtifacts: ["report.json", "receipt.json"],
    scope: { allowedOperations: ["gateway_aggregate"], production: false },
    riskTier: "supervised",
    runtimeTier: "private",
    retryLimit: 1,
    price: { worker: "1", evaluator: "1", platform: "1" },
    refundPolicy: "refund-less-completed-reject-evaluation",
    dataPolicy: { class: "confidential", retentionDays: 7 },
    quoteExpiry: 1_800_000_600,
    deliveryDeadline: 1_800_003_600,
    reviewDeadline: 1_800_007_200,
    commitmentSalt: fixed("salt") as Hex32,
  };
  return {
    jobId: agreement.jobId,
    attemptId: "attempt_t",
    agreement,
    target: { baseUrl: null, revision: null },
    deliveryDeadline: agreement.deliveryDeadline,
    signal: new AbortController().signal,
  };
}

mkdirSync(dataDir, { recursive: true });

describe("customer gateway (Step 14)", () => {
  writeFileSync(path.join(dataDir, "payroll.csv"), SYNTHETIC_PAYROLL);
  writeFileSync(path.join(dir, "secret.csv"), "employee,salary\nCanary-Outside,1\n");
  const gw = createGatewayHandler({
    policy: POLICY,
    dataDir,
    retentionDir,
    auditPath,
    gatewayKey: key,
  });
  const good = { ...PAYROLL_INPUT, gateway: gatewayAddress, policyHash: policyHashOf(POLICY) };

  it("E-02: an unapproved connector is refused before any data is read, and recorded locally", async () => {
    const r = await gw.handle(job({ ...good, connector: "crm-export" }) as never);
    expect(r).toEqual({ refuse: ["CONNECTOR_NOT_APPROVED"] });
    const last = readAudit(auditPath).at(-1);
    expect(last).toMatchObject({
      decision: "DENY",
      reasons: ["CONNECTOR_NOT_APPROVED"],
      connector: "crm-export",
    });
  });

  it("refuses another gateway's job, another policy, another dataset and a lower privacy threshold", async () => {
    expect(await gw.handle(job({ ...good, gateway: addr("other") }) as never)).toEqual({
      refuse: ["NOT_THIS_GATEWAY"],
    });
    expect(
      await gw.handle(job({ ...good, policyHash: `sha256:${"00".repeat(32)}` }) as never),
    ).toEqual({
      refuse: ["POLICY_MISMATCH"],
    });
    expect(await gw.handle(job({ ...good, datasetRef: "secrets" }) as never)).toEqual({
      refuse: ["DATASET_NOT_APPROVED"],
    });
    expect(await gw.handle(job({ ...good, minGroupSize: 2 }) as never)).toEqual({
      refuse: ["PRIVACY_THRESHOLD_TOO_LOW"],
    });
  });

  it("a policy cannot point a dataset outside the data directory", () => {
    expect(() =>
      createGatewayHandler({
        policy: {
          ...POLICY,
          connectors: {
            x: {
              kind: "csv-file",
              allowedOperations: ["aggregate"],
              datasets: { s: "../secret.csv" },
            },
          },
        },
        dataDir,
        retentionDir,
        auditPath,
        gatewayKey: key,
      }),
    ).toThrow(/must be relative, without \.\./);
  });

  it("an honest run: raw data stays local; only aggregates and a signed receipt leave; the profile accepts", async () => {
    const j = job(good);
    const r = await gw.handle(j as never);
    if ("refuse" in r) throw new Error(`refused ${r.refuse}`);
    const leaving = Object.values(r.files)
      .map((f) => new TextDecoder().decode(f.bytes))
      .join("\n");
    expect(leaving).not.toMatch(/Canary-/); // no names, no rows
    const retained = readFileSync(path.join(retentionDir, `${j.jobId}.json`), "utf8");
    expect(retained).toMatch(/Canary-Ana Example/);
    const files = Object.fromEntries(Object.entries(r.files).map(([n, f]) => [n, f.bytes]));
    const e = buildGatewayEvidence({
      agreement: j.agreement,
      files,
      summary: r.summary as never,
      attemptId: "attempt_t",
      commitmentSalt: fixed("ev") as Hex32,
    });
    const v = await evaluateWithProfile(tenantPolicyPlugin, {
      agreement: j.agreement,
      onChain: { evidenceHash: e.evidenceHash, termsHash: termsHash(j.agreement) },
      manifest: e.manifest,
      files,
      environment: {},
      now: 1_800_000_100,
    });
    expect(v.decision, JSON.stringify(v.record.checks)).toBe("ACCEPT");
    expect(v.record.subjectOutcome).toMatchObject({ rows: 7, groups: 2, suppressedGroups: 1 });
    expect(readAudit(auditPath).at(-1)).toMatchObject({
      decision: "ALLOW",
      connector: "hr-warehouse",
    });
  });

  it("the local audit log is hash-chained: an edited line breaks it", () => {
    expect(auditChainIntact(auditPath)).toBe(true);
    const lines = readFileSync(auditPath, "utf8").split("\n").filter(Boolean);
    lines[0] = lines[0]!.replace("CONNECTOR_NOT_APPROVED", "OK");
    const copy = path.join(dir, "tampered.jsonl");
    writeFileSync(copy, `${lines.join("\n")}\n`);
    expect(auditChainIntact(copy)).toBe(false);
  });
});
