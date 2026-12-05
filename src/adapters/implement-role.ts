import type { EffectiveScenario } from "../controller/intake/scenarios.js";
import { DeliveryNode } from "../controller/workflow/delivery-contracts.js";
import { fixtureExportPath } from "./fixture-implementer.js";
import { type PlanArtifact, readPlanTasks } from "./plan-role.js";
import type { ReviewFinding } from "./review-role.js";
import {
  isRoleRecord,
  type RoleAdapter,
  type RoleAttemptIdentity,
  type RoleContract,
  RoleOutcomeKind,
  runRoleAdapter,
} from "./role-adapter.js";

/** Supplies the accepted plan and sealed source, with Review's finding on a repair attempt. */
export type ImplementInput = Readonly<{
  plan: PlanArtifact;
  scenarios: readonly Readonly<EffectiveScenario>[];
  source: string;
  feedback?: ReviewFinding;
}>;

/** Holds the replacement contents for the single permitted fixture path. */
export type ImplementEdit = Readonly<{ path: string; contents: string }>;

/** Produces an Implement reply for a controller-owned role invocation. */
export type ImplementRoleAdapter = RoleAdapter<ImplementInput>;

/** Associates the implementation input with its run, attempt, and generation. */
export type ImplementRoleInvocation = Omit<RoleAttemptIdentity, "stage" | "role"> &
  Readonly<{ implementation: ImplementInput }>;

const implementerRole = "implementer";
const fixtureEditLimitBytes = 64 * 1024;

/** Checks that the fixture proposes a bounded replacement distinct from the supplied source. */
export function readImplementEdit(
  value: unknown,
  { source }: Pick<ImplementInput, "source">,
): ImplementEdit | undefined {
  if (
    !isRoleRecord(value) ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Reflect.ownKeys(value).length !== 2
  ) {
    return undefined;
  }

  const path = Object.getOwnPropertyDescriptor(value, "path");
  const contents = Object.getOwnPropertyDescriptor(value, "contents");
  if (!path?.enumerable || path.value !== fixtureExportPath || !contents?.enumerable) {
    return undefined;
  }
  const replacement: unknown = contents.value;
  if (
    typeof replacement !== "string" ||
    replacement.length === 0 ||
    replacement === source ||
    Buffer.byteLength(replacement) > fixtureEditLimitBytes
  ) {
    return undefined;
  }

  return Object.freeze({ path: fixtureExportPath, contents: replacement });
}

const implementContract: RoleContract<ImplementInput, ImplementEdit> = {
  /** Copies sealed input before the adapter can observe it. */
  prepareInput({ plan, scenarios, source, feedback }) {
    const tasks = readPlanTasks(plan.tasks);
    if (tasks === undefined) {
      throw new Error("Invalid accepted plan for the Implement fixture");
    }

    return Object.freeze({
      plan: Object.freeze({ requirementsDigest: plan.requirementsDigest, tasks }),
      scenarios: Object.freeze(scenarios.map((scenario) => Object.freeze({ ...scenario }))),
      source,
      ...(feedback === undefined ? {} : { feedback: Object.freeze({ ...feedback }) }),
    });
  },
  readOutput: readImplementEdit,
};

/** Runs Implement without tools and accepts only a bounded edit from the current attempt. */
export async function runImplementRoleAdapter(
  adapter: ImplementRoleAdapter,
  { implementation, ...identity }: ImplementRoleInvocation,
  signal?: AbortSignal,
) {
  const result = await runRoleAdapter(
    adapter,
    {
      ...identity,
      stage: DeliveryNode.Implement,
      role: implementerRole,
      scope: { allowedTools: [], writePaths: [] },
      input: implementation,
    },
    implementContract,
    signal,
  );
  return result.kind === RoleOutcomeKind.Succeeded
    ? { kind: result.kind, edit: result.output }
    : result;
}
