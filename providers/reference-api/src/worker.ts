import type { HandlerResult, JobHandler } from "@fedora/provider-sdk";
import { executeJob } from "./index.ts";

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
