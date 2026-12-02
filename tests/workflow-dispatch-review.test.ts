import assert from "node:assert/strict";
import { test } from "node:test";
import { digestBytes } from "../src/controller/runs/manifest-digest.js";
import { DeliveryNode } from "../src/controller/workflow/delivery.js";
import { prepareWorkflowDispatch } from "../src/controller/workflow/dispatch.js";
import { DispatchSelectionKind } from "../src/controller/workflow/dispatch-state.js";
import type { ArtifactRef } from "../src/controller/workflow/messages.js";
import { missingValue, storedZero } from "./fixtures/workflow-dispatch.js";
import { repairFixture } from "./fixtures/workflow-repair.js";

for (const target of [DeliveryNode.Accept, DeliveryNode.Implement]) {
  test(`dispatch to ${target} requires the accepted review to have the pinned requirements`, async () => {
    const { approve, reader, requirements, review, state } = repairFixture();
    const predecessorId = "review-1";
    const active = state(target, `${target}-2`, {
      kind: DispatchSelectionKind.Transition,
      predecessorId,
    });
    const prepare = () => prepareWorkflowDispatch(active.active, active, reader);
    const recordReview = (reviewedRequirements: ArtifactRef) => {
      if (target === DeliveryNode.Accept) {
        return approve(predecessorId, reviewedRequirements);
      }
      const { candidate, findings, plan } = review(predecessorId, {
        requirements: reviewedRequirements,
      });
      return { requirements: reviewedRequirements, candidate, plan, feedback: findings };
    };

    const expectedInputs = recordReview(requirements);
    const prepared = await prepare();
    assert.deepEqual({ ...prepared.invocation.inputs }, expectedInputs);
    assert.deepEqual(prepared.cause, {
      runId: active.active.runId,
      nodeId: DeliveryNode.Review,
      attemptId: predecessorId,
    });

    const differingRequirements = {
      ...requirements,
      digest: digestBytes(
        JSON.stringify({
          scenarios: [{ id: storedZero }, { id: missingValue, text: "An earlier rule." }],
        }),
      ),
    };
    const staleInputs = recordReview(differingRequirements);
    assert.deepEqual({ ...staleInputs, requirements }, expectedInputs);
    await assert.rejects(prepare(), /reviewed requirements differ/iu);
  });
}
