# A local, OpenSpec-driven SDLC harness

## Why

A coding agent can finish a task while the feature still fails its acceptance criteria. We need a local process that can take an OpenSpec change through implementation, independent checks and review, and show a developer exactly why it stopped or completed. The harness itself will be built using that same process. [Project vision, sections 14–16](../../../agentic-sdlc-vision.md)

## What Changes

- Adopt the stock `spec-driven` OpenSpec schema for this project and for changes the first harness can execute. Accept a new requirement, an active change or a partially completed plan. Keep intended behavior, design, work remaining and the acceptance record discoverable from the change.
- Run specialized roles sequentially through a configurable adapter. Use risk and repository policy to select the work required. Produce an isolated candidate change set that a developer can inspect locally.
- Compose workflows from reusable stages with versioned inputs and outputs. Route named outcomes through bounded transitions and check that each required stage input has exactly one source on every reachable path, including first entry and repair. A planning-only flow and a simulated release watcher exercise the same contract.
- Give a trusted controller responsibility for permissions, checkpointing, evidence, bounded remediation and final status. On worker takeover, isolate any outstanding writes and accept results only from the current owner. Check the combined feature against the original scenarios.
- Give each intentional start its own request key, run UUID and stable report. Retrying the same start returns its original UUID. Resuming continues that run. The change links to the most recently started run and lists all earlier reports.
- Deliver the architecture in this change now. The [roadmap and verification tasks](tasks.md) are pending implementation. The [design](design.md) and [capability assessment](assessment.md) record the proposed choices and what was checked on this workstation.

## Capabilities

### New Capabilities

- `openspec-lifecycle` covers change intake, risk-based work selection, task dependencies and the spec-to-implementation handoff.
- `bounded-execution` covers model selection, task isolation, permissions and human decisions.
- `verified-delivery` covers evidence, independent assessment, remediation, resumption and closure.

### Modified Capabilities

None. This is the initial change.

## Impact

The first implementation targets a local developer, one active task per run and a repository with an OpenSpec root and project-defined checks. The first platform to qualify is this Windows workstation with a Linux container check runner. Adoption in another repository is explicit. Parallel workers, hosted services, deployment, automatic publishing, rich dashboards and model optimization are deferred. The first release returns a candidate patch and verification record. Integration into a developer's checkout is a separate authorized action.
