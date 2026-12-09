import type { Metadata } from "next";
import { StateBlock } from "@/components/ui";

export const metadata: Metadata = { title: "No access", robots: { index: false } };

/** Access denied state (UX PRD §5 state contracts) */
export default function AccessDeniedPage() {
  return (
    <div className="page page-narrow">
      <StateBlock title="You don't have access to that" action={<div className="row"><a className="btn btn-primary" href="/app">Choose a workspace</a><a className="btn" href="/sign-in">Sign in with another wallet</a></div>}>
        Your role in this organization doesn't allow it, or it belongs to another organization. Ask an owner or admin to change your role.
      </StateBlock>
    </div>
  );
}
