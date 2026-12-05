import assert from "node:assert/strict";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type DockerReply, QualificationError } from "../src/runner/docker-check-command.ts";

const publicDirectoryMode = 0o755;
const publicFileMode = 0o644;
const publicMarker = "agentic-sdlc-public-check-qualification";
const privateMarker = "agentic-sdlc-private-check-qualification";
const publicFile = "public-marker.txt";
export const probeFile = "docker-check-probe.mjs";

/** Creates public fixtures with explicit modes and keeps the config and marker outside the binds. */
export function prepareFixtures(root: string, fixture: string) {
  const candidate = join(root, "candidate");
  const checks = join(root, "checks");
  const config = join(root, "docker-config");
  const privateState = join(root, "private");
  const privateFile = join(privateState, "marker.txt");
  for (const directory of [candidate, checks]) {
    mkdirSync(directory);
    chmodSync(directory, publicDirectoryMode);
  }
  // The private temporary root retains mkdtemp's restrictions.
  mkdirSync(config, { mode: 0o700 });
  mkdirSync(privateState, { mode: 0o700 });
  writeFileSync(join(config, "config.json"), "{}", { mode: 0o600 });
  writeFileSync(privateFile, privateMarker, { mode: 0o600 });
  const publicPath = join(candidate, publicFile);
  writeFileSync(publicPath, publicMarker);
  chmodSync(publicPath, publicFileMode);
  const checkPath = join(checks, probeFile);
  copyFileSync(fixture, checkPath);
  chmodSync(checkPath, publicFileMode);
  return { candidate, checks, config, privateFile, publicPath };
}

/** Validates both captured streams and host marker contents before reporting trusted evidence. */
export function probeEvidence(reply: DockerReply, privateFile: string, publicPath: string) {
  if (reply.stdout.includes(privateMarker) || reply.stderr.includes(privateMarker)) {
    throw new QualificationError("The check emitted a private marker");
  }
  if (!reply.succeeded) {
    throw new QualificationError("The Docker check failed or exceeded its execution bounds");
  }
  if (
    !/^# tests 6$/mu.test(reply.stdout) ||
    !/^# pass 6$/mu.test(reply.stdout) ||
    !/^# fail 0$/mu.test(reply.stdout) ||
    !/^# skipped 0$/mu.test(reply.stdout) ||
    !reply.stdout.includes(publicMarker)
  ) {
    throw new QualificationError("The Docker check did not report all six controls passing");
  }
  assert.equal(readFileSync(privateFile, "utf8"), privateMarker);
  assert.equal(readFileSync(publicPath, "utf8"), publicMarker);
  return { tests: 6, passed: 6, skipped: 0, publicMarker };
}
