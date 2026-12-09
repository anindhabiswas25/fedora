import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DocView } from "@/components/docs";
import { allPages, findPage, load } from "@/lib/docs-site";

type P = Promise<{ slug: string[] }>;

export function generateStaticParams() {
  return allPages().filter((p) => p.slug).map((p) => ({ slug: p.slug.split("/") }));
}

export async function generateMetadata({ params }: { params: P }): Promise<Metadata> {
  const p = findPage((await params).slug.join("/"));
  if (!p) return { title: "Not found" };
  const d = load(p);
  return { title: d.title, description: d.lede };
}

/** One documentation page, rendered safely from Markdown in docs/. */
export default async function DocPage({ params }: { params: P }) {
  const page = findPage((await params).slug.join("/"));
  if (!page || !page.slug) notFound();
  return <DocView page={page} />;
}
