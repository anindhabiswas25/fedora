"use client";

/**
 * P09 quickstart terminal: types a `fedora hire` → `fund` → `receipt` session and loops through categories.
 * Every scene replays a real job settled on QDay Aevum testnet (ids, verdicts, amounts and transaction hashes
 * from docs/release-evidence); output is condensed from the CLI's own lines. Nothing here is invented or live.
 */
import { type ReactNode, useEffect, useRef, useState } from "react";
import { EXPLORER } from "@/lib/format";
import "./HireTerminal.css";

type Scene = {
  category: string;
  note?: string;
  cmd: string[]; // hire command, one entry per printed line
  quoteId: string;
  jobId: string;
  fundTx: string;
  settleTx: string;
  accepted: boolean;
  verdict: string;
  outcome: string;
  payouts: [string, string][];
  report: string;
};

const PAID: [string, string][] = [
  ["provider", "0.16"],
  ["evaluator", "0.025"],
  ["platform", "0.015"],
];

const SCENES: Scene[] = [
  {
    category: "data.transform",
    cmd: ["fedora hire --category data.transform --capability csv.normalize,csv.deduplicate", "  --profile data-transform-v1 --input customers.json --max 0.2"],
    quoteId: "quote_01M95GKV8019SJVCDJ77ZQTPCJ",
    jobId: "0x29540e69ed505524ab97fb08509c9d1b9451d222ecdaa7f760e15e7b6a19ab94",
    fundTx: "0x2870e71a2bfdd1da536c89625a30382ab0ecf7a6e74f23c70f8cacc6a0896a86",
    settleTx: "0xf7ea3251b045fe2af8691aa404774d62ec393e51ebbdb4f248e9a27a4ba65252",
    accepted: true,
    verdict: "ACCEPT (DELIVERED)",
    outcome: "9 rows in, 4 out: 1 duplicate and 4 invalid removed; balance total 200.51",
    payouts: PAID,
    report: "step-6-data-transform",
  },
  {
    category: "compute.batch",
    cmd: ["fedora hire --category compute.batch --capability compute.aggregate", "  --profile compute-replay-v1 --input sales.json --max 0.2"],
    quoteId: "quote_01M95JZCF84YQ1TCE094QQVX56",
    jobId: "0xc2687f69cf5d6ce5346bf028a783cf7958c1569afe55d1166cc5ba55b201a2d2",
    fundTx: "0xa755a42d86f2e184b7279f1802f9f9667f2c9e3cae904deed7dc173bc007b647",
    settleTx: "0x36c7c28828d4e5bf2de30c446ed3505526bca19aaba380fe0fe672379952f34e",
    accepted: true,
    verdict: "ACCEPT (DELIVERED)",
    outcome: "group-sum-v1 over 8 rows, 6 outputs, replayed by the evaluator",
    payouts: PAID,
    report: "step-7-deterministic",
  },
  {
    category: "documents.extract",
    cmd: ["fedora hire --category documents.extract --capability document.extract-fields", "  --profile document-grounding-v1 --input invoice.json --max 0.2"],
    quoteId: "quote_01M96QAXZ60BWBMQT4WVT1EX52",
    jobId: "0xd82e1f7f8f931ed26734e75fc6fbb22243cdd6996d1ae82865810123d1427689",
    fundTx: "0x785dd5619e1f6d59c0af74a167a3b20179bab59d747e9ac41ac7da7c05aa426c",
    settleTx: "0x015abcdc3603082461b3fe2a88915840e3d40bdcf71ec6ed267c62ab0615b89d",
    accepted: true,
    verdict: "ACCEPT (DELIVERED)",
    outcome: "INV-2026-0042, total EUR 178.49, values grounded in the document; no payment initiated",
    payouts: PAID,
    report: "step-16-release",
  },
  {
    category: "operations.monitor",
    cmd: ["fedora hire --category operations.monitor --capability monitor.endpoint-check", "  --profile monitor-check-v1 --input check.json --max 0.2"],
    quoteId: "quote_01M96QE9EE52D87R9JXYJC38WJ",
    jobId: "0x413594e5ce1252fe3e5afc2d5da683947848dd727a638f45747353c58cf4e3be",
    fundTx: "0xa1d5641986337b289380aa14d11b49bdbc1715b440ac4814f7d29f2e4b0073a9",
    settleTx: "0x25970b630d856eab10a9665d34cbbeb279bd80fb059c04a2982edffea0c1f9c8",
    accepted: true,
    verdict: "ACCEPT (DELIVERED)",
    outcome: "api-health DEGRADED: /api/orders failing, confirmed by an independent re-probe",
    payouts: PAID,
    report: "step-16-release",
  },
  {
    category: "research.report",
    cmd: ["fedora hire --category research.report --capability research.report", "  --profile research-source-v1 --input question.json --max 0.2 \\", "  --reviewer 0x55f0c64b953ed8445a0454eaa96f0092ffe88aa3 --rubric rubric.txt"],
    quoteId: "quote_01M96RANKZHVC2QR8PNPY196Y1",
    jobId: "0xeac50aa3c347351c5ce40c1a518506c54bc22b6652b208dd3fbca802bc1e9627",
    fundTx: "0xf5e3dc347c4d6f3248087bef4b9b814c30aff06a1624d6cd2f6a0b7c983759a9",
    settleTx: "0x999290ea4825912a2f0b7e13f27619160819c85ed432ad0cfef3ed4d4658fe57",
    accepted: true,
    verdict: "ACCEPT (DELIVERED), signed by the human reviewer",
    outcome: "6 claims, 6 citations, 1 conflict disclosed",
    payouts: [["provider", "0.16"], ["reviewer", "0.025"], ["platform", "0.015"]],
    report: "aevum-smoke-research-content",
  },
  {
    category: "data.transform",
    note: "a worker that drops a row",
    cmd: ["fedora hire --category data.transform --capability csv.normalize,csv.deduplicate", "  --profile data-transform-v1 --input customers.json --max 0.2"],
    quoteId: "quote_01M95GNK69SYSYVSSMHX0VC3DY",
    jobId: "0xc6f12f2c64008eb79882b0dae228eeca0295b2730ff3adc440468a8b33deda58",
    fundTx: "0x3549d72e1ea88546c566241202ca07feef1c1d372db726d1b1f47389ba5f88b2",
    settleTx: "0xc2d18a109a430d206487fef667ea4b3973d9c11061030f500303ea032a4b26b1",
    accepted: false,
    verdict: "REJECT (ROW_CONSERVATION)",
    outcome: "a row was lost; the worker is not paid",
    payouts: [["evaluator", "0.025"], ["refund", "0.175 → your vault"]],
    report: "step-6-data-transform",
  },
];

type Line = { t: "cmd" | "out" | "dim" | "ok" | "bad" | "gap"; body: ReactNode; text: string; wait: number; cont?: boolean };

const short = (h: string) => `${h.slice(0, 10)}…${h.slice(-6)}`;
const tx = (h: string) => (
  <a href={`${EXPLORER}/tx/${h}`} target="_blank" rel="noreferrer" className="px-term-link">{short(h)}</a>
);

function script(s: Scene): Line[] {
  const L: Line[] = [];
  const out = (body: ReactNode, text: string, wait = 140, t: Line["t"] = "out") => L.push({ t, body, text, wait });
  const cmd = (text: string, cont = false) => L.push({ t: "cmd", body: text, text, wait: 350, cont });
  if (s.note) out(`# ${s.note}`, s.note, 300, "dim");
  s.cmd.forEach((c, i) => cmd(i < s.cmd.length - 1 && !c.endsWith("\\") ? `${c} \\` : c, i > 0));
  out(`Quote ${s.quoteId} requested; waiting for the provider's signature...`, "", 900, "dim");
  out(`Quote ${s.quoteId}  SIGNED`, "", 250);
  out(<>  job        {short(s.jobId)}</>, "");
  out("  total      0.2 tUSD8  (provider 0.16, evaluator 0.025, platform 0.015)", "");
  L.push({ t: "gap", body: "", text: "", wait: 500 });
  cmd(`fedora fund --quote ${s.quoteId}`);
  out(<>Sent fundJob for job {short(s.jobId)}</>, "", 400);
  out(<>  tx       {tx(s.fundTx)}</>, "");
  out("  status   FUNDING_PENDING: waiting for confirmations...", "", 1200, "dim");
  out(<>Job {short(s.jobId)}  FUNDED  (dispatch DISPATCHED)</>, "", 300);
  L.push({ t: "gap", body: "", text: "", wait: 500 });
  cmd(`fedora receipt --job ${short(s.jobId)}`);
  out(<>Receipt for job {short(s.jobId)}  {s.accepted ? "COMPLETED" : "REJECTED"}</>, "", 1400);
  out(<>  verdict      {s.verdict}</>, "", 200, s.accepted ? "ok" : "bad");
  out(`  outcome      ${s.outcome}`, "");
  for (const [who, amt] of s.payouts) out(`  ${who.padEnd(10)} ${amt}${amt.includes("vault") ? "" : " tUSD8"}  paid`, "", 160);
  out(<>  settle tx    {tx(s.settleTx)}</>, "");
  return L;
}

export function HireTerminal() {
  const [scene, setScene] = useState(0);
  const [shown, setShown] = useState(0); // lines fully shown
  const [typed, setTyped] = useState(0); // characters typed of the current command line
  const [reduced, setReduced] = useState(false);
  const [paused, setPaused] = useState(false);
  const body = useRef<HTMLPreElement>(null);
  const lines = script(SCENES[scene]!);

  useEffect(() => {
    const m = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(m.matches);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: restart the scene when it changes
  useEffect(() => {
    setShown(reduced ? lines.length : 0);
    setTyped(0);
  }, [scene, reduced]);

  useEffect(() => {
    if (reduced || paused) return;
    if (shown >= lines.length) {
      const t = setTimeout(() => setScene((s) => (s + 1) % SCENES.length), 4500);
      return () => clearTimeout(t);
    }
    const l = lines[shown]!;
    if (l.t === "cmd" && typed < l.text.length) {
      const t = setTimeout(() => setTyped((n) => n + 1), 18);
      return () => clearTimeout(t);
    }
    const t = setTimeout(() => {
      setShown((n) => n + 1);
      setTyped(0);
    }, l.wait);
    return () => clearTimeout(t);
  }, [shown, typed, lines, reduced, paused]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: follow the output
  useEffect(() => {
    body.current?.scrollTo({ top: body.current.scrollHeight });
  }, [shown, typed]);

  const cur = lines[shown];
  const s = SCENES[scene]!;
  return (
    <div className="px-term" onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}>
      <div className="mac-win" role="region" aria-label="CLI session replay">
        <div className="mac-bar">
          <span className="mac-lights" aria-hidden="true"><i className="r" /><i className="y" /><i className="g" /></span>
          <span className="mac-title">dev — fedora — zsh — 96×24</span>
          <span className="px-term-state">{paused ? "paused" : `${scene + 1}/${SCENES.length}`}</span>
        </div>
        <pre ref={body} className="px-term-body" aria-live="off">
          {lines.slice(0, shown).map((l, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed script
            <div key={i} className={`px-term-${l.t}`}>{l.t === "cmd" ? <>{l.cont ? null : <><span className="mac-p">dev@fedora ~ %</span> </>}{l.body}</> : l.body || " "}</div>
          ))}
          {cur && !reduced && (
            <div className="px-term-cmd">
              {cur.t === "cmd" ? <>{cur.cont ? null : <><span className="mac-p">dev@fedora ~ %</span> </>}{cur.text.slice(0, typed)}</> : <span className="mac-p">dev@fedora ~ %</span>}
              <span className="px-term-caret" aria-hidden="true" />
            </div>
          )}
        </pre>
      </div>
      <div className="px-term-tabs" role="tablist" aria-label="Replayed jobs">
        {SCENES.map((x, i) => (
          <button
            key={x.jobId}
            type="button"
            role="tab"
            aria-selected={i === scene}
            className={`px-term-tab${i === scene ? " on" : ""}${x.accepted ? "" : " bad"}`}
            onClick={() => setScene(i)}
          >
            {x.category}{x.accepted ? "" : " · rejected"}
          </button>
        ))}
      </div>
      <p className="px-term-note">
        A replay of real jobs settled on QDay Aevum testnet, condensed from the CLI&apos;s output. Hashes open the explorer;
        this scene is in <a href={`/docs/release-evidence/${s.report}`}>{s.report}</a>.
      </p>
    </div>
  );
}
