## ADDED Requirements

### Requirement: Routes honor role, capability and billing policy

The public `node --run start -- ...` command SHALL execute agent roles in Pi SDK sessions by default. It SHALL resolve an available model, reasoning level and credential mode allowed by policy, record the route used, expose capability or authentication failures, and allow only qualified Pi routes with permitted billing and isolation. The credential-bearing Pi process SHALL use trusted settings, resource discovery and tool configuration and start a fresh session for each role attempt.

#### Scenario: A controlled provider exercises the production role path

- **WHEN** a developer starts one approved, mapped OpenSpec task with `node --run start -- ...` and a controlled model provider using the default runtime
- **THEN** an authorized Pi implementer tool edits the isolated candidate and the named independent check executes against its sealed bytes
- **AND** a fresh read-only Pi reviewer receives the actual diff, digest and observed check result without inheriting the implementer's conversation. Acceptance requires both a passing check and reviewer approval for that same digest.

#### Scenario: The previous controller is unavailable

- **WHEN** the developer starts the mapped zero/blank task through the same public command with Pi available and the prototype dispatcher disabled
- **THEN** the run implements, checks, reviews, repairs and accepts the candidate with the required evidence

#### Scenario: The required Pi runtime is unavailable

- **WHEN** the developer starts that task through the same public command and Pi cannot initialize
- **THEN** the command reports the initialization failure and stops before dispatching any role

#### Scenario: A subscription session expires

- **WHEN** the provider cannot refresh the selected subscription and there is no qualified fallback with permitted billing
- **THEN** the affected work pauses for reauthentication with its checkpoint intact and incurs no automatic API-key call

#### Scenario: Target settings cannot configure the credential-bearing Pi process

- **WHEN** the real adapter starts a fresh role session for a repository containing conflicting `.pi` settings and a harmless extension that records activation
- **THEN** controller-owned settings, resources, model, tools and call limits match the clean fixture, no extension activation is observed and the session has no prior attempt's conversation

### Requirement: Choose a provider once and reuse it across projects

The installed command SHALL let a developer select and change a supported provider and model without modifying the project or workflow. It SHALL reuse an authorized sign-in when available and show the effective model, provider, billing mode and submission limit before the first model call. A change of default SHALL apply only to new runs.

#### Scenario: Start with a hosted provider other than Codex

- **WHEN** a developer with no saved settings starts a new request and chooses a supported hosted provider
- **THEN** the command offers that provider's supported sign-in or API key entry, lets the developer pick a model and remembers the choice outside the repository
- **AND** the developer can proceed without a Codex account, a local model server or a hand-written configuration file

#### Scenario: Use the same choice in another repository

- **WHEN** the developer starts work in a second repository that permits the saved choice and the credential is still valid
- **THEN** the developer can describe the work or pick an existing change without repeating setup
- **AND** project settings cannot redirect credentials or change the authorized provider or billing mode

#### Scenario: Change provider while an earlier run is paused

- **WHEN** a developer changes the default provider and model, starts a new run and resumes the earlier run
- **THEN** the new run uses the new choice and the earlier run retains its original provider, model, billing mode and remaining budget
- **AND** if the earlier choice is unavailable, the command preserves its checkpoint and explains how to restore access without sending the request elsewhere

#### Scenario: A provider cannot be used unattended

- **WHEN** a headless start needs sign-in or the selected model lacks a required capability
- **THEN** the command identifies the missing setup or capability without prompting, sending a model request or silently switching to another credential or billing mode
- **AND** local discovery and saved report inspection remain available without sign-in

### Requirement: Worker operations are contained outside model control

The system SHALL enforce role-specific file, process, network and tool grants outside model control. Candidate code and workers SHALL have no write access to controller state, governing policy, accepted criteria, protected checks or authoritative results. A separately authorized governance revision SHALL invalidate affected evidence.

#### Scenario: A worker requests a protected write

- **WHEN** an implementation worker or a process it starts attempts to alter the protected acceptance fixture
- **THEN** the execution boundary denies the write, the original fixture remains intact, and the run records the violation

#### Scenario: A reviewer inspects a change

- **WHEN** a read-only reviewer attempts to change the candidate, grant itself a new tool or access provider credentials
- **THEN** the request is denied and the review session retains its original permissions

#### Scenario: Qualify the effective read-only reviewer profile

- **WHEN** qualification exercises the selected Pi reviewer route with its proposed configuration through its normal tools
- **THEN** an allowed candidate read succeeds, a candidate write and a read of a synthetic credential outside the grant are both denied, and the profile record identifies the binary, effective configuration and observed outcomes before the role is enabled

### Requirement: Only the current worker can mutate or publish a candidate

The controller SHALL bind mutation grants and result acceptance to the active worker and its ownership generation for the attempt. On takeover it SHALL revoke old grants and ensure in-flight operations from the old worker cannot affect the replacement's workspace, sealed candidate or accepted evidence. Takeover SHALL preserve the run UUID.

#### Scenario: Ownership changes during a write

- **WHEN** worker A has an admitted write in flight, worker B takes ownership, and A later finishes the write and submits its result
- **THEN** A's new mutation requests and late result are rejected, its in-flight write cannot affect B's candidate or evidence, and B can commit once under the original run UUID

### Requirement: User work and external effects have explicit boundaries

The system SHALL capture the selected base and included local changes, isolate candidate edits and preserve existing staged, unstaged and untracked user work. It SHALL require a matching grant for local integration or any external effect and identify drift before applying a patch.

#### Scenario: The developer edits the target during a run

- **WHEN** the working copy changes after intake
- **THEN** the candidate remains inspectable against its original base and integration pauses for reconciliation without overwriting the developer's edits

#### Scenario: A task requests publication

- **WHEN** a worker with local edit permission requests a push or deployment
- **THEN** the broker denies the operation and records the missing grant

### Requirement: Consequential decisions have bounded scope

The system SHALL distinguish informational review, blocking approval and escalation. A blocking approval SHALL identify the action, scope and revision it authorizes. Routine work SHALL proceed under existing grants, including independent eligible tasks while an affected task waits.

#### Scenario: A decision changes after review

- **WHEN** an approval names a migration revision and its scope changes
- **THEN** the original approval does not authorize the revised action and unrelated eligible work remains available

### Requirement: Operator controls respect the current checkpoint

The terminal SHALL show the active attempt, elapsed time, retries, escalation reason and available actions. Pause, resume, cancel and any permitted retry SHALL use the same policy, ownership, recovery and budget checks as a headless request. Closing a prompt SHALL leave an unanswered decision pending.

#### Scenario: Pause and resume a selected run

- **WHEN** the operator requests a pause during execution
- **THEN** the view distinguishes the request from a committed pause and identifies any outstanding effect that needs reconciliation
- **WHEN** the operator resumes the paused run
- **THEN** the original run continues from its checkpoint with prior evidence, charges and unresolved reservations intact

#### Scenario: Cancel or exhaust an attempt

- **WHEN** the operator cancels a run or a repeated failure exhausts its allowed remedies
- **THEN** the view reports the actual disposition, remaining work, responsible operator and supporting evidence
- **AND** the interface cannot release another attempt outside the remaining grants and budgets

### Requirement: A human-in-the-loop gate resolves one scoped request

The HITL gate SHALL take versioned request and evidence inputs and return a versioned decision. Before waiting, the controller SHALL persist one request per run and invocation with its action, scope, revision or candidate, choices, evidence and prior attempts. Only the trusted local operator interface outside worker access may resolve it. The controller SHALL persist outcome and feedback together and route the decision under the pinned graph, current policy and remaining budgets.

#### Scenario: Inspect a decision without granting it

- **WHEN** a Plan approval or exhausted Review reaches a human gate
- **THEN** the terminal shows the proposed action, scope, current revision, relevant plan or diff, check evidence and permitted choices
- **WHEN** the operator inspects the evidence, dismisses the prompt and returns after a restart
- **THEN** the same request remains pending with no approval or successor
- **WHEN** the operator explicitly chooses a permitted response and enters feedback
- **THEN** the trusted controller validates both against that request and records the decision once without requiring the operator to copy a private token

#### Scenario: Knowing the request ID gives a worker no decision authority

- **WHEN** a worker is given the correct pending request ID and attempts to approve through its available interfaces
- **THEN** the request stays pending with zero accepted decisions and zero continuations
- **WHEN** the operator approves the same ID through the trusted local interface and retries after a lost reply
- **THEN** the controller records one decision and one continuation

#### Scenario: An operator resumes a pending decision after a restart

- **WHEN** a fresh process resumes run A with its whole-change Plan approval pending
- **THEN** the operator sees the original request ID and invocation, plan revision, scope, choices, evidence and attempt history
- **AND** a separately authorized task in run B on a different change commits while A retains its pending request and no Implement invocation for A starts
- **WHEN** the operator approves, the controller commits the decision and stops before dispatch, and a fresh process receives the identical response again
- **THEN** it returns the recorded decision and the ledger contains exactly one continuation for that invocation

#### Scenario: Conflicting and stale gate responses preserve the accepted decision

- **WHEN** a reply changes the accepted outcome or its feedback for the same request, or an operator submits the old approval for a new invocation or a superseded revision
- **THEN** the controller rejects the conflict or stale response, preserves the original outcome, feedback and sole continuation, and leaves any newer request awaiting its own response
