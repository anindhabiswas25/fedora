import type { Metadata } from "next";
import { SessionProvider } from "@/components/app/session";

export const metadata: Metadata = { title: { default: "Workspace", template: "%s · Fedora workspace" }, robots: { index: false } };

/** The authenticated app: one identity, many workspaces. Pages here are never indexed or cached publicly. */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <a className="skip-link" href="#main">Skip to content</a>
      <SessionProvider>{children}</SessionProvider>
    </>
  );
}
