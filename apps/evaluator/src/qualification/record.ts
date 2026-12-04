import type { Hex32 } from "@fedora/domain";
import { API_SUITE_V1, suiteHash } from "@fedora/profiles";
import { RUNNER } from "@fedora/reference-api";
import { fixtureRevision } from "@fedora/staging-app";
import type { Address, Hex } from "viem";
import type { GoldCase } from "./cases.ts";
import { issuePassport, type SignedPassport } from "./passport.ts";
import { type QualificationReport, runQualification } from "./report.ts";

/**
 * Platform qualification runner (PRD §07, §19). Pulls QUALIFYING requests from the API, runs the gold set,
 * applies the ADR-004 threshold, signs an Agent Passport and records the result.
 *
 * Honesty boundary: in P0 the gold set drives the reference runner in-process. That is a measurement of
 * the reference implementation, so it may only be recorded for FIRST-PARTY versions that run it. A
 * third-party version is left QUALIFYING with an explanation: its own worker can only be exercised
 * through the job channel (Step 5). Nothing is ever recorded about a runner that was not run.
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
      skipped: "UNSUPPORTED_PROFILE" | "THIRD_PARTY_RUNNER" | "VERSION_UNREADABLE";
    };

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
      if (!sv.body.provider?.firstParty) {
        log(
          `${q.id}: third-party version ${q.serviceVersionId} left QUALIFYING (its worker is reached in Step 5)`,
        );
        out.push({ ...base, skipped: "THIRD_PARTY_RUNNER" });
        continue;
      }
      log(`${q.id}: running ${opts.cases?.length ?? "all"} gold cases for ${q.serviceVersionId}`);
      const report = await runQualification({ ...(opts.cases ? { cases: opts.cases } : {}), now });
      const status = meetsThreshold(report) ? "QUALIFIED" : "FAILED";
      const sp: SignedPassport = await issuePassport({
        report,
        subject: {
          provider: sv.body.payoutAddress as Address,
          serviceVersionId: q.serviceVersionId,
          serviceVersionHash: sv.body.serviceVersionHash as Hex32,
        },
        selfDeclared: {
          runner: RUNNER,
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
