import { REVIEWED_PROFILES } from "@fedora/catalog";
import { type ProfilePlugin, ProfileRegistry } from "@fedora/plugin-sdk";
import type { AnyAgreement } from "@fedora/schemas";

/** The only plugins this evaluator can run: the reviewed list, fixed at build time (ADR-010 §5). */
export const PROFILES = new ProfileRegistry(REVIEWED_PROFILES.map((p) => p.plugin) as never);

/** v1 evaluation profiles that have a v1 evaluator. `browser-replay-v1` is in the v1 enum but has none. */
const V1_EVALUATORS = new Set(["api-replay-v1"]);

export type Dispatch =
  | { kind: "v1"; profile: "api-replay-v1" }
  | { kind: "v2"; plugin: ProfilePlugin<never> }
  | { kind: "refused"; code: "PROFILE_NOT_ENABLED"; detail: string };

/**
 * Picks the evaluator for a job from its agreement alone. A v1 agreement goes to the unchanged v1
 * evaluator (same verdict bytes, same signatures: G-01); a v2 agreement goes to exactly the plugin whose
 * descriptor hashes to the agreement's profile reference. Anything else is refused, never approximated.
 */
export function dispatch(agreement: AnyAgreement): Dispatch {
  if (agreement.schemaVersion === "1.0") {
    return V1_EVALUATORS.has(agreement.evaluationProfile)
      ? { kind: "v1", profile: "api-replay-v1" }
      : {
          kind: "refused",
          code: "PROFILE_NOT_ENABLED",
          detail: `no evaluator for v1 profile ${agreement.evaluationProfile}`,
        };
  }
  const plugin = PROFILES.get(agreement.profile);
  return plugin
    ? { kind: "v2", plugin }
    : {
        kind: "refused",
        code: "PROFILE_NOT_ENABLED",
        detail: `no reviewed plugin for ${agreement.profile.id}@${agreement.profile.version} (${agreement.profile.hash})`,
      };
}
