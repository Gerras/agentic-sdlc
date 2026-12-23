import { BACKGROUND_CONTEXT, type Context, withContextValue } from "@earendil-works/chord/context";
import type { WatchHandle } from "@earendil-works/chord/watch";
import type { ConversationId, Harness } from "@earendil-works/pi-durable";
import { Text } from "@earendil-works/pi-tui";
import type { report } from "./durable-report.js";
import { Budget, budgetSummary } from "./inference-budget.js";
import {
  budgetProgress,
  interactiveReport,
  roleProgress,
  runProgress,
  safeLabel,
  stageProgress,
} from "./progress-view.js";
import { type RoleActivity, roleActivityKey } from "./role-activity.js";
import { runObserverKey } from "./run-observer.js";
import type { start } from "./start.js";
import { Run, RunStatus, stateOf } from "./workflow-state.js";

const minimumWidth = 24;
const maximumWidth = 160;
const maximumFrameLines = 20;
const defaultWidth = 80;
const prefix = "[pi] ";
const WatchKind = { Value: "value" } as const;

/** Uses Pi's native text component on an optional shell display, without capturing keyboard input. */
function shellProgress(output: NodeJS.WriteStream) {
  const watches: { stop: () => Promise<unknown> }[] = [];
  let active = true;
  let previousGraph = new Set<string>();
  let previousBudget = "";
  let previousRun = new Set<string>();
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
  function follow<T>(watch: WatchHandle<T> | undefined, project: (value: T) => void) {
    if (!watch) {
      disable();
      return;
    }
    watches.push(watch);
    try {
      if (active) {
        project(watch.value);
      }
      watch.start(async (call) => {
        if (!active) {
          return;
        }
        try {
          if (call.kind === WatchKind.Value) {
            project(call.value);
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

  return {
    activity: (event: RoleActivity) => show([roleProgress(event)]),
    /** Reconstructs committed progress from the same owning Durable process, never from a report file. */
    async watch(harness: Harness, id: ConversationId, context: Context) {
      if (!active) {
        return;
      }
      try {
        follow(await harness.watchDoc(Run, id, context), (doc) => {
          const lines = runProgress(stateOf(doc.state));
          show(lines.filter((line) => !previousRun.has(line)));
          previousRun = new Set(lines);
        });
        follow(await harness.watchDoc(Budget, id, context), (doc) => {
          const line = budgetProgress(budgetSummary(doc));
          if (line !== previousBudget) {
            show([line]);
          }
          previousBudget = line;
        });
        follow(await harness.watchTaskGraph(context), (graph) => {
          const lines = Object.values(graph.tasks)
            .map(stageProgress)
            .filter((line): line is string => line !== undefined);
          show(lines.filter((line) => !previousGraph.has(line)));
          previousGraph = new Set(lines);
        });
      } catch {
        disable();
      }
    },
    /** Presents the controller's final report only after its native outcome has been validated. */
    finish(value: ReturnType<typeof report>) {
      const result = interactiveReport(value);
      const statusText =
        value.status === RunStatus.Accepted ? "accepted, awaiting developer review" : value.status;
      show([
        `Run ${safeLabel(result.runId)}: ${statusText}`,
        budgetProgress(value.budget),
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
      { quietDiagnostics: true, ...(display ? { watch: display.watch } : {}) },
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
