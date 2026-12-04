import type { PlanRoleAdapter } from "./plan-role.js";
import { RoleOutcomeKind } from "./role-adapter.js";

export function createFixturePlanner(): PlanRoleAdapter {
  return {
    invoke({ scope: _scope, input, ...identity }, signal) {
      if (signal.aborted) {
        return Promise.resolve({ ...identity, kind: RoleOutcomeKind.Interrupted });
      }

      const { requirementsDigest, tasks } = input;
      return Promise.resolve({
        ...identity,
        kind: RoleOutcomeKind.Succeeded,
        output: { requirementsDigest, tasks },
      });
    },
  };
}
