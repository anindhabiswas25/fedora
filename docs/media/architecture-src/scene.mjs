// Fedora: high-level architecture (Excalidraw element skeleton).
// Turned into docs/media/architecture.png and architecture.excalidraw with Excalidraw's
// convertToExcalidrawElements + exportToBlob (0.18). Open the .excalidraw file at excalidraw.com to edit.
const F = 5; // Excalifont
const INK = "#1e1e1e";

const T = (x, y, text, fontSize = 20, extra = {}) => ({
  type: "text", x, y, text, fontSize, fontFamily: F, strokeColor: INK, ...extra,
});
const box = (id, x, y, w, h, text, fontSize, style, extra = {}) => ({
  id, type: "rectangle", x, y, width: w, height: h, strokeWidth: 2, roughness: 1,
  fillStyle: "solid", roundness: { type: 3 }, ...style,
  label: { text, fontSize, fontFamily: F, strokeColor: INK }, ...extra,
});
const frame = (id, x, y, w, h, title, tw, stroke = "#495057", tx = 24) => [
  { id, type: "rectangle", x, y, width: w, height: h, strokeStyle: "dashed", strokeWidth: 2, roughness: 1,
    strokeColor: stroke, roundness: { type: 3 } },
  box(`${id}-t`, x + tx, y - 22, tw, 44, title, 22, { backgroundColor: "#ffffff", strokeColor: stroke },
    { strokeWidth: 2 }),
];
const arrow = (x, y, points, opts = {}) => ({
  type: "arrow", x, y, points, strokeWidth: 2, roughness: 1, endArrowhead: "arrow", strokeColor: INK,
  ...(opts.label ? { label: { text: opts.label, fontSize: 17, fontFamily: F } } : {}),
  ...(opts.start ? { start: { id: opts.start } } : {}),
  ...(opts.end ? { end: { id: opts.end } } : {}),
  ...(opts.extra ?? {}),
});

// Excalidraw's open-color palette.
const BUYER = { backgroundColor: "#e7f5ff", strokeColor: "#1971c2" };
const CORE = { backgroundColor: "#e6fcf5", strokeColor: "#099268" };
const SVC = { backgroundColor: "#c3fae8", strokeColor: "#087f5b" };
const STORE = { backgroundColor: "#f1f3f5", strokeColor: "#495057" };
const PLUG = { backgroundColor: "#fff9db", strokeColor: "#e67700" };
const CHAIN = { backgroundColor: "#f3f0ff", strokeColor: "#6741d9" };
const PROV = { backgroundColor: "#fff4e6", strokeColor: "#d9480f" };
const EVAL = { backgroundColor: "#fff0f6", strokeColor: "#a61e4d" };

const steps = [
  ["1  Describe", "category schema · policy"],
  ["2  Quote", "provider signs EIP-712 terms"],
  ["3  Authorize", "vault mandate admits it"],
  ["4  Escrow", "funding confirmed on chain"],
  ["5  Deliver", "evidence hash on chain"],
  ["6  Verdict", "signed, per profile"],
  ["7  Settle", "pull claims · receipt"],
];
const SW = 311;
const SG = 40;

export const skeleton = [
  T(40, -40, "fedora_   high-level architecture", 48),
  T(44, 30, "A category-neutral commerce core, profile plugins at the edge, and money on QDay.  Testnet only · unaudited · tUSD8 has no value.", 22, { strokeColor: "#495057" }),

  // Buyers
  ...frame("buyers", 40, 130, 2480, 250, "Buyers · one policy engine for humans and agents", 600, "#1971c2"),
  box("human", 70, 185, 580, 160, "Human buyer\nweb app (landing/, Next.js)\nPrivy sign-in · browser wallet signs", 20, BUYER),
  box("agent", 680, 185, 580, 160, "Buyer agent\nMCP adapter: scoped tools, never fund_job\nClaude intent planner only proposes", 20, BUYER),
  box("dev", 1290, 185, 580, 160, "Developer · CI pipeline\nfedora CLI · typed buyer SDK (TS)\nretries reuse the idempotency key", 20, BUYER),
  box("ent", 1900, 185, 590, 160, "Enterprise\norganizations · roles · tenant policy\nprivate catalogs · audit exports", 20, BUYER),

  // Control plane
  ...frame("cp", 40, 460, 1680, 510, "Fedora control plane (apps/)", 330, "#087f5b"),
  T(70, 492, "API · Fastify /v1 + /v2 · OpenAPI 3.1 (apps/api)", 20, { strokeColor: "#087f5b" }),
  box("identity", 70, 528, 255, 132, "Identity & orgs\nwallet sign-in\nroles · tenants", 18, CORE),
  box("registry", 343, 528, 255, 132, "Registry\ncategories · profiles\nimmutable versions\npassports", 18, CORE),
  box("quotes", 616, 528, 255, 132, "Procurement\neligibility filter\ndeterministic ranking\nEIP-712 quotes", 18, CORE),
  box("policy", 889, 528, 255, 132, "Policy & mandates\ncaps · allowlist\nexpiry · revocation", 18, CORE),
  box("jobs", 1162, 528, 255, 132, "Jobs & evidence\ngeneric lifecycle\nRFC 8785 hashes", 18, CORE),
  box("receipts", 1435, 528, 255, 132, "Receipts & audit\nlinked receipts\nchain reconciliation", 18, CORE),
  box("pg", 70, 680, 526, 66, "PostgreSQL · money as NUMERIC(78,0)", 18, STORE),
  box("redis", 617, 680, 526, 66, "Redis · BullMQ queues", 18, STORE),
  box("otel", 1164, 680, 526, 66, "OpenTelemetry · allowlisted attributes", 18, STORE),
  box("eval", 70, 768, 390, 168, "Evaluator\nreplay · recompute · grounding\ngold-case qualification\nsigns verdicts and passports", 18, SVC),
  box("indexer", 480, 768, 390, 168, "Indexer\nconfirmed-depth events\nreorg rollback · fails closed\naudit export", 18, SVC),
  box("signer", 890, 768, 390, 168, "Scoped signer\nholds only the agent key\nsends only a checked fundJob\n(or the buyer's browser wallet)", 18, SVC),
  box("orch", 1300, 768, 390, 168, "Orchestrator\ntransactional outbox → BullMQ\ninbox dedupe · dead letters\ndeadline keeper", 18, SVC),

  // Profile plugins
  ...frame("plug", 1840, 460, 680, 510, "Profile plugins (categories/)", 330, "#e67700"),
  box("sdk", 1870, 510, 620, 92, "plugin-sdk + conformance kit\ninput/output schemas · gold set · verifier", 18, PLUG),
  { id: "cats", type: "rectangle", x: 1870, y: 620, width: 620, height: 320, strokeWidth: 1, roughness: 1,
    backgroundColor: "#ffffff", fillStyle: "solid", strokeColor: "#e67700", roundness: { type: 3 } },
  T(1900, 640, "software.api\ndata.transform\ncompute.batch\ndata.retrieve\ndocuments.extract\nresearch.report\ncontent.generate\noperations.monitor\nsoftware.browser\nai.assessment\nenterprise.private\nsoftware.code", 18, { fontFamily: 3, lineHeight: 1.35 }),
  T(2270, 640, "ACTIVE_TESTNET\nTESTED_AEVUM\nTESTED_AEVUM\nTESTED_AEVUM\nTESTED_AEVUM\nTESTED_AEVUM\nTESTED_AEVUM\nTESTED_AEVUM\nTESTED_LOCAL\nTESTED_LOCAL\nTESTED_LOCAL\nIMPLEMENTED", 18, { fontFamily: 3, lineHeight: 1.35, strokeColor: "#e67700" }),

  // QDay
  ...frame("qday", 40, 1060, 1680, 500, "QDay Aevum testnet · chain 44005 · tUSD8", 540, "#6741d9", 1110),
  box("escrow", 70, 1130, 800, 190, "JobEscrow\nfund · submit evidence hash · settle on the verdict\nexpire after the deadline (anyone can call)\npull-based claims · exactly one terminal state", 19, CHAIN, { strokeWidth: 3 }),
  box("vault", 890, 1130, 390, 190, "FedoraVault\none per owner (VaultFactory)\nmandates: per-job · daily ·\ntotal caps, version allowlist,\nexpiry, revocable", 18, CHAIN),
  box("dispute", 1300, 1130, 390, 190, "DisputeEscrow\nopt-in v2: challenge window,\narbitrator\ndeployed, not wired in yet", 18, { ...CHAIN, strokeStyle: "dashed" }),
  T(890, 1352, "No admin key · no sweep · no proxy.\nCaps count gross reservations.\nExpiry and claims are permissionless:\nrefunds still work if Fedora is offline.", 19, { strokeColor: "#5f3dc4" }),

  // Independent parties
  ...frame("parties", 1840, 1060, 680, 500, "Independent parties", 250, "#d9480f"),
  box("prov", 1870, 1110, 620, 96, "External provider · its own infrastructure\nprovider SDK (TS · Python): quote, lease, deliver", 18, PROV),
  box("sandbox", 1870, 1224, 300, 118, "Managed sandbox\nno network · limits\nnot hireable yet", 18, { ...PROV, strokeStyle: "dashed" }),
  box("gateway", 2190, 1224, 300, 118, "Customer gateway\noutbound only\nredacted evidence", 18, PROV),
  box("reviewer", 1870, 1360, 300, 118, "Named human reviewer\nsigns with own wallet\nagainst a rubric", 18, EVAL),
  box("evalnet", 2190, 1360, 300, 118, "External evaluators\nconflict-checked\nsame fee either way", 18, EVAL),
  T(1872, 1500, "Execution tier is disclosed on every passport.", 17, { strokeColor: "#d9480f" }),

  // Job lifecycle
  ...frame("life", 40, 1700, 2480, 300, "Every job, in every category", 380, "#343a40"),
  ...steps.map(([h, s], i) =>
    box(`s${i}`, 70 + i * (SW + SG), 1752, SW, 100, `${h}\n${s}`, 18, i === 3 ? { ...CHAIN, strokeWidth: 3 } : STORE),
  ),
  ...steps.slice(0, -1).map((_, i) =>
    arrow(70 + i * (SW + SG) + SW, 1802, [[0, 0], [SG, 0]], { start: `s${i}`, end: `s${i + 1}` }),
  ),
  box("acc", 70, 1880, 790, 76, "ACCEPT → provider, evaluator and platform are paid", 19, { backgroundColor: "#d3f9d8", strokeColor: "#2b8a3e" }),
  box("rej", 885, 1880, 790, 76, "REJECT → evaluator paid for the review, the rest refunded", 19, { backgroundColor: "#ffe8cc", strokeColor: "#d9480f" }),
  box("exp", 1700, 1880, 790, 76, "EXPIRE → missed deadline: anyone triggers a full refund", 19, { backgroundColor: "#f1f3f5", strokeColor: "#495057" }),

  // Flows
  arrow(970, 345, [[0, 0], [0, 183]], { label: "HTTPS · REST /v1 /v2 · SDKs · CLI · MCP", start: "agent", end: "policy" }),
  arrow(1690, 565, [[0, 0], [180, 0]], { label: "load\nprofile", start: "receipts", end: "sdk" }),
  arrow(1085, 936, [[0, 0], [0, 194]], { label: "fundJob through\nthe mandate", start: "signer", end: "vault" }),
  arrow(890, 1250, [[0, 0], [-20, 0]], { start: "vault", end: "escrow" }),
  arrow(265, 936, [[0, 0], [0, 194]], { label: "signed verdict\n→ settle (keeper)", start: "eval", end: "escrow" }),
  arrow(675, 1130, [[0, 0], [0, -194]], { label: "confirmed events\n(3 confirmations)", start: "escrow", end: "indexer" }),
  arrow(1690, 880, [[0, 0], [90, 0], [90, 278], [180, 278]], {
    start: "orch", end: "prov", extra: { startArrowhead: "arrow", elbowed: false },
  }),
  T(1790, 990, "dispatch only after confirmed funding  ⇄  evidence upload", 17),
  arrow(2180, 1560, [[0, 0], [0, 70], [-1710, 70], [-1710, -240]], { end: "escrow" }),
  T(980, 1584, "provider key: submit the evidence hash to JobEscrow", 17),
];
