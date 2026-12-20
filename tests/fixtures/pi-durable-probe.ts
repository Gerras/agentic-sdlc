import { once } from "node:events";
import { appendFileSync } from "node:fs";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  createRegistry,
  defineDoc,
  defineExtension,
  defineSignal,
  defineTask,
  Harness,
  type TaskId,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { obj, str } from "@earendil-works/pi-schema";

const [db, mode, effects, taskId] = process.argv.slice(2);
if (!db || !mode || !effects) {
  throw new Error("Expected DB, probe mode and effect log");
}
const effectLog = effects;
const Doc = defineDoc<{ charge: number; successor: number | null }>({
  kind: "probe.state",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ charge: 0, successor: null }),
  checkpointWhen: () => true,
});
const Signal = defineSignal({ name: "probe.signal", version: 1, schema: obj({ decision: str() }) });

/** Terminates a task with its committed result. */
function terminal(result: string) {
  return { status: "terminal", outcome: { status: "completed", result } } as const;
}

const Child = defineTask<null, { phase: "effect" }, string>({
  name: "probe.repair",
  version: 1,
  initial: () => ({ phase: "effect" }),
  phases: {
    effect: async (_task, runtime, context) => {
      appendFileSync(effectLog, "effect\n");
      if (mode === "kill-effect") {
        process.kill(process.pid, "SIGKILL");
      }
      await runtime.commit(() => terminal("repaired"), context);
    },
  },
  abort: (_task, runtime, context) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

/** Probe parent checkpoints represent its transaction, child wait, then external decision wait. */
type ParentPhase = { phase: "review" } | { phase: "wait" } | { phase: "answer" };
const Parent = defineTask<null, ParentPhase, string>({
  name: "probe.delivery",
  version: 1,
  initial: () => ({ phase: "review" }),
  phases: {
    review: async (task, runtime, context) => {
      await runtime.commit(async (tx) => {
        const doc = await tx.doc(Doc, runtime.conversationId);
        doc.charge += 1;
        const child = await tx.createTask(Child, null, {
          ownership: { kind: "task", taskId: task.id },
        });
        doc.successor = child;
        return {
          status: "waiting",
          on: [child],
          policy: "allSettled",
          checkpoint: { phase: "wait" },
        };
      }, context);
      if (mode === "kill-review") {
        process.kill(process.pid, "SIGKILL");
      }
    },
    wait: (_task, runtime, context) =>
      runtime.commit(
        () => ({
          status: "sleeping",
          signals: [Signal.key("specific")],
          checkpoint: { phase: "answer" },
        }),
        context,
      ),
    answer: async (_task, runtime, context) => {
      const value = await runtime.readSignal(Signal, "specific", context);
      if (value?.kind !== "value") {
        throw new Error("Expected operator signal");
      }
      appendFileSync(effectLog, `continuation ${value.value.decision}\n`);
      await runtime.commit(() => terminal(value.value.decision), context);
    },
  },
  abort: (_task, runtime, context) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

const registry = createRegistry();
registry.install(defineExtension({ name: "probe", tasks: [Parent, Child] }));
// Deliberately use the default native backend to reproduce the writer gap.
let parked: (() => void) | undefined;
const harness = await Harness.open(
  await openNodeSqliteStorage(db),
  {
    models: createModels(),
    registry,
    onWake: (wake) => {
      if (!wake.active) {
        parked?.();
      }
    },
  },
  ctx,
);

/** Waits until the native scheduler has no runnable phase. */
async function waitParked() {
  const done = new Promise<void>((resolve) => {
    parked = resolve;
  });
  harness.resume();
  if (harness.wake().active) {
    await done;
  }
}
try {
  const root = await harness.root(ctx);
  if (mode === "hold") {
    process.stdout.write("opened\n");
    process.stdin.resume();
    await once(process.stdin, "data");
    process.stdin.pause();
  } else if (mode === "write") {
    await root.commit(async (tx) => {
      (await tx.doc(Doc, root.id)).charge += 1;
    }, ctx);
    process.stdout.write("second writer committed\n");
  } else {
    if (mode === "kill-review" || mode === "kill-effect") {
      const parent = await root.commit(
        (tx) => tx.createTask(Parent, null, { ownership: { kind: "conversation" } }),
        ctx,
      );
      process.stdout.write(`parent ${parent}\n`);
    }
    harness.resume();
    await waitParked();
    if (mode === "signal") {
      // The ID originated from the actual parent creation receipt.
      const id = Number(taskId) as TaskId<string>;
      process.stdout.write(
        `wrong ${await harness.signal(id, Signal, "wrong", { decision: "yes" }, ctx)}\n`,
      );
      process.stdout.write(
        `right ${await harness.signal(id, Signal, "specific", { decision: "yes" }, ctx)}\n`,
      );
      await waitParked();
      process.stdout.write(
        `duplicate ${await harness.signal(id, Signal, "specific", { decision: "yes" }, ctx)}\n`,
      );
    }
    process.stdout.write(`doc ${JSON.stringify(await harness.snapshot(Doc, root.id, ctx))}\n`);
    process.stdout.write(`inspect ${JSON.stringify(await harness.inspect(ctx))}\n`);
  }
} finally {
  await harness.close(ctx);
}
