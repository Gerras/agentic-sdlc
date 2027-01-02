import { join } from "node:path";
import type { TestContext } from "node:test";
import { git } from "../../v2/candidate.js";
import { recoveryProject } from "./pi-recovery.js";
import { createProject, stockSchema, writeFixture } from "./project.js";

export const bugReport = "Negative values look wrong. Can you fix this?";
export const example = "It shows -$0.00 instead of $0.00.";

/** The developer's new repository has no prepared change, check or reference patch. */
export async function requestProject(t: TestContext) {
  const project = createProject(t);
  const { target, provider } = await recoveryProject(t, "request");
  writeFixture(project, {
    "app/openspec/config.yaml": stockSchema,
    "app/src/amount.ts":
      'export const formatAmount = (amount?: number) => amount === undefined ? "" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(amount);',
    "app/credentials.ts": "private",
    "sibling.ts": "other project",
  });
  git(project, "init", "-q");
  git(project, "add", "-A");
  git(
    project,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-qm",
    "Initial formatter",
  );
  const env = {
    AGENTIC_SDLC_PI_PROFILE: target.profile,
    AGENTIC_SDLC_PI_MODEL: "qualification/controlled",
    AGENTIC_SDLC_STATE_DIR: target.state,
  };
  return {
    project,
    stateDir: target.state,
    env,
    provider,
    source: join(project, "app/src/amount.ts"),
  };
}
