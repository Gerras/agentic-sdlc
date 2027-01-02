## ADDED Requirements

### Requirement: OpenSpec governs development and execution

Changes to the harness itself and work executed for an adopting project SHALL use the owning project's OpenSpec change for intent, capability scenarios, design where applicable, tasks and acceptance results. Before exploration the system SHALL identify the repository, base revision and request. Before dispatching work on a task it SHALL bind the OpenSpec root and validated change.

#### Scenario: Build the harness before a runner exists

- **WHEN** a developer specifies a change to the harness before automated execution is available
- **THEN** another developer can resume it from the same OpenSpec scenarios, outstanding tasks and verification instructions

#### Scenario: Resume a target with a nested spec root

- **WHEN** an operator selects a target repository and an existing change under a nested OpenSpec root
- **THEN** the run binds to that root and change, and its progress appears there while the harness project's own tasks retain their previous state

### Requirement: Start an OpenSpec change from the repository

After installation and repository setup, `agentic-sdlc start` SHALL discover the repository and applicable OpenSpec root from the working directory. It SHALL offer both a new free-text request and selection of an active change, and let developers inspect progress, see eligible tasks and resume from history. It SHALL use trusted defaults for the qualified supervisor, route and external run storage. Selecting a change SHALL grant no additional permissions or billing authority.

#### Scenario: Start from a nested project with several active changes

- **WHEN** a developer invokes `agentic-sdlc start` inside an adopted project with a nested OpenSpec root and two active changes
- **THEN** the terminal identifies the repository and root, lists both changes with task progress and distinguishes eligible tasks from blocked work
- **WHEN** the developer selects a change and starts approved work
- **THEN** the controller validates the selected revision, task prerequisites, scope, checks, route and budget before dispatch and shows progress for that run
- **AND** the developer needs no build path, state directory or run UUID to start the work

#### Scenario: Intake cannot safely choose work

- **WHEN** the developer dismisses selection, the root is ambiguous, a selected change has no eligible task or the selected route is unqualified
- **THEN** the command identifies any missing prerequisite and exits or waits for an explicit choice without dispatch, inference or candidate edits
- **AND** an unattended invocation with insufficient inputs reports what is missing without waiting for a terminal prompt

#### Scenario: Inspect history before resuming

- **WHEN** the developer selects a change with an older paused run A and a newer run B
- **THEN** the terminal offers both reports in original start order and distinguishes a new start from resuming A
- **AND** inspecting either report creates no run, and explicitly resuming A preserves its identity and leaves B latest

### Requirement: Turn a free-text request into a reviewable plan

`agentic-sdlc start` SHALL accept a plain-language bug report or feature request without a prepared change, task ID, scope, check mapping or test supplied by the developer. Planning SHALL respect the selected model, budget and read permissions. The developer SHALL be able to review, revise, save or decline the plan before authorizing implementation.

#### Scenario: No OpenSpec root exists

- **WHEN** the developer describes a change in a Git repository without OpenSpec
- **THEN** the CLI retains the request and offers setup without requiring the developer to author files
- **AND** declining setup leaves the checkout unchanged and starts no implementation

#### Scenario: Describe a small bug in a repository with no active change

- **WHEN** the developer selects “Describe a new change”, reports a display bug and authorizes planning
- **THEN** Pi inspects relevant committed code, project guidance, specs and tests within the permitted scope
- **AND** it presents a short plan citing repository evidence, expected behavior, assumptions, risk, affected files and a targeted regression check
- **AND** it drafts the applicable OpenSpec artifacts and task mappings without modifying the developer's checkout or starting an implementation worker

#### Scenario: A report has several plausible meanings

- **WHEN** the report says “Negative values look wrong” and the available evidence cannot establish which behavior should change
- **THEN** the planner asks for an example of actual and expected output before settling on a fix
- **AND** an unattended command returns the question and a resumable checkpoint without blocking on input or editing code

#### Scenario: Approve only the reviewed proposal

- **WHEN** the developer saves a draft, requests a revision or dismisses the prompt
- **THEN** the draft remains inspectable after restart and no implementation starts
- **WHEN** the developer approves the current plan and its scope
- **THEN** the controller validates the exact revision, task dependencies, risk, grants and independent checks before releasing work through the existing delivery workflow
- **AND** stale approval or a missing required check blocks implementation and identifies what needs attention

### Requirement: Intake binds work to effective scenarios and dependencies

The system SHALL accept a new requirement or existing active change, resolve the applicable baseline and deltas, and bind tasks to stable IDs, prerequisites, scenarios, write scopes and named verification steps. Only tasks with satisfied prerequisites and complete, valid references are eligible to run.

#### Scenario: Start with an existing plan

- **WHEN** a valid existing plan changes one baseline scenario and retains another
- **THEN** the run preserves the plan and considers both the revised behavior and the applicable retained behavior in acceptance

#### Scenario: Inconsistent task graph

- **WHEN** a task depends on an unknown or cyclic prerequisite, or references an unknown check
- **THEN** intake identifies the offending references and scheduling waits for a corrected plan

### Requirement: Rigor follows observed risk

The system SHALL select gates from the project's effective policy and reassess them when the observed change, scope or required privileges change. Low-risk work MAY use a short plan and targeted checks. Higher-risk work SHALL include the additional design, review, acceptance or human decision specified for its class.

#### Scenario: A small change grows across a contract boundary

- **WHEN** a low-risk task requests a contract change classified as high risk
- **THEN** the system stops the affected action, records the new classification, and requires the expanded scope and applicable gates before proceeding

### Requirement: The change records implementation gaps and closure

A spec-only revision SHALL remain resumable with its intended behavior, compatibility implications, outstanding work and checks. A delivery run SHALL record its verified task results, integrated candidate disposition and outstanding work in its own report.

#### Scenario: A structurally valid change has pending work

- **WHEN** all planning artifacts validate but a required implementation scenario has no result
- **THEN** the change still identifies the pending work and remains open for implementation

### Requirement: Shared delivery completion belongs to a selected run

Before advancing shared delivery checkboxes, syncing specs or archiving, the controller SHALL verify a current, explicit selection of run, change revision, verified candidate, destination and authorized action. It SHALL prove the destination contains the integrated result under current gate inputs and serialize the operation with competing starts and selections. Applying the patch SHALL require a separate grant.

#### Scenario: An earlier verified run cannot close a competing change

- **WHEN** A verifies a candidate and B starts on the same change before A's closure request executes
- **THEN** A's previous selection is stale even if the archive grant arrives late, A cannot advance shared checkboxes, sync or archive, B remains latest with its active change available, and A's report remains inspectable

#### Scenario: The destination must contain the selected result

- **WHEN** a selected run has passed every gate but its patch is absent from the named destination, or the change revision or relevant destination inputs have drifted
- **THEN** shared delivery progress and closure wait for matching evidence and current authorization, and the verified candidate remains available in its report

#### Scenario: Close a delivered change once

- **WHEN** the selected run and revision are current, the destination is proven to contain the verified result, and policy authorizes closure
- **THEN** the controller records shared completion, syncs and archives once, and both current and earlier run reports remain reachable after recovery

### Requirement: Reusable stages

A workflow SHALL compose registered stages through a common versioned invocation and result contract. Each stage SHALL declare its input types, outcomes, output types and required capabilities. The controller SHALL validate and bind named artifact references on each transition and enforce permissions and completion criteria for the selected workflow.

#### Scenario: A plan moves between workflows

- **WHEN** a planning-only workflow produces a plan and a delivery workflow imports it for the same change and compatible inputs
- **THEN** the delivery workflow can start implementation with that plan, and the planning workflow reports its own outcome without marking the feature verified

#### Scenario: A binding is incompatible

- **WHEN** a workflow edge binds a findings artifact to a required candidate input, or a plan's requirements revision has become stale
- **THEN** the controller identifies the incompatible input and withholds dispatch until it has a compatible artifact

#### Scenario: Extend a release flow with a simulated watcher

- **WHEN** a trusted read-only watcher is registered and added to a fixture workflow
- **THEN** the existing scheduler routes its declared outcomes, preserves an inconclusive observation, and permits a rollback stage to act only under a matching release grant

#### Scenario: Place one human-in-the-loop gate at two points in a workflow

- **WHEN** a workflow author selects the same registered HITL gate version after Plan and on Review's repair-exhaustion path
- **THEN** the first placement binds the accepted plan and its requirements revision, and its approval releases that plan to Implement
- **AND** the second binds the unresolved finding, reviewed candidate, check evidence and repair history, and routes a request to replan to Plan when policy and both traversal budgets permit it
- **AND** both placements consume the ordinary Plan and Review results through their declared bindings

#### Scenario: Approval releases only the plan the operator saw

- **WHEN** the operator approves plan A and the controller prepares Implement after a restart
- **THEN** Implement receives A from the original accepted Plan invocation and output port, with its sealed digest and the gate decision recorded
- **WHEN** the handoff instead pairs that approval with plan B, or cites another producer attempt even with identical bytes
- **THEN** the controller rejects the handoff before Implement dispatch

#### Scenario: Place the gate before Merge

- **WHEN** a workflow places the gate before Merge, the request identifies the candidate SHA, destination repository, branch and reviewed tip SHA, and the operator sees the evidence for that pair
- **THEN** approval permits the authorized Merge to update that ref conditional on its tip still matching the reviewed SHA. A decline stops the merge.
- **WHEN** `main` advances after approval while the candidate SHA and branch name stay the same, even between the final check and the ref update
- **THEN** the conditional update fails and preserves the advanced tip. Merging against it requires current evidence and a fresh decision, as does changing the candidate or destination.

### Requirement: Each stage input has an unambiguous source on every reachable path

Before any dispatch, intake SHALL validate every supported entry and outcome path, including loop re-entry. Each required input SHALL have one type-compatible source on that path and an optional input at most one. An outcome transition MAY require an otherwise optional port and specify its source. On `Review.changes_requested` the repair SHALL receive the accepted review's findings and reviewed candidate. Dispatch SHALL verify their provenance and matching digest.

#### Scenario: Replay a delivery run against its sealed graph

- **WHEN** a caller replays a Pi run's original start key or resumes that run with a supported workflow pin
- **THEN** the controller uses the same UUID and sealed graph, preserving the identity and committed disposition of the pending invocation across retries
- **WHEN** a saved delivery pin has an unsupported version
- **THEN** replay and resume report the version error before dispatch or mutation of the run or its pending invocation

#### Scenario: Feedback exists only on repair

- **WHEN** the first implementation invocation lacks review feedback and the repair edge supplies findings
- **THEN** intake rejects a workflow that requires feedback on first entry and accepts one that makes it optional there and binds findings on repair

#### Scenario: A repair edge omits its cause or reviewed candidate

- **WHEN** either the findings binding or the reviewed-candidate binding is removed from the `changes_requested` transition, even if a compatible artifact exists elsewhere
- **THEN** intake rejects each broken workflow before dispatch and identifies the edge, missing port and required source, while first entry without feedback remains valid

#### Scenario: Two candidate sources may reach the same invocation

- **WHEN** a repair invocation binds its candidate from both the pinned run context and the review edge
- **THEN** intake identifies the node, port, path and conflicting sources and rejects the workflow before dispatch

#### Scenario: Alternative entry paths each supply a plan

- **WHEN** the delivery stage receives one valid plan from an in-flow planner or one imported plan on a mutually exclusive entry path
- **THEN** intake accepts both paths and each invocation receives only the plan bound on its actual path

#### Scenario: A gate cannot obtain its request or evidence on the selected path

- **WHEN** a gate placement lacks a source for its scoped request or cites Review evidence available only on another path, or two sources can supply the same required port
- **THEN** intake rejects that graph before dispatch and identifies the placement, incoming path and missing, incompatible or ambiguous binding

### Requirement: Operator feedback reaches the node revising the work

The gate SHALL accept optional written feedback with any outcome. On a route that returns work for another pass, the controller SHALL bind the accepted decision and the work to revise to the target node's next invocation. That node SHALL consume the supplied feedback as input to its next attempt.

#### Scenario: Plan uses the operator's feedback on its next attempt

- **WHEN** the operator returns a plan for rework with the feedback “Give the missing-value check its own task” and the run restarts after the permitted replan commits but before dispatch
- **THEN** the next Plan attempt receives the reviewed plan and that exact feedback from the committed decision, and replaying the response leaves one attempt and one replan charge
- **AND** the planner proposes a revision with a new missing-value task and the controller presents it for approval with both revisions available for inspection

### Requirement: The approved plan revision governs runnable work

The controller SHALL validate the graph against pinned requirements, checks, dependencies and scope. Each split child SHALL identify one task in its immediate parent revision and inherit its restrictions. Approval SHALL atomically select the exact plan and mapping for policy and dispatch. Recovery SHALL retain that revision, task identities and valid completion evidence.

#### Scenario: Dispatch the new task after restart

- **WHEN** the operator approves the revised plan with the missing-value task and the controller restarts before dispatch
- **THEN** status shows the approved revision, and its new task waits for its named prerequisite
- **WHEN** that prerequisite commits and current policy grants the task's scope
- **THEN** the controller dispatches the new task ID once with that revision's plan and check, and replay of the approval preserves the same invocation

#### Scenario: Reject an invalid revision before it can govern work

- **WHEN** a proposed split introduces a cyclic or unknown dependency, drops a required scenario or check, names an unknown check or widens the authorized scope
- **THEN** the controller identifies the invalid mapping, preserves the prior revision and dispatches no work from the proposal

#### Scenario: A split inherits the source task identified in its approved revision

- **WHEN** two tasks in the parent revision cover the same files and checks but have different policy restrictions, and a proposed child has no source mapping or names both tasks as its source
- **THEN** the controller rejects the revision before requesting approval and identifies the child and the invalid mapping
- **WHEN** the revision names one valid source, the operator approves it, and the run restarts before the child is dispatched
- **THEN** the controller recovers that exact parent revision and source task and enforces its restrictions on the child. Substituting the other source with identical plan bytes requires fresh approval.

### Requirement: Feedback creates bounded, recoverable attempts

The controller SHALL follow the pinned graph's declared outcome routes under current policy. Each committed repair or replan back edge SHALL charge its finite loop allowance and the run-wide budget once and create a distinct attempt with the original work references and causal evidence. Recovery and duplicate, stale or conflicting results SHALL preserve that charge and successor. Exhausting either budget SHALL commit the declared escalation or stop with the finding, evidence and attempt history.

#### Scenario: Independent review returns a finding

- **WHEN** review requests a change to candidate A
- **THEN** a new implementation attempt receives the plan, candidate A and the review findings, and its repaired candidate B requires fresh applicable checks and review

#### Scenario: Resume at the feedback edge

- **WHEN** the controller commits a review result and stops before the repair worker receives its invocation
- **THEN** on resume the same pending attempt is dispatchable, replay of the review result creates no additional attempt, and the loop budget is charged once

#### Scenario: A feedback loop exhausts its budget

- **WHEN** Review rejects candidate A, its one allowed repair produces B, and fresh Review returns a finding on B in a workflow that routes exhaustion to the HITL gate
- **THEN** the controller commits one escalation for B and one pending gate request, with the remaining work, evidence and both attempts available to the operator
- **AND** replaying B's Review result leaves the repair count at one and queues no further Implement invocation

#### Scenario: Run-wide exhaustion prevents an otherwise permitted replan

- **WHEN** an operator requests replanning and that loop has an allowance left but the run has spent its last traversal
- **THEN** the controller records the decision and the declared exhaustion disposition with the finding and history, and issues no Plan invocation or extra traversal charge

### Requirement: Every reachable feedback cycle consumes traversal budget

V3 intake SHALL include ordinary and exhaustion routes in its cycle check. After excluding successful back edges that consume both the loop and run-wide budgets, the remaining reachable stage routes SHALL be acyclic.

#### Scenario: A refused replan cannot reopen the same gate indefinitely

- **WHEN** a v3 graph routes a gate's refused replan back to that gate, directly or through another stage, without a charged traversal
- **THEN** intake rejects the cycle before dispatch or request creation and identifies the exhaustion route
- **WHEN** Review exhaustion routes to the gate, an allowed replan charges its back edge to Plan, and a refused replan stops
- **THEN** intake accepts the graph. With no run-wide budget left, requesting the replan records the stop without issuing another gate request.

### Requirement: Each loop has one re-entry point

Each loop SHALL have one header for external entry and its own back edges. Intake SHALL reject a misrouted edge before dispatch and identify the loop, edge and expected header. External entry SHALL start a fresh activation with one traversal allowance shared by its back edges. Exit closes that activation. Restart SHALL preserve active counters and cumulative run usage. Each traversal SHALL respect the remaining run budget.

#### Scenario: Nested loops return to their respective headers

- **WHEN** an inner loop requests another pass, then exits, and the enclosing loop later requests another pass
- **THEN** each back edge creates a fresh attempt at its own loop's header and charges that loop's traversal budget once
- **WHEN** the next outer pass enters the inner loop again and the controller restarts after one inner traversal
- **THEN** the second inner activation has spent exactly one traversal from its fresh allowance, and the enclosing activation and run retain their cumulative charges

#### Scenario: A back edge jumps across loop boundaries

- **WHEN** a workflow declares an inner back edge to the outer header, or gives a loop a second re-entry target in its body
- **THEN** intake rejects each graph before dispatch and names the offending edge and that loop's declared header

### Requirement: A subflow returns to its exact caller once

Each call SHALL bind a unique ID to the run, immediate caller invocation and saved return point. Every callee attempt, including retries and the terminal attempt, SHALL carry that ownership. Nested calls SHALL have distinct IDs. An accepted return SHALL resume its caller at the saved point and follow the caller's declared routing. Recovery and duplicate delivery SHALL yield one committed resumption per accepted return.

#### Scenario: Two nodes call the same Judge across a restart

- **WHEN** node A finishes a two-stage Judge call, node B calls the same Judge in the same run, and A's terminal result is replayed while B is waiting
- **THEN** B remains suspended until its own Judge returns, even when both calls produce identical outcome and artifact bytes
- **WHEN** the controller commits B's Judge return and stops before resuming B, then a fresh process resumes the run and receives the result again
- **THEN** A and B each advance from their own saved call site exactly once, each receives its own call's result identity, and the ledger shows one logical Judge call per caller
