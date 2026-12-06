/**
 * Conformance kit (PRD v2 §8, TR-01). Every plugin must pass it before its profile version is registered:
 * a valid immutable descriptor; schemas that hash to the descriptor's references; implementation sources
 * that hash to `implementation.codeHash` and never touch keys; a gold set that hashes to
 * `qualification.goldSetHash` and is judged exactly as expected, deterministically; and the generic
 * tamper cases (altered bytes, wrong commitment, wrong terms, missing artifact, wrong profile) refused.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { canonicalize, sha256Label } from "@fedora/domain";
import { profileVersionIssues, schemaRefOf, validate } from "@fedora/schemas";
import type { Hex } from "viem";
import {
  type EvaluationRequest,
  evaluateWithProfile,
  goldSetHashOf,
  type ProfilePlugin,
  type ProfileSchemas,
  payloadValidator,
  REASON,
} from "./index.ts";

/** sha256(JCS([{ name, sha256 }])) over the plugin's implementation files, sorted by name. */
export function codeHashOf(files: readonly string[]) {
  const entries = files
    .map((f) => ({ name: path.basename(f), sha256: sha256Label(readFileSync(f)) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return sha256Label(canonicalize(entries));
}

/** Plugins verify; they never hold keys or sign (ADR-010 §6). */
const KEY_USE = /privateKey|signTypedData|signMessage|viem\/accounts|mnemonic|FEDORA_.*KEY/;

export interface ConformanceReport {
  profile: string;
  failures: string[];
  cases: { id: string; decision: string; reasonCode: string }[];
}

export async function checkConformance<Env>(
  plugin: ProfilePlugin<Env>,
  opts: { implementationFiles: readonly string[] },
): Promise<ConformanceReport> {
  const d = plugin.descriptor;
  const failures: string[] = [];
  const fail = (msg: string) => failures.push(msg);
  const name = `${d.profileId}@${d.version}`;

  const v = validate("v2/profile-version", d);
  if (!v.ok) fail(`descriptor invalid: ${JSON.stringify(v.issues)}`);
  for (const i of v.ok ? profileVersionIssues(d) : []) fail(`descriptor: ${i.path} ${i.message}`);

  for (const k of Object.keys(d.schemas) as (keyof ProfileSchemas)[]) {
    if (schemaRefOf(plugin.schemas[k]) !== d.schemas[k])
      fail(`schema ${k} does not hash to ${d.schemas[k]}`);
    try {
      payloadValidator(plugin.schemas[k]);
    } catch (e) {
      fail(`schema ${k} does not compile: ${(e as Error).message}`);
    }
  }

  if (opts.implementationFiles.length === 0) fail("no implementation files declared");
  const actual = codeHashOf(opts.implementationFiles);
  if (actual !== d.implementation.codeHash)
    fail(`implementation.codeHash is ${d.implementation.codeHash}, sources hash to ${actual}`);
  for (const f of opts.implementationFiles) {
    if (KEY_USE.test(readFileSync(f, "utf8")))
      fail(`${path.basename(f)} references key material or signing`);
  }

  const gold = plugin.goldCases();
  if (goldSetHashOf(gold) !== d.qualification.goldSetHash)
    fail(
      `qualification.goldSetHash is ${d.qualification.goldSetHash}, gold set hashes to ${goldSetHashOf(gold)}`,
    );
  if (gold.length < d.qualification.minCases)
    fail(`gold set has ${gold.length} cases; minCases is ${d.qualification.minCases}`);
  for (const want of ["ACCEPT", "REJECT"] as const) {
    if (!gold.some((c) => c.expect.decision === want)) fail(`gold set has no ${want} case`);
  }

  const cases: ConformanceReport["cases"] = [];
  let accepted: EvaluationRequest<Env> | null = null;
  for (const c of gold) {
    const req = await c.build();
    const first = await evaluateWithProfile(plugin, req);
    const second = await evaluateWithProfile(plugin, await c.build());
    cases.push({ id: c.id, decision: first.decision, reasonCode: first.record.reasonCode });
    if (first.decision !== c.expect.decision || first.record.reasonCode !== c.expect.reasonCode)
      fail(
        `gold ${c.id}: expected ${c.expect.decision}/${c.expect.reasonCode}, got ${first.decision}/${first.record.reasonCode}`,
      );
    if (canonicalize(first.record) !== canonicalize(second.record))
      fail(`gold ${c.id}: not deterministic`);
    if (!accepted && c.expect.decision === "ACCEPT") accepted = req;
  }

  if (accepted) {
    const base = accepted;
    const expectReject = async (label: string, req: EvaluationRequest<Env>, reason: string) => {
      const r = await evaluateWithProfile(plugin, req);
      if (r.decision !== "REJECT" || r.record.reasonCode !== reason)
        fail(
          `tamper ${label}: expected REJECT/${reason}, got ${r.decision}/${r.record.reasonCode}`,
        );
    };
    const manifest = base.manifest as { files: { name: string }[] };
    const firstFile = manifest.files[0]?.name;
    if (firstFile && base.files[firstFile]) {
      const altered = Uint8Array.from(base.files[firstFile]);
      altered[0] = (altered[0] ?? 0) ^ 1;
      await expectReject(
        "altered file",
        { ...base, files: { ...base.files, [firstFile]: altered } },
        REASON.INTEGRITY_MISMATCH,
      );
    }
    const zero = `0x${"00".repeat(32)}` as Hex;
    await expectReject(
      "wrong evidence commitment",
      { ...base, onChain: { ...base.onChain, evidenceHash: zero } },
      REASON.INTEGRITY_MISMATCH,
    );
    await expectReject(
      "wrong terms commitment",
      { ...base, onChain: { ...base.onChain, termsHash: zero } },
      REASON.SCOPE_MISMATCH,
    );
    const required = (base.agreement as { requiredArtifacts: string[] }).requiredArtifacts[0];
    if (required) {
      const { [required]: _dropped, ...rest } = base.files;
      await expectReject(
        "missing artifact",
        { ...base, files: rest },
        REASON.MISSING_REQUIRED_WORK,
      );
    }
    const other = structuredClone(base.agreement) as { profile: { version: string } };
    other.profile.version = "999.0.0";
    try {
      await evaluateWithProfile(plugin, { ...base, agreement: other });
      fail("tamper other profile version: evaluated instead of refused");
    } catch {
      // refused: a plugin evaluates only the exact profile version it implements
    }
  }

  return { profile: name, failures, cases };
}
