import type { IntakeRoleAdapter } from "./intake-role.js";

type FixtureBehavior = "success" | "invalid_output" | "interrupted";

export function createFixtureRoleAdapter(behavior: FixtureBehavior = "success"): IntakeRoleAdapter {
  return {
    invoke({ scope: _scope, input, ...identity }, signal) {
      if (signal.aborted || behavior === "interrupted") {
        return Promise.resolve({ ...identity, kind: "interrupted" });
      }

      if (behavior === "invalid_output") {
        return Promise.resolve({ ...identity, kind: "succeeded" });
      }

      return Promise.resolve({ ...identity, kind: "succeeded", output: input });
    },
  };
}
