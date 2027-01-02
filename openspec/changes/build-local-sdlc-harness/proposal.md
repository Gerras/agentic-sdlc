# A local, OpenSpec-driven SDLC harness

## Why

A coding agent can finish a task while the feature still fails its acceptance criteria. We need a local process that can take an OpenSpec change through implementation, independent checks and review, and show a developer exactly why it stopped or completed. The harness itself will be built using that same process. [Project vision, sections 14–16](../../../agentic-sdlc-vision.md)

## What Changes

- Adopt the stock `spec-driven` OpenSpec schema for this project and for changes the first harness can execute. Accept a new requirement, an active change or a partially completed plan. Keep intended behavior, design, work remaining and the acceptance record discoverable from the change.
- Build the replacement in [`v2/`](../../../v2/README.md) on the Pi coding-agent SDK. The first slice runs one approved OpenSpec task through the public `node --run start -- ...` command by default. A Pi tool edits the isolated candidate, its named check executes on those bytes, and a fresh Pi reviewer receives that diff and check result. Use a controlled provider for this test. Accept only when the check passes and the reviewer approves the same candidate digest. If Pi cannot initialize, stop before any role dispatch.
- Use risk and repository policy to select the work required. Produce an isolated candidate change set that a developer can inspect locally.
- Compose workflows from reusable stages with versioned inputs and outputs. Validate required bindings on each reachable transition. A confirmed pre-review test failure or a reviewer finding can trigger the same bounded Pi repair. Give Repair the exact candidate and the evidence that triggered it. Qualify saved-plan reuse and the simulated rollout watcher and rollback recorder after the supervised pilot.
- Let a workflow author place a human-in-the-loop (HITL) gate wherever the graph can supply a scoped decision request and its evidence. Operators can include written feedback with any decision. When they request another pass, the target node receives their feedback alongside the work to revise. First exercise Plan approval and the handoff when Review exhausts its repair allowance. The controller follows the pinned route under current policy and the remaining budget. A resumed Pi run retains its pinned route. [Issue 42](https://github.com/Gerras/agentic-sdlc/issues/42)
- A planner can propose a revised task graph within a Pi run's authorized scope. When the workflow requires Plan approval, the controller selects the validated revision on approval and schedules work from it.
- Give each bounded loop one declared re-entry node. A reusable subflow returns its outcome to the exact caller invocation at its saved call site. The caller owns the next routing decision, including after a restart.
- Trusted application code owns permissions, independent checks, bounded remediation and final acceptance. Pi owns role generation and its tool loop. Connect native tool operations to the isolated worker. Evaluate Pi Durable's task, checkpoint and storage APIs first, including recovery after an external file edit and writer exclusion across CLI processes. Reserve inference capacity for every submission, including SDK compaction. Fence stale writers and reconcile interrupted sends on resume.
- Give each intentional Pi start its own request key, run UUID and stable report. Retrying that start returns its original UUID. Resuming continues that run. The change links to its most recently started Pi run and lists earlier Pi reports.
- Let developers use the same workflow with their choice of supported provider and model. Reuse a trusted Pi sign-in, ask for setup only when needed and remember the choice across projects. A hosted model must work without installing Codex or running a local model server.
- Let a developer run `agentic-sdlc start`, describe a bug or feature in their own words or select an existing OpenSpec change. For a new request, have Pi inspect the repository and propose a plan for approval. Generate the supporting OpenSpec files and task mappings so the developer can focus on the intended behavior. Follow the work through checks, review and any operator decisions. Use Pi's terminal components and session events with Pi Durable's existing state. Keep the headless command and machine-readable results on the same execution path. [Project vision, sections 12–13](../../../agentic-sdlc-vision.md#12-observability-and-usage-efficiency)
- Begin with empty Pi workflow storage. The prototype has no users or runs to migrate. Keep its code, fixtures and test results as references for observable behavior.
- Track implementation and verification in the [phased roadmap](tasks.md). The [design](design.md) and [capability assessment](assessment.md) record the architectural decisions and what was checked on this workstation.

## Capabilities

### New Capabilities

- `openspec-lifecycle` covers repository discovery, change selection, risk-based intake, task dependencies and the spec-to-implementation handoff.
- `bounded-execution` covers model selection, task isolation, permissions, operator controls and human decisions.
- `verified-delivery` covers live progress, evidence, independent assessment, remediation, resumption, run history and closure.

### Modified Capabilities

None. This is the initial change.

## Impact

The Pi-first rewrite targets a local developer, one active task per run and a repository with an OpenSpec root and project-defined checks. The first platform to qualify is this Windows workstation with a Linux container check runner. Adoption in another repository is explicit. Parallel workers, hosted services, production deployment, automatic publishing, rich dashboards and model optimization are deferred.

A verified candidate earns a run report and an inspectable patch immediately. Applying the patch requires its own authorization. To advance shared delivery checkboxes, sync capability specs or archive the change, the controller must hold a current selection for that run and change revision, prove the named destination contains the verified result and have authority for the operation. Starting another run preserves both reports and invalidates an older closure selection.
