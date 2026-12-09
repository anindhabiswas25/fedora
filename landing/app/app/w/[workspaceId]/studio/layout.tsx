"use client";

import type { ReactNode } from "react";
import { useWorkspace } from "@/components/app/shell";
import { StateBlock } from "@/components/ui";

/** Every Studio page calls provider-only routes: in another kind of workspace, say why instead of a 403. */
export default function StudioLayout({ children }: { children: ReactNode }) {
  const { ws } = useWorkspace();
  if (ws.kind !== "provider")
    return (
      <StateBlock title="Studio is for provider workspaces" action={<a className="btn" href="/onboarding">Create a provider organization</a>}>
        This is a {ws.kind} workspace.
      </StateBlock>
    );
  return <>{children}</>;
}
