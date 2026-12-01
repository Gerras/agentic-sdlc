import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { renameSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { captureStartInputs } from "../src/controller/runs/manifest.js";
import { capturePlanningFiles } from "../src/controller/runs/manifest-planning.js";
import { change, createProject, stockSchema, writeFixture } from "./fixtures/intake-cli.js";
import {
  blank,
  seedExisting,
  taskOne,
  tasksDocument,
  taskTwo,
  zero,
} from "./fixtures/intake-export.js";

const mappings = { "1.1": taskOne, "1.2": taskTwo };

test("freezes canonical baseline and delta specs for the credentials capability", async (context) => {
  const project = createProject(context);
  const specRoot = join(project, "openspec");
  const tasks = tasksDocument(mappings, false).replaceAll("export#", "credentials#");
  seedExisting(specRoot, tasks);
  const baselineDir = join(specRoot, "specs");
  const deltaDir = join(specRoot, "changes", change, "specs");
  renameSync(join(baselineDir, "export"), join(baselineDir, "credentials"));
  renameSync(join(deltaDir, "export"), join(deltaDir, "credentials"));

  const target = { project, specRoot, change };
  const { intake, manifest } = await captureStartInputs(target);
  assert.equal(intake.status, "ready");
  const paths = manifest.planningFiles.map(({ path }) => path);
  assert.ok(paths.includes("specs/credentials/spec.md"));
  assert.ok(paths.includes(["changes", change, "specs/credentials/spec.md"].join("/")));
  assert.match(
    intake.scenarios.find(({ id }) => id === blank.replace("export#", "credentials#"))?.text ?? "",
    /blank/,
  );
  assert.match(
    intake.scenarios.find(({ id }) => id === zero.replace("export#", "credentials#"))?.text ?? "",
    /renders it as .0./,
  );

  const credentials = join(baselineDir, "credentials");
  const credentialTarget = join(baselineDir, "credentials.json");
  renameSync(credentials, credentialTarget);
  symlinkSync(credentialTarget, credentials, "junction");
  try {
    await assert.rejects(
      captureStartInputs(target),
      /OpenSpec input points into a credential path: specs\/credentials\/spec\.md/,
    );
  } finally {
    unlinkSync(credentials);
  }
});

test("frozen intake rejects a directory link that conflicts with skip_specs", async (context) => {
  const project = createProject(context);
  const specRoot = join(project, "openspec");
  seedExisting(
    specRoot,
    tasksDocument({
      "1.1": { ...taskOne, scenarios: [blank] },
      "1.2": { ...taskTwo, scenarios: [blank] },
    }),
  );
  const changeDir = join(specRoot, "changes", change);
  const deltaDir = join(changeDir, "specs");
  const linkTarget = join(deltaDir, ".hidden-delta");
  renameSync(join(deltaDir, "export"), linkTarget);
  writeFixture(changeDir, { ".openspec.yaml": `${stockSchema}skip_specs: true\n` });
  const target = { project, specRoot, change };
  assert.equal((await captureStartInputs(target)).intake.status, "ready");

  const link = join(deltaDir, "linked-capability");
  symlinkSync(linkTarget, link, "junction");
  try {
    const cli = fileURLToPath(
      new URL("../bin/openspec.js", import.meta.resolve("@fission-ai/openspec")),
    );
    const strict = spawnSync(
      process.execPath,
      [cli, "validate", "--strict", "--type", "change", change],
      {
        cwd: project,
        encoding: "utf8",
        env: { ...process.env, OPENSPEC_TELEMETRY: "0" },
      },
    );
    assert.ifError(strict.error);
    assert.equal(strict.status, 1);
    assert.match(strict.stdout + strict.stderr, /skip_specs is set.*spec files exist/);
    await assert.rejects(
      captureStartInputs(target),
      /Cannot freeze an OpenSpec link to a missing or non-file target: .*linked-capability/,
    );
  } finally {
    unlinkSync(link);
  }
});

test("counts a protected non-Markdown file under specs without freezing its contents", async (context) => {
  const project = createProject(context);
  const specRoot = join(project, "openspec");
  const task = { ...taskOne, scenarios: [blank] };
  seedExisting(specRoot, tasksDocument({ "1.1": task, "1.2": task }));
  const changeDir = join(specRoot, "changes", change);
  const deltaDir = join(changeDir, "specs");
  renameSync(join(deltaDir, "export"), join(deltaDir, ".hidden-delta"));
  writeFixture(changeDir, {
    ".openspec.yaml": `${stockSchema}skip_specs: true\n`,
    "specs/credentials/key.pem": "synthetic credential marker\n",
  });

  const target = { project, specRoot, change };
  const inputs = await capturePlanningFiles(target);
  assert.deepEqual(
    inputs.find(({ path }) => path.endsWith("/credentials/key.pem"))?.bytes,
    Buffer.alloc(0),
  );
  assert.ok(inputs.every(({ bytes }) => !bytes.includes("synthetic credential marker")));
  await assert.rejects(captureStartInputs(target), /skip_specs is set.*spec files exist/);

  writeFixture(changeDir, { "specs/credentials/private.md": "synthetic credential marker\n" });
  await assert.rejects(
    captureStartInputs(target),
    /Cannot freeze protected OpenSpec Markdown input: .*credentials\/private\.md/,
  );
});
