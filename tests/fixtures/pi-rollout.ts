import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  createRegistry,
  defineExtension,
  Harness,
  type Storage,
  type TaskId,
} from "@earendil-works/pi-durable";
import { TaskOwner, TaskStatus } from "../../v2/durable-contract.js";
import { openRunStorage } from "../../v2/durable-storage.js";
import { durableActivity } from "../../v2/durable-wake.js";
import { RolloutTask, type SimulatedRolloutResult } from "../../v2/rollout.js";
import { rolloutInput } from "../../v2/rollout-contract.js";
import { JudgeTask } from "../../v2/rollout-judge.js";

/** Opens a disposable native store with just the simulated workflow and no providers. */
export async function simulate(t: TestContext, ...args: Parameters<typeof rolloutInput>) {
  const input = rolloutInput(...args);
  const directory = mkdtempSync(join(tmpdir(), "pi-rollout-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return (await simulateIn(directory, input)).outcome;
}

/** Exercises the same native task in a fresh owner, optionally observing actual fixture commits. */
export async function simulateIn(
  directory: string,
  input?: ReturnType<typeof rolloutInput>,
  observe?: (storage: Storage) => Promise<void>,
) {
  const registry = createRegistry();
  registry.install(defineExtension({ name: "sdlc", tasks: [RolloutTask, JudgeTask] }));
  const activity = durableActivity();
  const storage = await openRunStorage(join(directory, "workflow.sqlite"));
  await observe?.(storage);
  const harness = await Harness.open(
    storage,
    { registry, models: createModels(), onWake: activity.onWake },
    context,
  ).catch(async (error: unknown) => {
    await storage.close(context);
    throw error;
  });
  try {
    if (input) {
      const root = await harness.root(context);
      await root.commit(
        (tx) => tx.createTask(RolloutTask, input, { ownership: { kind: TaskOwner.Conversation } }),
        context,
      );
    }
    const tasks = () => storage.scanTasks({}, 32, undefined, context);
    const before = await tasks();
    const caller = before.items.find((task) => task.kind === RolloutTask.definition.name);
    if (!caller) {
      throw new Error("Missing simulated caller");
    }
    await activity.resumeUntilParked(harness);
    // The native scan erases the result type. The fixture registers exactly one task of this kind.
    const task = await harness.getTask(caller.id as TaskId<SimulatedRolloutResult>, context);
    if (task?.state.status !== TaskStatus.Terminal) {
      throw new Error("Simulation did not finish");
    }
    return { outcome: task.state.outcome, before: before.items, after: (await tasks()).items };
  } finally {
    await harness.close(context);
  }
}
