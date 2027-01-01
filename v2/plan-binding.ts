import {
  BindingSourceKind,
  WorkflowRouteKind,
  WorkflowTerminalStatus,
} from "../src/controller/workflow/definition.js";
import { validateWorkflow } from "../src/controller/workflow/validate.js";
import { artifactDigest, planInputs } from "./bindings.js";
import { deliveryTaskVersion } from "./durable-contract.js";
import type { Admission, RunState } from "./workflow-state.js";

const planner = { id: "plan", version: 1 };
const writer = { id: "implement", version: 1 };
const accepted = "accepted";
const implemented = "implemented";
const requirements = { type: "requirements@1" };
const plan = { type: "plan@1" };
const inFlow = "in-flow";
const imported = "imported";

const planEntry = {
  id: inFlow,
  to: planner.id,
  inputs: {},
  bindings: [
    {
      port: "requirements",
      source: { kind: BindingSourceKind.RunInput, port: "requirements" },
    },
  ],
} as const;
const plannerContract = {
  ...planner,
  capabilities: ["read"],
  inputs: { requirements },
  outcomes: { [accepted]: { outputs: { plan } } },
};

/** A planning-only run exports the accepted Plan without entering Implement. */
const planningWorkflow = validateWorkflow(
  {
    id: "planning-only",
    version: deliveryTaskVersion,
    runInputs: { requirements },
    nodes: [{ id: planner.id, stage: planner }],
    entries: [planEntry],
    transitions: [
      {
        from: planner.id,
        outcome: accepted,
        route: {
          kind: WorkflowRouteKind.Terminal,
          status: WorkflowTerminalStatus.Completed,
          exports: ["plan"],
        },
      },
    ],
  },
  [plannerContract],
);

/** Uses the declared producer version only when the planning workflow exports its Plan. */
export function plannedVersion() {
  const { graph } = planningWorkflow;
  const route = graph.transitions.find(
    ({ from, outcome }) => from === planner.id && outcome === accepted,
  )?.route;
  if (
    route?.kind !== WorkflowRouteKind.Terminal ||
    route.status !== WorkflowTerminalStatus.Completed ||
    !route.exports?.includes("plan")
  ) {
    throw new Error("Missing planning-only Plan export");
  }
  return planner.version;
}

/** Both paths supply exactly one Plan to the existing Implement phase. */
export const planWorkflow = validateWorkflow(
  {
    id: "delivery-plan",
    version: deliveryTaskVersion,
    runInputs: { requirements },
    nodes: [
      { id: planner.id, stage: planner },
      { id: writer.id, stage: writer },
    ],
    entries: [
      planEntry,
      {
        id: imported,
        to: writer.id,
        inputs: { savedPlan: plan },
        bindings: [
          { port: "plan", source: { kind: BindingSourceKind.EntryInput, port: "savedPlan" } },
        ],
      },
    ],
    transitions: [
      {
        from: planner.id,
        outcome: accepted,
        route: {
          kind: WorkflowRouteKind.Stage,
          to: writer.id,
          bindings: [
            { port: "plan", source: { kind: BindingSourceKind.ResultOutput, port: "plan" } },
          ],
        },
      },
      {
        from: writer.id,
        outcome: implemented,
        route: {
          kind: WorkflowRouteKind.Terminal,
          status: WorkflowTerminalStatus.Completed,
          exports: ["candidate"],
        },
      },
    ],
  },
  [
    plannerContract,
    {
      ...writer,
      capabilities: ["read", "edit"],
      inputs: { plan },
      outcomes: { [implemented]: { outputs: { candidate: { type: "candidate@1" } } } },
    },
  ],
);

/** Resolves the authorized producer from the selected entry before validating the Plan body. */
export function planProducer(admission: Admission, receipt: NonNullable<RunState["plan"]>) {
  const source = admission.planSource;
  if (admission.planningOnly) {
    if (source) {
      throw new Error("Planning-only runs cannot import a Plan");
    }
    return admission.runId;
  }
  const { graph } = planWorkflow;
  const entry = graph.entries.find(({ id }) => id === (source ? imported : inFlow));
  const ingress =
    entry?.to === writer.id
      ? entry
      : graph.transitions.find(({ from, outcome }) => from === entry?.to && outcome === accepted)
          ?.route;
  if (!ingress || !("to" in ingress) || ingress.to !== writer.id) {
    throw new Error("Missing Implement Plan route");
  }
  const binding = ingress.bindings.find(({ port }) => port === "plan")?.source;
  if (!source && binding?.kind === BindingSourceKind.ResultOutput && binding.port === "plan") {
    return admission.runId;
  }
  if (
    !source ||
    binding?.kind !== BindingSourceKind.EntryInput ||
    binding.port !== "savedPlan" ||
    source.version !== planner.version ||
    source.runId === admission.runId ||
    source.inputsDigest !== planInputs(admission) ||
    source.planDigest !== receipt.accepted.digest ||
    source.invocationId !== receipt.receipt.invocationId ||
    source.receiptDigest !== artifactDigest(receipt)
  ) {
    throw new Error("Saved Plan inputs do not match this delivery");
  }
  return source.runId;
}
