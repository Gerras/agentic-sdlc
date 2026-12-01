import { execFileSync } from "node:child_process";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { captureStartInputs } from "../../src/controller/runs/manifest.js";
import type { RunRecord } from "../../src/store/run-record.js";
import { change, createProject } from "./intake-cli.js";
import { seedExisting, taskOne, tasksDocument, taskTwo } from "./intake-export.js";

export async function record(project: string): Promise<RunRecord> {
  const specRoot = join(project, "openspec");
  const { intake, manifest } = await captureStartInputs({ project, specRoot, change });
  return {
    project,
    specRoot,
    change,
    runId: "12345678-1234-4567-8123-123456789abc",
    startSequence: 1,
    intakeJson: JSON.stringify(intake),
    manifestJson: JSON.stringify(manifest),
    intent: {
      status: "pending",
      invocationId: "intake-fixture",
      stage: "intake",
      resultJson: null,
    },
    lease: null,
    policyEvents: [],
  };
}

export function fixture(context: TestContext) {
  const project = createProject(context);
  seedExisting(join(project, "openspec"), tasksDocument({ "1.1": taskOne, "1.2": taskTwo }, false));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Harness test",
        "-c",
        "user.email=harness@example.invalid",
        "-c",
        "core.fsmonitor=false",
        ...args,
      ],
      { cwd: project, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ).trimEnd();
  const init = () => {
    git("init", "--quiet", "--object-format=sha1");
    git("config", "--local", "core.autocrlf", "false");
  };
  const commit = () => {
    git("commit", "--quiet", "--no-gpg-sign", "-m", "Candidate fixture");
    return git("rev-parse", "HEAD");
  };
  return { project, git, init, commit };
}
