import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, defineExtension, Harness } from "@earendil-works/pi-durable";
import { TaskOwner, TaskStatus } from "../../v2/durable-contract.js";
import { openRunStorage } from "../../v2/durable-storage.js";
import { durableActivity } from "../../v2/durable-wake.js";
import { RolloutTask } from "../../v2/rollout.js";
import { type RollbackGrant, type Rollout, rolloutInput } from "../../v2/rollout-contract.js";
import { JudgeTask } from "../../v2/rollout-judge.js";

/** Opens a disposable native store with just the simulated workflow and no providers. */
export async function simulate(t: TestContext, target: Rollout, grant?: RollbackGrant) {
  const input = rolloutInput(target, grant);
  const directory = mkdtempSync(join(tmpdir(), "pi-rollout-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const registry = createRegistry();
  registry.install(defineExtension({ name: "sdlc", tasks: [RolloutTask, JudgeTask] }));
  const activity = durableActivity();
  const storage = await openRunStorage(join(directory, "workflow.sqlite"));
  const harness = await Harness.open(
    storage,
    { registry, models: createModels(), onWake: activity.onWake },
    context,
  ).catch(async (error: unknown) => {
    await storage.close(context);
    throw error;
  });
  try {
    const root = await harness.root(context);
    const id = await root.commit(
      (tx) => tx.createTask(RolloutTask, input, { ownership: { kind: TaskOwner.Conversation } }),
      context,
    );
    await activity.resumeUntilParked(harness);
    const task = await harness.getTask(id, context);
    if (task?.state.status !== TaskStatus.Terminal) {
      throw new Error("Simulation did not finish");
    }
    return task.state.outcome;
  } finally {
    await harness.close(context);
  }
}
