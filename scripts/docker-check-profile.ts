import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import {
  dockerMetadata,
  isolatedDocker,
  localDockerEndpoint,
  QualificationError,
  type RunDocker,
  runDocker,
} from "../src/runner/docker-check-command.ts";
import {
  checkArguments,
  checkTimeoutMs,
  containerIdPattern,
  inspectProfile,
  removeOwnedContainer,
} from "../src/runner/docker-check-profile.ts";
import { prepareFixtures, probeEvidence, probeFile } from "./docker-check-fixtures.ts";

/** Names the local Docker executable, context and immutable image for the qualification. */
export type QualificationTarget = { executable: string; context: string; image: string };

/** Runs the fixed probe with a private Docker config and cleans up any accepted create. */
export function qualifyDockerCheck(
  target: QualificationTarget,
  fixture: string,
  run: RunDocker = runDocker,
) {
  const endpoint = localDockerEndpoint(run, target.executable, target.context);
  const parent = realpathSync(tmpdir());
  const root = mkdtempSync(join(parent, "agentic-check-profile-"));
  try {
    const inputs = prepareFixtures(root, fixture);
    const { command: docker } = isolatedDocker(run, target.executable, endpoint, inputs.config);
    const engine = dockerMetadata(
      docker([
        "version",
        "--format",
        "{{.Client.Version}} {{.Server.Version}} {{.Server.Os}}/{{.Server.Arch}}",
      ]),
      "identify the local engine",
    );
    if (
      !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)? \d+\.\d+\.\d+(?:[-+][\w.-]+)? linux\/[\w-]+$/u.test(engine)
    ) {
      throw new QualificationError("The check profile requires local Linux containers");
    }
    assert.equal(
      dockerMetadata(
        docker(["image", "inspect", "--format", "{{.Id}}", target.image]),
        "inspect the local image",
      ),
      target.image,
    );

    const name = `agentic-check-profile-${randomUUID()}`;
    const owner = randomUUID();
    const args = checkArguments(
      target.image,
      name,
      owner,
      inputs.candidate,
      inputs.checks,
      probeFile,
    );
    try {
      const id = dockerMetadata(docker(args), "create the qualification container");
      assert.match(id, containerIdPattern);
      const mounts = inspectProfile(docker, id);
      const probes = probeEvidence(
        docker(["start", "--attach", id], checkTimeoutMs),
        inputs.privateFile,
        inputs.publicPath,
      );
      return { engine, image: target.image, mounts, ...probes };
    } finally {
      removeOwnedContainer(docker, name, owner);
    }
  } finally {
    // Only the directory created by this invocation is eligible for recursive cleanup.
    const actual = realpathSync(root);
    assert.match(relative(parent, actual), /^agentic-check-profile-[^/\\]+$/u);
    rmSync(actual, { recursive: true, force: true });
  }
}
