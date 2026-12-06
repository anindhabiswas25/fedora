import type { ProfilePlugin } from "@fedora/plugin-sdk";
import { BROWSER_REPLAY_V1 } from "./descriptor.ts";
import { browserGoldCases } from "./gold.ts";
import { BROWSER_SCHEMAS } from "./schemas.ts";
import { type BrowserEnvironment, verifyBrowser } from "./verify.ts";

export { BROWSER_REPLAY_V1 } from "./descriptor.ts";
export { browserSummary, buildBrowserEvidence, resultsBytes, resultsDoc } from "./evidence.ts";
export { type Release, revisionOf, SYNTHETIC_USER, startStagingShop } from "./fixture.ts";
export { browserInput, OBSERVED } from "./gold.ts";
export * from "./scenario.ts";
export { CHECKOUT } from "./scenarios.ts";
export { BROWSER_SCHEMAS } from "./schemas.ts";
export type { BrowserAccess, BrowserEnvironment } from "./verify.ts";

/** The browser-replay-v1 profile plugin (category software.browser). Needs the host's confined browser. */
export const browserReplayPlugin: ProfilePlugin<BrowserEnvironment> = {
  descriptor: BROWSER_REPLAY_V1,
  schemas: BROWSER_SCHEMAS as unknown as ProfilePlugin["schemas"],
  verify: verifyBrowser,
  goldCases: browserGoldCases,
};

export const IMPLEMENTATION_FILES = ["src/verify.ts", "src/scenario.ts", "src/schemas.ts"].map(
  (f) => new URL(`../${f}`, import.meta.url).pathname,
);
