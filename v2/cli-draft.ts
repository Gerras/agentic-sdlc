import { baselineFailed, checkRequired } from "./draft-baseline.js";
import { hostedHint } from "./hosted-provider.js";

const allowed = new Set([
  checkRequired,
  baselineFailed,
  hostedHint,
  "Saved draft changed",
  "Draft conflicts with existing project policy, change or source",
  "Expected one eligible low or medium risk module",
  "Revision changed",
  "Expected the approved draft and original commit",
]);

/** Keep untrusted Git, Docker, task and provider diagnostics out of the prompt. */
export function implementationHint(error: unknown) {
  return error instanceof Error && allowed.has(error.message)
    ? error.message
    : "Cannot implement this draft. Check the current turn, commit, original provider, remaining budget and local Docker image.";
}
