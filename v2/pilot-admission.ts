import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { ReadyIntakeTask } from "../src/controller/intake/tasks.js";
import { artifactDigest } from "./bindings.js";
import { digest, git } from "./candidate.js";
import type { NamedCheck } from "./check.js";
import type { RoleReceipt } from "./invoke.js";
import { type SubscriptionRoute, subscriptionRoute } from "./subscription-policy.js";

export const pilotChange = "add-repair-approval-help";
export const pilotFile = "v2/cli.ts";
const pilotScenario = "cli-help#Repair%20approval%20guidance/Approve%20one%20pending%20repair";
const pilotCheckName = "repair-approval-help";
const pilotCheckFile = "openspec/changes/add-repair-approval-help/repair-approval-help.test.mjs";
export const pilotSubmissionLimit = 14;

// The next supervised pilot's prepared task material. The explicit live authorization
// is separate; the supervisor holds these exact inputs independently of the adopter.
const approvedBlobs = {
  "openspec/changes/add-repair-approval-help/.openspec.yaml":
    "8c3ce8a7cbf61c581c43ed8450aa1ac2c732a64e",
  "openspec/changes/add-repair-approval-help/proposal.md":
    "57485ecb36047fefb322d439492c811451406cfc",
  "openspec/changes/add-repair-approval-help/design.md": "3f0b70b90fe7b894c090b6c625400ccd3448734b",
  "openspec/changes/add-repair-approval-help/tasks.md": "32f1b2def318731cc63d580f38d549ea898dcb95",
  "openspec/changes/add-repair-approval-help/specs/cli-help/spec.md":
    "e28f07e11f7388e42a7e8701e3735a7302872f7b",
  "openspec/changes/add-repair-approval-help/repair-approval-help.test.mjs":
    "7840b62f6151be52557514a61fcd789c324a409a",
  "openspec/harness.json": "e05794cc0ae759c77e6c964d73689b3427328bf1",
  "openspec/config.yaml": "94a8e18403f49b42bde83735d0b9db714e59f5be",
} as const;

/** The external, independently built supervisor identity retained by one live run. */
export interface SupervisorPin {
  revision: string;
  buildDigest: string;
  lockDigest: string;
}

/** The approved subscription delivery route and exact supervisor build for native phase replay. */
export interface PilotAdmission {
  route: SubscriptionRoute;
  supervisor: SupervisorPin;
}

/** Tests whether paths identify separate directories (including different drive roots). */
function outside(root: string, path: string) {
  const rel = relative(root, path);
  return isAbsolute(rel) || rel === ".." || rel.startsWith("../") || rel.startsWith("..\\");
}

/** Pins the actual clean supervisor checkout, compiled tree and frozen dependency lock. */
function supervisorPin(): SupervisorPin {
  const root = realpathSync(process.cwd());
  const build = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
  if (build !== join(root, "dist") || git(root, "status", "--porcelain") !== "") {
    throw new Error("Subscription delivery requires the clean external built supervisor");
  }
  const revision = git(root, "rev-parse", "HEAD").trim();
  for (const [path, blob] of Object.entries(approvedBlobs)) {
    if (git(root, "rev-parse", `${revision}:${path}`).trim() !== blob) {
      throw new Error("Subscription pilot approval material changed");
    }
  }
  return {
    revision,
    buildDigest: digest(build),
    lockDigest: createHash("sha256")
      .update(readFileSync(join(root, "bun.lock")))
      .digest("hex"),
  };
}

/** Admits only the selected scoped pilot task on the exact external supervisor's pinned Git base. */
export function admitPilot(
  project: string,
  stateDir: string,
  revision: string,
  profile: string,
  change: string,
  specRoot: string,
  maximum: number | undefined,
  repairApproval: boolean | undefined,
) {
  const supervisor = supervisorPin();
  const root = realpathSync(process.cwd());
  if (
    revision !== supervisor.revision ||
    !outside(root, project) ||
    !outside(project, root) ||
    !outside(root, stateDir) ||
    !outside(project, stateDir) ||
    !outside(profile, stateDir) ||
    change !== pilotChange ||
    specRoot !== "openspec" ||
    maximum === undefined ||
    !Number.isSafeInteger(maximum) ||
    maximum < 1 ||
    maximum > pilotSubmissionLimit ||
    !repairApproval
  ) {
    throw new Error(
      "Subscription delivery requires the approved pilot, exact supervisor base, external state and bounded repair approval",
    );
  }
  return { route: subscriptionRoute, supervisor };
}

/** Rechecks the exact trusted task mapping and independently protected check before role admission. */
export function requirePilotTask(
  task: ReadyIntakeTask,
  checks: readonly NamedCheck[],
  base: string,
  root: string,
  admission: PilotAdmission,
) {
  if (
    base !== admission.supervisor.revision ||
    task.id !== "1.1" ||
    task.checked ||
    task.dependsOn.length > 0 ||
    task.scenarios.length !== 1 ||
    task.scenarios[0] !== pilotScenario ||
    task.writeScope.length !== 1 ||
    task.writeScope[0] !== pilotFile ||
    task.checks.length !== 1 ||
    task.checks[0] !== pilotCheckName ||
    checks.length !== 1 ||
    checks[0]?.file !== pilotCheckFile ||
    checks[0]?.tests !== 1 ||
    checks[0]?.phase !== "pre-review"
  ) {
    throw new Error("Incompatible approved pilot mapping");
  }
  for (const [path, blob] of Object.entries(approvedBlobs)) {
    if (git(root, "hash-object", "--no-filters", "--", path).trim() !== blob) {
      throw new Error("Subscription pilot approval bytes changed");
    }
  }
}

/** Refuses any active phase on a changed supervisor build or model/effort route. */
export function requirePilotSupervisor(admission: PilotAdmission) {
  if (
    artifactDigest(admission.route) !== artifactDigest(subscriptionRoute) ||
    artifactDigest(admission.supervisor) !== artifactDigest(supervisorPin())
  ) {
    throw new Error("Admitted subscription supervisor or route changed");
  }
}

/** Validates that each accepted live receipt came from the admitted subscription route and file grant. */
export function requirePilotReceipt(receipt: RoleReceipt, admission: PilotAdmission) {
  if (
    receipt.provider !== admission.route.provider ||
    receipt.model !== admission.route.model ||
    receipt.thinking !== admission.route.effort ||
    receipt.sdk !== "1.7.0" ||
    receipt.worker.readScope?.length !== 1 ||
    receipt.worker.readScope[0] !== pilotFile
  ) {
    throw new Error("Subscription role receipt differs from admitted route or read scope");
  }
}
