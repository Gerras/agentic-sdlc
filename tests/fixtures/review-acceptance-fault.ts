import assert from "node:assert/strict";
import { dirname } from "node:path";
import { inspectRunPolicy } from "../../src/controller/runs/policy-command.js";
import { RunStore } from "../../src/store/run-store.js";

const complete = RunStore.prototype.completeDeliverySuccessor;
Object.defineProperty(RunStore.prototype, "completeDeliverySuccessor", {
  /** Escalates after the reviewer returns a result but before its acceptance transaction. */
  async value(this: RunStore, ...args: Parameters<typeof complete>) {
    const [lease, completion] = args;
    assert.equal(completion.result.nodeId, "review");
    const { policy } = await inspectRunPolicy(lease.runId, dirname(this.databasePath), {
      kind: "escalate",
      taskId: "1.1",
      reason: "Hold the result after the reviewer returns",
    });
    assert.deepEqual(policy.eligibleTaskIds, []);
    return complete.apply(this, args);
  },
});
