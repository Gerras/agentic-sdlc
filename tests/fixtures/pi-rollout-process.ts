import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { Storage } from "@earendil-works/pi-durable";
import { isRecord } from "../../src/controller/intake/openspec.js";
import { RolloutTask } from "../../v2/rollout.js";
import { rolloutInput } from "../../v2/rollout-contract.js";
import { type JudgeCall, JudgeTask, type Judgment, judgeReturn } from "../../v2/rollout-judge.js";
import { simulateIn } from "./pi-rollout.js";

const [, , directory, mode] = process.argv;
if (!directory || !mode) {
  throw new Error("Expected a disposable simulation directory and boundary");
}

/** Challenges the real application return boundary while the owner still waits for B. */
async function challengeReturn(storage: Storage) {
  const { items } = await storage.scanTasks({}, 3, undefined, context);
  const [caller, first, second] = items;
  assert.ok(caller?.state.status === "waiting" && first && second);
  assert.deepEqual(caller.state.on, [second.id]);
  const { checkpoint } = caller.state;
  assert.ok(isRecord(checkpoint) && isRecord(checkpoint.call));
  assert.equal(checkpoint.id, second.id);
  assert.deepEqual(checkpoint.call, second.input);
  assert.equal(first.kind, JudgeTask.definition.name);
  assert.equal(second.kind, JudgeTask.definition.name);
  // Native scans erase the task's input and result types. Both records are from the registered Judge.
  const call = checkpoint.call as JudgeCall;
  const id = second.id as Parameters<typeof judgeReturn>[1];
  const previous = first as NonNullable<Parameters<typeof judgeReturn>[3]>;
  assert.ok(previous.state.status === "terminal" && previous.state.outcome.status === "completed");
  assert.throws(
    () => judgeReturn(call, id, { reason: "tasks", ended: [first.id] }, previous),
    /Unexpected Judge return/u,
  );
  if (mode === "confirm") {
    // Use the actual terminal B record, substituting only A's judgment under the expected wake.
    const current = second as NonNullable<Parameters<typeof judgeReturn>[3]>;
    assert.ok(current.state.status === "terminal" && current.state.outcome.status === "completed");
    const prior: Judgment = previous.state.outcome.result;
    // The narrowed terminal record keeps its original identity and state apart from the result.
    const substituted = {
      ...current,
      state: { ...current.state, outcome: { ...current.state.outcome, result: prior } },
    } as typeof current;
    assert.throws(
      () => judgeReturn(call, id, { reason: "tasks", ended: [second.id] }, substituted),
      /Incompatible Judge result/u,
    );
  }
  assert.deepEqual(await storage.task(caller.id, context), caller);
}

/** Stops this fixture process synchronously after the indicated real storage commit. */
async function interrupt(storage: Storage) {
  if (mode === "return" || mode === "confirm") {
    await challengeReturn(storage);
  }
  const commit = storage.commit.bind(storage);
  storage.commit = async (...args) => {
    const result = await commit(...args);
    if (result.kind !== "stored") {
      return result;
    }
    for (const write of args[0].flat()) {
      if (write.type !== "task") {
        continue;
      }
      const { kind, state, input } = write.value;
      if (
        mode === "waiting" &&
        kind === RolloutTask.definition.name &&
        state.status === "waiting" &&
        isRecord(state.checkpoint) &&
        isRecord(state.checkpoint.call) &&
        state.checkpoint.call.site === "confirm"
      ) {
        process.exit(41);
      }
      if (
        mode === "return" &&
        kind === JudgeTask.definition.name &&
        state.status === "terminal" &&
        isRecord(input) &&
        input.site === "confirm"
      ) {
        process.exit(42);
      }
      if (
        mode === "nested" &&
        kind === RolloutTask.definition.name &&
        (state.status === "pending" || state.status === "running") &&
        isRecord(state.checkpoint) &&
        state.checkpoint.phase === "judge" &&
        Array.isArray(state.checkpoint.traversals) &&
        state.checkpoint.traversals.length === 3
      ) {
        process.exit(43);
      }
    }
    return result;
  };
}

const target = { release: "r1", rollout: "canary", environment: "fixture", observed: null };
let input: ReturnType<typeof rolloutInput> | undefined;
if (mode === "waiting") {
  input = rolloutInput({ ...target, observed: true });
} else if (mode === "nested") {
  input = rolloutInput(target, undefined, [null, null, true]);
}
const result = await simulateIn(directory, input, interrupt);
process.stdout.write(JSON.stringify(result));
