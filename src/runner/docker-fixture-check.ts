import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fixtureExportPath } from "../adapters/fixture-implementer.js";
import {
  dockerMetadata,
  isolatedDocker,
  localDockerEndpoint,
  QualificationError,
  runDocker,
} from "./docker-check-command.js";
import { observedCheckPass } from "./docker-check-exit.js";
import {
  checkArguments,
  checkTimeoutMs,
  containerIdPattern,
  inspectProfile,
  removeOwnedContainer,
} from "./docker-check-profile.js";
import {
  type FixtureCheckStaging,
  fixtureCheckContainerPrefix,
  openCheckStaging,
} from "./docker-check-staging.js";
import {
  type FixtureCheckTarget,
  fixtureCheckEngine,
  fixtureCheckFile,
  fixtureCheckImage,
  fixtureCheckSource,
} from "./fixture-check.js";

/** Projects only the accepted source and supervisor-owned check into the two read-only binds. */
function prepareCheck(root: string, source: string) {
  const candidate = join(root, "candidate");
  const checks = join(root, "checks");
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
  return { candidate, checks };
}

/** Reconciles an interrupted check and tests the staged source under the caller's writer lock. */
export async function runFixtureCheck(
  target: FixtureCheckTarget,
  staging: FixtureCheckStaging,
  source: string,
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted) {
    return false;
  }
  if (!isAbsolute(target.executable) || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/u.test(target.context)) {
    throw new QualificationError(
      "Verify requires an absolute Docker executable and a local context",
    );
  }
  const executable = realpathSync(target.executable);
  const endpoint = localDockerEndpoint(runDocker, executable, target.context);
  const staged = openCheckStaging(staging, endpoint);
  const { key } = staging;
  const name = `${fixtureCheckContainerPrefix}${key}`;
  const { command: docker, attach } = isolatedDocker(
    runDocker,
    executable,
    endpoint,
    staged.prepareConfig(),
  );
  let needsReconciliation = staged.mayHaveContainer;
  try {
    // Reconcile prior bind sources before touching them. A fresh lookup can fail without claiming a socket.
    removeOwnedContainer(docker, name, key);
    needsReconciliation = false;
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
    staged.resetInputs();
    const { candidate, checks } = prepareCheck(staged.root, source);
    const args = checkArguments(
      fixtureCheckImage,
      name,
      key,
      candidate,
      checks,
      fixtureCheckFile,
      false,
    );
    staged.claimContainer();
    needsReconciliation = true;
    const id = dockerMetadata(docker(args), "create the check container");
    assert.match(id, containerIdPattern);
    inspectProfile(docker, id);
    const reply = await attach(id, checkTimeoutMs, signal);
    return reply !== undefined && !signal?.aborted && observedCheckPass(docker, id, reply);
  } finally {
    // Leave the claim and inputs recoverable if Docker cannot confirm container removal.
    if (needsReconciliation) {
      removeOwnedContainer(docker, name, key);
    }
    staged.remove();
  }
}
