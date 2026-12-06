import { checkSetHashOf, type MonitorInput } from "@fedora/category-operations-monitor";
import type { DataClass } from "@fedora/policy";
import type { Payload } from "@fedora/schemas";
import type { Db } from "./db.ts";
import type { TargetSuite } from "./modules/targets.ts";

/**
 * Quote-time authorization a profile needs beyond the generic policy (ADR-010: category-specific fields
 * stay out of the generic core). A hook checks the buyer's own approvals for the agreement input and says
 * which resources the job may touch. A profile with no hook touches no buyer resource.
 */
export type InputAuthorization =
  | { ok: true; targetId: string | null; dataClass: DataClass | null }
  | { ok: false; code: "TARGET_NOT_APPROVED"; reasons: string[] };

export type InputAuthorizer = (
  db: Db,
  orgId: string,
  input: Payload,
) => Promise<InputAuthorization>;

/** api-replay-v1: the target, suite and revision must be ones this buyer approved (PRD §09). */
const apiReplay: InputAuthorizer = async (db, orgId, input) => {
  const i = input as { targetRef: string; suiteId: string; suiteHash: string; revision: string };
  const [t] = await db<
    {
      id: string;
      revision: string;
      data_class: DataClass;
      suites: TargetSuite[];
      revoked_at: Date | null;
    }[]
  >`SELECT id, revision, data_class, suites, revoked_at FROM targets WHERE id = ${i.targetRef} AND org_id = ${orgId}`;
  if (!t || t.revoked_at)
    return { ok: false, code: "TARGET_NOT_APPROVED", reasons: ["TARGET_NOT_APPROVED"] };
  const suite = t.suites.find((s) => s.suiteId === i.suiteId);
  if (!suite) return { ok: false, code: "TARGET_NOT_APPROVED", reasons: ["SUITE_NOT_APPROVED"] };
  const reasons: string[] = [];
  if (suite.suiteHash !== i.suiteHash) reasons.push("SUITE_HASH_MISMATCH");
  if (suite.profile !== "api-replay-v1") reasons.push("SUITE_PROFILE_MISMATCH");
  if (t.revision !== i.revision) reasons.push("REVISION_MISMATCH");
  if (reasons.length > 0) return { ok: false, code: "TARGET_NOT_APPROVED", reasons };
  return { ok: true, targetId: t.id, dataClass: t.data_class };
};

/**
 * A target-bound profile: the input names an approved target of this buyer and a suite (scenario or task
 * dataset) the buyer approved for that profile, by id and hash; optionally the agreed release.
 */
function approvedSuite(
  profile: string,
  pick: (input: Payload) => {
    targetRef: string;
    suiteId: string;
    suiteHash: string;
    revision?: string;
  },
): InputAuthorizer {
  return async (db, orgId, input) => {
    const i = pick(input);
    const [t] = await db<
      {
        id: string;
        revision: string;
        data_class: DataClass;
        suites: TargetSuite[];
        revoked_at: Date | null;
      }[]
    >`SELECT id, revision, data_class, suites, revoked_at FROM targets WHERE id = ${i.targetRef} AND org_id = ${orgId}`;
    if (!t || t.revoked_at)
      return { ok: false, code: "TARGET_NOT_APPROVED", reasons: ["TARGET_NOT_APPROVED"] };
    const suite = t.suites.find((s) => s.suiteId === i.suiteId && s.profile === profile);
    if (!suite) return { ok: false, code: "TARGET_NOT_APPROVED", reasons: ["SUITE_NOT_APPROVED"] };
    const reasons: string[] = [];
    if (suite.suiteHash !== i.suiteHash) reasons.push("SUITE_HASH_MISMATCH");
    if (i.revision !== undefined && t.revision !== i.revision) reasons.push("REVISION_MISMATCH");
    if (reasons.length > 0) return { ok: false, code: "TARGET_NOT_APPROVED", reasons };
    return { ok: true, targetId: t.id, dataClass: t.data_class };
  };
}

/** monitor-check-v1: an approved check set of this target, and a checkSetHash that is really its hash. */
const monitorCheck: InputAuthorizer = async (db, orgId, input) => {
  const i = input as unknown as MonitorInput;
  if (checkSetHashOf(i.checkSet) !== i.checkSetHash)
    return { ok: false, code: "TARGET_NOT_APPROVED", reasons: ["SUITE_HASH_MISMATCH"] };
  return approvedSuite("monitor-check-v1", () => ({
    targetRef: i.targetRef,
    suiteId: i.checkSet.id,
    suiteHash: i.checkSetHash,
  }))(db, orgId, input);
};

export const INPUT_AUTHORIZERS: Readonly<Record<string, InputAuthorizer>> = {
  "monitor-check-v1": monitorCheck,
  "api-replay-v1": apiReplay,
  /** The approved staging site, the approved scenario (id and hash) and the agreed release. */
  "browser-replay-v1": approvedSuite("browser-replay-v1", (input) => {
    const i = input as {
      targetRef: string;
      revision: string;
      scenario: { id: string };
      scenarioHash: string;
    };
    return {
      targetRef: i.targetRef,
      suiteId: i.scenario.id,
      suiteHash: i.scenarioHash,
      revision: i.revision,
    };
  }),
  /** The approved candidate endpoint and the approved task dataset (id and hash). */
  "agent-benchmark-v1": approvedSuite("agent-benchmark-v1", (input) => {
    const i = input as { targetRef: string; dataset: { id: string }; datasetHash: string };
    return { targetRef: i.targetRef, suiteId: i.dataset.id, suiteHash: i.datasetHash };
  }),
};
