import type { IntakeRoleAdapter } from "./intake-role.js";
import { RoleOutcomeKind } from "./role-adapter.js";

export const FixtureBehavior = {
  Success: "success",
  InvalidOutput: RoleOutcomeKind.InvalidOutput,
  Interrupted: RoleOutcomeKind.Interrupted,
} as const;
type FixtureBehavior = (typeof FixtureBehavior)[keyof typeof FixtureBehavior];

export function createFixtureRoleAdapter(
  behavior: FixtureBehavior = FixtureBehavior.Success,
): IntakeRoleAdapter {
  return {
    invoke({ scope: _scope, input, ...identity }, signal) {
      if (signal.aborted || behavior === FixtureBehavior.Interrupted) {
        return Promise.resolve({ ...identity, kind: RoleOutcomeKind.Interrupted });
      }

      if (behavior === FixtureBehavior.InvalidOutput) {
        return Promise.resolve({ ...identity, kind: RoleOutcomeKind.Succeeded });
      }

      return Promise.resolve({ ...identity, kind: RoleOutcomeKind.Succeeded, output: input });
    },
  };
}
