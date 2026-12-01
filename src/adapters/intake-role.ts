import type { IntakeStatus } from "../controller/intake/intake-status.js";
import {
  hasRoleFields,
  isRoleRecord,
  type RoleAdapter,
  type RoleAttemptIdentity,
  type RoleContract,
  RoleOutcomeKind,
  runRoleAdapter,
} from "./role-adapter.js";

export const intakeStage = "observe-intake";
const intakeObserverRole = "intake-observer";

export type IntakeObservation = Readonly<{
  status: IntakeStatus;
  initialTaskIds: readonly string[];
}>;

export type IntakeRoleAdapter = RoleAdapter<IntakeObservation>;
export type IntakeRoleInvocation = Omit<RoleAttemptIdentity, "stage" | "role"> &
  Readonly<{ intake: IntakeObservation }>;

const intakeContract: RoleContract<IntakeObservation, IntakeObservation> = {
  prepareInput({ status, initialTaskIds }) {
    return Object.freeze({ status, initialTaskIds: Object.freeze([...initialTaskIds]) });
  },
  readOutput(value, expected) {
    if (
      !isRoleRecord(value) ||
      !hasRoleFields(value, ["status", "initialTaskIds"]) ||
      value.status !== expected.status
    ) {
      return undefined;
    }

    const ids = value.initialTaskIds;
    if (
      Array.isArray(ids) &&
      ids.length === expected.initialTaskIds.length &&
      expected.initialTaskIds.every((id, index) => id === ids[index])
    ) {
      return expected;
    }
    return undefined;
  },
};

export async function runIntakeRoleAdapter(
  adapter: IntakeRoleAdapter,
  { intake, ...identity }: IntakeRoleInvocation,
  signal?: AbortSignal,
) {
  const result = await runRoleAdapter(
    adapter,
    {
      ...identity,
      stage: intakeStage,
      role: intakeObserverRole,
      scope: { allowedTools: [], writePaths: [] },
      input: intake,
    },
    intakeContract,
    signal,
  );
  return result.kind === RoleOutcomeKind.Succeeded
    ? { kind: result.kind, observation: result.output }
    : result;
}
