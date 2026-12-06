/**
 * First-party reference report for the synthetic harbour corpus (disclosed; not an external provider).
 * It cites only verbatim excerpts and discloses the conflicting growth figures.
 */
import { CORPUS } from "./corpus.ts";
import type { ResearchInput, ResearchReport, SourceBundle } from "./research.ts";

export function referenceReport(input: ResearchInput): ResearchReport {
  return {
    type: "fedora.research-report",
    schemaVersion: "1.0",
    question: input.question,
    summary:
      "Throughput rose about a fifth in 2025, mainly from the new Quay 7 berth and two shipping lines moving " +
      "transshipment calls to Northwind; fewer storm closures helped. The 2026 outlook is flat because of berth capacity.",
    claims: [
      {
        claimId: "c1",
        text: "Container throughput rose from 1.52 to 1.84 million TEU (21 percent) between 2024 and 2025.",
        material: true,
        coverage: ["volume"],
        citations: [
          {
            sourceId: "harbor-annual-2025",
            paragraph: 2,
            excerpt:
              "Container throughput reached 1.84 million TEU in 2025, up from 1.52 million TEU in 2024",
          },
        ],
        confidence: "high",
      },
      {
        claimId: "c2",
        text: "An independent bulletin puts growth at 17 percent because it excludes empty containers.",
        material: true,
        coverage: ["volume"],
        citations: [
          {
            sourceId: "trade-bulletin-q4-2025",
            paragraph: 4,
            excerpt:
              "Northwind's 2025 growth was 17 percent, lower than the Authority's own figure",
          },
        ],
        confidence: "high",
      },
      {
        claimId: "c3",
        text: "The new Quay 7 deep-water berth added capacity from March 2025.",
        material: true,
        coverage: ["drivers"],
        citations: [
          {
            sourceId: "harbor-annual-2025",
            paragraph: 3,
            excerpt:
              "The new deep-water berth at Quay 7 opened in March 2025 and handled 310,000 TEU",
          },
        ],
        confidence: "high",
      },
      {
        claimId: "c4",
        text: "Two shipping lines moved transshipment calls to Northwind, adding about 180,000 TEU.",
        material: true,
        coverage: ["drivers"],
        citations: [
          {
            sourceId: "trade-bulletin-q4-2025",
            paragraph: 2,
            excerpt:
              "Two shipping lines moved their regional transshipment calls from Southport to Northwind Harbor",
          },
        ],
        confidence: "medium",
      },
      {
        claimId: "c5",
        text: "Storm closures fell from 11 days to 4 days, a smaller contributing factor.",
        material: true,
        coverage: ["drivers"],
        citations: [
          {
            sourceId: "weather-review-2025",
            paragraph: 2,
            excerpt:
              "Storm closures at Northwind Harbor totalled 4 days in 2025, compared with 11 days in 2024",
          },
        ],
        confidence: "medium",
      },
      {
        claimId: "c6",
        text: "The Authority expects 2026 throughput to stay between 1.8 and 1.9 million TEU.",
        material: true,
        coverage: ["outlook"],
        citations: [
          {
            sourceId: "harbor-annual-2025",
            paragraph: 5,
            excerpt: "expects throughput in 2026 to remain between 1.8 and 1.9 million TEU",
          },
        ],
        confidence: "medium",
      },
    ],
    unresolved: [],
    conflicts: [
      {
        claimIds: ["c1", "c2"],
        note: "The Authority and the bulletin count empty containers differently (21 vs 17 percent).",
      },
    ],
  };
}

/** The texts of every source the report cites, as the evaluator needs them. */
export function bundleFor(
  report: ResearchReport,
  texts: Record<string, string> = corpusTexts(),
): SourceBundle {
  const cited = [
    ...new Set(report.claims.flatMap((c) => c.citations.map((x) => x.sourceId))),
  ].sort();
  return {
    type: "fedora.source-bundle",
    schemaVersion: "1.0",
    sources: cited
      .filter((id) => id in texts)
      .map((sourceId) => ({ sourceId, text: texts[sourceId] as string })),
  };
}

export const corpusTexts = () =>
  Object.fromEntries(Object.entries(CORPUS).map(([k, v]) => [k, v.text]));
