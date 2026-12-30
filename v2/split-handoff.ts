import { verifiedPrerequisite } from "./acceptance.js";
import { TaskStatus } from "./durable-contract.js";
import type { RunState } from "./workflow-state.js";

/** Archives the verified prerequisite and binds the next native checkpoint to that exact receipt. */
export function afterReview(state: RunState) {
  if (!state.plan?.accepted.revision || state.prerequisite) {
    return { status: TaskStatus.Running, checkpoint: { phase: "accept-a" } } as const;
  }
  const [first] = state.attempts;
  if (!first || state.attempts.length !== 1 || state.activeCheck) {
    throw new Error("Incomplete split prerequisite");
  }
  state.prerequisite = first;
  state.attempts = [];
  const { digest } = verifiedPrerequisite(state);
  return {
    status: TaskStatus.Running,
    checkpoint: { phase: "implement", prerequisiteDigest: digest },
  } as const;
}
