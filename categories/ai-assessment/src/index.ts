import type { ProfilePlugin } from "@fedora/plugin-sdk";
import { AGENT_BENCHMARK_V1 } from "./descriptor.ts";
import { agentGoldCases } from "./gold.ts";
import { AGENT_SCHEMAS } from "./schemas.ts";
import { type AgentEnvironment, verifyAgent } from "./verify.ts";

export {
  DATASET,
  DATASET_HASH,
  HIDDEN_HASH,
  HIDDEN_JSON,
  HIDDEN_TASKS,
  TASKS,
} from "./datasets.ts";
export { AGENT_BENCHMARK_V1 } from "./descriptor.ts";
export { assessmentBytes, assessmentDoc, buildAgentEvidence } from "./evidence.ts";
export { type Persona, respond, startCandidate } from "./fixture.ts";
export { agentInput } from "./gold.ts";
export * from "./grading.ts";
export { AGENT_SCHEMAS } from "./schemas.ts";
export type { AgentAccess, AgentEnvironment } from "./verify.ts";
export { ASSESSMENT_FILE } from "./verify.ts";

/** The agent-benchmark-v1 profile plugin (category ai.assessment). Needs host access to the candidate. */
export const agentBenchmarkPlugin: ProfilePlugin<AgentEnvironment> = {
  descriptor: AGENT_BENCHMARK_V1,
  schemas: AGENT_SCHEMAS as unknown as ProfilePlugin["schemas"],
  verify: verifyAgent,
  goldCases: agentGoldCases,
};

export const IMPLEMENTATION_FILES = ["src/verify.ts", "src/grading.ts", "src/schemas.ts"].map(
  (f) => new URL(`../${f}`, import.meta.url).pathname,
);
