import assert from "node:assert/strict";
import { inspectRunPolicy } from "../../src/controller/runs/policy-command.js";
import { RunStageStore } from "../../src/store/run-stage-store.js";

const stateDirectory = process.argv[process.argv.indexOf("--state-dir") + 1];
assert.ok(process.argv.includes("--state-dir") && stateDirectory);
const complete = RunStageStore.prototype.completeDeliverySuccessor;
Object.defineProperty(RunStageStore.prototype, "completeDeliverySuccessor", {
  /** Escalates after the reviewer returns a result but before its acceptance transaction. */
  async value(this: RunStageStore, ...args: Parameters<typeof complete>) {
    const [lease, completion] = args;
    assert.equal(completion.result.nodeId, "review");
    const { policy } = await inspectRunPolicy(lease.runId, stateDirectory, {
      kind: "escalate",
      taskId: "1.1",
      reason: "Hold the result after the reviewer returns",
    });
    assert.deepEqual(policy.eligibleTaskIds, []);
    return complete.apply(this, args);
  },
});
