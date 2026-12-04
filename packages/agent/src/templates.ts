/**
 * Predefined task templates (PRD §15: P0 supports templates only). A template fixes what may be bought;
 * the planner only fills in which approved target, which permitted suite and an optional lower budget.
 */
export interface TaskTemplate {
  id: string;
  title: string;
  description: string;
  capability: "api_validation";
  profile: "api-replay-v1";
  /** Words that let the template planner recognise the request. */
  keywords: string[];
}

export const TEMPLATES: readonly TaskTemplate[] = [
  {
    id: "api-release-check",
    title: "API release verification",
    description:
      "Run an approved, pinned api-replay-v1 suite against an approved staging target, with independent replay " +
      "of the evidence before anyone is paid.",
    capability: "api_validation",
    profile: "api-replay-v1",
    keywords: ["api", "endpoint", "release", "staging", "validate", "verify", "check", "test"],
  },
];

export function templateById(id: string): TaskTemplate | undefined {
  return TEMPLATES.find((t) => t.id === id);
}
