import { FedoraError, sha256Label } from "@fedora/domain";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { AppContext } from "../app.ts";
import { contentIssue, MAX_ARTIFACT_BYTES } from "../artifacts.ts";
import { audit } from "../audit.ts";
import { requireTenant, type Scope, type Tenant } from "../auth.ts";
import { buildReceipt } from "../jobs/receipt.ts";
import { ensureJobRow, JOB_COLUMNS, type JobRow } from "../jobs/store.ts";
import { decodeCursor, encodeCursor, errors, paginationQuery, ref } from "../schemas.ts";

/**
 * Job status, funding tracking, receipts and evidence access (PRD §17, §22).
 *
 * Funding is confirmed ONLY by the indexer from a canonical JobFunded event at the confirmation depth.
 * `POST /jobs/{jobId}/fund` records a transaction hash for tracking and answers 202; a hash alone never
 * makes a job FUNDED (API-T06). GET routes never trigger payment.
 */
const jobIdParams = {
  type: "object",
  additionalProperties: false,
  required: ["jobId"],
  properties: { jobId: ref.bytes32 },
} as const;

const txHash = { type: "string", pattern: "^0x[0-9a-fA-F]{64}$" } as const;

/** Job routes for one schema version: /v1 serves v1 jobs only, /v2 serves v2 jobs (same money path). */
export async function jobRoutes(
  app: FastifyInstance,
  ctx: AppContext,
  version: "1.0" | "2.0" = "1.0",
) {
  const { sql, config } = ctx;
  const ofVersion = sql`AND EXISTS (SELECT 1 FROM quotes vq WHERE vq.id = jobs.quote_id AND vq.schema_version = ${version})`;

  /** The buyer org and the provider org can see a job; anyone else gets 404. */
  const visibleJob = async (
    req: FastifyRequest,
    scope: Scope,
  ): Promise<{ t: Tenant; job: JobRow }> => {
    const t = await requireTenant(sql, req, scope);
    const { jobId } = req.params as { jobId: string };
    const [job] = await sql<JobRow[]>`
      SELECT ${sql.unsafe(JOB_COLUMNS)} FROM jobs
       WHERE job_id = ${jobId.toLowerCase()} AND (org_id = ${t.orgId} OR provider_org_id = ${t.orgId}) ${ofVersion}`;
    if (!job) throw new FedoraError("NOT_FOUND", "job not found");
    return { t, job };
  };

  const view = async (job: JobRow) => {
    const subs = await sql<{ tx_hash: string; observation: string; created_at: Date }[]>`
      SELECT tx_hash, observation, created_at FROM funding_submissions WHERE job_row_id = ${job.id}
       ORDER BY created_at`;
    const [exec] = await sql<{ attempt_id: string; status: string; attempt_no: number }[]>`
      SELECT attempt_id, status, attempt_no FROM executions WHERE job_row_id = ${job.id}
       ORDER BY attempt_no DESC LIMIT 1`;
    return {
      jobId: job.job_id,
      quoteId: job.quote_id,
      status: job.status,
      dispatch: job.dispatch,
      termsHash: job.terms_hash,
      evidenceHash: job.evidence_hash,
      deliveryDeadline: Number(job.delivery_deadline),
      reviewDeadline: Number(job.review_deadline),
      chain: {
        fundedTx: job.funded_tx,
        fundedBlock: job.funded_block,
        evidenceTx: job.evidence_tx,
        finalTx: job.final_tx,
      },
      latestAttempt: exec
        ? { attemptId: exec.attempt_id, attemptNo: exec.attempt_no, status: exec.status }
        : null,
      reportedFundingTxs: subs.map((s) => ({ txHash: s.tx_hash, observation: s.observation })),
      note:
        job.status === "FUNDING_PENDING"
          ? "Funding is confirmed only from a canonical on-chain JobFunded event at the confirmation depth."
          : undefined,
      updatedAt: job.updated_at.toISOString(),
    };
  };

  app.post(
    "/jobs/:jobId/fund",
    {
      schema: {
        tags: ["execution"],
        summary: "Report a fundJob transaction hash for tracking (202; never marks the job funded)",
        params: jobIdParams,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["txHash"],
          properties: { txHash },
        },
        response: errors(400, 401, 403, 404, 409),
      },
    },
    async (req, reply) => {
      const t = await requireTenant(sql, req, "jobs:fund", "customer");
      const { jobId } = req.params as { jobId: string };
      const { txHash: hash } = req.body as { txHash: string };
      const [q] = await sql<{ id: string; status: string }[]>`
        SELECT id, status FROM quotes WHERE job_id = ${jobId.toLowerCase()} AND org_id = ${t.orgId}
           AND schema_version = ${version}`;
      if (!q) throw new FedoraError("NOT_FOUND", "job not found");
      if (q.status !== "SIGNED")
        throw new FedoraError("STATE_CONFLICT", "quote is not signed", { status: q.status });
      const job = await sql.begin(async (tx) => {
        const row = (await ensureJobRow(tx, jobId)) as JobRow;
        await tx`INSERT INTO funding_submissions (tx_hash, job_row_id, submitted_by)
                 VALUES (${hash.toLowerCase()}, ${row.id}, ${t.principalId}) ON CONFLICT DO NOTHING`;
        await audit(tx, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: "job.fund_reported",
          decision: "INFO",
          subject: row.job_id,
          correlationId: req.id,
          metadata: { txHash: hash.toLowerCase() },
        });
        return row;
      });
      return reply.code(202).send(await view(job));
    },
  );

  app.get(
    "/jobs/:jobId",
    {
      schema: {
        tags: ["execution"],
        summary: "Job status (projection of confirmed chain state)",
        params: jobIdParams,
        response: errors(401, 403, 404),
      },
    },
    async (req) => {
      const { job } = await visibleJob(req, "jobs:read");
      return view(job);
    },
  );

  app.get(
    "/jobs",
    {
      schema: {
        tags: ["execution"],
        summary: "List jobs where the caller's organization is the buyer or the provider",
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            ...paginationQuery,
            status: {
              enum: ["FUNDING_PENDING", "FUNDED", "SUBMITTED", "COMPLETED", "REJECTED", "EXPIRED"],
            },
          },
        },
        response: errors(400, 401, 403),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "jobs:read");
      const q = req.query as { cursor?: string; limit: number; status?: string };
      const after = decodeCursor(q.cursor);
      const rows = await sql<JobRow[]>`
        SELECT ${sql.unsafe(JOB_COLUMNS)} FROM jobs
         WHERE (org_id = ${t.orgId} OR provider_org_id = ${t.orgId}) ${ofVersion}
           ${q.status ? sql`AND status = ${q.status}` : sql``}
           ${after ? sql`AND id < ${after}` : sql``}
         ORDER BY id DESC LIMIT ${q.limit + 1}`;
      const page = rows.slice(0, q.limit);
      return {
        data: await Promise.all(page.map(view)),
        nextCursor: rows.length > q.limit ? encodeCursor(page[page.length - 1]!.id) : null,
      };
    },
  );

  app.get(
    "/jobs/:jobId/receipt",
    {
      schema: {
        tags: ["execution"],
        summary:
          "Commercial receipt: commitments, fees, verdict and subject outcome, claims, tx hashes",
        params: jobIdParams,
        response: errors(401, 403, 404),
      },
    },
    async (req) => {
      const { job } = await visibleJob(req, "jobs:read");
      return buildReceipt(sql, job, {
        chainExplorer: config.chainId === 44005,
        escrow: config.escrow,
      });
    },
  );

  app.get(
    "/jobs/:jobId/artifacts",
    {
      schema: {
        tags: ["execution"],
        summary: "List the verified evidence files of the committed delivery",
        params: jobIdParams,
        response: errors(401, 403, 404),
      },
    },
    async (req) => {
      const { job } = await visibleJob(req, "jobs:read");
      const rows = await sql<
        {
          name: string;
          sha256: string;
          bytes: number;
          media_type: string;
          attempt_id: string;
          deleted_at: Date | null;
        }[]
      >`SELECT a.name, a.sha256, a.bytes, a.media_type, e.attempt_id, a.deleted_at
          FROM artifacts a JOIN executions e ON e.id = a.execution_id
         WHERE a.job_row_id = ${job.id} AND a.status = 'VERIFIED' AND e.status = 'DELIVERED'
         ORDER BY a.name`;
      return {
        jobId: job.job_id,
        evidenceHash: job.evidence_hash,
        files: rows.map((r) => ({
          name: r.name,
          sha256: r.sha256,
          bytes: r.bytes,
          mediaType: r.media_type,
          attemptId: r.attempt_id,
          available: !r.deleted_at,
        })),
      };
    },
  );

  app.get(
    "/jobs/:jobId/artifacts/:name/url",
    {
      schema: {
        tags: ["execution"],
        summary: "Short-lived download URL for one evidence file (access is audited)",
        params: {
          type: "object",
          additionalProperties: false,
          required: ["jobId", "name"],
          properties: {
            jobId: ref.bytes32,
            name: { type: "string", pattern: "^[a-z0-9][a-z0-9._-]{0,62}$" },
          },
        },
        response: errors(401, 403, 404),
      },
    },
    async (req) => {
      const { t, job } = await visibleJob(req, "jobs:read");
      const { name } = req.params as { name: string };
      const [a] = await sql<{ id: string; storage_key: string; deleted_at: Date | null }[]>`
        SELECT a.id::text, a.storage_key, a.deleted_at FROM artifacts a JOIN executions e ON e.id = a.execution_id
         WHERE a.job_row_id = ${job.id} AND a.name = ${name} AND a.status = 'VERIFIED' AND e.status = 'DELIVERED'`;
      if (!a || a.deleted_at) throw new FedoraError("NOT_FOUND", "artifact not available");
      const exp = ctx.now() + config.presignTtlSeconds;
      const token = ctx.artifacts.presign({
        op: "get",
        artifactId: a.id,
        jobId: job.job_id,
        key: a.storage_key,
        principalId: t.principalId,
        exp,
      });
      await audit(sql, {
        orgId: t.orgId,
        actorId: t.principalId,
        action: "artifact.url_issued",
        decision: "ALLOW",
        subject: `${job.job_id}/${name}`,
        correlationId: req.id,
      });
      return {
        url: `${config.publicBaseUrl}/v1/artifacts/${token}`,
        expiresAt: new Date(exp * 1000).toISOString(),
      };
    },
  );

  // Presigned artifact transfer. The token is the capability; it is checked before the body is used.
  await app.register(async (raw) => {
    raw.removeAllContentTypeParsers();
    raw.addContentTypeParser(
      "*",
      { parseAs: "buffer", bodyLimit: MAX_ARTIFACT_BYTES },
      (_r, body, done) => done(null, body),
    );
    const tokenParams = {
      type: "object",
      additionalProperties: false,
      required: ["token"],
      properties: { token: { type: "string", maxLength: 2000 } },
    } as const;

    raw.put(
      "/artifacts/:token",
      {
        config: { public: true },
        schema: {
          tags: ["execution"],
          summary: "Upload one evidence file to a presigned URL",
          security: [],
          params: tokenParams,
          response: errors(400, 403, 404, 409, 413),
        },
      },
      async (req, reply) => {
        const claims = ctx.artifacts.verify(
          (req.params as { token: string }).token,
          "put",
          ctx.now(),
        );
        if (!claims) throw new FedoraError("FORBIDDEN", "upload URL is invalid or expired");
        const body = Buffer.isBuffer(req.body) ? (req.body as Buffer) : Buffer.alloc(0);
        await sql.begin(async (tx) => {
          const [a] = await tx<
            {
              id: string;
              status: string;
              sha256: string;
              bytes: number;
              media_type: string;
              exec_status: string;
            }[]
          >`SELECT a.id::text, a.status, a.sha256, a.bytes, a.media_type, e.status AS exec_status
              FROM artifacts a JOIN executions e ON e.id = a.execution_id
             WHERE a.id = ${claims.artifactId} AND a.storage_key = ${claims.key} FOR UPDATE OF a`;
          if (!a) throw new FedoraError("NOT_FOUND", "artifact not found");
          const actual = sha256Label(body);
          if (a.status === "VERIFIED") {
            if (actual === a.sha256) return; // idempotent re-upload of the same bytes
            throw new FedoraError("STATE_CONFLICT", "artifact already uploaded with other content");
          }
          if (a.exec_status !== "ACKED") {
            throw new FedoraError("STATE_CONFLICT", "attempt is no longer active", {
              status: a.exec_status,
            });
          }
          if (body.length !== a.bytes || actual !== a.sha256) {
            throw new FedoraError(
              "EVIDENCE_MISMATCH",
              "uploaded bytes differ from the declared hash or size",
            );
          }
          const issue = contentIssue(a.media_type, body);
          if (issue)
            throw new FedoraError("VALIDATION_FAILED", "artifact content refused", {
              reason: issue,
            });
          await ctx.artifacts.put(claims.jobId, claims.key, body);
          await tx`UPDATE artifacts SET status = 'VERIFIED', verified_at = now() WHERE id = ${a.id}`;
        });
        return reply.code(204).send();
      },
    );

    raw.get(
      "/artifacts/:token",
      {
        config: { public: true },
        schema: {
          tags: ["execution"],
          summary: "Download one evidence file from a presigned URL",
          security: [],
          params: tokenParams,
          response: errors(403, 404),
        },
      },
      async (req, reply) => {
        const claims = ctx.artifacts.verify(
          (req.params as { token: string }).token,
          "get",
          ctx.now(),
        );
        if (!claims) throw new FedoraError("FORBIDDEN", "download URL is invalid or expired");
        const [a] = await sql<
          { name: string; media_type: string; deleted_at: Date | null; org_id: string }[]
        >`
          SELECT a.name, a.media_type, a.deleted_at, j.org_id FROM artifacts a JOIN jobs j ON j.id = a.job_row_id
           WHERE a.id = ${claims.artifactId} AND a.storage_key = ${claims.key}`;
        if (!a || a.deleted_at) throw new FedoraError("NOT_FOUND", "artifact not available");
        const bytes = await ctx.artifacts.get(claims.jobId, claims.key);
        if (!bytes) throw new FedoraError("NOT_FOUND", "artifact not available");
        await audit(sql, {
          orgId: a.org_id,
          actorId: claims.principalId,
          action: "artifact.downloaded",
          decision: "ALLOW",
          subject: `${claims.jobId}/${a.name}`,
          correlationId: req.id,
        });
        return reply
          .header("content-type", a.media_type)
          .header("content-disposition", `attachment; filename="${a.name}"`)
          .header("x-content-type-options", "nosniff")
          .header("cache-control", "private, no-store")
          .header("content-security-policy", "default-src 'none'; sandbox")
          .send(Buffer.from(bytes));
      },
    );
  });
}
