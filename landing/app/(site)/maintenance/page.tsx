import type { Metadata } from "next";
import { StateBlock } from "@/components/ui";

export const metadata: Metadata = { title: "Maintenance", robots: { index: false } };

/** Maintenance state (UX PRD §5 state contracts) */
export default function MaintenancePage() {
  return (
    <div className="page page-narrow">
      <StateBlock title="Fedora is under maintenance" action={<a className="btn" href="/status">Check status</a>}>
        The API is paused. Funded jobs keep their on-chain deadlines; if one passes, anyone can expire the job for a refund directly on the contract.
      </StateBlock>
    </div>
  );
}
