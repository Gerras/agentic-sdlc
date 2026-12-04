import { addAbortListener } from "node:events";

export type RoleAttemptIdentity = Readonly<{
  runId: string;
  attemptId: string;
  stage: string;
  role: string;
  generation: number;
  inputDigest: string;
}>;

type RoleScope = Readonly<{ allowedTools: readonly string[]; writePaths: readonly string[] }>;

export type RoleInvocation<Input> = RoleAttemptIdentity &
  Readonly<{ scope: RoleScope; input: Input }>;

export interface RoleAdapter<Input> {
  invoke(invocation: RoleInvocation<Input>, signal: AbortSignal): Promise<unknown>;
}

export interface RoleContract<Input, Output> {
  // Return the immutable stage input, or reject it before the adapter is invoked.
  prepareInput(input: Input): Input;
  readOutput(value: unknown, input: Input): Output | undefined;
}

export const RoleOutcomeKind = {
  Succeeded: "succeeded",
  InvalidOutput: "invalid_output",
  Interrupted: "interrupted",
  Failed: "failed",
} as const;

/** Classifies an adapter response after identity, cancellation and output validation. */
export type RoleOutcomeKind = (typeof RoleOutcomeKind)[keyof typeof RoleOutcomeKind];

type RoleOutcome<Output> =
  | { kind: typeof RoleOutcomeKind.Succeeded; output: Output }
  | { kind: typeof RoleOutcomeKind.InvalidOutput }
  | { kind: typeof RoleOutcomeKind.Interrupted }
  | { kind: typeof RoleOutcomeKind.Failed };

export function isRoleRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function hasRoleFields(value: Record<string, unknown>, fields: readonly string[]): boolean {
  return (
    Object.keys(value).length === fields.length && fields.every((key) => Object.hasOwn(value, key))
  );
}

const identityFields = [
  "runId",
  "attemptId",
  "stage",
  "role",
  "generation",
  "inputDigest",
] as const;
const outcomeFields = [...identityFields, "kind"];

function validateOutcome<Input, Output>(
  value: unknown,
  invocation: RoleInvocation<Input>,
  contract: RoleContract<Input, Output>,
): RoleOutcome<Output> {
  if (
    !isRoleRecord(value) ||
    !identityFields.every((field) => value[field] === invocation[field])
  ) {
    return { kind: RoleOutcomeKind.InvalidOutput };
  }

  if (value.kind === RoleOutcomeKind.Interrupted && hasRoleFields(value, outcomeFields)) {
    return { kind: RoleOutcomeKind.Interrupted };
  }

  if (
    value.kind === RoleOutcomeKind.Succeeded &&
    hasRoleFields(value, [...outcomeFields, "output"])
  ) {
    const output = contract.readOutput(value.output, invocation.input);
    if (output !== undefined) {
      return { kind: RoleOutcomeKind.Succeeded, output };
    }
  }

  return { kind: RoleOutcomeKind.InvalidOutput };
}

export async function runRoleAdapter<Input, Output>(
  adapter: RoleAdapter<Input>,
  invocation: RoleInvocation<Input>,
  contract: RoleContract<Input, Output>,
  signal: AbortSignal = new AbortController().signal,
): Promise<RoleOutcome<Output>> {
  if (signal.aborted) {
    return { kind: RoleOutcomeKind.Interrupted };
  }

  // Retain controller-owned input and accept only the reply on this invocation's call.
  const request = Object.freeze({
    runId: invocation.runId,
    attemptId: invocation.attemptId,
    stage: invocation.stage,
    role: invocation.role,
    generation: invocation.generation,
    inputDigest: invocation.inputDigest,
    scope: Object.freeze({
      allowedTools: Object.freeze([...invocation.scope.allowedTools]),
      writePaths: Object.freeze([...invocation.scope.writePaths]),
    }),
    input: contract.prepareInput(invocation.input),
  });
  const cancellation = Promise.withResolvers<undefined>();
  using _listener = addAbortListener(signal, () => cancellation.resolve(undefined));

  let response: unknown;
  try {
    response = await Promise.race([adapter.invoke(request, signal), cancellation.promise]);
  } catch {
    return signal.aborted
      ? { kind: RoleOutcomeKind.Interrupted }
      : { kind: RoleOutcomeKind.Failed };
  }

  if (signal.aborted) {
    return { kind: RoleOutcomeKind.Interrupted };
  }

  return validateOutcome(response, request, contract);
}
