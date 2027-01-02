import { chmodSync, lstatSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { artifactDigest } from "./bindings.js";
import { CheckPhase, type NamedCheck } from "./check.js";
import { probeProgram } from "./check-probe-runner.js";
import type { RequestDraft } from "./request-draft.js";

const name = "draft-regression";
const file = "sdlc-draft-check.mjs";
const testFileMode = 0o644;

/** Selects one controller-owned pre-review check only for a validated, affected source module. */
export function draftCheck(draft: RequestDraft): NamedCheck | undefined {
  const { probe } = draft;
  if (probe === undefined) {
    return;
  }
  if (!draft.files.includes(probe.file) || probe.file === file) {
    throw new Error("Regression requires an affected source module");
  }
  const { text, examples } = probeProgram(probe);
  return {
    name,
    file,
    tests: examples.length,
    phase: CheckPhase.PreReview,
    probeDigest: artifactDigest(text),
    probe,
  };
}

/** Adds only to a staged copy, then checks and removes that exact file before the second digest. */
export function stageProbe(root: string, check: NamedCheck) {
  if (check.probe === undefined) {
    return () => {};
  }
  const { text, examples } = probeProgram(check.probe);
  if (
    check.name !== name ||
    check.file !== file ||
    check.phase !== CheckPhase.PreReview ||
    check.probeDigest !== artifactDigest(text) ||
    check.tests !== examples.length
  ) {
    throw new Error("Invalid sealed regression check");
  }
  const path = join(root, file);
  writeFileSync(path, text, { flag: "wx", mode: testFileMode });
  chmodSync(path, testFileMode);
  return () => {
    const entry = lstatSync(path);
    if (!entry.isFile() || entry.nlink !== 1 || !readFileSync(path).equals(Buffer.from(text))) {
      throw new Error("Generated regression check changed during execution");
    }
    unlinkSync(path);
  };
}
