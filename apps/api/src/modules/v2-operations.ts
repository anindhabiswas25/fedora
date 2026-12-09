import { FedoraError, formatBaseUnits, newId } from "@fedora/domain";
import { type Intent, validate } from "@fedora/schemas";
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../app.ts";
import { audit } from "../audit.ts";
import { requireTenant, type Tenant } from "../auth.ts";
import {
  type Cadence,
  cadenceIssues,
  csvRows,
  type MissedRunPolicy,
  planDue,
  setPath,
  slotsBetween,
  type WorkflowDefinition,
  withSlot,
  workflowHashOf,
  workflowIssues,
  workflowWorstCase,
} from "../operations.ts";
import { decodeCursor, encodeCursor, errorsV2, idParam, paginationQuery } from "../schemas.ts";
import { createQuoteV2 } from "./v2-jobs.ts";

/**
 * Scheduled procurement and bounded workflows (plan Step 11; PRD v2 §18.1, §18.2; ADR-014).
 *
 * The platform keeps the durable state and applies policy; the buyer's own signer funds (a runner polls
 * GET /v2/funding-requests). Every run and step is quoted through createQuoteV2, the same path as
 * POST /v2/quotes.
 *
 *   S-01  one run per planned slot: a unique (schedule, plannedAt) row, a per-schedule advisory lock and
 *         a quote created at most once per row; a crash between the row and its quote is picked up by the
 *         next tick
 *   W-01  a workflow with a cycle, an unknown or foreign dependency, too much depth or fan-out is refused
 *         when it is defined; a run whose worst case exceeds its budget is refused before anything is
 *         quoted; each step reserves its ceiling atomically against the run budget
 *   W-02  funding is never retried blindly: the runner reconciles against the job's on-chain state, and
 *         JobEscrow refuses a second fundJob for a jobId
 */
const MAX_TICK_SLOTS = 20;

interface ScheduleRow {
  id: string;
  org_id: string;
  name: string;
  intent: Intent;
  cadence: Cadence;
  start_at: string;
  end_at: string | null;
  max_runs: number;
  max_total: string;
  missed_run_policy: MissedRunPolicy;
  reserved: string;
  runs_created: number;
  status: string;
  status_reason: string | null;
}

const scheduleCols = `id, org_id, name, intent, cadence, start_at::text, end_at::text, max_runs, max_total::text,
  missed_run_policy, reserved::text, runs_created, status, status_reason`;

const intentWithoutMandate = (i: unknown) => {
  const v = validate("v2/intent", i);
  return v.ok ? [] : v.issues.map((x) => `${x.path} ${x.message}`);
};

export async function operationsRoutes(app: FastifyInstance, ctx: AppContext) {
  const { sql } = ctx;

  async function scheduleView(id: string, orgId: string) {
    const [s] = await sql<ScheduleRow[]>`SELECT ${sql.unsafe(scheduleCols)} FROM schedules
                                          WHERE id = ${id} AND org_id = ${orgId}`;
    if (!s) throw new FedoraError("NOT_FOUND", "schedule not found");
    const runs = await sql<
      {
        id: string;
        planned_at: string;
        status: string;
        quote_id: string | null;
        reason: string | null;
        job_id: string | null;
      }[]
    >`SELECT r.id, r.planned_at::text, r.status, r.quote_id, r.reason, q.job_id
        FROM schedule_runs r LEFT JOIN quotes q ON q.id = r.quote_id
       WHERE r.schedule_id = ${id} ORDER BY r.planned_at`;
    return {
      scheduleId: s.id,
      name: s.name,
      status: s.status,
      statusReason: s.status_reason,
      cadence: s.cadence,
      missedRunPolicy: s.missed_run_policy,
      runsCreated: s.runs_created,
      maxRuns: s.max_runs,
      reserved: formatBaseUnits(BigInt(s.reserved)),
      maxTotal: formatBaseUnits(BigInt(s.max_total)),
      runs: runs.map((r) => ({
        runId: r.id,
        plannedAt: Number(r.planned_at),
        status: r.status,
        quoteId: r.quote_id,
        jobId: r.job_id,
        reason: r.reason,
      })),
    };
  }

  // ------------------------------------------------------------------ schedules

  app.post(
    "/schedules",
    {
      schema: {
        tags: ["operations-v2"],
        summary:
          "Create a schedule: one fixed quote per planned slot, within a gross budget and run count",
        description:
          "The intent is quoted at every slot through the same policy as POST /v2/quotes. A string " +
          '"{{plannedAt}}" in its input becomes the slot (Unix seconds). Funding stays with the buyer\'s ' +
          "own signer (GET /v2/funding-requests); a mandate is never extended.",
        body: {
          type: "object",
          additionalProperties: false,
          required: [
            "name",
            "intent",
            "cadence",
            "startAt",
            "maxRuns",
            "maxTotalBaseUnits",
            "missedRunPolicy",
          ],
          properties: {
            name: { type: "string", minLength: 1, maxLength: 100 },
            intent: { type: "object" },
            cadence: { type: "object" },
            startAt: { type: "integer", minimum: 0 },
            endAt: { type: "integer", minimum: 0 },
            maxRuns: { type: "integer", minimum: 1, maximum: 10000 },
            maxTotalBaseUnits: { type: "string", pattern: "^[1-9][0-9]{0,30}$" },
            missedRunPolicy: { enum: ["run-all", "latest-only"] },
          },
        },
        response: errorsV2(400, 401, 403, 404),
      },
    },
    async (req, reply) => {
      const t = await requireTenant(sql, req, "quotes:create", "customer");
      const b = req.body as {
        name: string;
        intent: Intent;
        cadence: Cadence;
        startAt: number;
        endAt?: number;
        maxRuns: number;
        maxTotalBaseUnits: string;
        missedRunPolicy: MissedRunPolicy;
      };
      const issues = [
        ...intentWithoutMandate(withSlot(b.intent, b.startAt)),
        ...(b.cadence?.kind === "interval" || b.cadence?.kind === "daily"
          ? cadenceIssues(b.cadence)
          : ["cadence.kind must be interval or daily"]),
      ];
      if (b.endAt !== undefined && b.endAt <= b.startAt) issues.push("endAt must be after startAt");
      if (BigInt(b.intent?.maxTotalBaseUnits ?? "0") > BigInt(b.maxTotalBaseUnits))
        issues.push("one run's maxTotalBaseUnits exceeds the schedule's maxTotalBaseUnits");
      if (issues.length > 0)
        throw new FedoraError("VALIDATION_FAILED", "invalid schedule", { issues });
      const [m] =
        await sql`SELECT status FROM mandates WHERE org_id = ${t.orgId} AND mandate_id = ${b.intent.mandateId}`;
      if (!m) throw new FedoraError("NOT_FOUND", "mandate not found");
      if (m.status !== "ACTIVE")
        throw new FedoraError("FORBIDDEN", "the mandate is not active", {
          reasons: [`MANDATE_${m.status}`],
        });
      const id = newId("sch");
      await sql`INSERT INTO schedules (id, org_id, created_by, name, intent, cadence, start_at, end_at, max_runs,
                                       max_total, missed_run_policy)
                VALUES (${id}, ${t.orgId}, ${t.principalId}, ${b.name}, ${sql.json(b.intent as never)},
                        ${sql.json(b.cadence as never)}, ${b.startAt}, ${b.endAt ?? null}, ${b.maxRuns},
                        ${b.maxTotalBaseUnits}, ${b.missedRunPolicy})`;
      await audit(sql, {
        orgId: t.orgId,
        actorId: t.principalId,
        action: "schedule.create",
        decision: "ALLOW",
        subject: id,
        correlationId: req.id,
        metadata: { cadence: b.cadence, maxRuns: b.maxRuns, maxTotal: b.maxTotalBaseUnits },
      });
      return reply.code(201).send(await scheduleView(id, t.orgId));
    },
  );

  app.get(
    "/schedules",
    {
      schema: {
        tags: ["operations-v2"],
        summary:
          "The buyer organization's schedules, newest first (runs are on GET /schedules/{id})",
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            ...paginationQuery,
            status: { enum: ["ACTIVE", "PAUSED", "CANCELLED", "COMPLETED"] },
          },
        },
        response: errorsV2(400, 401, 403),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "quotes:read", "customer");
      const q = req.query as { cursor?: string; limit: number; status?: string };
      const before = decodeCursor(q.cursor);
      const rows = await sql<(ScheduleRow & { created_at: Date })[]>`
        SELECT ${sql.unsafe(scheduleCols)}, created_at FROM schedules
         WHERE org_id = ${t.orgId} ${q.status ? sql`AND status = ${q.status}` : sql``}
               ${before ? sql`AND id < ${before}` : sql``}
         ORDER BY id DESC LIMIT ${q.limit + 1}`;
      const page = rows.slice(0, q.limit);
      return {
        data: page.map((s) => ({
          scheduleId: s.id,
          name: s.name,
          status: s.status,
          statusReason: s.status_reason,
          cadence: s.cadence,
          runsCreated: s.runs_created,
          maxRuns: s.max_runs,
          reserved: formatBaseUnits(BigInt(s.reserved)),
          maxTotal: formatBaseUnits(BigInt(s.max_total)),
          createdAt: s.created_at.toISOString(),
        })),
        nextCursor: rows.length > q.limit ? encodeCursor(page.at(-1)!.id) : null,
      };
    },
  );

  app.get(
    "/schedules/:id",
    {
      schema: {
        tags: ["operations-v2"],
        summary: "A schedule and its runs",
        params: idParam("sch"),
        response: errorsV2(401, 403, 404),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "quotes:read", "customer");
      return scheduleView((req.params as { id: string }).id, t.orgId);
    },
  );

  for (const [action, to] of [
    ["pause", "PAUSED"],
    ["resume", "ACTIVE"],
    ["cancel", "CANCELLED"],
  ] as const) {
    app.post(
      `/schedules/:id/${action}`,
      {
        schema: {
          tags: ["operations-v2"],
          summary: `${action[0]?.toUpperCase()}${action.slice(1)} a schedule`,
          params: idParam("sch"),
          response: errorsV2(401, 403, 404, 409),
        },
      },
      async (req) => {
        const t = await requireTenant(sql, req, "quotes:create", "customer");
        const { id } = req.params as { id: string };
        const allowed = action === "resume" ? ["PAUSED"] : ["ACTIVE", "PAUSED"];
        const r =
          await sql`UPDATE schedules SET status = ${to}, status_reason = ${`${action} by buyer`},
                                   row_version = row_version + 1, updated_at = now()
                             WHERE id = ${id} AND org_id = ${t.orgId} AND status = ANY(${allowed}) RETURNING id`;
        if (r.length > 0 && action === "cancel")
          await sql.begin(async (tx) => {
            const left = await tx<{ reserved: string }[]>`
              UPDATE schedule_runs SET status = 'SKIPPED', reason = 'SCHEDULE_CANCELLED'
               WHERE schedule_id = ${id} AND status = 'PLANNED' AND quote_id IS NULL RETURNING reserved::text`;
            const freed = left.reduce((x, y) => x + BigInt(y.reserved), 0n);
            if (freed > 0n)
              await tx`UPDATE schedules SET reserved = reserved - ${freed.toString()} WHERE id = ${id}`;
          });
        if (r.length === 0) {
          await scheduleView(id, t.orgId); // NOT_FOUND if not this buyer's
          throw new FedoraError(
            "STATE_CONFLICT",
            `the schedule cannot ${action} from its current status`,
          );
        }
        await audit(sql, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: `schedule.${action}`,
          decision: "ALLOW",
          subject: id,
          correlationId: req.id,
        });
        return scheduleView(id, t.orgId);
      },
    );
  }

  /**
   * One scheduler pass for a schedule: records every due slot (unique per slot), reserves budget for the
   * runs it will quote, then quotes every PLANNED run without a quote. Safe to call any number of times,
   * concurrently or after a crash.
   */
  async function tickSchedule(t: Tenant, id: string, correlationId: string) {
    const lockConn = await sql.reserve();
    try {
      await lockConn`SELECT pg_advisory_lock(hashtext(${`schedule:${id}`}))`;
      const [s] = await sql<ScheduleRow[]>`SELECT ${sql.unsafe(scheduleCols)} FROM schedules
                                            WHERE id = ${id} AND org_id = ${t.orgId}`;
      if (!s) throw new FedoraError("NOT_FOUND", "schedule not found");
      const now = Math.max(Number(await ctx.chain.blockTimestamp()), ctx.now());
      const created: number[] = [];
      if (s.status === "ACTIVE") {
        const [last] = await sql<{ p: string | null }[]>`
          SELECT max(planned_at)::text AS p FROM schedule_runs WHERE schedule_id = ${id}`;
        const from = last?.p ? Number(last.p) : Number(s.start_at) - 1;
        const due = slotsBetween(
          s.cadence,
          Number(s.start_at),
          s.end_at === null ? null : Number(s.end_at),
          from,
          now,
          MAX_TICK_SLOTS,
        );
        const { run, skip } = planDue(due, s.missed_run_policy);
        const perRun = BigInt(s.intent.maxTotalBaseUnits);
        for (const slot of skip)
          await sql`INSERT INTO schedule_runs (id, schedule_id, planned_at, status, reason)
                    VALUES (${newId("srun")}, ${id}, ${slot}, 'SKIPPED', 'MISSED_SLOT_LATEST_ONLY')
                    ON CONFLICT (schedule_id, planned_at) DO NOTHING`;
        for (const slot of run) {
          // Budget and run count are reserved atomically with the run row; if either is exhausted the
          // schedule pauses with a reason, and the slot is recorded as skipped (never paid silently).
          const ok = await sql
            .begin(async (tx) => {
              const [r] = await tx`UPDATE schedules SET reserved = reserved + ${perRun.toString()},
                                        runs_created = runs_created + 1, updated_at = now()
                                  WHERE id = ${id} AND status = 'ACTIVE' AND runs_created < max_runs
                                    AND reserved + ${perRun.toString()} <= max_total RETURNING id`;
              if (!r) return false;
              const ins =
                await tx`INSERT INTO schedule_runs (id, schedule_id, planned_at, status, reserved)
                                 VALUES (${newId("srun")}, ${id}, ${slot}, 'PLANNED', ${perRun.toString()})
                                 ON CONFLICT (schedule_id, planned_at) DO NOTHING RETURNING id`;
              if (ins.length === 0) throw new Error("slot already recorded"); // rolls back the reservation
              return true;
            })
            .catch((e: Error) =>
              e.message === "slot already recorded" ? null : Promise.reject(e),
            );
          if (ok === null) continue;
          if (ok) {
            created.push(slot);
            continue;
          }
          const [cur] = await sql<{ runs_created: number; max_runs: number }[]>`
            SELECT runs_created, max_runs FROM schedules WHERE id = ${id}`;
          const reason =
            cur && cur.runs_created >= cur.max_runs ? "MAX_RUNS_REACHED" : "BUDGET_EXHAUSTED";
          await sql`INSERT INTO schedule_runs (id, schedule_id, planned_at, status, reason)
                    VALUES (${newId("srun")}, ${id}, ${slot}, 'SKIPPED', ${reason})
                    ON CONFLICT (schedule_id, planned_at) DO NOTHING`;
          await sql`UPDATE schedules SET status = ${reason === "MAX_RUNS_REACHED" ? "COMPLETED" : "PAUSED"},
                                         status_reason = ${reason}, updated_at = now()
                     WHERE id = ${id} AND status = 'ACTIVE'`;
          break;
        }
        if (s.end_at !== null && now >= Number(s.end_at))
          await sql`UPDATE schedules SET status = 'COMPLETED', status_reason = 'END_REACHED', updated_at = now()
                     WHERE id = ${id} AND status = 'ACTIVE'`;
      }
      // Quote every planned run that has no quote yet (including one a crash left behind), but only while
      // the schedule is still active: status is re-read here, inside the lock.
      const [cur] = await sql<{ status: string }[]>`SELECT status FROM schedules WHERE id = ${id}`;
      if (cur?.status !== "ACTIVE") return { created, view: await scheduleView(id, t.orgId) };
      const pending = await sql<{ id: string; planned_at: string; reserved: string }[]>`
        SELECT id, planned_at::text, reserved::text FROM schedule_runs
         WHERE schedule_id = ${id} AND status = 'PLANNED' AND quote_id IS NULL ORDER BY planned_at`;
      for (const r of pending) {
        try {
          const intent = withSlot(s.intent, Number(r.planned_at));
          const { quoteId } = await createQuoteV2(ctx, t, intent, `${correlationId}:${r.id}`);
          await sql`UPDATE schedule_runs SET status = 'QUOTED', quote_id = ${quoteId}
                     WHERE id = ${r.id} AND quote_id IS NULL`;
        } catch (e) {
          const code = e instanceof FedoraError ? e.code : "INTERNAL_ERROR";
          await sql.begin(async (tx) => {
            await tx`UPDATE schedule_runs SET status = 'FAILED', reason = ${code} WHERE id = ${r.id}`;
            await tx`UPDATE schedules SET reserved = reserved - ${r.reserved}, status = 'PAUSED',
                                          status_reason = ${`QUOTE_REFUSED: ${code}`}, updated_at = now()
                      WHERE id = ${id}`;
          });
          if (!(e instanceof FedoraError)) throw e;
        }
      }
      return { created, view: await scheduleView(id, t.orgId) };
    } finally {
      await lockConn`SELECT pg_advisory_unlock(hashtext(${`schedule:${id}`}))`.catch(() => {});
      lockConn.release();
    }
  }

  app.post(
    "/schedules/:id/tick",
    {
      schema: {
        tags: ["operations-v2"],
        summary:
          "Run the scheduler for one schedule now (idempotent; duplicates and restarts are safe)",
        params: idParam("sch"),
        response: errorsV2(401, 403, 404),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "quotes:create", "customer");
      const r = await tickSchedule(t, (req.params as { id: string }).id, req.id);
      return { ...r.view, newSlots: r.created };
    },
  );

  // ------------------------------------------------------------------ workflows

  app.post(
    "/workflows",
    {
      schema: {
        tags: ["operations-v2"],
        summary: "Register an immutable workflow definition (a DAG of approved service steps)",
        description:
          "Refused (W-01) with every structural problem: a cycle, an unknown dependency, a binding from a step " +
          "that is not a dependency, too many steps, too much depth or fan-out, or an invalid step intent.",
        body: { type: "object" },
        response: errorsV2(400, 401, 403),
      },
    },
    async (req, reply) => {
      const t = await requireTenant(sql, req, "quotes:create", "customer");
      const d = req.body as WorkflowDefinition;
      if (d?.type !== "fedora.workflow" || d.schemaVersion !== "1.0" || !Array.isArray(d.steps))
        throw new FedoraError("VALIDATION_FAILED", "not a fedora.workflow 1.0 definition");
      const { issues, order } = workflowIssues(d);
      for (const s of d.steps) {
        const probe = {
          type: "fedora.intent",
          schemaVersion: "2.0",
          categoryId: s.categoryId,
          requiredCapabilities: [s.capability],
          ...(s.requiredProfileId ? { requiredProfileId: s.requiredProfileId } : {}),
          input: s.input,
          dataClass: "public",
          maxTotalBaseUnits: s.maxTotalBaseUnits,
          maxDurationSeconds: s.maxDurationSeconds,
          mandateId: `0x${"00".repeat(32)}`,
          ...(s.review ? { review: s.review } : {}),
        };
        for (const i of intentWithoutMandate(probe)) issues.push(`${s.id}: ${i}`);
        for (const b of s.bindings ?? [])
          if (!["text", "json", "csv-rows"].includes(b.as))
            issues.push(`${s.id}: unknown binding ${b.as}`);
      }
      if (issues.length > 0) {
        await audit(sql, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: "workflow.define",
          decision: "DENY",
          reason: "WORKFLOW_INVALID",
          subject: d.name ?? "workflow",
          correlationId: req.id,
          metadata: { issues },
        });
        throw new FedoraError("VALIDATION_FAILED", "invalid workflow", { issues });
      }
      const hash = workflowHashOf(d);
      const id = newId("wf");
      await sql`INSERT INTO workflows (id, org_id, created_by, name, definition, definition_hash)
                VALUES (${id}, ${t.orgId}, ${t.principalId}, ${d.name}, ${sql.json(d as never)}, ${hash})
                ON CONFLICT (org_id, definition_hash) DO NOTHING`;
      const [w] = await sql<
        { id: string }[]
      >`SELECT id FROM workflows WHERE org_id = ${t.orgId} AND definition_hash = ${hash}`;
      return reply.code(201).send({
        workflowId: w!.id,
        definitionHash: hash,
        order,
        worstCaseBaseUnits: workflowWorstCase(d).toString(),
      });
    },
  );

  app.get(
    "/workflows",
    {
      schema: {
        tags: ["operations-v2"],
        summary: "The buyer organization's workflow definitions, newest first",
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { ...paginationQuery },
        },
        response: errorsV2(400, 401, 403),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "quotes:read", "customer");
      const q = req.query as { cursor?: string; limit: number };
      const before = decodeCursor(q.cursor);
      const rows = await sql<
        { id: string; name: string; definition_hash: string; steps: number; created_at: Date }[]
      >`SELECT id, name, definition_hash, jsonb_array_length(definition->'steps') AS steps, created_at
          FROM workflows
         WHERE org_id = ${t.orgId} ${before ? sql`AND id < ${before}` : sql``}
         ORDER BY id DESC LIMIT ${q.limit + 1}`;
      const page = rows.slice(0, q.limit);
      return {
        data: page.map((w) => ({
          workflowId: w.id,
          name: w.name,
          definitionHash: w.definition_hash,
          steps: w.steps,
          createdAt: w.created_at.toISOString(),
        })),
        nextCursor: rows.length > q.limit ? encodeCursor(page.at(-1)!.id) : null,
      };
    },
  );

  interface RunRow {
    id: string;
    workflow_id: string;
    org_id: string;
    mandate_id: string;
    budget: string;
    reserved: string;
    status: string;
    status_reason: string | null;
    definition: WorkflowDefinition;
  }
  interface StepRow {
    step_id: string;
    attempt: number;
    status: string;
    reserved: string;
    quote_id: string | null;
    reason: string | null;
    job_id: string | null;
    job_status: string | null;
    quote_status: string | null;
    quote_expired: boolean | null;
  }

  async function loadRun(id: string, orgId: string) {
    const [r] = await sql<RunRow[]>`
      SELECT r.id, r.workflow_id, r.org_id, r.mandate_id, r.budget::text, r.reserved::text, r.status,
             r.status_reason, w.definition
        FROM workflow_runs r JOIN workflows w ON w.id = r.workflow_id
       WHERE r.id = ${id} AND r.org_id = ${orgId}`;
    if (!r) throw new FedoraError("NOT_FOUND", "workflow run not found");
    const steps = await sql<StepRow[]>`
      SELECT s.step_id, s.attempt, s.status, s.reserved::text, s.quote_id, s.reason, q.job_id,
             j.status AS job_status, q.status AS quote_status, (q.quote_expiry < now()) AS quote_expired
        FROM workflow_steps s LEFT JOIN quotes q ON q.id = s.quote_id LEFT JOIN jobs j ON j.job_id = q.job_id
       WHERE s.run_id = ${id}`;
    return { r, steps };
  }

  async function runView(id: string, orgId: string) {
    const { r, steps } = await loadRun(id, orgId);
    const order = workflowIssues(r.definition).order;
    return {
      runId: r.id,
      workflowId: r.workflow_id,
      status: r.status,
      statusReason: r.status_reason,
      budget: formatBaseUnits(BigInt(r.budget)),
      reserved: formatBaseUnits(BigInt(r.reserved)),
      steps: order.map((sid) => {
        const s = steps.find((x) => x.step_id === sid) as StepRow;
        return {
          stepId: sid,
          status: s.status,
          attempt: s.attempt,
          reserved: formatBaseUnits(BigInt(s.reserved)),
          quoteId: s.quote_id,
          jobId: s.job_id,
          jobStatus: s.job_status,
          reason: s.reason,
        };
      }),
    };
  }

  app.post(
    "/workflows/:id/runs",
    {
      schema: {
        tags: ["operations-v2"],
        summary: "Start a run of a workflow under a mandate and one parent budget",
        description:
          "Refused before anything is quoted or funded (W-01) if the worst case (every step's ceiling, every " +
          "allowed retry) exceeds the budget.",
        params: idParam("wf"),
        body: {
          type: "object",
          additionalProperties: false,
          required: ["mandateId", "budgetBaseUnits"],
          properties: {
            mandateId: { type: "string", pattern: "^0x[0-9a-fA-F]{64}$" },
            budgetBaseUnits: { type: "string", pattern: "^[1-9][0-9]{0,30}$" },
          },
        },
        response: errorsV2(400, 401, 403, 404),
      },
    },
    async (req, reply) => {
      const t = await requireTenant(sql, req, "quotes:create", "customer");
      const { id } = req.params as { id: string };
      const b = req.body as { mandateId: string; budgetBaseUnits: string };
      const [w] = await sql<{ id: string; definition: WorkflowDefinition }[]>`
        SELECT id, definition FROM workflows WHERE id = ${id} AND org_id = ${t.orgId}`;
      if (!w) throw new FedoraError("NOT_FOUND", "workflow not found");
      const worst = workflowWorstCase(w.definition);
      if (worst > BigInt(b.budgetBaseUnits)) {
        await audit(sql, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: "workflow.run",
          decision: "DENY",
          reason: "BUDGET_EXCEEDED",
          subject: id,
          correlationId: req.id,
          metadata: { worstCase: worst.toString(), budget: b.budgetBaseUnits },
        });
        throw new FedoraError("BUDGET_EXCEEDED", "the workflow's worst case exceeds the budget", {
          worstCaseBaseUnits: worst.toString(),
          budgetBaseUnits: b.budgetBaseUnits,
        });
      }
      const [m] =
        await sql`SELECT status FROM mandates WHERE org_id = ${t.orgId} AND mandate_id = ${b.mandateId}`;
      if (!m) throw new FedoraError("NOT_FOUND", "mandate not found");
      if (m.status !== "ACTIVE")
        throw new FedoraError("FORBIDDEN", "the mandate is not active", {
          reasons: [`MANDATE_${m.status}`],
        });
      const runId = newId("wrun");
      await sql.begin(async (tx) => {
        await tx`INSERT INTO workflow_runs (id, workflow_id, org_id, created_by, mandate_id, budget)
                 VALUES (${runId}, ${id}, ${t.orgId}, ${t.principalId}, ${b.mandateId}, ${b.budgetBaseUnits})`;
        for (const s of w.definition.steps)
          await tx`INSERT INTO workflow_steps (run_id, step_id) VALUES (${runId}, ${s.id})`;
        await audit(tx, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: "workflow.run",
          decision: "ALLOW",
          subject: runId,
          correlationId: req.id,
          metadata: { workflowId: id, budget: b.budgetBaseUnits, worstCase: worst.toString() },
        });
      });
      return reply.code(201).send(await runView(runId, t.orgId));
    },
  );

  app.get(
    "/workflow-runs",
    {
      schema: {
        tags: ["operations-v2"],
        summary:
          "The buyer organization's workflow runs, newest first (steps are on GET /workflow-runs/{id})",
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            ...paginationQuery,
            status: { enum: ["RUNNING", "SUCCEEDED", "FAILED", "CANCELLED"] },
            workflowId: { type: "string", pattern: "^wf_[0-9A-HJKMNP-TV-Z]{26}$" },
          },
        },
        response: errorsV2(400, 401, 403),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "quotes:read", "customer");
      const q = req.query as {
        cursor?: string;
        limit: number;
        status?: string;
        workflowId?: string;
      };
      const before = decodeCursor(q.cursor);
      const rows = await sql<
        {
          id: string;
          workflow_id: string;
          name: string;
          status: string;
          status_reason: string | null;
          budget: string;
          reserved: string;
          created_at: Date;
          updated_at: Date;
        }[]
      >`SELECT r.id, r.workflow_id, w.name, r.status, r.status_reason, r.budget::text, r.reserved::text,
               r.created_at, r.updated_at
          FROM workflow_runs r JOIN workflows w ON w.id = r.workflow_id
         WHERE r.org_id = ${t.orgId} ${q.status ? sql`AND r.status = ${q.status}` : sql``}
               ${q.workflowId ? sql`AND r.workflow_id = ${q.workflowId}` : sql``}
               ${before ? sql`AND r.id < ${before}` : sql``}
         ORDER BY r.id DESC LIMIT ${q.limit + 1}`;
      const page = rows.slice(0, q.limit);
      return {
        data: page.map((r) => ({
          runId: r.id,
          workflowId: r.workflow_id,
          workflowName: r.name,
          status: r.status,
          statusReason: r.status_reason,
          budget: formatBaseUnits(BigInt(r.budget)),
          reserved: formatBaseUnits(BigInt(r.reserved)),
          createdAt: r.created_at.toISOString(),
          updatedAt: r.updated_at.toISOString(),
        })),
        nextCursor: rows.length > q.limit ? encodeCursor(page.at(-1)!.id) : null,
      };
    },
  );

  app.get(
    "/workflow-runs/:id",
    {
      schema: {
        tags: ["operations-v2"],
        summary: "A workflow run: steps, quotes, jobs and the budget reserved",
        params: idParam("wrun"),
        response: errorsV2(401, 403, 404),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "quotes:read", "customer");
      return runView((req.params as { id: string }).id, t.orgId);
    },
  );

  /** Reads a verified evidence file of an upstream step's accepted job. */
  async function upstreamFile(runId: string, stepId: string, file: string): Promise<Uint8Array> {
    const [a] = await sql<{ job_id: string; storage_key: string }[]>`
      SELECT j.job_id, a.storage_key
        FROM workflow_steps s JOIN quotes q ON q.id = s.quote_id JOIN jobs j ON j.job_id = q.job_id
        JOIN executions e ON e.job_row_id = j.id AND e.status = 'DELIVERED' AND e.evidence_hash = j.evidence_hash
        JOIN artifacts a ON a.execution_id = e.id AND a.status = 'VERIFIED' AND a.deleted_at IS NULL
       WHERE s.run_id = ${runId} AND s.step_id = ${stepId} AND s.status = 'SUCCEEDED'
         AND j.status = 'COMPLETED' AND a.name = ${file}`;
    if (!a) throw new FedoraError("STATE_CONFLICT", `no verified ${file} from step ${stepId}`);
    const bytes = await ctx.artifacts.get(a.job_id, a.storage_key);
    if (!bytes || bytes.length > 262_144)
      throw new FedoraError(
        "STATE_CONFLICT",
        `${file} from step ${stepId} is unavailable or too large`,
      );
    return bytes;
  }

  /**
   * One pass over a run: settle step states from their jobs, apply each step's failure policy, then quote
   * every step whose dependencies succeeded, reserving its ceiling atomically against the run budget.
   */
  async function advance(t: Tenant, runId: string, correlationId: string) {
    const lockConn = await sql.reserve();
    try {
      await lockConn`SELECT pg_advisory_lock(hashtext(${`workflow:${runId}`}))`;
      const { r, steps } = await loadRun(runId, t.orgId);
      if (r.status !== "RUNNING") return runView(runId, t.orgId);
      const def = r.definition;
      // 1. Step states from jobs and quotes.
      for (const s of steps.filter((x) => x.status === "QUOTED")) {
        const spec = def.steps.find((x) => x.id === s.step_id);
        let failed: string | null = null;
        if (s.job_status === "COMPLETED") {
          await sql`UPDATE workflow_steps SET status = 'SUCCEEDED', updated_at = now()
                     WHERE run_id = ${runId} AND step_id = ${s.step_id} AND status = 'QUOTED'`;
          continue;
        }
        if (s.job_status === "REJECTED" || s.job_status === "EXPIRED")
          failed = `JOB_${s.job_status}`;
        else if (!s.job_status && (s.quote_status === "DECLINED" || s.quote_expired))
          failed = "QUOTE_NOT_FUNDED";
        if (!failed) continue;
        // The reservation stays consumed (gross accounting); a retry reserves again.
        if (spec?.failurePolicy === "retry-once" && s.attempt === 1)
          await sql`UPDATE workflow_steps SET status = 'PENDING', attempt = 2, quote_id = NULL,
                                              reason = ${`RETRY_AFTER_${failed}`}, updated_at = now()
                     WHERE run_id = ${runId} AND step_id = ${s.step_id}`;
        else {
          await sql`UPDATE workflow_steps SET status = 'FAILED', reason = ${failed}, updated_at = now()
                     WHERE run_id = ${runId} AND step_id = ${s.step_id}`;
          await sql`UPDATE workflow_steps SET status = 'CANCELLED', reason = ${`STOPPED_AFTER_${s.step_id}`},
                                              updated_at = now()
                     WHERE run_id = ${runId} AND status = 'PENDING'`;
          await sql`UPDATE workflow_runs SET status = 'FAILED', status_reason = ${`${s.step_id}: ${failed}`},
                                             updated_at = now() WHERE id = ${runId}`;
          return runView(runId, t.orgId);
        }
      }
      // 2. Quote every ready step.
      const now = await loadRun(runId, t.orgId);
      const state = new Map(now.steps.map((s) => [s.step_id, s.status]));
      for (const spec of def.steps) {
        if (state.get(spec.id) !== "PENDING") continue;
        if (!spec.dependsOn.every((d) => state.get(d) === "SUCCEEDED")) continue;
        let input = spec.input;
        try {
          for (const b of spec.bindings ?? []) {
            const text = new TextDecoder("utf-8", { fatal: true }).decode(
              await upstreamFile(runId, b.fromStep, b.file),
            );
            const value =
              b.as === "text" ? text : b.as === "json" ? JSON.parse(text) : csvRows(text);
            input = setPath(input, b.path, value);
          }
        } catch (e) {
          await sql`UPDATE workflow_steps SET status = 'FAILED', reason = 'BINDING_FAILED', updated_at = now()
                     WHERE run_id = ${runId} AND step_id = ${spec.id}`;
          await sql`UPDATE workflow_runs SET status = 'FAILED',
                                             status_reason = ${`${spec.id}: ${(e as Error).message}`.slice(0, 500)},
                                             updated_at = now() WHERE id = ${runId}`;
          return runView(runId, t.orgId);
        }
        const ceiling = BigInt(spec.maxTotalBaseUnits);
        const [reserved] = await sql`
          UPDATE workflow_runs SET reserved = reserved + ${ceiling.toString()}, updated_at = now()
           WHERE id = ${runId} AND status = 'RUNNING' AND reserved + ${ceiling.toString()} <= budget RETURNING id`;
        if (!reserved) {
          await sql`UPDATE workflow_steps SET status = 'CANCELLED', reason = 'BUDGET_EXHAUSTED', updated_at = now()
                     WHERE run_id = ${runId} AND status = 'PENDING'`;
          await sql`UPDATE workflow_runs SET status = 'FAILED', status_reason = 'BUDGET_EXHAUSTED',
                                             updated_at = now() WHERE id = ${runId}`;
          return runView(runId, t.orgId);
        }
        const intent: Intent = {
          type: "fedora.intent",
          schemaVersion: "2.0",
          categoryId: spec.categoryId,
          requiredCapabilities: [spec.capability],
          ...(spec.requiredProfileId ? { requiredProfileId: spec.requiredProfileId } : {}),
          input: input as Intent["input"],
          acceptance: {},
          dataClass: "public",
          maxTotalBaseUnits: spec.maxTotalBaseUnits,
          maxDurationSeconds: spec.maxDurationSeconds,
          mandateId: r.mandate_id as Intent["mandateId"],
          ...(spec.review ? { review: spec.review as Intent["review"] } : {}),
        } as Intent;
        try {
          const { quoteId } = await createQuoteV2(ctx, t, intent, `${correlationId}:${spec.id}`);
          await sql`UPDATE workflow_steps SET status = 'QUOTED', quote_id = ${quoteId},
                                              reserved = reserved + ${ceiling.toString()}, updated_at = now()
                     WHERE run_id = ${runId} AND step_id = ${spec.id}`;
        } catch (e) {
          await sql`UPDATE workflow_runs SET reserved = reserved - ${ceiling.toString()}, status = 'FAILED',
                                             status_reason = ${`${spec.id}: ${e instanceof FedoraError ? e.code : "INTERNAL_ERROR"}`},
                                             updated_at = now() WHERE id = ${runId}`;
          await sql`UPDATE workflow_steps SET status = 'FAILED',
                                              reason = ${e instanceof FedoraError ? e.code : "INTERNAL_ERROR"}, updated_at = now()
                     WHERE run_id = ${runId} AND step_id = ${spec.id}`;
          if (!(e instanceof FedoraError)) throw e;
          return runView(runId, t.orgId);
        }
      }
      // 3. Done when every step succeeded.
      const after = await loadRun(runId, t.orgId);
      if (after.steps.every((s) => s.status === "SUCCEEDED"))
        await sql`UPDATE workflow_runs SET status = 'SUCCEEDED', updated_at = now()
                   WHERE id = ${runId} AND status = 'RUNNING'`;
      return runView(runId, t.orgId);
    } finally {
      await lockConn`SELECT pg_advisory_unlock(hashtext(${`workflow:${runId}`}))`.catch(() => {});
      lockConn.release();
    }
  }

  app.post(
    "/workflow-runs/:id/advance",
    {
      schema: {
        tags: ["operations-v2"],
        summary: "Advance a workflow run (idempotent): settle finished steps, quote ready ones",
        params: idParam("wrun"),
        response: errorsV2(401, 403, 404, 409),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "quotes:create", "customer");
      return advance(t, (req.params as { id: string }).id, req.id);
    },
  );

  // ------------------------------------------------------------------ funding requests

  app.get(
    "/funding-requests",
    {
      schema: {
        tags: ["operations-v2"],
        summary:
          "Signed quotes from schedules and workflows that the buyer's signer has not funded",
        description:
          "For the buyer's runner. Only quotes of ACTIVE schedules and RUNNING workflow runs are listed: a " +
          "paused or cancelled schedule, or a failed or cancelled run, funds nothing more. A quote leaves this " +
          "list as soon as its job exists (funded on chain and indexed, or reported): a runner reconciles " +
          "against the job before any funding attempt (W-02).",
        response: errorsV2(401, 403),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "jobs:prepare", "customer");
      const rows = await sql<
        {
          source: string;
          source_id: string;
          quote_id: string;
          job_id: string;
          mandate_id: string;
          total: string;
        }[]
      >`SELECT 'schedule' AS source, r.id AS source_id, q.id AS quote_id, q.job_id,
               q.agreement->>'mandateId' AS mandate_id,
               (q.worker_fee + q.evaluator_fee + q.platform_fee)::text AS total
          FROM schedule_runs r JOIN schedules s ON s.id = r.schedule_id JOIN quotes q ON q.id = r.quote_id
         WHERE s.org_id = ${t.orgId} AND s.status = 'ACTIVE' AND q.status = 'SIGNED' AND q.quote_expiry > now()
           AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.job_id = q.job_id)
        UNION ALL
        SELECT 'workflow', w.run_id || ':' || w.step_id, q.id, q.job_id, q.agreement->>'mandateId',
               (q.worker_fee + q.evaluator_fee + q.platform_fee)::text
          FROM workflow_steps w JOIN workflow_runs r ON r.id = w.run_id JOIN quotes q ON q.id = w.quote_id
         WHERE r.org_id = ${t.orgId} AND r.status = 'RUNNING' AND w.status = 'QUOTED' AND q.status = 'SIGNED'
           AND q.quote_expiry > now()
           AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.job_id = q.job_id)
        ORDER BY 3`;
      return {
        data: rows.map((x) => ({
          source: x.source,
          sourceId: x.source_id,
          quoteId: x.quote_id,
          jobId: x.job_id,
          mandateId: x.mandate_id,
          totalBaseUnits: x.total,
        })),
      };
    },
  );
}
