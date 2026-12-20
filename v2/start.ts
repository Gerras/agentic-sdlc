import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { IntakeStatus } from "../src/controller/intake/intake-status.js";
import { startIntake } from "../src/controller/intake/start.js";
import { checkout, digest, seal } from "./candidate.js";
import { namedCheck, runCheck } from "./check.js";
import { dispatch, initializePi, openRole, Role } from "./roles.js";

/** Inputs explicitly selected by the operator for this single-task delivery. */
export interface StartRequest {
  project: string;
  specRoot: string;
  change: string;
  revision: string;
  requestKey: string;
  stateDir?: string;
  profile: string;
  model: string;
}

export const DeliveryStatus = { Accepted: "accepted", Unverified: "unverified" } as const;

/** Rejects an evidence directory inside the adopting checkout. */
function outside(project: string, path: string) {
  const rel = relative(project, path);
  return isAbsolute(rel) || rel === ".." || rel.startsWith("../") || rel.startsWith("..\\");
}

/** Parses the independent reviewer's exact structured final decision. */
function approved(response: string | undefined, candidateDigest: string) {
  try {
    const review: unknown = JSON.parse(response ?? "");
    return (
      typeof review === "object" &&
      review !== null &&
      "decision" in review &&
      review.decision === "approved" &&
      "digest" in review &&
      review.digest === candidateDigest
    );
  } catch {
    return false;
  }
}

/** Reports initialization errors before any session can dispatch a role. */
function initializationFailure(error: unknown): never {
  throw new Error("Pi initialization failed", { cause: error });
}

/** Delivers one admitted task through native Pi, an independent check and digest-bound review. */
export async function start(request: StartRequest) {
  const runId = randomUUID();
  const project = realpathSync(request.project);
  const stateDir = resolve(request.stateDir ?? join(tmpdir(), "agentic-sdlc-pi"));
  if (!outside(project, stateDir)) {
    throw new Error("The run directory must be outside the project");
  }
  mkdirSync(stateDir, { recursive: true });
  if (!outside(project, realpathSync(stateDir))) {
    throw new Error("The run directory must be outside the project");
  }
  const directory = join(stateDir, runId);
  mkdirSync(directory);
  const destination = join(directory, "candidate");
  const base = checkout(project, destination, request.revision);
  const root = realpathSync(destination);
  const original = digest(root);
  const intake = await startIntake({
    project: root,
    specRoot: request.specRoot,
    change: request.change,
  });
  if (intake.status !== IntakeStatus.Ready) {
    throw new Error("The approved OpenSpec task must have complete mappings");
  }
  const tasks = intake.tasks.filter((task) => !task.checked);
  const task = tasks[0];
  if (
    tasks.length !== 1 ||
    !task ||
    !task.dependsOn.every((id) => intake.tasks.some((other) => other.id === id && other.checked)) ||
    task.checks.length !== 1 ||
    task.writeScope.length === 0
  ) {
    throw new Error("Start requires exactly one outstanding approved task with a named check");
  }
  const checkName = task.checks[0];
  if (!checkName) {
    throw new Error("Expected one named check");
  }
  const check = namedCheck(intake.specRoot, checkName);
  readFileSync(join(root, check.file));
  const specPath = relative(root, intake.specRoot).replaceAll("\\", "/");
  const protectedPaths = [specPath, check.file, ".gitattributes", ".gitignore", ".pi"];
  const requirements = intake.scenarios.filter((scenario) => task.scenarios.includes(scenario.id));
  const context = JSON.stringify({ task, requirements, base });
  const changeDir = join(intake.specRoot, "changes", request.change);
  const artifacts = ["proposal.md", "design.md"].map((file) =>
    readFileSync(join(changeDir, file), "utf8"),
  );

  const pi = await initializePi(request.profile, request.model).catch(initializationFailure);
  const implementer = await openRole(
    pi,
    root,
    Role.Implementer,
    task.writeScope,
    protectedPaths,
  ).catch(initializationFailure);
  try {
    // Initialize both roles before either receives a prompt, and keep the reviewer history empty.
    const reviewer = await openRole(pi, root, Role.Reviewer, [], protectedPaths).catch(
      initializationFailure,
    );
    try {
      const implementation = await dispatch(
        implementer,
        Role.Implementer,
        `Implement this approved task using native file tools. Write only within its scope.\n${context}\n${artifacts.join("\n")}`,
      );
      if (
        !implementation.toolEvents.some(
          (event) => !event.error && ["edit", "write"].includes(event.name),
        )
      ) {
        throw new Error("Pi implementer made no successful edit");
      }
      const candidate = seal(root, base);
      if (candidate.digest === original) {
        throw new Error("Pi implementer did not change the candidate");
      }
      const evidence = runCheck(root, candidate.digest, check, runId);
      if (digest(root) !== candidate.digest) {
        throw new Error("Candidate changed during independent check");
      }
      const review = await dispatch(
        reviewer,
        Role.Reviewer,
        `Independently review this actual candidate against the task requirements. Read relevant candidate files. Respond only as JSON {"decision":"approved" or "changes_requested","digest":"the exact candidate digest"}.\n${context}\n${artifacts.join("\n")}\n${JSON.stringify({ digest: candidate.digest, diff: candidate.diff, check: evidence })}`,
      );
      const accepted =
        evidence.passed &&
        evidence.digest === candidate.digest &&
        approved(review.response, candidate.digest) &&
        review.toolEvents.some((event) => event.name === "read" && !event.error) &&
        digest(root) === candidate.digest;
      const reportPath = join(directory, "report.json");
      const patchPath = join(directory, "candidate.patch");
      writeFileSync(patchPath, candidate.diff);
      const report = {
        runId,
        requestKey: request.requestKey,
        change: request.change,
        task: task.id,
        base,
        status: accepted ? DeliveryStatus.Accepted : DeliveryStatus.Unverified,
        repairs: 0,
        candidate,
        check: evidence,
        implementation,
        review,
        patchPath,
        reportPath,
      };
      writeFileSync(reportPath, JSON.stringify(report, null, 2));
      return report;
    } finally {
      reviewer.dispose();
    }
  } finally {
    implementer.dispose();
  }
}
