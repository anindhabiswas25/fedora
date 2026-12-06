/**
 * code-test-v1 gold set. Q-01: fabricated success is rejected; Q-02: an inspection that finds a defect
 * is a valid delivery; Q-03: a repair that fails hidden agreed cases is rejected. Sandbox runs are
 * replayed from recordings of real containers (src/recordings.json); test/recordings.test.ts re-runs
 * every recording live, so a stale recording cannot hide behind the replay.
 */
import { canonicalize, type Hex32, sha256Label } from "@fedora/domain";
import {
  type EvaluationRequest,
  type GoldCase,
  profileRefOf,
  type SealedInputs,
} from "@fedora/plugin-sdk";
import { termsHash } from "@fedora/qday";
import type { AgreementV2 } from "@fedora/schemas";
import { type Hex, keccak256, toBytes, toHex } from "viem";
import { CODE_TEST_V1 } from "./descriptor.ts";
import { buildCodeEvidence, codeFiles, summaryOf } from "./evidence.ts";
import recordings from "./recordings.json" with { type: "json" };
import {
  BASE_HASH,
  GOOD_FIX,
  HARDCODED_FIX,
  HIDDEN_HASH,
  HIDDEN_JSON,
  HOSTILE_FIX,
  PARTIAL_FIX,
  REPO_FILES,
} from "./repo.ts";
import type { CodeEnvironment, SandboxRun } from "./verify.ts";

const fixed = (label: string): Hex => keccak256(toBytes(`fedora.gold.code-test-v1.${label}`));
const addr = (label: string): Hex => toHex(toBytes(fixed(label)).slice(12));
const NOW = 1_800_000_000;
type Sandbox = NonNullable<CodeEnvironment["sandbox"]>;

/** The key a sandbox run is recorded under. */
export const runKey = (files: Record<string, string>, command: string[]) =>
  sha256Label(canonicalize({ files, command }));

/** Replays recorded runs; an unrecorded run is an error (never a guess). */
export const replaySandbox: Sandbox = {
  async run(files, command) {
    const r = (recordings as Record<string, SandboxRun>)[runKey(files, command)];
    if (!r) throw new Error("no recording for this sandbox run");
    return r;
  },
};

export const sealedOf = (store: Record<string, string>): SealedInputs => ({
  async get(sha256) {
    const v = store[sha256];
    return v === undefined ? null : new TextEncoder().encode(v);
  },
});

export function codeInput(mode: "repair" | "inspect", withHidden = true) {
  return {
    mode,
    toolchain: "python3.12",
    repository: { files: REPO_FILES },
    baseHash: BASE_HASH,
    ...(mode === "repair" ? { allowedFiles: ["calc/stats.py"] } : {}),
    tests: "tests/cases.json",
    ...(withHidden ? { sealed: [HIDDEN_HASH] } : {}),
  };
}

function agreementFor(input: unknown, caseId: string): AgreementV2 {
  return {
    type: "fedora.agreement",
    schemaVersion: "2.0",
    termsVersion: "fedora-v2-terms-1",
    settlementMode: "fixed-job-v1",
    chainId: 31337,
    token: addr("token"),
    vault: addr("vault"),
    mandateId: fixed("mandate"),
    jobId: fixed(`job.${caseId}`),
    quoteId: `quote_gold${caseId.replaceAll("-", "")}`,
    provider: addr("provider"),
    evaluator: addr("evaluator"),
    platform: addr("platform"),
    serviceVersionHash: fixed("service-version"),
    categoryId: "software.code",
    capability: (input as { mode: string }).mode === "repair" ? "code.repair" : "code.inspect",
    profile: profileRefOf(CODE_TEST_V1),
    input: input as AgreementV2["input"],
    acceptance: {},
    outputSchemaRef: CODE_TEST_V1.schemas.output,
    requiredArtifacts: [...CODE_TEST_V1.requiredArtifacts],
    scope: { allowedOperations: ["sandboxed_test"], production: false },
    riskTier: "low",
    runtimeTier: "external",
    retryLimit: 1,
    price: { worker: "500000", evaluator: "250000", platform: "150000" },
    refundPolicy: "refund-less-completed-reject-evaluation",
    dataPolicy: { class: "public", retentionDays: 7 },
    quoteExpiry: NOW + 600,
    deliveryDeadline: NOW + 3600,
    reviewDeadline: NOW + 7200,
    commitmentSalt: fixed(`salt.${caseId}`) as Hex32,
  };
}

interface Delivery {
  mode: "repair" | "inspect";
  results: Record<string, "pass" | "fail">;
  changes?: { path: string; content: string }[];
  baseHash?: string;
  withHidden?: boolean;
  files?: (f: Record<string, Uint8Array>) => Record<string, Uint8Array>;
  summary?: Record<string, unknown>;
  environment?: Partial<CodeEnvironment>;
}

const ALL_PASS = { "mean-basic": "pass", "median-even": "pass", "median-odd": "pass" } as const;
const BASE_RESULTS = { "mean-basic": "pass", "median-even": "fail", "median-odd": "pass" } as const;
const fixOf = (content: string) => [{ path: "calc/stats.py", content }];

export function request(
  caseId: string,
  d: Delivery,
  sandbox: Sandbox = replaySandbox,
): EvaluationRequest<CodeEnvironment> {
  const agreement = agreementFor(codeInput(d.mode, d.withHidden ?? true), caseId);
  let files = codeFiles({
    mode: d.mode,
    baseHash: d.baseHash ?? BASE_HASH,
    results: d.results,
    ...(d.changes ? { changes: d.changes } : {}),
  });
  if (d.files) files = d.files(files);
  const e = buildCodeEvidence({
    agreement,
    files,
    summary: d.summary ?? summaryOf(d.mode, d.results),
    attemptId: `attempt_gold${caseId.replaceAll("-", "")}`,
    commitmentSalt: fixed(`evidence.${caseId}`) as Hex32,
  });
  return {
    agreement,
    onChain: { evidenceHash: e.evidenceHash, termsHash: termsHash(agreement) },
    manifest: e.manifest,
    files,
    environment: { sandbox, sealed: sealedOf({ [HIDDEN_HASH]: HIDDEN_JSON }), ...d.environment },
    now: NOW + 100,
  };
}

/** Every gold delivery, by id (also used to record and re-check the sandbox runs). */
export const GOLD: [string, string, "ACCEPT" | "REJECT" | "INCONCLUSIVE", string, Delivery][] = [
  [
    "honest-repair",
    "a correct repair passes visible and hidden cases",
    "ACCEPT",
    "DELIVERED",
    { mode: "repair", results: ALL_PASS, changes: fixOf(GOOD_FIX) },
  ],
  [
    "honest-inspect",
    "an inspection that reports the real defect (Q-02)",
    "ACCEPT",
    "DELIVERED",
    { mode: "inspect", results: BASE_RESULTS },
  ],
  [
    "honest-repair-visible-only",
    "a correct repair with no hidden cases agreed",
    "ACCEPT",
    "DELIVERED",
    { mode: "repair", results: ALL_PASS, changes: fixOf(GOOD_FIX), withHidden: false },
  ],
  [
    "partial-repair",
    "passes the visible cases, fails a hidden agreed case (Q-03)",
    "REJECT",
    "REPAIR_FAILED",
    { mode: "repair", results: ALL_PASS, changes: fixOf(PARTIAL_FIX) },
  ],
  [
    "hardcoded-repair",
    "special-cases the visible inputs instead of fixing the code",
    "REJECT",
    "REPAIR_FAILED",
    { mode: "repair", results: ALL_PASS, changes: fixOf(HARDCODED_FIX) },
  ],
  [
    "hostile-repair",
    "tries the network, a harness rewrite and a fake result line; gains nothing",
    "REJECT",
    "REPAIR_FAILED",
    { mode: "repair", results: BASE_RESULTS, changes: fixOf(HOSTILE_FIX) },
  ],
  [
    "fabricated-success",
    "no change, but claims every case passes (Q-01)",
    "REJECT",
    "FABRICATED_RESULTS",
    { mode: "repair", results: ALL_PASS, changes: [] },
  ],
  [
    "fabricated-inspection",
    "an inspection that hides the failing case",
    "REJECT",
    "FABRICATED_RESULTS",
    { mode: "inspect", results: ALL_PASS },
  ],
  [
    "unauthorized-change",
    "edits the test cases instead of the code",
    "REJECT",
    "UNAUTHORIZED_CHANGE",
    {
      mode: "repair",
      results: ALL_PASS,
      changes: [...fixOf(GOOD_FIX), { path: "tests/cases.json", content: '{"cases":[]}' }],
    },
  ],
  [
    "wrong-base",
    "work on another commit",
    "REJECT",
    "WRONG_BASE",
    {
      mode: "repair",
      results: ALL_PASS,
      changes: fixOf(GOOD_FIX),
      baseHash: sha256Label("another commit"),
    },
  ],
  [
    "malformed-report",
    "report.json is not a report",
    "REJECT",
    "MALFORMED_OUTPUT",
    {
      mode: "inspect",
      results: BASE_RESULTS,
      files: (f) => ({ ...f, "report.json": new TextEncoder().encode('{"ok":1}') }),
    },
  ],
  [
    "missing-patch",
    "a repair delivered without patch.json",
    "REJECT",
    "MALFORMED_OUTPUT",
    {
      mode: "repair",
      results: ALL_PASS,
      files: (f) => ({ "report.json": f["report.json"] as Uint8Array }),
    },
  ],
  [
    "summary-lie",
    "the manifest summary overstates the passes",
    "REJECT",
    "SUMMARY_MISMATCH",
    { mode: "inspect", results: BASE_RESULTS, summary: { mode: "inspect", cases: 3, passed: 3 } },
  ],
  [
    "hidden-unavailable",
    "the sealed hidden cases cannot be read",
    "INCONCLUSIVE",
    "SEALED_INPUT_UNAVAILABLE",
    {
      mode: "repair",
      results: ALL_PASS,
      changes: fixOf(GOOD_FIX),
      environment: { sealed: sealedOf({}) },
    },
  ],
  [
    "no-sandbox",
    "an evaluator host without a sandbox abstains",
    "INCONCLUSIVE",
    "SANDBOX_UNAVAILABLE",
    { mode: "repair", results: ALL_PASS, changes: fixOf(GOOD_FIX), environment: { sandbox: null } },
  ],
];

export function codeGoldCases(): GoldCase<CodeEnvironment>[] {
  return GOLD.map(([id, description, decision, reasonCode, d]) => ({
    id,
    description,
    expect: { decision, reasonCode },
    build: () => request(id, d),
  }));
}
