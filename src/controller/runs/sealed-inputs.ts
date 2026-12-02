import type { RunRecord } from "../../store/run-store.js";
import { isRecord } from "../intake/openspec.js";
import { restoreDeliveryWorkflow } from "../workflow/restore.js";
import { digestBytes, digestRecord } from "./manifest-digest.js";

export function storedIntake(run: RunRecord) {
  const intake: unknown = JSON.parse(run.intakeJson);
  if (!isRecord(intake)) {
    throw new Error("Invalid stored intake");
  }
  return intake;
}

export function verifiedManifest(run: RunRecord) {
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
  return { manifest, manifestDigest: digest, baseRevision: manifest.base.revision };
}

export function assertSupportedRunWorkflow(run: RunRecord): void {
  const { manifest } = verifiedManifest(run);
  restoreDeliveryWorkflow(manifest.workflow);
}
