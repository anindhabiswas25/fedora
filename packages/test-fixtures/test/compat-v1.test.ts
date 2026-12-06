/**
 * G-01 (PRD v2 §28): the v1 surface is unchanged. Funded v1 jobs, the deployed Aevum contracts and existing
 * clients depend on every item checked here. A failure means a change broke v1 compatibility: move the
 * change into v2 schemas, routes or modules instead of rewriting the baseline.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { jobEscrowAbi, vaultFactoryAbi } from "@fedora/qday";
import { describe, expect, it } from "vitest";
import {
  BASELINE_PATH,
  computeV1Fingerprint,
  openApiRoutes,
  pythonJsonDumps,
} from "../src/compat-v1.ts";

const baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf8"));
const current = computeV1Fingerprint();

describe("v1 compatibility (G-01)", () => {
  it("keeps the v1 JSON Schemas byte-for-byte (canonical form)", () => {
    expect(current.schemas).toEqual(baseline.schemas);
  });

  it("keeps the EIP-712 domain, type strings and type hashes", () => {
    expect(current.eip712).toEqual(baseline.eip712);
  });

  it("keeps the golden typed-data vectors", () => {
    expect(current.goldenVectors).toBe(baseline.goldenVectors);
  });

  it("keeps the contract ABIs the code is built against", () => {
    expect(current.abis).toEqual(baseline.abis);
  });

  it("uses exactly the ABIs deployed and verified on QDay Aevum (44005)", () => {
    const manifest = JSON.parse(
      readFileSync(
        new URL("../../../contracts/deployments/44005/deployment.json", import.meta.url),
        "utf8",
      ),
    );
    const sha = (abi: unknown) => createHash("sha256").update(pythonJsonDumps(abi)).digest("hex");
    expect(sha(jobEscrowAbi)).toBe(manifest.contracts.JobEscrow.abiSha256);
    expect(sha(vaultFactoryAbi)).toBe(manifest.contracts.VaultFactory.abiSha256);
  });

  it("still serves every /v1 route (new routes may be added)", () => {
    const now = new Set(openApiRoutes());
    const missing = (baseline.routes as string[]).filter((r) => !now.has(r));
    expect(missing).toEqual([]);
    expect(baseline.routes.length).toBeGreaterThan(0);
  });
});
