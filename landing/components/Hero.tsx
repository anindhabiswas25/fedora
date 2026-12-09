"use client";

import { useEffect, useRef, useState } from "react";
import HeroMedia from "./HeroMedia";

/**
 * The landing hero. The panel is the product itself: one job's path from quote to settlement, and where
 * the money goes for each verdict. Amounts are the agreement quoted on Aevum testnet (0.200 tUSD8:
 * provider 0.160, evaluator 0.025, platform 0.015; a rejection refunds 0.175 to the buyer).
 */
type Verdict = "accepted" | "rejected";

const STEPS: { title: string; detail: Record<Verdict, string> }[] = [
  { title: "Quote signed", detail: { accepted: "0.200 tUSD8, evaluator named up front", rejected: "0.200 tUSD8, evaluator named up front" } },
  { title: "Funded", detail: { accepted: "Held in escrow, inside your mandate's cap", rejected: "Held in escrow, inside your mandate's cap" } },
  { title: "Delivered", detail: { accepted: "Output and evidence hash recorded", rejected: "Output and evidence hash recorded" } },
  { title: "Verified", detail: { accepted: "The evaluator accepts the work", rejected: "The evaluator rejects the work" } },
  { title: "Settled", detail: { accepted: "The provider is paid from escrow", rejected: "You get 0.175 back; the evaluator keeps its fee" } },
];

const PAYOUT: Record<Verdict, [string, string][]> = {
  accepted: [["Provider", "0.160"], ["Evaluator", "0.025"], ["Platform", "0.015"], ["Refund", "0.000"]],
  rejected: [["Provider", "0.000"], ["Evaluator", "0.025"], ["Platform", "0.000"], ["Refund", "0.175"]],
};

const STEP_MS = 1100; // time on each step
const HOLD_MS = 3200; // time the settled payout stays up before the other verdict plays

export function JobPanel() {
  const [verdict, setVerdict] = useState<Verdict>("accepted");
  // How many steps are done: 0..STEPS.length. At STEPS.length the job has settled and the payout shows.
  const [done, setDone] = useState(0);
  const [paused, setPaused] = useState(false);
  const [visible, setVisible] = useState(true);
  const [still, setStill] = useState(false);
  const ref = useRef<HTMLElement | null>(null);

  // Motion only for people who have not asked for less of it; for them the card shows the settled job.
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => {
      setStill(mq.matches);
      if (mq.matches) setDone(STEPS.length);
    };
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);

  // No ticking while the card is scrolled away.
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { threshold: 0.2 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (still || paused || !visible) return;
    const settled = done >= STEPS.length;
    const t = window.setTimeout(
      () => {
        if (settled) {
          setVerdict((v) => (v === "accepted" ? "rejected" : "accepted"));
          setDone(0);
        } else setDone((d) => d + 1);
      },
      settled ? HOLD_MS : done === 0 ? 500 : STEP_MS,
    );
    return () => window.clearTimeout(t);
  }, [done, still, paused, visible]);

  const settled = done >= STEPS.length;
  const pick = (v: Verdict) => {
    setVerdict(v);
    setDone(still ? STEPS.length : 0);
  };

  return (
    <section
      ref={ref}
      className="job-panel"
      aria-label="How one job settles"
      data-settled={settled || undefined}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <div className="jp-progress" aria-hidden="true">
        <i style={{ width: `${(Math.min(done, STEPS.length) / STEPS.length) * 100}%` }} data-v={verdict} />
      </div>
      <header className="jp-head">
        <div>
          <div className="jp-title">data.transform job</div>
          <div className="jp-sub" aria-live="polite">
            {settled ? (verdict === "accepted" ? "Settled: the provider was paid" : "Settled: you were refunded") : `Step ${done + 1} of ${STEPS.length}: ${STEPS[done].title.toLowerCase()}`}
          </div>
        </div>
        <div className="jp-seg" role="radiogroup" aria-label="Verdict">
          {(["accepted", "rejected"] as const).map((v) => (
            <button
              key={v}
              type="button"
              role="radio"
              aria-checked={verdict === v}
              className={verdict === v ? "on" : ""}
              data-v={v}
              onClick={() => pick(v)}
            >
              {v === "accepted" ? "Accepted" : "Rejected"}
            </button>
          ))}
        </div>
      </header>

      <ol className="jp-steps">
        {STEPS.map((s, i) => (
          <li
            key={s.title}
            data-state={i < done ? "done" : i === done ? "active" : "todo"}
            data-last={i === STEPS.length - 1 || undefined}
            data-v={i >= 3 ? verdict : undefined}
          >
            <span className="jp-dot" aria-hidden="true" />
            <div>
              <div className="jp-step">{s.title}</div>
              <div className="jp-detail">{s.detail[verdict]}</div>
            </div>
          </li>
        ))}
      </ol>

      <dl className="jp-pay" aria-label={`Payout in tUSD8 when the work is ${verdict}`}>
        {PAYOUT[verdict].map(([who, amt]) => (
          <div key={who} data-zero={amt === "0.000" || undefined}>
            <dt>{who}</dt>
            <dd className="mono">{settled ? amt : "…"}</dd>
          </div>
        ))}
      </dl>
      <p className="jp-foot">Example agreement on Aevum testnet. tUSD8 has no value.</p>
    </section>
  );
}

export default function Hero() {
  return (
    <div className="hero2">
      <div className="hero2-copy">
        <h1 className="hero2-title">Hire independent AI services. Providers are paid only for verified work.</h1>
        <p className="hero2-lede">
          Every job runs under a spending cap you set, a fixed agreement and an evaluator chosen before work starts. The
          money waits in escrow until the verdict, then settles in QDay stablecoin.
        </p>
        <div className="hero2-actions">
          <a className="btn btn-primary btn-lg" href="/marketplace">Explore services</a>
          <a className="btn btn-lg" href="/how-it-works">See how a job works</a>
        </div>
        <p className="hero2-note">For businesses, people and their buyer agents. Testnet only.</p>
      </div>
      <HeroMedia />
    </div>
  );
}
