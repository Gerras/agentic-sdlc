import type { BindingSourceKind } from "./definition.js";
import type { ArtifactRef } from "./messages.js";
import type { StageRef } from "./registry.js";
import type { PinnedWorkflow } from "./validate.js";

export interface DispatchAttemptIdentity {
  readonly runId: string;
  readonly nodeId: string;
  readonly attemptId: string;
}

export interface DispatchScope {
  readonly project: string;
  readonly specRoot: string;
  readonly change: string;
  readonly requirementsRevision: string;
  readonly baseRevision: string;
  readonly baseDigest: string;
}

export const DispatchSelectionKind = {
  Entry: "entry",
  Transition: "transition",
} as const;

type DispatchSelection =
  | { readonly kind: typeof DispatchSelectionKind.Entry; readonly entryId: string }
  | { readonly kind: typeof DispatchSelectionKind.Transition; readonly predecessorId: string };

export interface DispatchRunState {
  readonly workflow: PinnedWorkflow;
  readonly scope: DispatchScope;
  readonly active: DispatchAttemptIdentity & { readonly selection: DispatchSelection };
}

export const DispatchEvidenceKind = { Review: "review_evidence" } as const;

export type DispatchArtifactAddress =
  | {
      readonly kind: typeof BindingSourceKind.RunInput;
      readonly runId: string;
      readonly port: string;
    }
  | {
      readonly kind:
        | typeof BindingSourceKind.InvocationInput
        | typeof BindingSourceKind.ResultOutput;
      readonly runId: string;
      readonly attemptId: string;
      readonly port: string;
    }
  | {
      readonly kind: typeof DispatchEvidenceKind.Review;
      readonly runId: string;
      readonly attemptId: string;
      readonly evidenceId: string;
    };

interface DispatchImport {
  readonly runId: string;
  readonly attemptId: string;
  readonly port: string;
}

export interface AcceptedDispatchAttempt {
  /** The owning run supplies the sealed workflow for this attempt. */
  readonly workflow: PinnedWorkflow;
  readonly stage: StageRef;
  readonly scope: DispatchScope;
  readonly invocation: unknown;
  readonly result: unknown;
}

export interface DispatchArtifact {
  readonly ref: unknown;
  readonly bytes: Uint8Array;
  readonly scope: DispatchScope;
}

/** The controller resolves addresses from its protected artifact and attempt records. */
export interface DispatchReader {
  readAcceptedAttempt(
    runId: string,
    attemptId: string,
  ): Promise<AcceptedDispatchAttempt | undefined>;
  readArtifact(address: DispatchArtifactAddress): Promise<DispatchArtifact | undefined>;
  readImport(runId: string, entryId: string, port: string): Promise<DispatchImport | undefined>;
}

export type SealedDispatchArtifact = { readonly ref: ArtifactRef; readonly bytes: Uint8Array };
