import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { git } from "../v2/candidate.js";
import { discoveryFiles } from "../v2/discovery.js";
import { candidateTools } from "../v2/tools.js";
import { fixture } from "./fixtures/pi-project.js";
import { writeFixture } from "./fixtures/project.js";

test("discovery admits committed project sources but not sibling, hidden or local files", async (t) => {
  const { project } = fixture(t, "approve");
  writeFixture(project, {
    "app/openspec/config.yaml": "schema: spec-driven\n",
    "app/src/amount.ts": "export const amount = 1;",
    "app/.pi/hidden.ts": "ignore",
    "app/credentials.ts": "ignore",
    "app/.env": "ignore",
    "app/README.md": "Project notes",
    "app/tests/amount.test.ts": "test",
    "app2/sibling.ts": "ignore",
  });
  git(project, "add", "-A");
  git(
    project,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-qm",
    "sources",
  );
  writeFileSync(join(project, "app/local.ts"), "ignore");
  const allowed = discoveryFiles(project, "HEAD", "app/openspec");
  assert.deepEqual(allowed, [
    "app/README.md",
    "app/openspec/config.yaml",
    "app/src/amount.ts",
    "app/tests/amount.test.ts",
  ]);
  const { tools, preflight } = candidateTools(project, [], [], undefined, allowed, undefined, true);
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ["read", "find"],
  );
  assert.equal(await preflight("read", { path: "app/src/amount.ts" }), "app/src/amount.ts");
  await assert.rejects(preflight("find", { path: ".." }), /project root/u);
  for (const path of [
    "app/local.ts",
    "app/.pi/hidden.ts",
    "app2/sibling.ts",
    "app/../src/quantity.mjs",
  ]) {
    await assert.rejects(preflight("read", { path }), /approved read scope/u);
  }
});
