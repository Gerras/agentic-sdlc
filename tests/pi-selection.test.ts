import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { change } from "./fixtures/pi-project.js";
import { recoveryProject, reportOf } from "./fixtures/pi-recovery.js";
import { commitFixture } from "./fixtures/pi-risk.js";

/** Commits a second stable task while leaving the working tree's single-task mapping intact. */
function addTask(
  target: { project: string; base: string },
  dependsOn: string[],
  checked: boolean,
  separateCheck = false,
) {
  const path = `openspec/changes/${change}/tasks.md`;
  const scenario = "quantity#Preserve%20zero/Stored%20zero";
  const task = { scenarios: [scenario], writeScope: ["src/quantity.mjs"], checks: ["quantity"] };
  const mapping = {
    "1.1": { ...task, dependsOn: [] },
    "1.2": separateCheck
      ? {
          dependsOn,
          scenarios: ["quantity#Preserve%20blank/Missing%20quantity"],
          writeScope: ["src/quantity.mjs", "checks"],
          checks: ["blank"],
        }
      : { ...task, dependsOn },
  };
  const tasks = `## Tasks

- [${checked ? "x" : " "}] 1.1 Render zero
- [ ] 1.2 Check zero

\`\`\`harness-tasks
${JSON.stringify(mapping)}
\`\`\`
`;
  commitFixture(target, path, tasks);
}

test("a checked prerequisite alone cannot release its dependent", async (t) => {
  const run = await recoveryProject(t, "approve", undefined, { maximumSubmissions: 1 });
  addTask(run.target, ["1.1"], true);
  const result = await run.startRun().done;
  assert.equal(result.code, 1);
  assert.match(result.stderr, /approved dependencies/u);
  assert.equal(run.provider.arrivals.length, 0);
});

test("a broad grant cannot overwrite a different task's named check", async (t) => {
  const run = await recoveryProject(t, "correct-first");
  writeFileSync(
    join(run.target.project, "openspec/harness.json"),
    JSON.stringify({
      checks: ["quantity", "blank"],
      checkProfiles: {
        quantity: { file: "checks/quantity.test.mjs", tests: 1 },
        blank: { file: "checks/blank.test.mjs", tests: 1 },
      },
    }),
  );
  addTask(run.target, [], true, true);
  const result = await run.startRun().done;
  assert.equal(result.code, 0, result.stderr);
  const report = reportOf(result.stdout);
  const attempt = report.attempts[0];
  assert.ok(attempt);
  assert.deepEqual(
    attempt.checks.map((check) => check.name),
    ["blank"],
  );
  const file = "checks/quantity.test.mjs";
  assert.ok(attempt.implementation.toolEvents.some((event) => event.path === file && event.error));
  assert.equal(
    readFileSync(join(attempt.root, file), "utf8"),
    readFileSync(join(run.target.project, file), "utf8"),
  );
});
