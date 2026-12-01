import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DeliveryArtifactType,
  DeliveryEntry,
  DeliveryNode,
  DeliveryOutcome,
  DeliveryPort,
  deliveryStages,
  deliveryStageVersion,
  deliveryWorkflow,
} from "../src/controller/workflow/delivery.js";
import { stageContract, validateRegistry } from "../src/controller/workflow/registry.js";

test("the delivery registry declares versioned inputs and outcomes for both plan entries", () => {
  assert.doesNotThrow(() => validateRegistry(deliveryStages));
  assert.deepEqual(
    deliveryWorkflow.entries.map(({ id, to }) => [id, to]),
    [
      [DeliveryEntry.Plan, DeliveryNode.Plan],
      [DeliveryEntry.Import, DeliveryNode.Implement],
    ],
  );
  const ref = { id: DeliveryNode.Implement, version: deliveryStageVersion };
  const implement = stageContract(deliveryStages, ref);
  assert.ok(implement);
  assert.equal(implement.inputs[DeliveryPort.Plan]?.type, DeliveryArtifactType.Plan);
  assert.equal(implement.inputs[DeliveryPort.Feedback]?.type, DeliveryArtifactType.Findings);
  assert.equal(implement.inputs[DeliveryPort.Feedback]?.required, false);
  assert.equal(
    implement.outcomes[DeliveryOutcome.Implemented]?.outputs[DeliveryPort.Candidate]?.type,
    DeliveryArtifactType.Candidate,
  );
  assert.equal(stageContract(deliveryStages, { ...ref, version: 2 }), undefined);
});

test("the registry rejects duplicate and invalid contracts", () => {
  const first = deliveryStages[0];
  assert.ok(first);
  assert.throws(() => validateRegistry([...deliveryStages, first]), /duplicate registry contracts/);
  assert.throws(() => validateRegistry([{ ...first, version: 0 }]), /positive integer version/);
  assert.throws(
    () => validateRegistry([{ ...first, inputs: { requirements: { type: "requirements" } } }]),
    /artifact type requirements/,
  );
});
