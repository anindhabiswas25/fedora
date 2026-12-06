/**
 * A fixed buyer workspace and catalog view for the v2 planner and agent tests. Every input is synthetic.
 * Changing anything here changes the planner prompt, and so every recording key.
 */
import { CATEGORY_CATALOG } from "@fedora/catalog";
import { SALES_BY_REGION } from "../../../categories/compute-batch/src/index.ts";
import { EU_PRICES } from "../../../categories/data-retrieve/src/index.ts";
import { CUSTOMERS } from "../../../categories/data-transform/src/index.ts";
import { extractionInput, INVOICES } from "../../../categories/documents-extract/src/index.ts";
import { HARBOR_QUESTION } from "../../../categories/research-report/src/index.ts";
import type { PlannerCategory, WorkspaceInputV2 } from "../src/index.ts";

const SHOWN = [
  "compute.batch",
  "data.transform",
  "data.retrieve",
  "research.report",
  "documents.extract",
  "software.browser",
  "ai.assessment",
];

export const PLANNER_CATEGORIES: PlannerCategory[] = CATEGORY_CATALOG.filter((e) =>
  SHOWN.includes(e.definition.categoryId),
).map((e) => ({
  categoryId: e.definition.categoryId,
  displayName: e.definition.displayName,
  description: e.definition.description,
  capabilities: e.definition.capabilities.map((c) => ({
    capabilityId: c.capabilityId,
    description: c.description,
  })),
}));

const caps = (categoryId: string) =>
  PLANNER_CATEGORIES.find((c) => c.categoryId === categoryId)?.capabilities.map(
    (c) => c.capabilityId,
  ) ?? [];

export const WORKSPACE: WorkspaceInputV2[] = [
  {
    ref: "q4-sales-totals",
    title: "Q4 sales by region",
    description: "Synthetic Q4 sales rows; sum the amounts per region.",
    categoryId: "compute.batch",
    capabilities: ["compute.aggregate"],
    input: SALES_BY_REGION as unknown as Record<string, unknown>,
  },
  {
    ref: "customer-list-cleanup",
    title: "Customer list cleanup",
    description: "The synthetic customer CSV; normalize it and remove duplicate customer ids.",
    categoryId: "data.transform",
    capabilities: caps("data.transform"),
    input: CUSTOMERS as unknown as Record<string, unknown>,
  },
  {
    ref: "eu-price-feed",
    title: "EU prices from the Acme feed",
    description: "Fresh EU product prices from the licensed Acme price source.",
    categoryId: "data.retrieve",
    capabilities: ["data.retrieve"],
    input: EU_PRICES as unknown as Record<string, unknown>,
  },
  {
    ref: "harbor-throughput-report",
    title: "Northwind Harbor throughput research",
    description: "A sourced report on what changed Northwind Harbor's 2025 container throughput.",
    categoryId: "research.report",
    capabilities: ["research.report"],
    input: HARBOR_QUESTION as unknown as Record<string, unknown>,
    review: true,
  },
  {
    ref: "invoice-inv-2026-0042",
    title: "Invoice INV-2026-0042",
    description: "A synthetic supplier invoice; extract its header fields, totals and line items.",
    categoryId: "documents.extract",
    capabilities: ["document.extract-fields"],
    input: extractionInput(INVOICES.clean) as unknown as Record<string, unknown>,
  },
];
