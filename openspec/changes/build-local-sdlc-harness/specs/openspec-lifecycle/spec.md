## ADDED Requirements

### Requirement: OpenSpec governs development and execution

Changes to the harness itself and work executed for an adopting project SHALL use the owning project's OpenSpec change for intent, capability scenarios, design where applicable, tasks and acceptance results. The system SHALL identify the repository, OpenSpec root and change before dispatch.

#### Scenario: Build the harness before a runner exists

- **WHEN** a developer specifies a change to the harness before automated execution is available
- **THEN** another developer can resume it from the same OpenSpec scenarios, outstanding tasks and verification instructions

#### Scenario: Resume a target with a nested spec root

- **WHEN** an operator selects a target repository and an existing change under a nested OpenSpec root
- **THEN** the run binds to that root and change, and its progress appears there while the harness project's own tasks retain their previous state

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

### Requirement: Each stage input has an unambiguous source on every reachable path

Before any dispatch, intake SHALL validate every supported entry and outcome path, including loop re-entry. Each required input SHALL have one type-compatible source on that path and an optional input at most one. An outcome transition MAY require an otherwise optional port and specify its source. On `Review.changes_requested` the repair SHALL receive the accepted review's findings and reviewed candidate. Dispatch SHALL verify their provenance and matching digest.

#### Scenario: Replay a delivery run against its sealed graph

- **WHEN** a caller replays the original start key or resumes a delivery run with a supported pin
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

### Requirement: Feedback creates bounded, recoverable attempts

The controller SHALL route a result only through an edge declared for that outcome. A feedback edge SHALL carry the original work references and the finding or evidence that caused re-entry. Each traversal SHALL create a distinct attempt, preserve history and consume a persistent budget. Repeated, stale or conflicting deliveries SHALL never advance the workflow twice.

#### Scenario: Independent review returns a finding

- **WHEN** review requests a change to candidate A
- **THEN** a new implementation attempt receives the plan, candidate A and the review findings, and its repaired candidate B requires fresh applicable checks and review

#### Scenario: Resume at the feedback edge

- **WHEN** the controller commits a review result and stops before the repair worker receives its invocation
- **THEN** on resume the same pending attempt is dispatchable, replay of the review result creates no additional attempt, and the loop budget is charged once

#### Scenario: A feedback loop exhausts its budget

- **WHEN** the same unresolved finding reaches its configured limit
- **THEN** the controller follows the declared escalation or stop outcome with the evidence chain intact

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
