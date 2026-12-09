"use client";

import { useWorkspace } from "@/components/app/shell";
import { PageHeader } from "@/components/ui";

const MODES = [
  { id: "buy", title: "Buy", kind: "customer", body: "Request quotes, fund jobs from your vault under a mandate, review receipts." },
  { id: "build", title: "Studio", kind: "provider", body: "Publish services, sign quotes, deliver jobs, track earnings." },
  { id: "evaluate", title: "Evaluate", kind: "evaluator", body: "Register evaluator keys for profiles and sign verdicts." },
];

/** A07: why a mode is unavailable here, and how to get it. An organization has exactly one kind. */
export default function ModesPage() {
  const { ws, me } = useWorkspace();
  return (
    <div className="stack">
      <PageHeader title="Workspace modes" sub={`This is a ${ws.kind} organization. An organization has one kind; to act in another role, create or join an organization of that kind and switch to it from the workspace menu.`} />
      <div className="grid-3">
        {MODES.map((m) => {
          const here = ws.kind === m.kind;
          const other = me.memberships.find((x) => x.kind === m.kind);
          return (
            <div key={m.id} id={m.id} className="card stack-sm">
              <span className="card-title">{m.title}</span>
              <span className="muted small">{m.body}</span>
              {here ? <span className="small">Available in this workspace.</span> : other ? <a className="btn btn-sm" href={`/app/w/${other.orgId}`}>Switch to {other.name}</a> : <a className="btn btn-sm" href="/onboarding">Create a {m.kind} organization</a>}
            </div>
          );
        })}
      </div>
      <p className="muted small" style={{ margin: 0 }}>Reviews assigned to you work in any workspace: they follow your wallet, not the organization.</p>
    </div>
  );
}
