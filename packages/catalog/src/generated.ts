/**
 * The generated capability catalog (plan Step 16; PRD v2 §28 "generated capability catalog"). It is a
 * pure function of the reviewed code (CATEGORY_CATALOG, REVIEWED_PROFILES) and one registry snapshot taken
 * from a running stack with `scripts/catalog-snapshot.sql`. Nothing here asserts a status: the label is
 * the code seed or the registry's recorded status, whichever is further along, and both are shown.
 */
import type { CatalogStatusValue } from "@fedora/domain";
import { CATEGORY_CATALOG, REVIEWED_PROFILES } from "./index.ts";

export interface RegistrySnapshot {
  type: "fedora.registry-snapshot";
  schemaVersion: "1.0";
  takenAt: string;
  chainIds: number[];
  categories: {
    categoryId: string;
    status: CatalogStatusValue;
    evidence: string | null;
    updatedAt: string;
  }[];
  profiles: {
    profileId: string;
    version: string;
    hash: string;
    status: CatalogStatusValue;
    evidence: string | null;
  }[];
  services: {
    categoryId: string;
    status: string;
    schemaVersion: string;
    runtimeTier: string | null;
    operator: string;
    version: string;
    serviceVersionHash: string;
    publishedAt: string;
  }[];
  jobs: {
    categoryId: string;
    status: string;
    count: number;
    lastFinalTx: string | null;
    lastFinalAt: number | null;
  }[];
}

const RANK: Record<CatalogStatusValue, number> = {
  suspended: -1,
  planned: 0,
  implemented: 1,
  tested_local: 2,
  tested_aevum: 3,
  active_testnet: 4,
  approved_pilot: 5,
};

export interface CatalogRow {
  categoryId: string;
  displayName: string;
  capabilities: string[];
  profiles: string[];
  planStep: number;
  codeStatus: CatalogStatusValue;
  codeEvidence: string | null;
  registryStatus: CatalogStatusValue | null;
  registryEvidence: string | null;
  /** The PRD label: PLANNED, IMPLEMENTED, TESTED_LOCAL, TESTED_AEVUM, ACTIVE_TESTNET, SUSPENDED. */
  label: string;
  liveServices: number;
  settledOnChain: {
    completed: number;
    rejected: number;
    expired: number;
    lastFinalTx: string | null;
  };
  missingGates: string[];
}

/** Gates every category still lacks before any real-money or production claim (AGENTS.md). */
const GLOBAL_GATES = [
  "independent security audit",
  "legal review",
  "independent external provider",
];

/** Category-specific reasons a status stops where it does, from the ADRs. */
const NOTES: Record<string, string> = {
  "software.code": "not hireable until gVisor and a host security review (ADR-011)",
  "research.report": "settles only on a human reviewer's signature (ADR-012)",
  "documents.extract": "uncertain fields escalate to a human reviewer (ADR-012)",
  "content.generate": "settles only on a human reviewer's signature (ADR-012)",
  "operations.workflow":
    "the workflow engine is a platform feature, not a hireable category (ADR-014)",
  "enterprise.private": "runs only through a customer gateway (ADR-016)",
};

export function catalogRows(snapshot: RegistrySnapshot | null): CatalogRow[] {
  return CATEGORY_CATALOG.map((e) => {
    const id = e.definition.categoryId;
    const reg = snapshot?.categories.find((c) => c.categoryId === id) ?? null;
    const codeStatus = e.initialStatus;
    const registryStatus = reg?.status ?? null;
    const effective =
      registryStatus === "suspended"
        ? "suspended"
        : registryStatus && RANK[registryStatus] > RANK[codeStatus]
          ? registryStatus
          : codeStatus;
    const jobs = (snapshot?.jobs ?? []).filter((j) => j.categoryId === id);
    const n = (s: string) => jobs.find((j) => j.status === s)?.count ?? 0;
    const last = jobs
      .filter((j) => j.lastFinalTx && j.lastFinalAt)
      .sort((a, b) => (b.lastFinalAt ?? 0) - (a.lastFinalAt ?? 0))[0];
    const liveServices = (snapshot?.services ?? []).filter(
      (s) => s.categoryId === id && s.status === "ACTIVE",
    ).length;
    const profiles = REVIEWED_PROFILES.filter((p) =>
      (p.plugin.descriptor.categoryIds as readonly string[]).includes(id),
    ).map((p) => `${p.plugin.descriptor.profileId}@${p.plugin.descriptor.version}`);
    const missingGates: string[] = [];
    if (RANK[effective] < RANK.tested_local) missingGates.push("local end-to-end evidence");
    if (RANK[effective] < RANK.tested_aevum) missingGates.push("Aevum run");
    if (RANK[effective] < RANK.active_testnet) missingGates.push("testnet activation");
    missingGates.push(...GLOBAL_GATES);
    if (NOTES[id]) missingGates.push(NOTES[id]);
    return {
      categoryId: id,
      displayName: e.definition.displayName,
      capabilities: e.definition.capabilities.map((c) => c.capabilityId),
      profiles,
      planStep: e.planStep,
      codeStatus,
      codeEvidence: e.initialEvidence ?? null,
      registryStatus,
      registryEvidence: reg?.evidence ?? null,
      label: effective.toUpperCase(),
      liveServices,
      settledOnChain: {
        completed: n("COMPLETED"),
        rejected: n("REJECTED"),
        expired: n("EXPIRED"),
        lastFinalTx: last?.lastFinalTx ?? null,
      },
      missingGates,
    };
  });
}

export function renderCapabilityCatalog(snapshot: RegistrySnapshot | null): string {
  const rows = catalogRows(snapshot);
  const esc = (x: string) => x.replaceAll("|", "\\|");
  const count = (l: string) => rows.filter((r) => r.label === l).length;
  const labels = [
    "ACTIVE_TESTNET",
    "TESTED_AEVUM",
    "TESTED_LOCAL",
    "IMPLEMENTED",
    "PLANNED",
    "SUSPENDED",
  ];
  const out = [
    "# Fedora capability catalog (generated)",
    "",
    "Generated by `node packages/catalog/src/generate.ts` from the reviewed code (`packages/catalog`) and the",
    snapshot
      ? `registry snapshot \`docs/release-evidence/aevum-registry-snapshot.json\` (taken ${snapshot.takenAt}, chain ${snapshot.chainIds.join(", ") || "none"}).`
      : "code seeds only (no registry snapshot).",
    "Do not edit by hand; `packages/catalog/test/generated.test.ts` fails when this file is out of date.",
    "",
    "A label comes from recorded evidence only: the code seed (local evidence reviewed with the code) or the",
    "live registry status (moved by a catalog operator citing a release report), whichever is further along.",
    "`ACTIVE_TESTNET` is testnet only: tokens have no value, and nothing here is production availability.",
    "",
    `Summary: ${labels
      .map((l) => [l, count(l)] as const)
      .filter(([, n]) => n > 0)
      .map(([l, n]) => `${l} ${n}`)
      .join(", ")}.`,
    "",
    "| Category | Label | Code seed | Aevum registry | Profiles | Live services | Settled on Aevum (C/R/E) | Last final tx |",
    "|---|---|---|---|---|---|---|---|",
  ];
  for (const r of rows) {
    const s = r.settledOnChain;
    out.push(
      `| \`${r.categoryId}\` | **${r.label}** | ${r.codeStatus} | ${r.registryStatus ?? "—"} | ${r.profiles.join(", ") || "—"} | ${r.liveServices} | ${s.completed}/${s.rejected}/${s.expired} | ${s.lastFinalTx ? `\`${s.lastFinalTx}\`` : "—"} |`,
    );
  }
  out.push("", "## Evidence and missing gates", "");
  for (const r of rows) {
    out.push(
      `### \`${r.categoryId}\` (${esc(r.displayName)}): ${r.label}`,
      "",
      `- Capabilities: ${r.capabilities.map((c) => `\`${c}\``).join(", ")}`,
      `- Built in plan step ${r.planStep}`,
      `- Code evidence: ${r.codeEvidence ? esc(r.codeEvidence) : "none (a catalog entry is not a functioning service)"}`,
      `- Registry evidence: ${r.registryEvidence ? esc(r.registryEvidence) : "none"}`,
      `- Missing gates: ${r.missingGates.join("; ")}`,
      "",
    );
  }
  return `${out.join("\n").trimEnd()}\n`;
}
