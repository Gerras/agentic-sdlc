import { writeSync } from "node:fs";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { Harness } from "@earendil-works/pi-durable";
import { PauseStatus } from "../../v2/control.js";
import { Run } from "../../v2/workflow-state.js";

// Observe the native boundary on this disposable CLI only, without substituting task results.
if (/[\\/]dist[\\/]v2[\\/]cli\.js$/u.test(process.argv[1] ?? "")) {
  const open = Harness.open;
  Harness.open = async (...args) => {
    const harness = await open(...args);
    const abort = harness.abortTask.bind(harness);
    harness.abortTask = async (...params) => {
      const result = await abort(...params);
      if (result === "marked" && process.argv.includes("--cancel")) {
        writeSync(process.stderr.fd, "Native abort committed\n");
        process.kill(process.pid, "SIGKILL");
      }
      return result;
    };
    const close = harness.close.bind(harness);
    harness.close = async (...params) => {
      if (process.argv.includes("--controls")) {
        const root = await harness.root(context);
        const doc = await harness.snapshot(Run, root.id, context);
        if (doc?.control?.status === PauseStatus.Requested) {
          writeSync(process.stderr.fd, "Pause intent committed\n");
          process.kill(process.pid, "SIGKILL");
        }
      }
      return close(...params);
    };
    return harness;
  };
}
