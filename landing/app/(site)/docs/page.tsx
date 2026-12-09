import type { Metadata } from "next";
import { DocView, SearchView } from "@/components/docs";
import { ORDER } from "@/lib/docs-site";

export const metadata: Metadata = {
  title: "Docs",
  description: "Fedora documentation: hire and sell independent AI services with fixed quotes, capped mandates, escrow and independent verdicts.",
};

/** /docs: the welcome page, or search results with ?q=. */
export default async function DocsHome({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const q = ((await searchParams).q ?? "").trim();
  if (q) return <SearchView q={q} />;
  const welcome = ORDER[0];
  if (!welcome) return null;
  return <DocView page={welcome} />;
}
