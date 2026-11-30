## ADDED Requirements

### Requirement: Evidence determines the verified outcome

Only the trusted controller SHALL mark work verified. Every applicable gate SHALL have a current passing result bound to the candidate, effective requirements, policy and check inputs. The run's verification report SHALL identify each scenario's disposition, unresolved findings, skipped or unavailable checks and the verified patch identity.

#### Scenario: A required check silently discovers no tests

- **WHEN** a check expected to run acceptance tests exits successfully with no tests discovered
- **THEN** its result is inconclusive and the change remains unverified

#### Scenario: The candidate changes after a pass

- **WHEN** a candidate or an input to an applicable gate changes after that gate passed
- **THEN** the controller retains the old record as stale and requires fresh evidence before verification

### Requirement: Independent assessment examines the integrated feature

Where required by risk, independent review and acceptance SHALL assess the actual candidate against the authoritative scenarios in fresh contexts. An implementer's summary, task checkboxes or a structurally valid spec alone SHALL be insufficient evidence of feature acceptance.

#### Scenario: Unit tests pass while a second scenario fails

- **WHEN** a change preserves a stored zero but renders a missing value as zero and the spec requires a blank
- **THEN** the failing integrated scenario produces a finding linked to the candidate and the feature remains open for repair

### Requirement: Remediation respects budgets and progress

The system SHALL retain failure evidence, attempts, observed usage, elapsed time and available budgets across remediation. It SHALL detect a repeated failure without progress, escalate or replan within policy, and report a blocker with the remaining work when allowed routes or budgets are exhausted.

#### Scenario: The stronger role cannot resolve the finding

- **WHEN** the routine repair repeats the failure and the allowed diagnostic and replanning budget is exhausted
- **THEN** the run stops with the finding, previous routes, attempts and evidence available for handoff

### Requirement: Each run has a stable identity and report

The controller SHALL assign each newly started run a unique UUID and its own report from the start. Resume, retry and repair SHALL retain the run UUID and report location. The owning change SHALL link to its most recently started run and retain links to all earlier runs. Each run's status and evidence SHALL remain independently inspectable.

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

Each intentional start SHALL carry a caller-generated request key. The controller SHALL atomically associate that key and the request fingerprint with the run UUID and initial dispatch intent. Concurrent or repeated submissions with the same key and fingerprint SHALL resolve to the same run. A conflicting fingerprint SHALL be rejected. A deliberate new start SHALL use a fresh key.

#### Scenario: The caller loses the start reply

- **WHEN** a start commits but its reply is lost and the caller resubmits the same request key and inputs
- **THEN** it receives the original UUID, with one initial dispatch and one report history entry at the original start position

#### Scenario: The same key arrives with changed inputs

- **WHEN** a caller reuses an accepted key with a different change revision or workflow selection
- **THEN** the controller reports a conflict, preserves the first run, and creates no dispatch or report entry

#### Scenario: Two intentional starts have identical inputs

- **WHEN** a developer starts the same request inputs again with a fresh key
- **THEN** the second start receives its own UUID and report, and resuming either UUID continues that run

### Requirement: Runs recover without duplicating work

The system SHALL support inspection, pause, resume and cancellation. Recovery SHALL allow one active writer per run and reconcile interrupted attempts. It SHALL preserve completed evidence, invalidate stale inputs and regenerate progress and acceptance records from committed state.

#### Scenario: Restart after a check was launched

- **WHEN** the controller restarts after launching a check but before recording its result
- **THEN** it reconciles the old process and reruns or reconciles the check against the same sealed inputs before recording one authoritative result

#### Scenario: Report write interrupted after acceptance

- **WHEN** a run committed its verified state but stopped during the OpenSpec report write
- **THEN** resuming regenerates the report from the committed evidence without repeating a completed external effect
