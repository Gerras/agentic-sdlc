import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  createRegistry,
  defineDoc,
  defineExtension,
  Harness,
  type TaskId,
} from "@earendil-works/pi-durable";
import { TaskOwner, TaskStatus } from "./durable-contract.js";
import { databaseFile } from "./durable-host.js";
import { openRunStorage } from "./durable-storage.js";
import { Budget, readBudget } from "./inference-budget.js";
import { publishFile } from "./publication.js";

import { restrictSubscriptionNetwork } from "./subscription-network.js";
import {
  currentSubscriptionRoute,
  storedSubscriptionRoute,
  subscriptionRoute,
} from "./subscription-policy.js";
import { probeResult, waitingCheckpoint } from "./subscription-report.js";

import {
  type ProbeAdmission,
  type ProbeReceipt,
  ProbeRetry,
  SubscriptionTask,
} from "./subscription-task.js";

const probeDocumentKind = "sdlc.subscription-qualification";
const Probe = defineDoc<{ runId: string; directory: string; task: TaskId<ProbeReceipt> | null }>({
  kind: probeDocumentKind,
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ runId: "", directory: "", task: null }),
  checkpointWhen: () => true,
});

/** Resolves the dedicated operator-owned profile without adopting model or credential overrides. */
function profilePath() {
  if (!process.env.LOCALAPPDATA) {
    throw new Error("The dedicated Pi subscription profile requires LOCALAPPDATA");
  }
  return resolve(process.env.LOCALAPPDATA, "agentic-sdlc", "pi-subscription");
}

/** Rejects qualification output inside the supervisor or credential directory. */
function outside(root: string, path: string) {
  const rel = relative(root, path);
  return isAbsolute(rel) || rel === ".." || rel.startsWith("../") || rel.startsWith("..\\");
}

/** Creates a separate no-tool qualification run or reopens its original native run identity. */
export async function qualifySubscription(
  stateDir: string,
  resume: string | undefined,
  signal: AbortSignal,
) {
  if (resume && !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u.test(resume)) {
    throw new Error("Expected a subscription qualification UUID");
  }
  const state = resolve(stateDir);
  const profile = resume ? undefined : profilePath();
  if (profile && (!outside(profile, state) || !outside(realpathSync(process.cwd()), state))) {
    throw new Error(
      "Qualification state directory must be outside the supervisor and subscription profile",
    );
  }
  if (!resume) {
    mkdirSync(state, { recursive: true });
  }
  const parent = realpathSync(state);
  if (profile && (!outside(profile, parent) || !outside(realpathSync(process.cwd()), parent))) {
    throw new Error(
      "Qualification state directory must be outside the supervisor and subscription profile",
    );
  }
  const runId = resume ?? randomUUID();
  const directory = join(parent, runId);
  if (!resume) {
    mkdirSync(directory);
  }
  if (realpathSync(directory) !== directory) {
    throw new Error("Subscription qualification directory identity changed");
  }
  const admission = profile ? { runId, directory, profile, route: subscriptionRoute } : undefined;
  return runProbe(directory, admission, signal);
}

/** Runs the single native task with one authoritative native budget and redacted report projection. */
async function runProbe(
  directory: string,
  admission: ProbeAdmission | undefined,
  signal: AbortSignal,
) {
  const file = join(directory, databaseFile);
  if (!admission && !existsSync(file)) {
    throw new Error("Unknown subscription qualification run");
  }
  const storage = await openRunStorage(file);
  const registry = createRegistry();
  registry.install(defineExtension({ name: "sdlc-subscription", tasks: [SubscriptionTask] }));
  let idle: (() => void) | undefined;
  let harness: Harness;
  try {
    harness = await Harness.open(
      storage,
      {
        models: createModels(),
        registry,
        onWake: (wake) => {
          if (!wake.active) {
            idle?.();
          }
        },
        // Native diagnostics can contain sensitive provider text. Keep reports redacted.
      },
      context,
    );
  } catch {
    await storage.close(context);
    throw new Error("Could not open native subscription qualification");
  }
  const restore = restrictSubscriptionNetwork();
  let closing: Promise<void> | undefined;
  const close = () => {
    closing ??= harness.close(context);
  };
  try {
    const root = await harness.root(context);
    if (admission) {
      await root.commit(async (tx) => {
        const doc = await tx.doc(Probe, root.id);
        if (doc.task !== null) {
          throw new Error("Subscription qualification already admitted");
        }
        doc.runId = admission.runId;
        doc.directory = admission.directory;
        const budget = await tx.doc(Budget, root.id);
        budget.maximumSubmissions = subscriptionRoute.maximumSubmissions;
        doc.task = await tx.createTask(SubscriptionTask, admission, {
          ownership: { kind: TaskOwner.Conversation },
        });
      }, context);
    }
    const doc = await harness.snapshot(Probe, root.id, context);
    if (!doc?.task || doc.runId !== basename(directory) || doc.directory !== directory) {
      throw new Error("Stored subscription qualification does not match the requested run");
    }
    const budget = await readBudget(harness, root.id, context);
    const before = await harness.getTask(doc.task, context);
    if (!before) {
      throw new Error("Missing native subscription qualification task");
    }
    const stored = before.input;
    // Native task input is the authoritative admitted route; verify its identity against the doc.
    if (
      !stored ||
      typeof stored !== "object" ||
      Array.isArray(stored) ||
      stored.runId !== doc.runId ||
      stored.directory !== doc.directory ||
      typeof stored.profile !== "string"
    ) {
      throw new Error("Invalid stored subscription admission");
    }
    const route = storedSubscriptionRoute(stored.route);
    if (budget.maximumSubmissions !== route.maximumSubmissions) {
      throw new Error("Invalid admitted submission allowance");
    }
    const routeChanged = !currentSubscriptionRoute(route);
    process.stderr.write(`Run admitted ${doc.runId} PID ${process.pid}\n`);
    if (before.state.status !== TaskStatus.Terminal && !routeChanged) {
      signal.addEventListener("abort", close, { once: true });
      if (signal.aborted) {
        close();
        throw new Error("Run close requested");
      }
      const waiting =
        before.state.status === TaskStatus.Sleeping
          ? waitingCheckpoint(before.state.checkpoint)
          : undefined;
      if (!admission && waiting && budget.remaining > 0) {
        const token = waiting.token;
        const result = await harness.signal(doc.task, ProbeRetry, token, { token }, context);
        if (result !== "delivered" && result !== "duplicate") {
          throw new Error("Subscription retry refused");
        }
      }
      const inactive = new Promise<void>((resolve) => {
        idle = resolve;
      });
      harness.resume();
      if (harness.wake().active) {
        await Promise.race([
          inactive,
          harness.closed.then(() => {
            throw new Error("Native qualification closed");
          }),
        ]);
      }
      if (closing) {
        throw new Error("Run close requested");
      }
    }
    const current = await harness.getTask(doc.task, context);
    const spent = await readBudget(harness, root.id, context);
    if (!current) {
      throw new Error("Missing native subscription qualification task");
    }
    const report = {
      runId: doc.runId,
      taskId: doc.task,
      route,
      budget: spent,
      ...probeResult(current.state, spent, route),
    };
    publishFile(
      directory,
      join(directory, "report.json"),
      Buffer.from(JSON.stringify(report, null, 2)),
    );
    return report;
  } catch (error) {
    if (closing) {
      await closing;
      throw new Error("Durable graceful close completed; resume the original run");
    }
    throw error;
  } finally {
    signal.removeEventListener("abort", close);
    try {
      await (closing ?? harness.close(context));
    } finally {
      restore();
    }
  }
}
