import type { Hex32 } from "@fedora/domain";
import { API_SUITE_V1, type Observation, RESULTS_FILE, suiteHash } from "@fedora/profiles";
import { evidenceHash } from "@fedora/qday";
import { RUNNER } from "@fedora/reference-api";
import type { Agreement } from "@fedora/schemas";
import { fixtureRevision } from "@fedora/staging-app";
import type { Address, Hex } from "viem";
import type { CaseWorker, FixtureHosting, GoldCase, WorkerRun } from "./cases.ts";
import { issuePassport, type SignedPassport } from "./passport.ts";
import { type QualificationReport, runQualification } from "./report.ts";

/**
 * Platform qualification runner (PRD §07, §19). Pulls QUALIFYING requests from the API, runs the gold set,
 * applies the ADR-004 threshold, signs an Agent Passport and records the result.
 *
 * Honesty boundary: a passport describes the worker that actually ran the cases.
 *   - FIRST-PARTY versions run the reference implementation, so the gold set drives it in-process.
 *   - THIRD-PARTY versions are measured on their own worker: each worker case becomes an unfunded
 *     qualification trial that the provider leases on its normal channel and delivers inline. The
 *     evaluator replays every delivery here. A trial that is refused, fails or misses its deadline is
 *     recorded as exactly that; nothing is retried into a better result.
 * Nothing is ever recorded about a runner that was not run.
 */
export interface ApiClient {
  get(path: string): Promise<{ status: number; body: any }>;
  post(path: string, body: unknown): Promise<{ status: number; body: any }>;
}

export type QualifyOutcome =
  | {
      qualificationId: string;
      serviceVersionId: string;
      recorded: "QUALIFIED" | "FAILED";
      passportHash: Hex;
    }
  | {
      qualificationId: string;
      serviceVersionId: string;
      skipped: "UNSUPPORTED_PROFILE" | "VERSION_UNREADABLE";
    };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The provider's own worker, reached through qualification trials. Each run creates a trial for the
 * agreement and waits until it is delivered, refused or expired (its delivery deadline).
 */
export function remoteWorker(
  api: ApiClient,
  opts: {
    qualificationId: string;
    subject: NonNullable<CaseWorker["subject"]>;
    pollMs?: number;
    log?: (msg: string) => void;
  },
): CaseWorker {
  const pollMs = opts.pollMs ?? 500;
  return {
    kind: "remote",
    subject: opts.subject,
    async run(agreement: Agreement, ctx): Promise<WorkerRun> {
      const created = await api.post(`/v1/qualifications/${opts.qualificationId}/trials`, {
        caseId: ctx.caseId,
        trialNo: ctx.trialNo,
        agreement,
        targetBaseUrl: ctx.targetUrl,
      });
      if (created.status !== 201)
        throw new Error(
          `creating trial ${ctx.caseId}#${ctx.trialNo} failed: HTTP ${created.status} ${JSON.stringify(created.body)}`,
        );
      const trialId = created.body.id as string;
      for (;;) {
        const r = await api.get(`/v1/qualification-trials/${trialId}`);
        if (r.status !== 200) throw new Error(`reading ${trialId} failed: HTTP ${r.status}`);
        const t = r.body as {
          status: string;
          refusal: string[] | null;
          manifest: unknown;
          files: Record<string, string> | null;
        };
        if (t.status === "REFUSED") return { kind: "refused", reasons: t.refusal ?? [] };
        if (t.status === "EXPIRED") return { kind: "no-delivery", reason: "DEADLINE_MISSED" };
        if (t.status === "DELIVERED") {
          opts.log?.(`${trialId} (${ctx.caseId} #${ctx.trialNo}) delivered`);
          const files = Object.fromEntries(
            Object.entries(t.files ?? {}).map(([n, b64]) => [
              n,
              new Uint8Array(Buffer.from(b64, "base64")),
            ]),
          );
          return {
            kind: "delivered",
            // Recomputed here, not taken from the API: the evaluator checks the files against it.
            delivery: {
              manifest: t.manifest,
              files,
              onChainEvidenceHash: evidenceHash(t.manifest as never),
            },
            observations: observationsOf(files[RESULTS_FILE]),
          };
        }
        await sleep(pollMs);
      }
    },
  };
}

/** The worker's own reported observations (used only to count reported defects). */
function observationsOf(bytes: Uint8Array | undefined): Observation[] {
  if (!bytes) return [];
  try {
    const r = JSON.parse(Buffer.from(bytes).toString("utf8")) as { observations?: unknown };
    return Array.isArray(r.observations) ? (r.observations as Observation[]) : [];
  } catch {
    return [];
  }
}

/**
 * ADR-004, P0: a version qualifies only if EVERY gold trial matched its label. That implies zero false
 * accepts, zero false rejects, every refusal correct and every repeated case succeeding k of k. There is
 * no partial credit and no score.
 */
export function meetsThreshold(r: QualificationReport): boolean {
  return (
    r.cases.every((c) => c.allTrialsCorrect) &&
    r.evaluator.falseAccept === 0 &&
    r.evaluator.falseReject === 0
  );
}

export async function qualifyPending(
  api: ApiClient,
  opts: {
    assessorKey: Hex;
    assessorOrganization: string;
    now?: () => number;
    cases?: readonly GoldCase[];
    log?: (msg: string) => void;
    /** Chain the qualification agreements name (the provider's worker refuses any other). */
    chainId: number;
    /** Where third-party workers reach the per-case fixtures. */
    hosting?: FixtureHosting;
    trialPollMs?: number;
  },
): Promise<QualifyOutcome[]> {
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  const log = opts.log ?? (() => {});
  const out: QualifyOutcome[] = [];
  let cursor: string | null = null;
  do {
    const page = await api.get(
      `/v1/qualifications?status=QUALIFYING${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
    );
    if (page.status !== 200) throw new Error(`listing qualifications failed: HTTP ${page.status}`);
    for (const q of page.body.data as { id: string; serviceVersionId: string; profile: string }[]) {
      const base = { qualificationId: q.id, serviceVersionId: q.serviceVersionId };
      if (q.profile !== "api-replay-v1") {
        out.push({ ...base, skipped: "UNSUPPORTED_PROFILE" });
        continue;
      }
      const sv = await api.get(`/v1/service-versions/${q.serviceVersionId}`);
      if (sv.status !== 200) {
        out.push({ ...base, skipped: "VERSION_UNREADABLE" });
        continue;
      }
      const firstParty = sv.body.provider?.firstParty === true;
      const worker = firstParty
        ? undefined
        : remoteWorker(api, {
            qualificationId: q.id,
            subject: {
              provider: sv.body.payoutAddress as Address,
              serviceVersionHash: sv.body.serviceVersionHash as Hex,
              chainId: opts.chainId,
            },
            ...(opts.trialPollMs ? { pollMs: opts.trialPollMs } : {}),
            log,
          });
      log(
        `${q.id}: running ${opts.cases?.length ?? "all"} gold cases for ${q.serviceVersionId} ` +
          `(${firstParty ? "first-party: reference runner in-process" : "third-party: the provider's worker, via trials"})`,
      );
      const report = await runQualification({
        ...(opts.cases ? { cases: opts.cases } : {}),
        ...(worker ? { worker } : {}),
        ...(opts.hosting ? { hosting: opts.hosting } : {}),
        now,
      });
      const status = meetsThreshold(report) ? "QUALIFIED" : "FAILED";
      const sp: SignedPassport = await issuePassport({
        report,
        subject: {
          provider: sv.body.payoutAddress as Address,
          serviceVersionId: q.serviceVersionId,
          serviceVersionHash: sv.body.serviceVersionHash as Hex32,
        },
        executedBy: firstParty ? "platform-reference-runner" : "provider-worker",
        selfDeclared: {
          runner: firstParty
            ? RUNNER
            : {
                name: String(sv.body.service?.slug ?? sv.body.serviceId ?? "provider-worker"),
                version: String(sv.body.version),
              },
          runtimeTier: sv.body.runtimeTier,
          modelConfig: sv.body.manifest?.modelConfigDeclared ?? null,
        },
        revisions: [fixtureRevision("rev-1"), fixtureRevision("rev-2")],
        assessorKey: opts.assessorKey,
        assessorOrganization: opts.assessorOrganization,
        now: now(),
      });
      const res = await api.post(`/v1/qualifications/${q.id}/result`, {
        status,
        suiteHash: suiteHash(API_SUITE_V1),
        report: {
          // P0 ranking inputs (raw counts): honest attempts that should deliver, and how many did.
          trials: report.provider.eligibleAttempts,
          validDeliveries: report.provider.validDeliveries,
          goldCaseSetHash: report.goldCaseSetHash,
          provider: report.provider,
          evaluator: report.evaluator,
          repeated: report.repeated,
          passport: sp.passport,
          passportHash: sp.passportHash,
          passportSignature: sp.signature,
        },
      });
      if (res.status !== 200)
        throw new Error(`recording ${q.id} failed: HTTP ${res.status} ${JSON.stringify(res.body)}`);
      log(
        `${q.id}: ${status} (${report.provider.validDeliveries}/${report.provider.eligibleAttempts} valid deliveries)`,
      );
      out.push({ ...base, recorded: status, passportHash: sp.passportHash });
    }
    cursor = page.body.nextCursor;
  } while (cursor);
  return out;
}
