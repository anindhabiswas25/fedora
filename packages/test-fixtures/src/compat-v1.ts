/**
 * The v1 compatibility fingerprint (PRD v2 §26 step 2, test G-01).
 *
 * The horizontal platform (PRD v2) must not change anything a funded v1 job, a deployed contract or an
 * existing client depends on. This module computes a fingerprint of those things; the frozen copy lives in
 * `compat/v1-baseline.json` and `test/compat-v1.test.ts` compares the two.
 *
 *   node packages/test-fixtures/src/compat-v1.ts --write   # only for a reviewed, ADR-backed v1 change
 *
 * Never rewrite the baseline to make a failing change pass: v2 work goes into new schemas, new routes and
 * new modules, beside v1.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { canonicalize, sha256Label } from "@fedora/domain";
import {
  FEDORA_DOMAIN_NAME,
  FEDORA_DOMAIN_VERSION,
  fedoraTypes,
  fedoraVaultAbi,
  jobEscrowAbi,
  vaultFactoryAbi,
} from "@fedora/qday";
import { keccak256, toBytes } from "viem";

const root = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");

/** The frozen v1 JSON Schemas (`packages/schemas/json`). v2 schemas live elsewhere. */
export const V1_SCHEMA_FILES = [
  "agreement",
  "common",
  "error",
  "event",
  "evidence-manifest",
  "quote-request",
  "service-manifest",
  "verdict",
] as const;

/** EIP-712 type string, as `encodeType` builds it (the structs reference no other struct). */
function typeString(name: keyof typeof fedoraTypes): string {
  return `${name}(${fedoraTypes[name].map((f) => `${f.type} ${f.name}`).join(",")})`;
}

/** The method and path of every operation in `docs/openapi.yaml`. */
export function openApiRoutes(yaml = read("docs/openapi.yaml")): string[] {
  const routes: string[] = [];
  let path: string | null = null;
  for (const line of yaml.split("\n")) {
    const p = /^ {2}(\/\S+):\s*$/.exec(line);
    if (p) {
      path = p[1] ?? null;
      continue;
    }
    if (/^\S/.test(line)) path = null;
    const m = /^ {4}(get|post|put|patch|delete):\s*$/.exec(line);
    if (path && m) routes.push(`${(m[1] ?? "").toUpperCase()} ${path}`);
  }
  return routes.sort();
}

export function computeV1Fingerprint() {
  const schemas = Object.fromEntries(
    V1_SCHEMA_FILES.map((name) => [
      name,
      sha256Label(canonicalize(JSON.parse(read(`packages/schemas/json/${name}.schema.json`)))),
    ]),
  );
  const names = ["Quote", "Verdict", "Delivery"] as const;
  const eip712 = {
    domain: { name: FEDORA_DOMAIN_NAME, version: FEDORA_DOMAIN_VERSION },
    typeStrings: Object.fromEntries(names.map((n) => [n, typeString(n)])),
    typeHashes: Object.fromEntries(names.map((n) => [n, keccak256(toBytes(typeString(n)))])),
  };
  const abis = {
    JobEscrow: sha256Label(canonicalize(jobEscrowAbi)),
    VaultFactory: sha256Label(canonicalize(vaultFactoryAbi)),
    FedoraVault: sha256Label(canonicalize(fedoraVaultAbi)),
  };
  const goldenVectors = sha256Label(
    canonicalize(JSON.parse(read("packages/test-fixtures/typed-data-vectors/vectors.json"))),
  );
  return {
    type: "fedora.compat-baseline",
    description:
      "Frozen v1 surface: schemas, EIP-712 types, contract ABIs, golden vectors and /v1 routes. See AGENTS.md.",
    schemas,
    eip712,
    abis,
    goldenVectors,
    routes: openApiRoutes(),
  };
}

/**
 * Python's `json.dumps(obj, sort_keys=True)`, which `scripts/write-deployment-manifest.py` used for the
 * `abiSha256` recorded for each deployed contract. ABIs are ASCII, so JSON string escaping agrees.
 */
export function pythonJsonDumps(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return `[${value.map(pythonJsonDumps).join(", ")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}: ${pythonJsonDumps(v)}`).join(", ")}}`;
  }
  return JSON.stringify(value);
}

export const BASELINE_PATH = new URL("../compat/v1-baseline.json", import.meta.url);

if (import.meta.url === `file://${process.argv[1]}` && process.argv.includes("--write")) {
  writeFileSync(BASELINE_PATH, `${JSON.stringify(computeV1Fingerprint(), null, 2)}\n`);
  console.log(`wrote ${BASELINE_PATH.pathname}`);
}
