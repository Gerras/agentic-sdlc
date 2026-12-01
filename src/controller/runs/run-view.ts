import type { RunRecord } from "../../store/run-store.js";
import { isRecord } from "../intake/openspec.js";
import { digestBytes, digestRecord } from "./manifest-digest.js";
import { reportPath } from "./reports.js";

export function storedIntake(run: RunRecord) {
  const intake: unknown = JSON.parse(run.intakeJson);
  if (!isRecord(intake)) {
    throw new Error("Invalid stored intake");
  }
  return intake;
}

export function manifestIdentity(run: RunRecord) {
  const manifest: unknown = JSON.parse(run.manifestJson);
  if (
    !isRecord(manifest) ||
    typeof manifest.digest !== "string" ||
    !isRecord(manifest.base) ||
    typeof manifest.base.revision !== "string"
  ) {
    throw new Error("Invalid stored manifest identity");
  }
  const { digest, ...payload } = manifest;
  if (digestRecord(payload) !== digest || manifest.intakeDigest !== digestBytes(run.intakeJson)) {
    throw new Error(`Stored inputs do not match the sealed manifest for run ${run.runId}`);
  }
  return { manifestDigest: digest, baseRevision: manifest.base.revision };
}

export function runSummary(run: RunRecord) {
  return {
    runId: run.runId,
    reportPath: reportPath(run),
    invocationId: run.intent.invocationId,
    dispatchStatus: run.intent.status,
    ...manifestIdentity(run),
  };
}
