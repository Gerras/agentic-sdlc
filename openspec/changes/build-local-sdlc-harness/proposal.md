# A local, OpenSpec-driven SDLC harness

## Why

A coding agent can finish a task while the feature still fails its acceptance criteria. We need a local process that can take an OpenSpec change through implementation, independent checks and review, and show a developer exactly why it stopped or completed. The harness itself will be built using that same process. [Project vision, sections 14–16](../../../agentic-sdlc-vision.md)

## What Changes

- Adopt the stock `spec-driven` OpenSpec schema for this project and for changes the first harness can execute. Accept a new requirement, an active change or a partially completed plan. Keep intended behavior, design, work remaining and the acceptance record discoverable from the change.
- Build the replacement in [`v2/`](../../../v2/README.md) on the Pi coding-agent SDK. The normal entry point runs fresh Pi role sessions, executes their authorized tools and uses their results in the OpenSpec delivery loop. The first slice must demonstrate that path with a controlled provider. The old standalone controller is a behavioral reference and compatibility path for earlier runs.
- Use risk and repository policy to select the work required. Produce an isolated candidate change set that a developer can inspect locally.
- Compose workflows from reusable stages with versioned inputs and outputs. Validate required bindings on each reachable transition. Review-driven repair receives the finding and the exact candidate the reviewer examined. Prove that loop on Pi first. Qualify saved-plan reuse and the simulated rollout watcher and rollback recorder after the supervised pilot.
- Let a workflow author place a human-in-the-loop (HITL) gate wherever the graph can supply a scoped decision request and its evidence. Operators can include written feedback with any decision. When they request another pass, the target node receives their feedback alongside the work to revise. First exercise Plan approval and the handoff when Review exhausts its repair allowance. The controller follows the pinned route under current policy and the remaining budget. Existing runs retain their pinned routes. [Issue 42](https://github.com/Gerras/agentic-sdlc/issues/42)
- In delivery v3, a planner can propose a revised task graph within the run's authorized scope. When the workflow requires Plan approval, the controller selects the validated revision on approval and schedules work from it. Runs pinned to v2 keep their original Plan contract.
- Give each bounded loop one declared re-entry node. A reusable subflow returns its outcome to the exact caller invocation at its saved call site. The caller owns the next routing decision, including after a restart.
- Give trusted Pi-hosted application code authority over permissions, evidence, bounded remediation and final status. Evaluate Pi Durable first for atomic transitions and recovery. Qualify the credential-bearing Pi process and each worker profile independently. Reserve the maximum inference calls durably before any live dispatch and reconcile interrupted sends on resume. On worker takeover, isolate outstanding writes and accept results only from the current owner.
- Give each intentional start its own request key, run UUID and stable report. Retrying the same start returns its original UUID. Resuming continues that run. The change links to the most recently started run and lists all earlier reports.
- Use one authoritative owner for each run's workflow state. Existing ledgers retain their run identities, pending work and report history across upgrades.
- Track implementation and verification in the [phased roadmap](tasks.md). The [design](design.md) and [capability assessment](assessment.md) record the architectural decisions and what was checked on this workstation.

## Capabilities

### New Capabilities

- `openspec-lifecycle` covers change intake, risk-based work selection, task dependencies and the spec-to-implementation handoff.
- `bounded-execution` covers model selection, task isolation, permissions and human decisions.
- `verified-delivery` covers evidence, independent assessment, remediation, resumption and closure.

### Modified Capabilities

None. This is the initial change.

## Impact

The Pi-first rewrite targets a local developer, one active task per run and a repository with an OpenSpec root and project-defined checks. The first platform to qualify is this Windows workstation with a Linux container check runner. Adoption in another repository is explicit. Parallel workers, hosted services, production deployment, automatic publishing, rich dashboards and model optimization are deferred.

A verified candidate earns a run report and an inspectable patch immediately. Applying the patch requires its own authorization. To advance shared delivery checkboxes, sync capability specs or archive the change, the controller must hold a current selection for that run and change revision, prove the named destination contains the verified result and have authority for the operation. Starting another run preserves both reports and invalidates an older closure selection.
