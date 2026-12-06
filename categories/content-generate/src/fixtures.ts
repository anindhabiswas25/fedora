/** A synthetic brief and a reference deliverable (invented product; first-party). */
import type { ContentBrief, RightsStatement } from "./content.ts";

export const LAUNCH_BRIEF: ContentBrief = {
  brief:
    "Write a short launch note for 'Tidewater', a fictional open-source tide-table library. Audience: " +
    "developers. Cover what it does, how to install it and the licence.",
  format: "markdown",
  minWords: 60,
  maxWords: 250,
  requiredHeadings: ["Tidewater", "Install", "Licence"],
  forbiddenTerms: ["guaranteed", "best in the world"],
  license: "non-exclusive-commercial",
};

export const LAUNCH_NOTE = [
  "# Tidewater",
  "",
  "Tidewater computes tide tables for any harbour from published harmonic constants. It is a small,",
  "dependency-free library with a typed API, and every prediction carries the constants it came from,",
  "so results can be checked against the source tables.",
  "",
  "## Install",
  "",
  "Add the package with your usual package manager, then call `predict(station, from, to)` to get high",
  "and low waters for a date range. Stations ship as plain JSON files that you can review and extend.",
  "",
  "## Licence",
  "",
  "The library is open source. This note may be reused commercially by the buyer on a non-exclusive basis.",
  "",
].join("\n");

export const LAUNCH_RIGHTS: RightsStatement = {
  type: "fedora.content-rights",
  schemaVersion: "1.0",
  license: "non-exclusive-commercial",
  originalWork: true,
  thirdPartyMaterial: [],
};
