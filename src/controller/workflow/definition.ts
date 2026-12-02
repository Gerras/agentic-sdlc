import type { StagePorts, StageRef } from "./registry.js";

export const BindingSourceKind = {
  RunInput: "run_input",
  EntryInput: "entry_input",
  InvocationInput: "invocation_input",
  ResultOutput: "result_output",
} as const;

export type BindingSourceKind = (typeof BindingSourceKind)[keyof typeof BindingSourceKind];
export type BindingSource = { readonly kind: BindingSourceKind; readonly port: string };

export type PortBinding = { readonly port: string; readonly source: BindingSource };

export const WorkflowRouteKind = { Stage: "stage", Terminal: "terminal" } as const;
export const WorkflowTerminalStatus = {
  Delivered: "delivered",
  Completed: "completed",
  Blocked: "blocked",
  Escalated: "escalated",
} as const;

export type WorkflowTerminalStatus =
  (typeof WorkflowTerminalStatus)[keyof typeof WorkflowTerminalStatus];

export type TerminalRoute = { readonly kind: typeof WorkflowRouteKind.Terminal } & (
  | {
      readonly status: typeof WorkflowTerminalStatus.Completed;
      readonly exports?: readonly string[];
    }
  | {
      readonly status: Exclude<WorkflowTerminalStatus, typeof WorkflowTerminalStatus.Completed>;
      readonly exports?: never;
    }
);

export type WorkflowTraversalLimit = {
  readonly maxTraversals: number;
  readonly exhausted: TerminalRoute;
};

export type StageRoute = {
  readonly kind: typeof WorkflowRouteKind.Stage;
  readonly to: string;
  readonly bindings: readonly PortBinding[];
  readonly backEdge?: string;
  /** Traversal limits on routes are retained for legacy workflow pins. */
  readonly limit?: WorkflowTraversalLimit;
};

export type WorkflowNode = {
  readonly id: string;
  readonly stage: StageRef;
  readonly bindings?: readonly PortBinding[];
};

export type WorkflowEntry = {
  readonly id: string;
  readonly to: string;
  readonly inputs: StagePorts;
  readonly bindings: readonly PortBinding[];
};

export type WorkflowTransition = {
  readonly from: string;
  readonly outcome: string;
  readonly route: StageRoute | TerminalRoute;
};

export type WorkflowLoop = {
  readonly id: string;
  readonly header: string;
  readonly members: readonly string[];
  readonly limit: WorkflowTraversalLimit;
};

export type WorkflowDefinition = StageRef & {
  readonly runInputs: StagePorts;
  readonly nodes: readonly WorkflowNode[];
  readonly entries: readonly WorkflowEntry[];
  readonly transitions: readonly WorkflowTransition[];
  /** Presence selects structured loop validation, including for an empty array. */
  readonly loops?: readonly WorkflowLoop[];
};

export function freezeWorkflowData<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      freezeWorkflowData(child);
    }
  }
  return value;
}
