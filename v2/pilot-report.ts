import { basename } from "node:path";
import { artifactDigest } from "./bindings.js";
import type { report } from "./durable-report.js";
import type { RoleReceipt } from "./invoke.js";
import { pilotChecks } from "./pilot-prompt.js";
import { RunStatus } from "./workflow-state.js";

const restoreSubscription = "Restore the dedicated Pi subscription and explicitly resume this run.";
const consultPrivateDecision = "Consult private run evidence for the scoped decision.";
const inspectCheckpoint = "Inspect the private checkpoint before taking further action.";

/** Keeps role provenance but omits raw response, prompt, host roots, tool args and binaries. */
function roleEvidence(receipt: RoleReceipt) {
  return {
    role: receipt.role,
    sdk: receipt.sdk,
    node: receipt.node,
    provider: receipt.provider,
    model: receipt.model,
    thinking: receipt.thinking,
    initialMessages: receipt.initialMessages,
    sessionId: receipt.sessionId,
    invocationId: receipt.invocationId,
    tools: receipt.tools,
    writeScope: receipt.worker.writeScope,
    readScope: receipt.worker.readScope,
    toolEvents: receipt.toolEvents.map(({ name, callId, error }) => ({ name, callId, error })),
    receiptDigest: artifactDigest(receipt),
  };
}

/** Projects a shareable pilot summary, leaving complete raw evidence in the private native run. */
export function pilotReport(value: ReturnType<typeof report>) {
  const { plan, attempts, fault } = value;
  const pending = value.pending && "candidateDigest" in value.pending ? value.pending : undefined;
  const blocker = fault?.match(
    /Subscription role blocked: (subscription_(?:disabled|model_unavailable|reauthentication_required))/u,
  )?.[1];
  return {
    runId: value.runId,
    change: value.change,
    task: value.task,
    status: value.status,
    ...(value.resumeRequired ? { resumeRequired: true } : {}),
    base: value.base,
    requirementsDigest: value.requirementsDigest,
    risk: value.risk,
    pilot: value.pilot,
    budget: value.budget,
    budgetBlocker: value.budgetBlocker,
    ...(fault
      ? {
          faultDigest: artifactDigest(fault),
          reason: blocker ?? "Native delivery fault; inspect private run evidence.",
        }
      : {
          ...(value.reason
            ? {
                reason:
                  value.reviewHandoff?.reason ?? "Delivery stopped; consult private run evidence.",
                reasonDigest: artifactDigest(value.reason),
              }
            : {}),
        }),
    plan: plan
      ? {
          binding: plan.accepted.binding,
          digest: plan.accepted.digest,
          scenarios: plan.accepted.scenarios,
          writeScope: plan.accepted.writeScope,
          checks: plan.accepted.checks,
          receipt: roleEvidence(plan.receipt),
        }
      : undefined,
    attempts: attempts.map((attempt) => ({
      candidate: {
        binding: attempt.candidate.binding,
        digest: attempt.candidate.digest,
        tree: attempt.candidate.tree,
        patchDigest: attempt.candidate.patchDigest,
      },
      patch: basename(attempt.patchPath),
      implementation: roleEvidence(attempt.implementation),
      checks: pilotChecks(attempt.checks),
      review: attempt.review
        ? {
            binding: attempt.review.binding,
            decision: attempt.review.result?.decision,
            digest: attempt.review.result?.digest,
            receipt: roleEvidence(attempt.review.receipt),
          }
        : undefined,
    })),
    repairs: value.repairs,
    traversals: value.traversals,
    repairCause: value.repairCause,
    repeatedFailure: value.repeatedFailure,
    reviewHandoff: value.reviewHandoff,
    pending: pending
      ? {
          kind: pending.kind,
          taskId: pending.taskId,
          generation: pending.generation,
          candidateDigest: pending.candidateDigest,
          cause: pending.cause,
          action:
            value.status === RunStatus.Paused ||
            value.status === RunStatus.Cancelling ||
            value.budgetBlocker
              ? inspectCheckpoint
              : consultPrivateDecision,
        }
      : undefined,
    authPending: value.authPending
      ? {
          taskId: value.authPending.taskId,
          phase: value.authPending.phase,
          blocker: value.authPending.blocker,
          action:
            value.status === RunStatus.Paused ||
            value.status === RunStatus.Cancelling ||
            value.budgetBlocker
              ? inspectCheckpoint
              : restoreSubscription,
        }
      : undefined,
    acceptance: value.acceptance,
    workflowTask: value.workflowTask,
  };
}

const safeDiagnostics = new Set([
  "Conflicting start request key",
  "Stored run does not match reserved start",
  "Reserved run store identity changed",
  "Reserved run store is missing",
  "Missing reserved run identity",
  "Missing start catalog",
  "Missing reserved start",
  "Subscription delivery requires explicit project, commit, state directory and budget",
  "Subscription resume cannot override admitted inputs",
  "Subscription delivery requires the clean external built supervisor",
  "Subscription pilot approval material changed",
  "Subscription delivery requires the approved pilot, exact supervisor base, external state and bounded repair approval",
  "Subscription pilot must have one task",
  "Incompatible approved pilot mapping",
  "Subscription pilot approval bytes changed",
  "Admitted subscription supervisor or route changed",
  "Explicit delivery route does not match stored admission",
  "Incompatible or stale operator decision",
  "Resume the paused run before delivering an operator decision",
  "Incompatible subscription authentication wake",
  "Subscription authentication wake refused",
  "Durable graceful close completed; resume the original run",
  "The dedicated Pi subscription profile requires LOCALAPPDATA",
]);

/** Suppresses arbitrary Git, Docker and SDK diagnostic text on the live public command. */
export function safePilotDiagnostic(error: unknown) {
  if (error instanceof Error && safeDiagnostics.has(error.message)) {
    return error.message;
  }
  return "Subscription delivery stopped; inspect the original private run evidence.";
}
