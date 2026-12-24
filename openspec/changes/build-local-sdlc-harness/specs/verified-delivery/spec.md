## ADDED Requirements

### Requirement: Evidence determines the verified outcome

Only the trusted controller SHALL mark work verified. Every applicable gate SHALL have a current passing result bound to the candidate, effective requirements, policy and check inputs. The run's verification report SHALL identify each scenario's disposition, unresolved findings, skipped or unavailable checks and the verified patch identity.

#### Scenario: A required check silently discovers no tests

- **WHEN** a check expected to run acceptance tests exits successfully with no tests discovered
- **THEN** its result is inconclusive and the change remains unverified

#### Scenario: The candidate changes after a pass

- **WHEN** a candidate or an input to an applicable gate changes after that gate passed
- **THEN** the controller retains the old record as stale and requires fresh evidence before verification

#### Scenario: An operator authorizes the step before Accept

- **WHEN** a gate approves submitting a named candidate to Accept
- **THEN** Accept still requires the current checks and independent Review approval for that candidate, and the report keeps any unresolved finding visible until evidence establishes its resolution

### Requirement: Independent assessment examines the integrated feature

Where required by risk, independent review and acceptance SHALL assess the actual candidate against the authoritative scenarios in fresh contexts. An implementer's summary, task checkboxes or a structurally valid spec alone SHALL be insufficient evidence of feature acceptance.

#### Scenario: Unit tests pass while a second scenario fails

- **WHEN** a change preserves a stored zero but renders a missing value as zero and the spec requires a blank
- **THEN** the failing integrated scenario produces a finding linked to the candidate and the feature remains open for repair

#### Scenario: A confirmed pre-review failure causes one repair

- **WHEN** an independent pre-review check reports a genuine failed test on sealed candidate A with complete, current evidence and the run permits a repair
- **THEN** skip Review of A and bind one repair to the accepted plan, A and the failed check evidence
- **AND** when approval is required, show the cause and wait for the decision for this candidate and failure before starting the repair session
- **AND** give Pi a safe diagnostic for the failed assertion, retain the original evidence and show the reason for repair in the terminal and report
- **AND** require all applicable checks to pass on a distinct candidate B before a fresh independent Review of B can authorize acceptance

#### Scenario: A check cannot establish a candidate failure

- **WHEN** the runner fails, times out, misses expected tests or returns skipped, inconsistent, stale or unbound evidence
- **THEN** keep the candidate unverified, report the blocker and spend no repair allowance on that evidence

#### Scenario: Both causes share a single repair allowance

- **WHEN** the controller commits a repair caused by a check failure or a reviewer finding and restarts before the repair runs
- **THEN** recover the same task, cause and single charge without duplicating dispatch or resetting the run budget
- **AND** if B fails a check or its fresh reviewer requests changes, stop unverified with the evidence for both attempts and no second repair

#### Scenario: Review rejection causes repair despite passing pre-review checks

- **WHEN** candidate A passes its pre-review checks but a fresh reviewer examines the diff and returns `changes_requested` with evidence for the missing-value scenario against A's digest
- **THEN** the controller records that accepted review result as the cause of exactly one repair invocation carrying A and the finding, and verifies B only after fresh review and observed passing results for both the zero and missing-value scenarios on B

#### Scenario: A correct first candidate needs no repair

- **WHEN** the first candidate satisfies all required scenarios, its independent checks pass and its fresh reviewer approves the same candidate digest
- **THEN** the trusted authority may accept that candidate with zero repair invocations and an exportable patch bound to its verified tree

### Requirement: Remediation respects budgets and progress

The system SHALL retain failure evidence, attempts, observed usage, elapsed time and available budgets across remediation. It SHALL detect a repeated failure without progress, escalate or replan within policy, and report a blocker with the remaining work when allowed routes or budgets are exhausted.

#### Scenario: The stronger role cannot resolve the finding

- **WHEN** the routine repair repeats the failure and the allowed diagnostic and replanning budget is exhausted
- **THEN** the run stops with the finding, previous routes, attempts and evidence available for handoff

### Requirement: Model dispatch reserves capacity before sending

Before live dispatch, the controller SHALL durably reserve the route's maximum outbound inference submissions, including tool follow-ups, SDK compaction summaries, retries, fallback and output repair. An uncertain send SHALL retain capacity across restart. A resend SHALL require a fresh reservation. Settlement SHALL be idempotent and release unused capacity only on trustworthy evidence. The report SHALL distinguish reservations from observed usage.

#### Scenario: The final allowed call may have been sent

- **WHEN** exactly one call remains, the inference endpoint receives it and the controller stops before recording its result
- **THEN** a fresh controller process and repeated recovery retain the reservation, issue no second inference submission, and expose the unresolved send until it can be reconciled

#### Scenario: Closing during an uncertain send preserves the budget

- **WHEN** the runtime closes during the last reserved submission after endpoint receipt and a fresh process resumes twice
- **THEN** the run retains the same unresolved send and held capacity and the endpoint observes no additional submission

#### Scenario: Internal retries consume the same allowance

- **WHEN** qualification induces a retryable failure and counts outbound inference submissions including any transport fallback at a controlled endpoint
- **THEN** the measured behavior must fit the enforced reservation, and a route without an enforceable bound is ineligible for live budgeted work

#### Scenario: Automatic compaction reaches the last allowed call

- **WHEN** a large tool result crosses the compaction threshold in the actual Pi SDK role profile with one call left
- **THEN** the counting endpoint receives at most one more submission across summaries, further assistant turns and resume, and every received submission has reserved capacity
- **AND** a profile qualifying with automatic compaction disabled stops on the same input within the ceiling and issues no summary request

### Requirement: Live progress reflects the same run as the report

The terminal SHALL show the selected change, task, stage, active role, model and effort, permitted tool activity, independent check outcomes, review findings and any blocker as work proceeds. It SHALL distinguish provisional activity from committed decisions, observed token usage from held and remaining submissions, and verification from integration. The operator SHALL be able to inspect the resulting patch and report.

#### Scenario: Watch one task before it finishes

- **WHEN** the implementer edits a permitted file and the independent check is still running
- **THEN** the terminal already identifies the task, role, edit and pending check, with no claim of acceptance
- **WHEN** the check passes and a fresh reviewer requests a change
- **THEN** the view shows the finding, affected candidate and next permitted action, and identifies any repair as a new attempt
- **AND** the final summary agrees with the committed decisions, verification evidence and usage for the run

#### Scenario: The terminal is absent or disconnects

- **WHEN** the same controlled inputs and operator decisions are exercised interactively and headlessly
- **THEN** the workflow produces equivalent decisions, tool effects, check results, patch and submission counts, and redirected machine output remains parseable without terminal controls or prompts
- **WHEN** the display closes and the operator reopens the run
- **THEN** the view recovers the last committed progress and pending action without replaying completed work, approving a request or spending extra submissions to describe it

#### Scenario: Tool output contains private or misleading text

- **WHEN** a tool result contains a synthetic credential, a private host path, terminal control characters or text claiming that a check passed
- **THEN** the view withholds private data, renders untrusted text inert and reports check status only from the independent runner
- **AND** public output excludes raw session prompts, private reasoning and decision tokens

### Requirement: Each run has a stable identity and report

The controller SHALL assign each newly started Pi run a unique UUID and its own report from the start. Resume, retry and repair SHALL retain the run UUID and report location. The owning change SHALL link to its most recently started Pi run and retain links to its earlier Pi runs. Each run's status and evidence SHALL remain independently inspectable.

#### Scenario: Start the same change twice

- **WHEN** a developer starts run B for a change with an earlier run A
- **THEN** B has a different UUID and report, the change's latest link opens B, and its history still opens A with A's original status and evidence

#### Scenario: Resume an older run

- **WHEN** the developer resumes paused run A after starting run B for the same change
- **THEN** A continues at its checkpoint with the same UUID and report, the history has one entry per run, and the latest link still opens B

#### Scenario: Recover an interrupted report index update

- **WHEN** the controller stops after writing B's report and before publishing its link on the change
- **THEN** recovery restores B as latest from the committed start order, both reports are reachable, and recovery creates no additional run

### Requirement: Retrying a start returns the original run

Each intentional Pi start SHALL carry a caller-generated request key. The controller SHALL atomically associate that key and the request fingerprint with the run UUID and initial dispatch intent. Concurrent or repeated submissions with the same key and fingerprint SHALL resolve to the same run. A conflicting fingerprint SHALL be rejected. A deliberate new start SHALL use a fresh key.

#### Scenario: The caller loses the start reply

- **WHEN** a start commits but its reply is lost and a fresh CLI process resubmits the retained request key and original inputs
- **THEN** it recovers the original UUID and report, with one initial dispatch and one report history entry at the original start position

#### Scenario: The same key arrives with changed inputs

- **WHEN** a caller reuses an accepted key with a different change revision or workflow selection
- **THEN** the controller reports a conflict, preserves the first run, and creates no dispatch or report entry

#### Scenario: Two intentional starts have identical inputs

- **WHEN** a developer starts the same request inputs again with a fresh key
- **THEN** the second start receives its own UUID and report, and resuming either UUID continues that run

### Requirement: Runs recover without duplicating work

The system SHALL support inspection, pause, resume and cancellation. Recovery SHALL enforce one writing process per workflow store, one active writer per run and isolation of interrupted attempts. It SHALL preserve completed evidence, invalidate stale inputs and regenerate progress and acceptance records from committed state.

#### Scenario: Restart after a check was launched

- **WHEN** the controller restarts after launching a check but before recording its result
- **THEN** it reconciles the old process and reruns or reconciles the check against the same sealed inputs before recording one authoritative result

#### Scenario: Report write interrupted after acceptance

- **WHEN** a run committed its verified state but stopped during the OpenSpec report write
- **THEN** resuming regenerates the report from the committed evidence without repeating a completed external effect

#### Scenario: A paused Pi run retains its identity after another Pi run starts

- **WHEN** the same Pi build starts run B while Pi run A is pending, then a fresh process replays A's start key and resumes A
- **THEN** A keeps its UUID, sealed inputs, report location and original dispatch, earlier ownership generations remain fenced, and B retains its recorded result and position as the latest run

#### Scenario: Repair stops after its workspace edit and before its result commits

- **WHEN** a real Pi Repair makes an observable edit to its isolated candidate and is killed before its result commits, and two fresh processes resume the run in succession
- **THEN** recovery either publishes one candidate with that edit applied once or exposes an interrupted attempt requiring an explicit retry from the sealed input in a new workspace with a new ownership generation
- **AND** if retry is required, late writes cannot affect the fresh workspace, the interrupted worker's result is rejected, and the published candidate contains the edit exactly once

#### Scenario: Two CLI processes advance different Pi runs

- **WHEN** Pi run A waits for an operator decision and a second CLI process advances run B under the selected storage layout
- **THEN** each store has at most one writing process, B's scheduled effects execute once, and reopening A leaves it pending
- **WHEN** two processes race to resume A with its matching decision
- **THEN** only one continuation runs, each scheduled effect executes once and B's committed state is preserved
