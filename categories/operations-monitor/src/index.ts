import type { ProfilePlugin } from "@fedora/plugin-sdk";
import { MONITOR_CHECK_V1 } from "./descriptor.ts";
import { HEALTH_CHECKS, monitorGoldCases } from "./gold.ts";
import { MONITOR_SCHEMAS } from "./schemas.ts";
import { type MonitorEnvironment, verifyMonitor } from "./verify.ts";

export { MONITOR_CHECK_V1 } from "./descriptor.ts";
export { buildMonitorEvidence } from "./evidence.ts";
export * from "./monitor.ts";
export { MONITOR_SCHEMAS } from "./schemas.ts";
export type { MonitorEnvironment } from "./verify.ts";
export { HEALTH_CHECKS };

/** The monitor-check-v1 profile plugin (category operations.monitor). Needs the target probe host. */
export const monitorCheckPlugin: ProfilePlugin<MonitorEnvironment> = {
  descriptor: MONITOR_CHECK_V1,
  schemas: MONITOR_SCHEMAS as unknown as ProfilePlugin["schemas"],
  verify: verifyMonitor,
  goldCases: monitorGoldCases,
};

/** Files whose sha256 make up implementation.codeHash. */
export const IMPLEMENTATION_FILES = ["src/verify.ts", "src/monitor.ts", "src/schemas.ts"].map(
  (f) => new URL(`../${f}`, import.meta.url).pathname,
);
