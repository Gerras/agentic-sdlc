import { setTimeout } from "node:timers/promises";
import { resumeRun } from "../../src/controller/runs/resume-run.js";

const [runId, state] = process.argv.slice(2);
if (!runId || !state || !process.send) {
  throw new Error("Expected a run, state directory and test IPC channel");
}

await resumeRun(runId, state, {
  async invoke() {
    process.send?.("owns-dispatch");
    // Keep the fixture process alive at the point where its dispatch has a committed owner.
    await setTimeout(60_000);
    throw new Error("The fixture was still running after its test window");
  },
});
