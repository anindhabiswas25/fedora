import { buildEvidenceV2 } from "@fedora/category-software-api";
import { randomSalt, type Sha256Label } from "@fedora/domain";
import { RESULTS_FILE, runSuite, SuiteRefused, suiteByHash, suiteIssues } from "@fedora/profiles";
import type {
  HandlerResult,
  HandlerResultV2,
  JobHandler,
  JobHandlerV2,
} from "@fedora/provider-sdk";
import { executeJob, probeRevision, RUNNER } from "./index.ts";

/**
 * The reference worker as a Fedora provider-SDK handler: it runs the agreed pinned suite against the
 * approved target and hands the evidence files to the SDK, which builds the manifest, uploads, delivers
 * and submits. `allowPrivate` is for the local fixture only.
 */
export function referenceHandler(opts: { allowPrivate?: boolean } = {}): JobHandler {
  return async (job): Promise<HandlerResult> => {
    if (!job.target.baseUrl) return { refuse: ["TARGET_UNRESOLVED"] };
    const result = await executeJob({
      agreement: job.agreement,
      baseUrl: job.target.baseUrl,
      attemptId: job.attemptId,
      ...(opts.allowPrivate ? { allowPrivate: true } : {}),
    });
    if (result.kind === "refused") return { refuse: result.reasons };
    const b = result.bundle;
    return {
      files: Object.fromEntries(
        Object.entries(b.files).map(([name, bytes]) => [
          name,
          { bytes, mediaType: "application/json" as const },
        ]),
      ),
      summary: b.manifest.summary,
      startedAt: b.manifest.startedAt,
      endedAt: b.manifest.endedAt,
    };
  };
}

/**
 * The same honest worker for v2 agreements (category software.api, profile api-replay-v1): the suite and
 * revision come from `agreement.input`; the SDK builds the v2 manifest binding the profile version.
 */
export function referenceHandlerV2(opts: { allowPrivate?: boolean } = {}): JobHandlerV2 {
  return async (job): Promise<HandlerResultV2> => {
    const a = job.agreement;
    if (a.profile.id !== "api-replay-v1") return { refuse: ["PROFILE_NOT_SUPPORTED"] };
    if (a.scope.production !== false) return { refuse: ["PRODUCTION_TARGET"] };
    if (!job.target.baseUrl) return { refuse: ["TARGET_UNRESOLVED"] };
    const input = a.input as { suiteId: string; suiteHash: string; revision: string };
    const suite = suiteByHash(input.suiteHash as Sha256Label);
    if (!suite || suite.suiteId !== input.suiteId) return { refuse: ["UNKNOWN_SUITE"] };
    if (suite.profile !== a.profile.id) return { refuse: ["PROFILE_MISMATCH"] };
    const issues = suiteIssues(suite);
    if (issues.length > 0) return { refuse: issues };
    const startedAt = new Date().toISOString();
    const observedRevision = await probeRevision(job.target.baseUrl, opts.allowPrivate);
    let observations: Awaited<ReturnType<typeof runSuite>>;
    try {
      observations = await runSuite(suite, {
        baseUrl: job.target.baseUrl,
        attemptId: job.attemptId,
        ...(opts.allowPrivate ? { allowPrivate: true } : {}),
      });
    } catch (e) {
      if (e instanceof SuiteRefused) return { refuse: e.issues };
      throw e;
    }
    const b = buildEvidenceV2({
      agreement: a,
      suite,
      attemptId: job.attemptId,
      observations,
      observedRevision,
      startedAt,
      endedAt: new Date().toISOString(),
      runner: RUNNER,
      commitmentSalt: randomSalt(),
    });
    return {
      files: Object.fromEntries(
        Object.entries(b.files).map(([name, bytes]) => [
          name,
          { bytes, mediaType: "application/json" as const },
        ]),
      ),
      summary: b.manifest.summary,
      startedAt: b.manifest.startedAt,
      endedAt: b.manifest.endedAt,
      outputFile: RESULTS_FILE,
      runtimeDeclared: b.manifest.runtimeDeclared ?? null,
    };
  };
}
