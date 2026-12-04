// Fedora external provider example. Depends only on the public HTTP API and viem.
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { keccak256, recoverTypedDataAddress, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const API = process.env.FEDORA_API ?? "http://127.0.0.1:8080";
const ORIGIN = required("PROVIDER_ORIGIN");
const LISTEN_PORT = Number(process.env.LISTEN_PORT ?? 47011);
const PRICE = process.env.PRICE_BASE_UNITS ?? "1600000";
const STATE_FILE = new URL("./provider-state.json", import.meta.url);
const account = privateKeyToAccount(required("PROVIDER_PRIVATE_KEY"));
const ONCE = process.argv.includes("--onboard-only");

function required(name) {
  const v = process.env[name];
  if (!v) throw new Error(`set ${name}`);
  return v;
}
const log = (...a) => console.log(new Date().toISOString(), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- RFC 8785 (JCS) and commitments
// Integers, strings, booleans, null, arrays and objects are all these documents use. JSON.stringify
// already produces JCS output for strings and for integers in the safe range.
function jcs(v) {
  if (v === null || typeof v === "boolean" || typeof v === "string") return JSON.stringify(v);
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v)) throw new Error("only safe integers are expected");
    return JSON.stringify(v);
  }
  if (Array.isArray(v)) return `[${v.map(jcs).join(",")}]`;
  const keys = Object.keys(v).sort(); // UTF-16 code-unit order, as RFC 8785 requires
  return `{${keys.map((k) => `${JSON.stringify(k)}:${jcs(v[k])}`).join(",")}}`;
}
const commit = (doc) => keccak256(toBytes(jcs(doc)));

// ---------------------------------------------------------------- HTTP
let token = null;
async function api(method, path, body) {
  const headers = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (method === "POST" && token) headers["idempotency-key"] = randomUUID();
  const res = await fetch(`${API}/v1${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = res.status === 204 ? null : await res.json();
  if (!res.ok) {
    const err = new Error(`${method} ${path} -> ${res.status} ${json?.code}: ${json?.message}`);
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return json;
}

// ---------------------------------------------------------------- challenge endpoint
const challenges = new Map();
const server = createServer((req, res) => {
  const m = /^\/\.well-known\/fedora-challenge\/([A-Za-z0-9_]+)$/.exec(req.url ?? "");
  const t = m && challenges.get(m[1]);
  if (!t) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": "text/plain" }).end(t);
});
await new Promise((r) => server.listen(LISTEN_PORT, "127.0.0.1", r));
log(`challenge endpoint listening on 127.0.0.1:${LISTEN_PORT} for ${ORIGIN}`);

// ---------------------------------------------------------------- onboarding
let state = {};
try {
  state = JSON.parse(readFileSync(STATE_FILE, "utf8"));
} catch {}
const save = () => writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));

async function signIn() {
  const ch = await api("POST", "/auth/wallet/challenge", { address: account.address });
  const signature = await account.signMessage({ message: ch.message });
  const s = await api("POST", "/auth/wallet/verify", { challengeId: ch.challengeId, signature });
  token = s.token;
  log(`signed in as ${s.address}`);
}

async function onboard() {
  const me = await api("GET", "/me");
  if (!me.memberships.some((m) => m.kind === "provider")) {
    const org = await api("POST", "/organizations", {
      name: "External Example Provider",
      kind: "provider",
    });
    log(`created provider organization ${org.id}`);
  }
  if (!state.providerId) {
    state.providerId = (
      await api("POST", "/providers", { displayName: "External Example Provider" })
    ).id;
    save();
    log(`registered provider ${state.providerId}`);
  }
  if (!state.endpointVerified) {
    const ch = await api("POST", `/providers/${state.providerId}/challenge`, {
      endpoint: `${ORIGIN}/jobs`,
    });
    challenges.set(ch.challengeId, ch.token);
    await api("POST", `/providers/${state.providerId}/challenge/${ch.challengeId}/verify`);
    state.endpointVerified = true;
    save();
    log(`endpoint ${ORIGIN} verified`);
  }
  if (!state.serviceId) {
    state.serviceId = (
      await api("POST", "/services", { slug: "external-api-check", capability: "api_validation" })
    ).id;
    save();
    log(`created service ${state.serviceId}`);
  }
  if (!state.serviceVersionId) {
    const manifest = {
      type: "fedora.service-manifest",
      schemaVersion: "1.0",
      serviceId: state.serviceId,
      version: "1.0.0",
      providerId: state.providerId,
      capability: "api_validation",
      endpoint: `${ORIGIN}/jobs`,
      inputSchemaRef: `sha256:${"0".repeat(63)}1`,
      outputSchemaRef: `sha256:${"0".repeat(63)}2`,
      evaluationProfile: "api-replay-v1",
      runtimeTier: "external",
      payoutAddress: account.address,
      priceBaseUnits: PRICE,
      maxRuntimeSeconds: 120,
      maxConcurrency: 2,
      dataClassMax: "public",
      retentionDays: 7,
      trainingOnCustomerData: false,
      modelConfigDeclared: null,
    };
    const hash = commit(manifest);
    const signature = await account.signMessage({ message: { raw: hash } });
    const v = await api("POST", `/services/${state.serviceId}/versions`, { manifest, signature });
    if (v.serviceVersionHash !== hash)
      throw new Error(`platform hashed the manifest differently: ${v.serviceVersionHash}`);
    state.serviceVersionId = v.id;
    state.serviceVersionHash = hash;
    save();
    log(`published manifest ${v.id} (${hash}); platform hash matches ours`);
  }
  if (!state.qualificationId) {
    state.qualificationId = (
      await api("POST", `/service-versions/${state.serviceVersionId}/qualifications`)
    ).id;
    save();
    log(`qualification requested: ${state.qualificationId}`);
  }
  if (!state.published) {
    for (;;) {
      const q = await api("GET", `/qualifications/${state.qualificationId}`);
      if (q.status === "QUALIFIED") break;
      if (q.status === "FAILED") throw new Error("qualification failed");
      await sleep(2000);
    }
    await api("POST", `/service-versions/${state.serviceVersionId}/publish`);
    state.published = true;
    save();
    log(`service version ${state.serviceVersionId} is ACTIVE`);
  }
}

// ---------------------------------------------------------------- quoting
const UINTS = [
  "workerFee",
  "evaluatorFee",
  "platformFee",
  "quoteExpiry",
  "deliveryDeadline",
  "reviewDeadline",
];

async function signPending() {
  const { data } = await api("GET", "/provider/quotes?limit=10");
  for (const q of data) {
    const a = q.agreement;
    const problems = [];
    if (a.provider.toLowerCase() !== account.address.toLowerCase()) problems.push("not my address");
    if (a.price.worker !== PRICE) problems.push(`price ${a.price.worker} != ${PRICE}`);
    if (a.serviceVersionHash !== state.serviceVersionHash) problems.push("unknown service version");
    if (a.quoteExpiry <= Math.floor(Date.now() / 1000)) problems.push("expired");
    if (commit(a) !== q.termsHash) problems.push("termsHash does not match the agreement");
    const msg = q.typedData.message;
    if (msg.termsHash !== q.termsHash || msg.jobId !== a.jobId || msg.workerFee !== a.price.worker)
      problems.push("typed data does not match the agreement");
    if (problems.length) {
      log(`declining ${q.quoteId}: ${problems.join("; ")}`);
      await api("POST", `/quotes/${q.quoteId}/decline`);
      continue;
    }
    const message = Object.fromEntries(
      Object.entries(msg).map(([k, v]) => [k, UINTS.includes(k) ? BigInt(v) : v]),
    );
    const typed = {
      domain: q.typedData.domain,
      types: q.typedData.types,
      primaryType: "Quote",
      message,
    };
    const signature = await account.signTypedData(typed);
    if ((await recoverTypedDataAddress({ ...typed, signature })) !== account.address)
      throw new Error("self-check failed");
    await api("POST", `/quotes/${q.quoteId}/signature`, { signature });
    log(`signed quote ${q.quoteId} for job ${a.jobId}`);
  }
}

await signIn();
await onboard();
if (ONCE) {
  server.close();
  process.exit(0);
}
log("polling for quotes");
for (;;) {
  try {
    await signPending();
  } catch (e) {
    if (e.status === 401) await signIn();
    else log(`error: ${e.message}`);
  }
  await sleep(1500);
}
