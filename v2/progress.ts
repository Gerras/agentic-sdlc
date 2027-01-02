import { BACKGROUND_CONTEXT, type Context, withContextValue } from "@earendil-works/chord/context";
import type { WatchHandle } from "@earendil-works/chord/watch";
import type { ConversationId, Harness } from "@earendil-works/pi-durable";
import { Text } from "@earendil-works/pi-tui";
import type { report } from "./durable-report.js";
import { Budget, budgetSummary } from "./inference-budget.js";
import { budgetProgress, roleProgress, safeLabel, stageProgress } from "./progress-activity.js";
import { interactiveReport, runProgress } from "./progress-view.js";
import { type RoleActivity, roleActivityKey } from "./role-activity.js";
import { runObserverKey, type TaskTiming } from "./run-observer.js";
import type { start } from "./start.js";
import { Run, RunStatus, stateOf, WriterExecutionStatus } from "./workflow-state.js";

const minimumWidth = 24;
const maximumWidth = 160;
const maximumFrameLines = 20;
const defaultWidth = 80;
const millisecondsPerSecond = 1000;
const prefix = "[pi] ";
const WatchKind = { Value: "value" } as const;

/** Uses Pi's native text component on an optional shell display, without capturing keyboard input. */
export function shellProgress(output: NodeJS.WriteStream) {
  const watches: { stop: () => Promise<unknown> }[] = [];
  let active = true;
  let previousGraph = new Set<string>();
  let previousBudget = "";
  let previousRun = new Set<string>();
  let timing: TaskTiming | undefined;
  const disable = () => {
    active = false;
  };
  output.on("error", disable);

  /** Writes one bounded native frame and disconnects at backpressure or a presentation failure. */
  function show(lines: string[]) {
    if (!active || lines.length === 0) {
      return;
    }
    try {
      const width =
        Math.max(minimumWidth, Math.min(maximumWidth, output.columns || defaultWidth)) -
        prefix.length;
      const component = new Text(lines.slice(0, maximumFrameLines).join("\n"), 0, 0);
      const rendered = component.render(width).slice(0, maximumFrameLines);
      if (!output.write(rendered.map((line) => `${prefix}${line}\n`).join(""))) {
        disable();
      }
    } catch {
      disable();
    }
  }

  /** Attaches a serialized native watch with an initial snapshot; presentation failures end only the view. */
  async function follow<T>(
    watch: WatchHandle<T> | undefined,
    project: (value: T) => void | Promise<void>,
  ) {
    if (!watch) {
      disable();
      return;
    }
    watches.push(watch);
    try {
      if (active) {
        await project(watch.value);
      }
      watch.start(async (call) => {
        if (!active) {
          return;
        }
        try {
          if (call.kind === WatchKind.Value) {
            await project(call.value);
          } else {
            disable();
          }
        } catch {
          disable();
        }
      });
    } catch {
      disable();
    }
  }

  /** Recomputes unfinished time at render, but fixes terminal duration to the native end stamp. */
  function elapsed() {
    if (timing?.startedAt === undefined) {
      return [];
    }
    const duration = (timing.endedAt ?? Date.now()) - timing.startedAt;
    return [
      `Elapsed ${Math.max(0, Math.floor(duration / millisecondsPerSecond))}s including waits`,
    ];
  }

  return {
    timing: (task: TaskTiming) => {
      timing = task;
    },
    activity: (event: RoleActivity) => show([roleProgress(event)]),
    /** Reconstructs committed progress from the same owning Durable process, never from a report file. */
    async watch(harness: Harness, id: ConversationId, context: Context) {
      if (!active) {
        return;
      }
      try {
        let taskId: ReturnType<typeof stateOf>["workflowTask"];
        await follow(await harness.watchDoc(Run, id, context), (doc) => {
          const state = stateOf(doc.state);
          taskId = state.workflowTask;
          const lines = runProgress(state);
          show(lines.filter((line) => !previousRun.has(line)));
          previousRun = new Set(lines);
        });
        await follow(await harness.watchDoc(Budget, id, context), (doc) => {
          const line = budgetProgress(budgetSummary(doc));
          if (line !== previousBudget) {
            show([line]);
          }
          previousBudget = line;
        });
        await follow(await harness.watchTaskGraph(context), async (graph) => {
          const lines = Object.values(graph.tasks)
            .map(stageProgress)
            .filter((line): line is string => line !== undefined);
          show(lines.filter((line) => !previousGraph.has(line)));
          previousGraph = new Set(lines);
          const task = taskId && (await harness.getTask(taskId, context));
          if (task?.startedAt !== undefined) {
            timing = task;
            if (lines.length > 0) {
              show(elapsed());
            }
          }
        });
      } catch {
        disable();
      }
    },
    /** Presents the controller's final report only after its native outcome has been validated. */
    finish(value: ReturnType<typeof report>) {
      const result = interactiveReport(value);
      const { repair, run, replan } = value.traversals;
      const repairLimit = `Repair ${repair.used}/${repair.limit} used, ${repair.remaining} left`;
      const runLimit = `Run ${run.used}/${run.limit} used, ${run.remaining} left`;
      const statusText =
        value.status === RunStatus.Accepted ? "accepted, awaiting developer review" : value.status;
      show([
        `Run ${safeLabel(result.runId)}: ${statusText}`,
        ...elapsed(),
        `Developer | Remaining: ${result.remainingWork}`,
        ...(value.status === RunStatus.Paused && value.activeCheck
          ? ["Check stopped. Reconcile its recorded launch on resume."]
          : []),
        ...(value.status === RunStatus.Paused &&
        value.implementations.at(-1)?.status === WriterExecutionStatus.Running
          ? ["Implementation paused. Resume to retry in a fresh workspace."]
          : []),
        ...(value.status === RunStatus.Paused &&
        value.executions.at(-1)?.status === WriterExecutionStatus.Running
          ? ["Repair interrupted. Resume to reconcile its generation before any retry."]
          : []),
        ...(value.status === RunStatus.Paused && value.budget.held > 0
          ? ["Unresolved send retained. Inspect the private report."]
          : []),
        budgetProgress(value.budget),
        `Traversals | ${repairLimit} | ${runLimit}`,
        ...(replan ? [`Replan ${replan.used}/${replan.limit} used, ${replan.remaining} left`] : []),
        ...(result.budgetBlocker ? [result.budgetBlocker] : []),
        ...(result.nextAction ? [result.nextAction] : []),
        `Report: ${result.report}`,
        ...(result.patch ? [`Patch: ${result.patch}`] : []),
      ]);
    },
    stopped: () => show(["Delivery stopped. Inspect the original private run evidence."]),
    /** Detaches watches without blocking a workflow commit or waiting for a closed output sink. */
    async close() {
      await Promise.allSettled(watches.map((watch) => watch.stop()));
      // The single CLI-owned listener remains until process exit: the final
      // buffered terminal frame or a subsequent diagnostic may still hit EPIPE.
      disable();
    },
  };
}

/** A transient view over native state and sessions, scoped to a single CLI invocation. */
type ProgressDisplay = ReturnType<typeof shellProgress>;

/** Enables native rendering only for terminal stderr and leaves redirected machine output separate. */
export async function withProgress(action: (context: Context) => ReturnType<typeof start>) {
  let display: ProgressDisplay | undefined;
  try {
    if (process.stderr.isTTY) {
      display = shellProgress(process.stderr);
    }
  } catch {
    // Terminal initialization is optional.
  }
  let context = display
    ? withContextValue(roleActivityKey, display.activity, BACKGROUND_CONTEXT)
    : BACKGROUND_CONTEXT;
  if (display || process.stdout.isTTY || process.stderr.isTTY) {
    context = withContextValue(
      runObserverKey,
      {
        quietDiagnostics: true,
        ...(display ? { watch: display.watch, timing: display.timing } : {}),
      },
      context,
    );
  }
  try {
    const result = await action(context);
    try {
      if ("budget" in result) {
        display?.finish(result);
      }
    } catch {
      /* A final presentation cannot change the report. */
    }
    return result;
  } catch (error) {
    try {
      display?.stopped();
    } catch {
      /* Preserve the original workflow failure. */
    }
    throw error;
  } finally {
    try {
      await display?.close();
    } catch {
      /* Native Harness close already ended its watches. */
    }
  }
}
