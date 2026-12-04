import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { fixtureExportPath } from "../adapters/fixture-implementer.js";
import {
  dockerMetadata,
  isolatedDocker,
  localDockerEndpoint,
  QualificationError,
  runDocker,
} from "./docker-check-command.js";
import {
  checkArguments,
  checkTimeoutMs,
  containerIdPattern,
  inspectProfile,
  removeOwnedContainer,
} from "./docker-check-profile.js";
import {
  type FixtureCheckTarget,
  fixtureCheckEngine,
  fixtureCheckFile,
  fixtureCheckImage,
  fixtureCheckSource,
  observedFixturePass,
} from "./fixture-check.js";

const workPrefix = "agentic-fixture-verify-";

/** Projects only the accepted source and supervisor-owned check into the two read-only binds. */
function prepareCheck(root: string, source: string) {
  const candidate = join(root, "candidate");
  const checks = join(root, "checks");
  const config = join(root, "docker-config");
  mkdirSync(config, { mode: 0o700 });
  writeFileSync(join(config, "config.json"), "{}", { mode: 0o600 });
  for (const path of [candidate, join(candidate, "src"), checks]) {
    mkdirSync(path);
    chmodSync(path, 0o755);
  }
  const files = [
    { path: join(candidate, fixtureExportPath), contents: source },
    { path: join(checks, fixtureCheckFile), contents: fixtureCheckSource },
  ];
  for (const { path, contents } of files) {
    writeFileSync(path, contents);
    chmodSync(path, 0o644);
  }
  return { candidate, checks, config };
}

/** Runs the qualified check for an accepted fixture source, with no checkout or state mounts. */
export async function runFixtureCheck(
  target: FixtureCheckTarget,
  attemptKey: string,
  source: string,
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted) {
    return false;
  }
  if (
    !isAbsolute(target.executable) ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/u.test(target.context) ||
    !/^[a-f0-9]{64}$/u.test(attemptKey)
  ) {
    throw new QualificationError(
      "Verify requires an absolute Docker executable and a local context",
    );
  }
  const executable = realpathSync(target.executable);
  const endpoint = localDockerEndpoint(runDocker, executable, target.context);
  const parent = realpathSync(tmpdir());
  const root = mkdtempSync(join(parent, workPrefix));
  const name = `${workPrefix}${attemptKey}`;
  try {
    const { candidate, checks, config } = prepareCheck(root, source);
    const { command: docker, attach } = isolatedDocker(runDocker, executable, endpoint, config);
    const engine = dockerMetadata(
      docker([
        "version",
        "--format",
        "{{.Client.Version}} {{.Server.Version}} {{.Server.Os}}/{{.Server.Arch}}",
      ]),
      "identify the local engine",
    );
    if (engine !== fixtureCheckEngine) {
      throw new QualificationError("The Docker check engine differs from the qualified profile");
    }
    // Under the run's OS writer lock, reconcile a container left by this attempt's previous owner.
    removeOwnedContainer(docker, name, attemptKey);
    const args = checkArguments(
      fixtureCheckImage,
      name,
      attemptKey,
      candidate,
      checks,
      fixtureCheckFile,
    );
    try {
      const id = dockerMetadata(docker(args), "create the check container");
      assert.match(id, containerIdPattern);
      inspectProfile(docker, id);
      const reply = await attach(id, checkTimeoutMs, signal);
      return reply.succeeded && observedFixturePass(reply.stdout);
    } finally {
      removeOwnedContainer(docker, name, attemptKey);
    }
  } finally {
    const actual = realpathSync(root);
    assert.match(relative(parent, actual), /^agentic-fixture-verify-[^/\\]+$/u);
    rmSync(actual, { recursive: true, force: true });
  }
}
