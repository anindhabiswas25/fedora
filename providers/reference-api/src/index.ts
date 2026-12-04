import { randomSalt, type Sha256Label } from "@fedora/domain";
import { guardedGet } from "@fedora/netguard";
import {
  buildEvidence,
  type EvidenceBundle,
  runSuite,
  SuiteRefused,
  suiteByHash,
  suiteIssues,
} from "@fedora/profiles";
import type { Agreement } from "@fedora/schemas";

/**
 * Reference provider for api-replay-v1 (PRD Step 4, §16). Honest by construction: it runs the agreed,
 * pinned suite against the approved target and reports exactly what it observed. It refuses (without
 * sending a single request) a suite it cannot identify or one that leaves the approved scope.
 *
 * First-party: built by the same team as the evaluator, which is a disclosed trust assumption.
 */
export const RUNNER = { name: "fedora-reference-api", version: "0.1.0" } as const;

export type JobResult =
  | { kind: "delivered"; bundle: EvidenceBundle }
  | { kind: "refused"; reasons: string[] };

export interface ExecuteOptions {
  agreement: Agreement;
  /** Approved target base URL resolved from agreement.targetRef by the platform. */
  baseUrl: string;
  /** Fixture or customer-hosted targets only. */
  allowPrivate?: boolean;
  attemptId?: string;
}

/** Reads the fixture's self-reported revision, if the target exposes one. */
export async function probeRevision(
  baseUrl: string,
  allowPrivate = false,
): Promise<Sha256Label | null> {
  const r = await guardedGet(new URL("/__fixture/revision", baseUrl).toString(), {
    timeoutMs: 2_000,
    maxBytes: 4_096,
    allowPrivate,
  });
  if (!r.ok || r.status !== 200) return null;
  try {
    const rev = (JSON.parse(r.body.toString("utf8")) as { revision?: unknown }).revision;
    return typeof rev === "string" && /^sha256:[0-9a-f]{64}$/.test(rev)
      ? (rev as Sha256Label)
      : null;
  } catch {
    return null;
  }
}

export async function executeJob(opts: ExecuteOptions): Promise<JobResult> {
  const a = opts.agreement;
  const suite = suiteByHash(a.testSuiteHash);
  if (!suite) return { kind: "refused", reasons: ["UNKNOWN_SUITE"] };
  if (suite.profile !== a.evaluationProfile)
    return { kind: "refused", reasons: ["PROFILE_MISMATCH"] };
  const issues = suiteIssues(suite);
  if (issues.length > 0) return { kind: "refused", reasons: issues };
  if (a.scope.production !== false) return { kind: "refused", reasons: ["PRODUCTION_TARGET"] };

  const attemptId = opts.attemptId ?? `attempt_${Date.now().toString(36)}`;
  const startedAt = new Date().toISOString();
  const observedRevision = await probeRevision(opts.baseUrl, opts.allowPrivate);
  let observations: Awaited<ReturnType<typeof runSuite>>;
  try {
    observations = await runSuite(suite, {
      baseUrl: opts.baseUrl,
      attemptId,
      ...(opts.allowPrivate ? { allowPrivate: true } : {}),
    });
  } catch (e) {
    if (e instanceof SuiteRefused) return { kind: "refused", reasons: e.issues };
    throw e;
  }
  const endedAt = new Date().toISOString();
  return {
    kind: "delivered",
    bundle: buildEvidence({
      agreement: a,
      suite,
      attemptId,
      observations,
      observedRevision,
      startedAt,
      endedAt,
      runner: RUNNER,
      commitmentSalt: randomSalt(),
    }),
  };
}
export * from "./worker.ts";
