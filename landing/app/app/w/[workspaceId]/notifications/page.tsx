"use client";

import { useWorkspace } from "@/components/app/shell";
import { Notice, PageHeader } from "@/components/ui";

/** A05: there is no notification service yet; point to the live pages instead of showing an empty inbox. */
export default function NotificationsPage() {
  const { base, ws } = useWorkspace();
  return (
    <div className="stack">
      <PageHeader title="Notifications" />
      <Notice tone="info" title="Not available yet.">
        Fedora has no notification or email service today, so nothing is sent to you when a job changes. The pages below are read live from the API and refresh on their own.
      </Notice>
      <ul className="stack-sm" style={{ paddingLeft: 18, margin: 0 }}>
        <li><a href={`${base}/jobs`}>Jobs</a>: state changes every 15 seconds</li>
        {ws.kind === "customer" && <li><a href={`${base}/approvals`}>Funding requests</a> from schedules and workflows</li>}
        {ws.kind === "provider" && <li><a href={`${base}/studio/quotes`}>Quotes to sign</a></li>}
        <li><a href={`${base}/reviews`}>Reviews assigned to you</a></li>
        <li><a href={`${base}/organization/audit`}>Audit log</a></li>
      </ul>
    </div>
  );
}
