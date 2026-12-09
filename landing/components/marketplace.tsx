import { type Category, isHireable, LAST_QUOTED_TERMS, type PublicService, settledIn, slug } from "@/lib/catalog";
import { displayAmount } from "@/lib/format";
import { ArrowIcon, StatusBadge } from "./ui";

/** Observed outcomes on Aevum for a category, with the denominator shown (never a bare percentage). */
export function ObservedHistory({ categoryId }: { categoryId: string }) {
  const rows = settledIn(categoryId);
  const n = (s: string) => rows.find((r) => r.status === s)?.count ?? 0;
  const total = rows.reduce((a, r) => a + r.count, 0);
  if (total === 0) return <span>Not enough delivery history</span>;
  return (
    <span>
      {total} settled on Aevum: {n("COMPLETED")} accepted, {n("REJECTED")} rejected, {n("EXPIRED")} expired
    </span>
  );
}

/** The same history, short enough for a card: "3 jobs" over "1 accepted, 1 rejected, 1 expired". */
function SettledCount({ categoryId }: { categoryId: string }) {
  const rows = settledIn(categoryId);
  const n = (st: string) => rows.find((r) => r.status === st)?.count ?? 0;
  const total = rows.reduce((a, r) => a + r.count, 0);
  if (total === 0) return <span className="muted">No jobs yet</span>;
  return (
    <>
      {total} {total === 1 ? "job" : "jobs"}
      <span className="svc-fact-sub">
        {n("COMPLETED")} accepted, {n("REJECTED")} rejected, {n("EXPIRED")} expired
      </span>
    </>
  );
}

const ASSURANCE_WORDS: Record<string, string> = {
  "a0-integrity": "Evidence integrity",
  "a1-deterministic": "Deterministic replay",
  "a2-source-grounded": "Source-grounded checks",
  "a3-assisted-review": "Assisted review",
  "a4-human-review": "Human reviewer signs",
};
export const assuranceWords = (m: string) => ASSURANCE_WORDS[m] ?? m;

/** The universal service card (UX PRD §5.1): the same shell for every category. */
export function ServiceCard({ s }: { s: PublicService }) {
  const c = s.category;
  const hireable = isHireable(c) && s.status === "ACTIVE";
  const modes = s.profile?.assuranceModes ?? [];
  return (
    <a className="card card-link" href={`/marketplace/services/${s.id}`}>
      <div className="row-between">
        <span className="chip mono-sm">{c.categoryId}</span>
        <StatusBadge status={c.label} />
      </div>
      <div>
        <h3 className="card-title">{c.displayName}</h3>
        <p className="card-text" style={{ marginTop: 6 }}>
          {c.description}
        </p>
      </div>
      <div className="svc-facts">
        <div>
          <div className="svc-fact-k">Last quote</div>
          <div className="svc-fact-v mono">{displayAmount(LAST_QUOTED_TERMS.totalBaseUnits)} <span className="muted">tUSD8</span></div>
        </div>
        <div>
          <div className="svc-fact-k">Settled on Aevum</div>
          <div className="svc-fact-v"><SettledCount categoryId={c.categoryId} /></div>
        </div>
      </div>
      <div className="svc-checks" aria-label="How delivery is checked">
        {modes.length ? modes.map((m) => <span key={m} className="svc-check">{assuranceWords(m)}</span>) : <span className="svc-check">Evaluation unknown</span>}
      </div>
      <div className="card-foot">
        <span>
          First-party reference provider
        </span>
        <span style={{ marginLeft: "auto", color: "var(--fg-default)" }} className="row">
          {hireable ? "View service" : "View (not hireable)"} <ArrowIcon />
        </span>
      </div>
    </a>
  );
}

/** A category with no hireable service: status and what is missing, and no hire action (UX-04). */
export function CategoryCard({ c }: { c: Category }) {
  return (
    <a className="card card-link" href={`/marketplace/categories/${c.categoryId}`}>
      <div className="row-between">
        <span className="chip mono-sm">{c.categoryId}</span>
        <StatusBadge status={c.label} />
      </div>
      <h3 className="card-title">{c.displayName}</h3>
      <p className="card-text">{c.description}</p>
      <div className="card-foot">
        <span>{isHireable(c) ? `${c.liveServices} live service version(s)` : "No hireable service"}</span>
        <span style={{ marginLeft: "auto", color: "var(--fg-default)" }} className="row">
          Category <ArrowIcon />
        </span>
      </div>
    </a>
  );
}

export const providerHref = (name: string) => `/marketplace/providers/${slug(name)}`;
