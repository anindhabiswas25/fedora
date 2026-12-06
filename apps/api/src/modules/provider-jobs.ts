import { createHash, randomBytes } from "node:crypto";
import { canonicalize, FedoraError, sha256Label, ulid } from "@fedora/domain";
import {
  deliveryTypedData,
  evidenceHash,
  isCanonicalSignature,
  jobEscrowAbi,
  recoverTypedDataSigner,
} from "@fedora/qday";
import {
  type EvidenceManifest,
  type EvidenceManifestV2,
  evidenceSemanticIssues,
  evidenceV2SemanticIssues,
  validate,
} from "@fedora/schemas";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { encodeFunctionData, type Hex } from "viem";
import type { AppContext } from "../app.ts";
import {
  ALLOWED_MEDIA_TYPES,
  artifactNameIssue,
  MAX_ARTIFACT_BYTES,
  MAX_ARTIFACTS_PER_ATTEMPT,
  storageKey,
} from "../artifacts.ts";
import { audit, outbox } from "../audit.ts";
import { requireTenant, type Tenant } from "../auth.ts";
import type { Db } from "../db.ts";
import { JOB_COLUMNS, type JobRow, jobAgreementAny } from "../jobs/store.ts";
import { errors, ref, signature65 } from "../schemas.ts";

/**
 * Provider job channel (PRD §16, Step 5). Outbound polling is the P0 path: Fedora never calls a provider
 * server. A provider leases one dispatched job at a time per job; the lease returns a job-scoped
 * credential (the lease token, stored hashed) that every later call for that attempt must present in
 * the `Fedora-Lease` header. Leases never overlap; an expired lease is abandoned and the job may be
 * leased again within the attempt bound, while the delivery deadline leaves time to run.
 */
export interface ExecutionRow {
  id: string;
  job_row_id: string;
  provider_org_id: string;
  attempt_no: number;
  attempt_id: string;
  lease_until: Date;
  status: "LEASED" | "ACKED" | "DELIVERED" | "REFUSED" | "ABANDONED";
  evidence_hash: string | null;
}

/** A lease is not offered when less than this remains before the delivery deadline. */
const MIN_REMAINING_SECONDS = 30;

const hashToken = (t: string) => createHash("sha256").update(t).digest();

const jobIdParams = {
  type: "object",
  additionalProperties: false,
  required: ["jobId"],
  properties: { jobId: ref.bytes32 },
} as const;

const leaseHeader = {
  type: "object",
  required: ["fedora-lease"],
  properties: { "fedora-lease": { type: "string", minLength: 20, maxLength: 100 } },
} as const;

/**
 * Provider execution routes. Registered twice: under /v1 for v1 jobs (unchanged behavior) and under /v2 for
 * v2 jobs of any category. Lease, ack, refuse and artifact upload are the same; lease returns only jobs of its
 * own version, and delivery validates the evidence manifest version the job was agreed under.
 */
export async function providerJobRoutes(
  app: FastifyInstance,
  ctx: AppContext,
  version: "1.0" | "2.0" = "1.0",
) {
  const { sql, config } = ctx;

  /** Resolves the caller's active attempt for a job from the lease token. */
  const withLease = async (
    db: Db,
    req: FastifyRequest,
    t: Tenant,
    allowed: ExecutionRow["status"][],
  ): Promise<{ job: JobRow; exec: ExecutionRow }> => {
    const { jobId } = req.params as { jobId: string };
    const token = req.headers["fedora-lease"] as string;
    const [job] = await db<JobRow[]>`
      SELECT ${db.unsafe(JOB_COLUMNS)} FROM jobs WHERE job_id = ${jobId.toLowerCase()} AND provider_org_id = ${t.orgId}`;
    if (!job) throw new FedoraError("NOT_FOUND", "job not found");
    const [exec] = await db<ExecutionRow[]>`
      SELECT id, job_row_id, provider_org_id, attempt_no, attempt_id, lease_until, status, evidence_hash
        FROM executions WHERE job_row_id = ${job.id} AND lease_token_hash = ${hashToken(token)} FOR UPDATE`;
    if (!exec)
      throw new FedoraError("FORBIDDEN", "lease token does not match an attempt for this job");
    if (!allowed.includes(exec.status)) {
      throw new FedoraError("STATE_CONFLICT", `attempt is ${exec.status}`, { status: exec.status });
    }
    if (
      (exec.status === "LEASED" || exec.status === "ACKED") &&
      exec.lease_until.getTime() <= ctx.now() * 1000
    ) {
      await db`UPDATE executions SET status = 'ABANDONED' WHERE id = ${exec.id}`;
      throw new FedoraError("STATE_CONFLICT", "lease expired; lease the job again", {
        status: "ABANDONED",
      });
    }
    if (job.status !== "FUNDED" || job.dispatch !== "DISPATCHED") {
      throw new FedoraError("STATE_CONFLICT", "job is not open for delivery", {
        status: job.status,
        dispatch: job.dispatch,
      });
    }
    return { job, exec };
  };

  app.post(
    "/provider/jobs/lease",
    {
      schema: {
        tags: ["execution"],
        summary: "Lease the next dispatched job (outbound polling)",
        description:
          "Returns 204 when nothing is ready. The response carries the agreement snapshot, the approved target " +
          "and a job-scoped lease token (shown once). Verify FUNDED and the terms on chain before running.",
        response: errors(401, 403),
      },
    },
    async (req, reply) => {
      const t = await requireTenant(sql, req, "provider:jobs", "provider");
      const now = ctx.now();
      const leased = await sql.begin(async (tx) => {
        await tx`UPDATE executions SET status = 'ABANDONED'
                  WHERE provider_org_id = ${t.orgId} AND status IN ('LEASED', 'ACKED') AND lease_until <= ${new Date(now * 1000)}`;
        const [job] = await tx<(JobRow & { attempts: number })[]>`
          SELECT ${tx.unsafe(JOB_COLUMNS)},
                 (SELECT count(*)::int FROM executions e WHERE e.job_row_id = jobs.id) AS attempts
            FROM jobs
           WHERE provider_org_id = ${t.orgId} AND status = 'FUNDED' AND dispatch = 'DISPATCHED'
             AND (SELECT q.schema_version FROM quotes q WHERE q.id = jobs.quote_id) = ${version}
             AND delivery_deadline > ${now + MIN_REMAINING_SECONDS}
             AND NOT EXISTS (SELECT 1 FROM executions e WHERE e.job_row_id = jobs.id
                               AND e.status IN ('LEASED', 'ACKED', 'DELIVERED', 'REFUSED'))
             AND (SELECT count(*) FROM executions e WHERE e.job_row_id = jobs.id) < ${config.maxAttempts}
           ORDER BY funded_block, id LIMIT 1 FOR UPDATE SKIP LOCKED`;
        if (!job) return null;
        const token = randomBytes(32).toString("base64url");
        const attemptId = `attempt_${ulid()}`;
        const leaseUntil = Math.min(now + config.leaseSeconds, Number(job.delivery_deadline));
        await tx`INSERT INTO executions (id, job_row_id, provider_org_id, attempt_no, attempt_id, lease_token_hash,
                                         lease_until, status)
                 VALUES (${`exec_${ulid()}`}, ${job.id}, ${t.orgId}, ${job.attempts + 1}, ${attemptId},
                         ${hashToken(token)}, ${new Date(leaseUntil * 1000)}, 'LEASED')`;
        await audit(tx, {
          orgId: t.orgId,
          actorId: t.principalId,
          action: "job.lease",
          decision: "ALLOW",
          subject: job.job_id,
          correlationId: req.id,
          metadata: { attemptId, attemptNo: job.attempts + 1 },
        });
        const agreement = await jobAgreementAny(tx, job.id);
        const [target] = await tx<{ base_url: string; revision: string }[]>`
          SELECT t.base_url, t.revision FROM quotes q JOIN targets t ON t.id = q.target_id AND t.org_id = q.org_id
           WHERE q.id = ${job.quote_id}`;
        return {
          jobId: job.job_id,
          attemptId,
          attemptNo: job.attempts + 1,
          leaseToken: token,
          leaseExpiresAt: new Date(leaseUntil * 1000).toISOString(),
          deliveryDeadline: Number(job.delivery_deadline),
          termsHash: job.terms_hash,
          agreement,
          target: { baseUrl: target?.base_url ?? null, revision: target?.revision ?? null },
          chain: { chainId: config.chainId, escrow: config.escrow },
        };
      });
      if (!leased) return reply.code(204).send();
      return leased;
    },
  );

  app.post(
    "/provider/jobs/:jobId/ack",
    {
      schema: {
        tags: ["execution"],
        summary: "Acknowledge (and extend) the lease after verifying funding on chain",
        params: jobIdParams,
        headers: leaseHeader,
        response: errors(401, 403, 404, 409),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "provider:jobs", "provider");
      return sql.begin(async (tx) => {
        const { job, exec } = await withLease(tx, req, t, ["LEASED", "ACKED"]);
        const until = Math.min(ctx.now() + config.leaseSeconds, Number(job.delivery_deadline));
        await tx`UPDATE executions SET status = 'ACKED', acked_at = coalesce(acked_at, now()),
                                       lease_until = ${new Date(until * 1000)} WHERE id = ${exec.id}`;
        if (exec.status === "LEASED") {
          await outbox(tx, {
            orgId: job.org_id,
            type: "job.acknowledged",
            payload: { jobId: job.job_id, attemptId: exec.attempt_id },
            correlationId: req.id,
          });
        }
        return {
          jobId: job.job_id,
          attemptId: exec.attempt_id,
          leaseExpiresAt: new Date(until * 1000).toISOString(),
        };
      });
    },
  );

  app.post(
    "/provider/jobs/:jobId/refuse",
    {
      schema: {
        tags: ["execution"],
        summary:
          "Refuse a leased job (no work done). The job is not re-offered; it expires into a refund.",
        params: jobIdParams,
        headers: leaseHeader,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["reasons"],
          properties: {
            reasons: {
              type: "array",
              minItems: 1,
              maxItems: 10,
              items: { type: "string", pattern: "^[A-Z][A-Z0-9_]{1,63}$" },
            },
          },
        },
        response: errors(400, 401, 403, 404, 409),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "provider:jobs", "provider");
      const { reasons } = req.body as { reasons: string[] };
      return sql.begin(async (tx) => {
        const { job, exec } = await withLease(tx, req, t, ["LEASED", "ACKED"]);
        await tx`UPDATE executions SET status = 'REFUSED', refusal = ${reasons} WHERE id = ${exec.id}`;
        await audit(tx, {
          orgId: job.org_id,
          actorId: t.principalId,
          action: "job.refused",
          decision: "INFO",
          reason: reasons.join(","),
          subject: job.job_id,
          correlationId: req.id,
          metadata: { attemptId: exec.attempt_id },
        });
        return { jobId: job.job_id, attemptId: exec.attempt_id, status: "REFUSED" };
      });
    },
  );

  app.post(
    "/provider/jobs/:jobId/artifacts",
    {
      schema: {
        tags: ["execution"],
        summary: "Declare evidence files and get presigned upload URLs",
        description:
          `Each file: name, SHA-256 of the exact bytes, byte length (≤ ${MAX_ARTIFACT_BYTES}) and media type ` +
          `(${[...ALLOWED_MEDIA_TYPES].join(", ")}). Upload with PUT to the returned URL before it expires. ` +
          "Archives and executables are refused.",
        params: jobIdParams,
        headers: leaseHeader,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["files"],
          properties: {
            files: {
              type: "array",
              minItems: 1,
              maxItems: MAX_ARTIFACTS_PER_ATTEMPT,
              items: {
                type: "object",
                additionalProperties: false,
                required: ["name", "sha256", "bytes", "mediaType"],
                properties: {
                  name: { type: "string", maxLength: 63 },
                  sha256: ref.sha256Label,
                  bytes: { type: "integer", minimum: 0, maximum: MAX_ARTIFACT_BYTES },
                  mediaType: { type: "string", maxLength: 100 },
                },
              },
            },
          },
        },
        response: errors(400, 401, 403, 404, 409, 422),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "provider:jobs", "provider");
      const { files } = req.body as {
        files: { name: string; sha256: string; bytes: number; mediaType: string }[];
      };
      const issues = files.flatMap((f) => {
        const n = artifactNameIssue(f.name);
        return [
          ...(n ? [`${f.name}: ${n}`] : []),
          ...(ALLOWED_MEDIA_TYPES.has(f.mediaType) ? [] : [`${f.name}: REFUSED_MEDIA_TYPE`]),
        ];
      });
      if (new Set(files.map((f) => f.name)).size !== files.length) issues.push("DUPLICATE_NAME");
      if (issues.length > 0) {
        throw new FedoraError("VALIDATION_FAILED", "artifact declaration refused", { issues });
      }
      return sql.begin(async (tx) => {
        const { job, exec } = await withLease(tx, req, t, ["ACKED"]);
        const [others] = await tx<{ n: number }[]>`
          SELECT count(*)::int AS n FROM artifacts WHERE execution_id = ${exec.id}
             AND name <> ALL(${files.map((f) => f.name)})`;
        const n = others?.n ?? 0;
        if (n + files.length > MAX_ARTIFACTS_PER_ATTEMPT) {
          throw new FedoraError("VALIDATION_FAILED", "too many artifacts for one attempt");
        }
        const exp = ctx.now() + config.presignTtlSeconds;
        const out = [];
        for (const f of files) {
          const key = storageKey(job.job_id, exec.attempt_id, f.name);
          const [row] = await tx<{ id: string; status: string; sha256: string; bytes: number }[]>`
            INSERT INTO artifacts (job_row_id, execution_id, name, media_type, sha256, bytes, storage_key, status)
            VALUES (${job.id}, ${exec.id}, ${f.name}, ${f.mediaType}, ${f.sha256}, ${f.bytes}, ${key}, 'PENDING_UPLOAD')
            ON CONFLICT (execution_id, name) DO UPDATE
               SET media_type = EXCLUDED.media_type, sha256 = EXCLUDED.sha256, bytes = EXCLUDED.bytes
             WHERE artifacts.status = 'PENDING_UPLOAD'
            RETURNING id::text, status, sha256, bytes`;
          if (!row) {
            throw new FedoraError(
              "STATE_CONFLICT",
              `${f.name} was already uploaded with other content`,
            );
          }
          const token = ctx.artifacts.presign({
            op: "put",
            artifactId: row.id,
            jobId: job.job_id,
            key,
            principalId: t.principalId,
            exp,
          });
          out.push({
            name: f.name,
            method: "PUT",
            uploadUrl: `${config.publicBaseUrl}/v1/artifacts/${token}`,
            expiresAt: new Date(exp * 1000).toISOString(),
            status: row.status,
          });
        }
        return { jobId: job.job_id, attemptId: exec.attempt_id, files: out };
      });
    },
  );

  app.post(
    "/provider/jobs/:jobId/delivery",
    {
      schema: {
        tags: ["execution"],
        summary: "Register the evidence manifest; returns evidenceHash and the submit transaction",
        description:
          "Every file in the manifest must already be uploaded and verified for this attempt, and every required " +
          "artifact must be present. Then call JobEscrow.submit(jobId, evidenceHash) from the provider address " +
          "before the delivery deadline. An optional EIP-712 Delivery signature is verified and recorded.",
        params: jobIdParams,
        headers: leaseHeader,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["manifest"],
          properties: { manifest: { type: "object" }, deliverySignature: signature65 },
        },
        response: errors(400, 401, 403, 404, 409, 422),
      },
    },
    async (req) => {
      const t = await requireTenant(sql, req, "provider:jobs", "provider");
      const body = req.body as { manifest: unknown; deliverySignature?: Hex };
      const parsed =
        version === "1.0"
          ? validate("evidence-manifest", body.manifest)
          : validate("v2/evidence-manifest", body.manifest);
      if (!parsed.ok) {
        throw new FedoraError("VALIDATION_FAILED", "evidence manifest does not match the schema", {
          issues: parsed.issues,
        });
      }
      const m = parsed.value as EvidenceManifest | EvidenceManifestV2;
      const semantic =
        m.schemaVersion === "1.0" ? evidenceSemanticIssues(m) : evidenceV2SemanticIssues(m);
      if (semantic.length > 0) {
        throw new FedoraError("VALIDATION_FAILED", "evidence manifest is inconsistent", {
          issues: semantic,
        });
      }
      return sql.begin(async (tx) => {
        const { job, exec } = await withLease(tx, req, t, ["ACKED"]);
        const agreement = await jobAgreementAny(tx, job.id);
        if (agreement.schemaVersion !== version) {
          throw new FedoraError(
            "STATE_CONFLICT",
            `this job was agreed under schema ${agreement.schemaVersion}; deliver on /v${agreement.schemaVersion[0]}`,
          );
        }
        if (ctx.now() >= Number(job.delivery_deadline)) {
          throw new FedoraError("DEADLINE_EXPIRED", "the delivery deadline has passed");
        }
        const problems: string[] = [];
        if (m.jobId.toLowerCase() !== job.job_id) problems.push("jobId");
        if (m.termsHash.toLowerCase() !== job.terms_hash) problems.push("termsHash");
        if (m.attemptId !== exec.attempt_id) problems.push("attemptId");
        if (agreement.schemaVersion === "2.0" && m.schemaVersion === "2.0") {
          // The manifest must pin the same service version, profile version and input as the agreement.
          if (m.serviceVersionHash.toLowerCase() !== agreement.serviceVersionHash.toLowerCase())
            problems.push("serviceVersionHash");
          if (
            m.profile.id !== agreement.profile.id ||
            m.profile.version !== agreement.profile.version ||
            m.profile.hash.toLowerCase() !== agreement.profile.hash.toLowerCase()
          )
            problems.push("profile");
          if (m.inputHash !== sha256Label(canonicalize(agreement.input)))
            problems.push("inputHash");
        }
        const stored = await tx<
          { name: string; sha256: string; bytes: number; media_type: string; status: string }[]
        >`
          SELECT name, sha256, bytes, media_type, status FROM artifacts WHERE execution_id = ${exec.id}`;
        const byName = new Map(stored.map((a) => [a.name, a]));
        for (const f of m.files) {
          const a = byName.get(f.name);
          if (!a || a.status !== "VERIFIED") problems.push(`${f.name}: not uploaded`);
          else if (a.sha256 !== f.sha256 || a.bytes !== f.bytes)
            problems.push(`${f.name}: hash or size differs`);
          else if (f.mediaType && f.mediaType !== a.media_type)
            problems.push(`${f.name}: media type differs`);
        }
        for (const name of agreement.requiredArtifacts) {
          if (!m.files.some((f) => f.name === name))
            problems.push(`${name}: required artifact missing`);
        }
        if (problems.length > 0) {
          throw new FedoraError(
            "EVIDENCE_MISMATCH",
            "delivery does not match the uploaded evidence",
            {
              problems,
            },
          );
        }
        const eh = evidenceHash(m);
        if (body.deliverySignature) {
          const typed = deliveryTypedData(config.chainId, config.escrow, {
            jobId: job.job_id as Hex,
            termsHash: job.terms_hash as Hex,
            evidenceHash: eh,
          });
          const ok =
            isCanonicalSignature(body.deliverySignature) &&
            (
              await recoverTypedDataSigner(typed, body.deliverySignature).catch(() => null)
            )?.toLowerCase() === agreement.provider.toLowerCase();
          if (!ok)
            throw new FedoraError(
              "VALIDATION_FAILED",
              "delivery signature is not from the provider",
            );
        }
        await tx`UPDATE executions SET status = 'DELIVERED', delivered_at = now(), evidence_hash = ${eh},
                                       manifest = ${tx.json(m as never)}, manifest_jcs = ${canonicalize(m)},
                                       delivery_signature = ${body.deliverySignature ?? null}
                  WHERE id = ${exec.id}`;
        await outbox(tx, {
          orgId: job.org_id,
          type: "job.artifact_ready",
          payload: {
            jobId: job.job_id,
            attemptId: exec.attempt_id,
            evidenceHash: eh,
            files: m.files.length,
          },
          correlationId: req.id,
        });
        return {
          jobId: job.job_id,
          attemptId: exec.attempt_id,
          evidenceHash: eh,
          submit: {
            chainId: config.chainId,
            to: config.escrow,
            data: encodeFunctionData({
              abi: jobEscrowAbi,
              functionName: "submit",
              args: [job.job_id as Hex, eh],
            }),
            value: "0",
            description: "Commit the evidence hash (JobEscrow.submit), from the provider address",
          },
        };
      });
    },
  );
}
