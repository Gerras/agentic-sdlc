import { randomUUID } from "node:crypto";
import {
  closeSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { candidatePatchPath } from "./attempt.js";
import { patchBytes } from "./candidate.js";
import { type RunState, WriterExecutionStatus } from "./workflow-state.js";

/** Replaces a derived file in its own directory without following an existing link or mutating another inode. */
export function publishFile(directory: string, path: string, bytes: Buffer) {
  if (dirname(path) !== directory || realpathSync(directory) !== directory) {
    throw new Error("Derived output path is outside the canonical run directory");
  }
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (
    entry?.isFile() &&
    entry.nlink === 1 &&
    entry.size === bytes.length &&
    readFileSync(path).equals(bytes)
  ) {
    return;
  }
  const temporary = join(directory, `.${basename(path)}.${randomUUID()}.tmp`);
  const descriptor = openSync(temporary, "wx");
  try {
    try {
      writeFileSync(descriptor, bytes);
    } finally {
      closeSync(descriptor);
    }
    renameSync(temporary, path);
  } finally {
    if (lstatSync(temporary, { throwIfNoEntry: false })) {
      unlinkSync(temporary);
    }
  }
}

/** Recreates the exact committed attempt patches before publishing their derived report. */
export function publishPatches(state: RunState) {
  const { directory } = state.admission;
  const attempts = state.prerequisite ? [state.prerequisite, ...state.attempts] : state.attempts;
  const exports = attempts.map((attempt, index) => {
    const repair = index > 0 && !state.prerequisite;
    const writer = (repair ? state.executions : state.implementations).find(
      (generation) => generation.invocationId === attempt.candidate.binding.invocationId,
    );
    if (
      !writer ||
      writer.status !== WriterExecutionStatus.Completed ||
      writer.root !== attempt.root ||
      attempt.patchPath !== candidatePatchPath(directory, writer, repair)
    ) {
      throw new Error("Derived patch path has no committed candidate producer");
    }
    return { path: attempt.patchPath, bytes: patchBytes(attempt.candidate) };
  });
  for (const file of exports) {
    publishFile(directory, file.path, file.bytes);
  }
}
