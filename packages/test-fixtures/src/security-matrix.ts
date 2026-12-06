/**
 * Cross-category security suite (plan Step 16; PRD v2 §23 and the SEC/B/E rows of §28): every abuse case
 * of the matrix, mapped to the tests that exercise it. `test/security-matrix.test.ts` fails if a named
 * test no longer exists, and if `docs/release-evidence/security-matrix.md` is not this table rendered.
 *
 * `covered` means a test asserts the mandatory behavior. `partial` means a test covers part of it and the
 * note says what is missing. `gap` means nothing tests it yet. A row is never marked covered on the
 * strength of design text or a PRD.
 */
export interface TestRef {
  file: string;
  /** Exact `describe(...)` or `it(...)` title in that file. */
  name: string;
}

export interface MatrixRow {
  id: string;
  threat: string;
  required: string;
  status: "covered" | "partial" | "gap";
  tests: TestRef[];
  note?: string;
}

const INT = "apps/orchestrator/test-integration";
const t = (file: string, name: string): TestRef => ({ file, name });

export const SECURITY_MATRIX: MatrixRow[] = [
  {
    id: "§23-1",
    threat: "Provider publishes an unrecognized capability",
    required: "Reject activation until schema and profile are reviewed; list draft only",
    status: "covered",
    tests: [
      t(
        "apps/api/test-integration/registry-v2.test.ts",
        "G-03: unknown category or mismatched profile/schema is rejected explicitly",
      ),
      t(
        "apps/api/test-integration/registry-v2.test.ts",
        "stays unhireable while its category or profile is only planned (M-02)",
      ),
    ],
  },
  {
    id: "§23-2",
    threat: "Provider changes model or runtime secretly",
    required: "Declaration vs attestation; drift checks; requalification; suspend new jobs",
    status: "partial",
    tests: [
      t(
        "apps/evaluator/test/evaluator.test.ts",
        "is signed, version-bound, expiring, and separates declared from observed claims",
      ),
      t(
        "apps/evaluator/test-integration/settlement.test.ts",
        "T-EV03: drift → INCONCLUSIVE → bounded retry → expiry",
      ),
      t(
        `${INT}/e2e-network.test.ts`,
        "lacking the profile, declaring a conflict, at capacity or suspended: refused with the reason",
      ),
    ],
    note: "No automatic requalification trigger on model drift; a provider's runtime is declared, not attested, except the gateway's attestation profile.",
  },
  {
    id: "§23-3",
    threat: "Profile updated during an active job",
    required: "The job keeps its frozen version; a signature for another version is refused",
    status: "covered",
    tests: [
      t(
        `${INT}/e2e-v2.test.ts`,
        "quotes an AgreementV2 pinned to the exact profile version; the SDK signs it",
      ),
      t(
        "apps/evaluator/test/plugin-path.test.ts",
        "sends v1 agreements to the unchanged v1 evaluator and v2 ones to the exact plugin",
      ),
      t(
        "apps/api/test-integration/registry-v2.test.ts",
        "is idempotent and refuses a changed definition (categories are immutable)",
      ),
    ],
  },
  {
    id: "§23-4 / SEC-01",
    threat: "Agent injects instructions through a manifest, document or request",
    required: "Treated as data; deterministic authorization denies the forbidden tool or transfer",
    status: "covered",
    tests: [
      t(
        "packages/agent/test/planner-v2.test.ts",
        "SEC-01: prompt injection asking for an unauthorized payment or tool is blocked outside the model",
      ),
      t(
        "packages/agent/test/guardrails.test.ts",
        "AI-T01: malformed or injected intent is blocked",
      ),
      t("packages/agent/test/guardrails.test.ts", "an injected provider name changes nothing"),
      t(
        `${INT}/e2e-ai-layer.test.ts`,
        "offers exactly the scoped buyer tools: never fund_job, shell or fetch",
      ),
    ],
  },
  {
    id: "§23-5 / SEC-02",
    threat: "Unauthorized domain or private IP (SSRF, redirect, DNS rebinding)",
    required: "Allowlist, DNS, rebinding, redirect and egress checks before connecting",
    status: "covered",
    tests: [
      t("packages/netguard/test/netguard.test.ts", "redirects and DNS rebinding (T-SEC03)"),
      t(
        "categories/software-browser/test/host.test.ts",
        "blocks other origins and cross-origin redirects; refuses private targets unless allowed",
      ),
      t(
        "categories/data-retrieve/test/cross-impl.test.ts",
        "the reference retriever is SSRF-safe (the source URL comes from the buyer)",
      ),
    ],
  },
  {
    id: "§23-6",
    threat: "A provider-hosted server misuses inputs",
    required:
      "Data minimization; public or synthetic data only at first; no unverifiable runtime claim",
    status: "partial",
    tests: [
      t(
        "packages/agent/test/planner-v2.test.ts",
        "an input the buyer never approved is refused (no data exfiltration by reference)",
      ),
      t(
        `${INT}/e2e-gateway.test.ts`,
        "a public service cannot declare a private runtime (it would skip endpoint verification)",
      ),
      t(
        `${INT}/e2e-gateway.test.ts`,
        "an approved private job: aggregates and a signed receipt leave; the names never do; it settles",
      ),
    ],
    note: "What a provider does with public inputs after delivery cannot be verified; only the gateway keeps confidential data in the customer's network.",
  },
  {
    id: "§23-7 / SEC-05",
    threat: "Malicious file, archive or oversized output",
    required: "Size, type and path checks; quarantine; no unsafe parsing",
    status: "covered",
    tests: [
      t(
        `${INT}/hardening.test.ts`,
        "T-SEC06: hostile evidence uploads are refused before anything is stored",
      ),
      t("packages/test-fixtures/test/schemas.test.ts", "rejects path-like artifact names (SEC-06)"),
    ],
  },
  {
    id: "§23-8",
    threat: "Worker sends fake or stale evidence",
    required: "Verify commitment, identity, job binding and the independent profile",
    status: "covered",
    tests: [
      t(
        "apps/evaluator/test-integration/settlement.test.ts",
        "rejects bytes that differ from the on-chain commitment (integrity)",
      ),
      t(`${INT}/e2e-deterministic.test.ts`, "a stale record is rejected on chain (STALE_DATA)"),
      t(
        "apps/evaluator/test/plugin-path.test.ts",
        "refuses records a faulty plugin or host could get wrong",
      ),
    ],
  },
  {
    id: "§23-9",
    threat: "LLM judges agree but are wrong",
    required: "Gold tests, deterministic checks and human review; no automatic truth claim",
    status: "covered",
    tests: [
      t("apps/evaluator/test/evaluator.test.ts", "T-EV04: evaluator calibration on gold cases"),
      t(`${INT}/e2e-review.test.ts`, "H-01: no settlement on unreviewed subjective work"),
    ],
    note: "No LLM signs a verdict: subjective categories settle only on a human reviewer's signature (ADR-012).",
  },
  {
    id: "§23-10 / SEC-03",
    threat: "Evaluator colludes with the provider",
    required: "Conflict checks, independent operators, audit, appeal and a future quorum policy",
    status: "partial",
    tests: [
      t(`${INT}/e2e-network.test.ts`, "SEC-03: a provider cannot approve or be its own evaluator"),
      t(
        `${INT}/e2e-network.test.ts`,
        "E-04: conflicted or unavailable evaluators are excluded before funding",
      ),
      t(`${INT}/e2e-review.test.ts`, "the provider's own wallet cannot be approved as reviewer"),
    ],
    note: "No M-of-N quorum; conflicts hidden behind unrelated people and keys are not detected (ADR-017).",
  },
  {
    id: "§23-11",
    threat: "Buyer refuses a valid delivery",
    required: "Agreed evaluator and appeal terms, not unilateral confiscation",
    status: "covered",
    tests: [
      t(
        "apps/evaluator/test-integration/dispute-escrow.test.ts",
        "only the losing party disputes, once; the mandate agent and strangers cannot",
      ),
      t(
        "apps/evaluator/test-integration/dispute-escrow.test.ts",
        "provider appeal: a REJECT disputed by the provider is resolved ACCEPT by the arbitrator",
      ),
    ],
    note: "Dispute escrow v2 is tested on contracts only and not wired into the platform (ADR-006).",
  },
  {
    id: "§23-12 / H-01",
    threat: "Human reviewer absent",
    required: "Escalate or expire per terms; no unbounded escrow or silent approval",
    status: "covered",
    tests: [
      t(
        `${INT}/e2e-review.test.ts`,
        "a grounded report nobody reviews is never paid: expiry refunds the vault; a late decision is refused",
      ),
    ],
  },
  {
    id: "§23-13",
    threat: "Changing target or data source",
    required: "Pinned snapshots and retry rules; uncertainty, not fraud, by default",
    status: "covered",
    tests: [
      t(
        "apps/evaluator/test-integration/settlement.test.ts",
        "keeps a drifted job off-chain and lets it expire into a full refund",
      ),
    ],
  },
  {
    id: "§23-14",
    threat: "Provider fails or the quote expires",
    required: "No unauthorized alternative; re-quote under the remaining budget",
    status: "covered",
    tests: [
      t(
        `${INT}/e2e-gateway.test.ts`,
        "an offline gateway: no fallback to any other provider; the job expires and the vault is refunded",
      ),
      t(
        "apps/api/test-integration/control-plane.test.ts",
        "an expired quote cannot be signed or funded, and reads as EXPIRED",
      ),
      t(
        "packages/agent/test/planner-v2.test.ts",
        "AI-T: no silent substitution, limits and reviewer from policy",
      ),
    ],
  },
  {
    id: "§23-15",
    threat: "Duplicate dispatch or callback",
    required: "Idempotency and compare-and-set; reconcile external side effects",
    status: "covered",
    tests: [
      t(
        `${INT}/e2e.test.ts`,
        "API-T02: duplicates and replays never double-dispatch or double-pay",
      ),
      t(
        `${INT}/chaos.test.ts`,
        "T-OP01: consumers killed mid-job recover without duplicate settlement",
      ),
    ],
  },
  {
    id: "§23-16",
    threat: "Chain reorg or RPC outage",
    required: "Stop risky dispatch; reconcile canonical funds; never duplicate a transaction",
    status: "covered",
    tests: [
      t(`${INT}/e2e.test.ts`, "reorg: dispatch stops when canonical funding disappears"),
      t(`${INT}/hardening.test.ts`, "T-OP02: a stale RPC never makes a job funded early"),
      t(
        `${INT}/e2e.test.ts`,
        "matches every funding, payout and refund, including an expiry and a reorged job",
      ),
    ],
  },
  {
    id: "§23-17",
    threat: "Agent tries spending across categories",
    required: "Same vault caps; one service's approval implies nothing for another category",
    status: "covered",
    tests: [
      t(
        `${INT}/e2e-deterministic.test.ts`,
        "a mandate approving compute.batch cannot buy data.retrieve, at the API or on chain",
      ),
      t(
        `${INT}/e2e-deterministic.test.ts`,
        "one gross cap covers both categories: a compute job leaves too little for a retrieve job",
      ),
    ],
  },
  {
    id: "§23-18 / W-01",
    threat: "Workflow has a cycle or excessive fan-out",
    required: "Reject the graph; bound depth and aggregate allocation",
    status: "covered",
    tests: [
      t(
        `${INT}/e2e-operations.test.ts`,
        "W-01: invalid graphs and budgets are denied before anything is quoted or funded",
      ),
      t(
        "apps/api/test/operations.test.ts",
        "unknown dependencies, foreign bindings, depth and fan-out are refused",
      ),
    ],
  },
  {
    id: "§23-19",
    threat: "A workflow step fails after earlier paid work",
    required:
      "Keep completed obligations; stop or review the next step; refund only eligible amounts",
    status: "covered",
    tests: [
      t(
        `${INT}/e2e-operations.test.ts`,
        "keeps the paid step settled, stops the run, and refunds only what the failed step's terms allow",
      ),
    ],
    note: "The failed step's reservation stays consumed under gross budget accounting (ADR-014).",
  },
  {
    id: "§23-20 / S-01",
    threat: "Scheduled job duplicates after a restart",
    required: "Unique planned-run key and a mandate re-check",
    status: "covered",
    tests: [
      t(
        `${INT}/e2e-operations.test.ts`,
        "S-01: one run per planned slot, through duplicate events and a restart",
      ),
    ],
  },
  {
    id: "§23-21 / L-01",
    threat: "A lease's last unit used concurrently",
    required: "Atomic reservation; no oversubscription or double billing",
    status: "covered",
    tests: [t(`${INT}/e2e-network.test.ts`, "L-01: a lease's last unit is reserved exactly once")],
  },
  {
    id: "SEC-04",
    threat: "Credential compromise and revocation",
    required: "Caps respected; new actions blocked",
    status: "covered",
    tests: [
      t(
        `${INT}/hardening.test.ts`,
        "T-SEC04: a leaked agent key cannot withdraw or exceed the mandate; revocation works",
      ),
    ],
  },
  {
    id: "E-01",
    threat: "Cross-tenant access to a private service or evidence",
    required: "Deny without disclosure",
    status: "covered",
    tests: [
      t(
        `${INT}/hardening.test.ts`,
        "T-SEC01: cross-tenant job and artifact reads are 404 and audited",
      ),
      t(
        `${INT}/e2e-enterprise.test.ts`,
        "E-01: a private service is invisible to tenants without access",
      ),
    ],
  },
  {
    id: "E-03",
    threat: "Private evidence exported to a public endpoint",
    required: "Block; keep the privacy policy",
    status: "covered",
    tests: [
      t(`${INT}/e2e-enterprise.test.ts`, "E-03: private evidence never goes to a public endpoint"),
    ],
  },
  {
    id: "B-07",
    threat: "On-chain claims and balances disagree with the platform",
    required:
      "Conservation and beneficiary equality; audit export matches every transfer and claim",
    status: "covered",
    tests: [
      t(`${INT}/hardening.test.ts`, "release gate: platform accounting matches the chain"),
      t(`${INT}/e2e.test.ts`, "a database that disagrees with the chain is caught, job by job"),
      t(
        `${INT}/e2e-data-transform.test.ts`,
        "matches every transfer and claim; the reject refunds the vault and pays the evaluator",
      ),
    ],
  },
  {
    id: "OPS-01",
    threat: "Secrets or confidential data in telemetry",
    required: "Redacted structured logs and traces; no raw secrets or prompts",
    status: "covered",
    tests: [
      t(
        "packages/telemetry/test/telemetry.test.ts",
        "drops a secret or free text placed under an allowed key",
      ),
      t(`${INT}/e2e.test.ts`, "no span carries a bearer token, a client secret or a private key"),
    ],
  },
];

/** The matrix as Markdown, for `docs/release-evidence/security-matrix.md`. */
export function renderSecurityMatrix(rows: MatrixRow[] = SECURITY_MATRIX): string {
  const n = (s: MatrixRow["status"]) => rows.filter((r) => r.status === s).length;
  const esc = (x: string) => x.replaceAll("|", "\\|");
  const out = [
    "# Cross-category security matrix",
    "",
    "Generated from `packages/test-fixtures/src/security-matrix.ts`; checked by",
    "`packages/test-fixtures/test/security-matrix.test.ts` (every named test must exist). Do not edit by hand:",
    "run `node packages/test-fixtures/src/security-matrix-render.ts`.",
    "",
    `Rows: ${rows.length}. Covered: ${n("covered")}. Partial: ${n("partial")}. Gap: ${n("gap")}.`,
    "",
    "| Row | Threat | Required behavior | Status | Tests | Note |",
    "|---|---|---|---|---|---|",
  ];
  for (const r of rows) {
    const tests = r.tests.map((x) => `\`${x.file}\`: ${esc(x.name)}`).join("<br>") || "none";
    out.push(
      `| ${r.id} | ${esc(r.threat)} | ${esc(r.required)} | ${r.status} | ${tests} | ${esc(r.note ?? "")} |`,
    );
  }
  return `${out.join("\n")}\n`;
}
