/**
 * Jobs settled per category on QDay Aevum testnet: accepted, rejected and expired, from the registry
 * snapshot in the platform repository (docs/capability-catalog.md, 2026-12-07). Real counts, not a
 * simulation; each bar is one category.
 */
const COLORS = { accepted: "#22c55e", rejected: "#4f46e5", expired: "#e879f9" } as const;

const SETTLED = [
  { category: "software.api", accepted: 1, rejected: 0, expired: 1 },
  { category: "data.transform", accepted: 1, rejected: 1, expired: 1 },
  { category: "compute.batch", accepted: 1, rejected: 1, expired: 0 },
  { category: "data.retrieve", accepted: 1, rejected: 1, expired: 1 },
  { category: "documents.extract", accepted: 1, rejected: 1, expired: 0 },
  { category: "operations.monitor", accepted: 1, rejected: 1, expired: 0 },
  { category: "research.report", accepted: 1, rejected: 1, expired: 0 },
  { category: "content.generate", accepted: 1, rejected: 1, expired: 0 },
];
/** Short x-axis names; the full category id is in each bar's tooltip. */
const SHORT: Record<string, string> = {
  "software.api": "api",
  "data.transform": "transform",
  "compute.batch": "compute",
  "data.retrieve": "retrieve",
  "documents.extract": "extract",
  "operations.monitor": "monitor",
  "research.report": "research",
  "content.generate": "content",
};
const MAX = 4; // headroom above the tallest bar for its label

export default function SettledChart() {
  return (
    <div className="chart-plot settled">
      {[0, 1, 2].map((i) => (
        <div key={`gl-${i}`} className="gl" style={{ bottom: `${(i / MAX) * 100}%` }} />
      ))}
      {SETTLED.map((c) => (
        <div
          key={c.category}
          className="cbar"
          title={`${c.category}: ${c.accepted} accepted, ${c.rejected} rejected, ${c.expired} expired`}
        >
          {(["accepted", "rejected", "expired"] as const).map((k) => (
            <span key={k} style={{ height: `${(c[k] / MAX) * 100}%`, background: COLORS[k] }} />
          ))}
          <em
            className="cbar-top"
            style={{ bottom: `${((c.accepted + c.rejected + c.expired) / MAX) * 100}%` }}
          >
            {c.accepted + c.rejected + c.expired}
          </em>
          <em className="cbar-label">{SHORT[c.category] ?? c.category}</em>
        </div>
      ))}
    </div>
  );
}
