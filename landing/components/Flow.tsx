"use client";

import { useEffect, useRef, useState } from "react";

/**
 * "How a job flows": the five steps of one job as a row of cards on a rail. A mint progress line
 * walks the rail step by step and lights each card's drawing; finished steps stay lit, then the
 * loop restarts. It pauses while hovered or off screen and shows every step done under reduced
 * motion. Below, where the money goes for each outcome, using the example agreement quoted on
 * Aevum testnet (0.200 tUSD8).
 */
type Step = { title: string; by: string; text: string; chip: string; icon: React.ReactNode };

const STEPS: Step[] = [
  {
    title: "Quote signed",
    by: "Buyer",
    text: "Price, deadline and evaluator are fixed and hashed before any work starts.",
    chip: "terms hash",
    icon: (
      <>
        <path d="M14 6h15l7 7v29H14z" />
        <path d="M29 6v7h7" />
        <path d="M19 20h12M19 26h9" />
        <path d="M19 35c2-3 4-3 5 0s3 3 5-1" />
      </>
    ),
  },
  {
    title: "Funded",
    by: "Buyer",
    text: "The payment moves into escrow, inside the spending cap of the buyer's mandate.",
    chip: "0.200 tUSD8 held",
    icon: (
      <>
        <rect x="9" y="18" width="30" height="22" rx="4" />
        <path d="M16 18v-5a8 8 0 0 1 16 0v5" />
        <circle cx="24" cy="28" r="3" />
        <path d="M24 31v4" />
      </>
    ),
  },
  {
    title: "Delivered",
    by: "Provider",
    text: "The provider submits its output together with an evidence manifest.",
    chip: "evidence hash",
    icon: (
      <>
        <path d="M24 6l15 8v18l-15 8-15-8V14z" />
        <path d="M9 14l15 8 15-8M24 22v18" />
      </>
    ),
  },
  {
    title: "Verified",
    by: "Evaluator",
    text: "The evaluator agreed in advance checks the work and signs a verdict.",
    chip: "EIP-712 verdict",
    icon: (
      <>
        <path d="M24 5l15 6v11c0 10-6.5 17-15 21-8.5-4-15-11-15-21V11z" />
        <path d="M17 24l5 5 9-10" />
      </>
    ),
  },
  {
    title: "Settled",
    by: "Escrow",
    text: "Each party claims its share from the escrow, and the receipt records why.",
    chip: "claims paid",
    icon: (
      <>
        <path d="M24 8v12" />
        <path d="M24 20c0 8-12 6-12 16M24 20c0 8 12 6 12 16M24 20v16" />
        <circle cx="12" cy="39" r="3" />
        <circle cx="24" cy="39" r="3" />
        <circle cx="36" cy="39" r="3" />
      </>
    ),
  },
];

const OUTCOMES = [
  { name: "Accepted", lines: [["Provider", "0.160"], ["Evaluator", "0.025"], ["Platform", "0.015"]] },
  { name: "Rejected", lines: [["Evaluator", "0.025"], ["Buyer refund", "0.175"]] },
  { name: "Deadline missed", lines: [["Buyer refund", "0.200"]] },
];

const STEP_MS = 1700;
const HOLD_MS = 2600;

export default function Flow() {
  const ref = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState(0); // the active step; steps before it are done; STEPS.length = all done
  const [paused, setPaused] = useState(false);
  const [visible, setVisible] = useState(false);
  const [still, setStill] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setStill(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    const el = ref.current;
    const io = el ? new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { threshold: 0.25 }) : null;
    if (el && io) io.observe(el);
    return () => {
      mq.removeEventListener("change", sync);
      io?.disconnect();
    };
  }, []);

  useEffect(() => {
    if (still || paused || !visible) return;
    const t = setTimeout(
      () => setStep((s) => (s >= STEPS.length ? 0 : s + 1)),
      step >= STEPS.length ? HOLD_MS : STEP_MS,
    );
    return () => clearTimeout(t);
  }, [step, still, paused, visible]);

  const shown = still ? STEPS.length : step;
  const fill = Math.min(shown, STEPS.length - 1) / (STEPS.length - 1);

  return (
    <section className="flow" id="flow">
      <div className="container-1240">
        <div className="flow-head">
          <div className="platform-title">How a job flows</div>
          <p className="platform-sub">
            Buyers and their agents hire on one side, independent providers deliver on the other. In between,
            Fedora holds the authority and the money: a capped mandate, an escrow with no admin, and an
            evaluator agreed before any work starts.
          </p>
        </div>

        <div
          ref={ref}
          className="fl"
          onMouseEnter={() => setPaused(true)}
          onMouseLeave={() => setPaused(false)}
          onFocus={() => setPaused(true)}
          onBlur={() => setPaused(false)}
        >
          <div className="fl-rail" aria-hidden="true">
            <i className="fl-rail-fill" style={{ transform: `scaleX(${fill})` }} />
          </div>
          <ol className="fl-steps">
            {STEPS.map((s, i) => {
              const state = i < shown ? "done" : i === shown ? "active" : "todo";
              return (
                <li key={s.title} className="fl-step" data-state={state}>
                  <span className="fl-node" aria-hidden="true">{i + 1}</span>
                  <div className="fl-card">
                    <svg className="fl-icon" viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      {s.icon}
                    </svg>
                    <div className="fl-by">{s.by}</div>
                    <h3 className="fl-title">{s.title}</h3>
                    <p className="fl-text">{s.text}</p>
                    <code className="fl-chip">{s.chip}</code>
                  </div>
                </li>
              );
            })}
          </ol>
          <p className="sr-only" aria-live="polite">
            {shown >= STEPS.length ? "All five steps complete." : `Step ${shown + 1} of 5: ${STEPS[shown].title}.`}
          </p>
        </div>

        <div className="fl-out">
          <div className="fl-out-head">Where the money goes</div>
          <div className="fl-out-grid">
            {OUTCOMES.map((o) => (
              <div key={o.name} className="fl-out-cell">
                <div className="fl-out-name">{o.name}</div>
                <dl>
                  {o.lines.map(([k, v]) => (
                    <div key={k}>
                      <dt>{k}</dt>
                      <dd>{v}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
          <p className="fl-out-foot">Example agreement of 0.200 tUSD8 on Aevum testnet. tUSD8 has no value.</p>
        </div>
      </div>
    </section>
  );
}
