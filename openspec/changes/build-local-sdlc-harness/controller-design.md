# Historical design of the standalone controller

This design describes the original implementation at `ddbd34b`. Use the [Pi-first design](./design.md) and the [active tasks](./tasks.md) for new work.

**Decision for the first release.** Build one local TypeScript controller. Use OpenSpec for the developer's workflow, Pi's SDK for role execution, and a disposable local runner for code and checks. The controller is the only component that can authorize a write, accept evidence or mark a change verified. Qualify the first release on this Windows workstation. See the [capability assessment](assessment.md) for upstream sources and local observations, and the [phased roadmap](controller-checkpoints.md) for exit criteria.

## Context and scope

OpenSpec serves two projects at once. In this repository, we specify and build the harness under `openspec/changes/build-local-sdlc-harness/`. When a developer runs it elsewhere, the harness works on a change under **that repository's** OpenSpec root. Each project owns its requirements, tasks, decisions and results. A run in a target repository cannot revise the harness that is supervising it.

Start with a feature small enough to inspect by hand. The controller should be able to produce a candidate patch, catch an implementation that passes unit tests but misses a scenario, repair it, and resume after interruption. That demonstration exercises more of the vision than running several agents concurrently.

### Harness implementation toolchain

Use strict TypeScript on Node 24 for the controller, Pi adapter and tests. Use Bun for package management. At bootstrap, pin the exact Bun release in the project's `packageManager` field, provision that version for dependency preparation, and commit `bun.lock`. Use `bun install` when changing dependencies and `bun ci` for a frozen install in a clean checkout. Bun's cache can speed up repeated installs on developer machines and build runners. Adopting repositories keep their own toolchains and verification commands. [Bun installs](https://bun.com/docs/pm/cli/install) · [Bun cache](https://bun.com/docs/pm/global-cache) · [Repository guidelines](../../../AGENTS.md#building-the-harness)

Choose Biome for formatting and linting. Start with two-space indentation, a 100-column target, and the recommended preset. The [blocking rule table](../../../AGENTS.md#blocking-biome-rules) specifies the exact rules and scopes. Use Biome 2.6.9 as the tested bootstrap baseline. Enable its three named nursery rules individually and rerun the harness-specific scope checks on upgrades. Oxlint with Oxfmt remains an option if a concrete type-aware check exceeds Biome's capabilities. [Biome 2.6.9 schema](https://biomejs.dev/schemas/2.6.9/schema.json) · [Oxlint type-aware linting](https://oxc.rs/docs/guide/usage/linter/type-aware.html) · [Oxfmt](https://oxc.rs/docs/guide/usage/formatter.html)

The lint regression checks exercise the repository's scoped overrides. Both promise rules apply in nested controller routing and adapter worker-protocol paths. Routing requires an explicit case for each stage outcome even when a default exists. The worker's stdout carries protocol messages, while the CLI can print human-readable output. [Floating promises](https://biomejs.dev/linter/rules/no-floating-promises/) · [Exhaustive switches](https://biomejs.dev/linter/rules/use-exhaustive-switch-cases/)

Biome enforces block statements, explicit length comparisons and a ban on nested ternaries as errors in maintained source, scripts and tests. The ordinary lint command enforces these rules. [Block statements](https://biomejs.dev/linter/rules/use-block-statements/javascript/) · [Explicit length checks](https://biomejs.dev/linter/rules/use-explicit-length-check/javascript/) · [Nested ternaries](https://biomejs.dev/linter/rules/no-nested-ternary/javascript/)

Define closed sets of harness contract values in the module that owns their meaning. An adapter can derive its outcome type from a constant object and use the same members when decoding and producing results. Store code uses Prisma's generated intent statuses. Use a scoped Biome plugin to check contract names and syntax in production TypeScript. The convention also applies to values returned or passed through aliases beyond the plugin's reach. Independent wire fixtures retain the expected serialized spelling so changing a declaration cannot also change its compatibility check. [Biome linter plugins](https://biomejs.dev/linter/plugins/)

Keep numeric resource limits in named constants with units. Git manifest capture and OpenSpec intake own separate subprocess output limits. Check the numeric options at their use sites so either a bare byte count or an inline multiplication fails lint, while a named limit can show the conversion from MiB to bytes in its initializer.

For maintained code, scripts and tests, Biome counts physical lines including blanks and comments. The editor and ordinary Biome checks warn above 200. The lint script then runs just the file-length rule with an extended configuration that raises an error above 250. This gives each threshold its own severity while keeping tool versions and file selection shared. [Biome file-length rule](https://biomejs.dev/linter/rules/no-excessive-lines-per-file/javascript/)

An asynchronous permission check must resolve before dispatch, and required writes must complete before dependent effects. The recovery case in task 1.5 checks write ordering. The check runner must inspect observed counts and skip status before recording a pass, as exercised in task 2.2. [Node 24 test runner](https://nodejs.org/docs/latest-v24.x/api/test.html)

At bootstrap, pin compatible tool versions and expose one verification command, `node --run check`, using the selected Node 24 executable. It runs Biome in check-only mode on maintained source and tests, `tsc --noEmit` on both, and the test script via `node --run test`. The test script builds the tests and runs the compiled tests with `node --test`. A failure in any step fails the command. Test build output belongs in an ignored directory. Keep formatting fixes in a separate `node --run format` command so verification preserves the source it assessed. Map the constituent results to named checks when the harness verifies its own code. [TypeScript strict mode](https://www.typescriptlang.org/tsconfig/strict.html) · [Node 24 test runner](https://nodejs.org/docs/latest-v24.x/api/test.html)

Use Conventional Commits for new commit subjects and pull request titles in this repository. Squash-merge into `main` with the pull request title as the resulting subject. The Harness checks workflow runs the local Node title validator on pull request events, including edits and transitions to ready for review. It passes the title as environment data. [Repository guidelines](../../../AGENTS.md#commit-and-pull-request-titles) · [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/) · [GitHub pull request events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request)

## Components and authority

```mermaid
flowchart TD
    Dev[Developer or Pi command] --> C[Local controller]
    O[OpenSpec change and project policy] --> C
    C --> A[Role adapter]
    A --> M[Configured model provider]
    A --> B[Scoped tool broker]
    C --> B
    B --> W[Disposable candidate workspace]
    C --> V[Independent check runner]
    W --> V
    C --> R[Fresh review and acceptance sessions]
    V --> E[Controller-owned evidence and run state]
    R --> C
    C --> E
    E --> P[OpenSpec verification record and candidate patch]
```

| Owner | Inputs and outputs | Authority |
| --- | --- | --- |
| Controller and OpenSpec integration | Reads the effective requirements, risk policy, task graph and candidate identity. Schedules a role or check. Records a transition and its reason. | Owns run state, budget, task projection and final acceptance. Calls the pinned OpenSpec CLI from the resolved root. |
| Pi role adapter | Receives a role, task, immutable context references, tool grants, model and effort. Emits messages, structured proposals, tool requests, usage if available, and a terminal outcome. | Can request only the current attempt's grants. Commands to cancel or time out an attempt come from the controller. |
| Tool broker and workspace | Exposes scoped read, list, edit and named check operations against a disposable snapshot. Returns bounded results to the role and a mutation record to the controller. | Enforces role, path and operation grants outside the model. Has no authority to accept a change. |
| Verification runner | Takes a sealed candidate, a trusted check definition, runner image and read-only acceptance inputs. Builds or tests in fresh scratch space. | Trusted launcher observes process exit, timeout, required test discovery and result artifacts. Repository code runs with worker privileges. |
| Run store and report writer | Stores transitions and manifests by run UUID, plus content-addressed diffs and logs. Publishes each run's redacted report and the owning change's run index. | Only the controller writes authoritative records. Reports and the index can be regenerated after interruption. |

### Decision 1 — Keep the development cycle in OpenSpec

1. Resolve the project and spec root explicitly. Start a stock `spec-driven` change from a requirement, or use `status`, `show` and `instructions apply` to resume a named change. For a small fix, keep the required artifacts brief. A high-risk change gets an architectural decision and explicit acceptance scenarios.
2. Read the current capability specs together with the change's ADDED, MODIFIED, REMOVED and RENAMED requirements. Bind the effective scenarios, policy revision and approved scope to the run. The authoring phase can propose changes to design and acceptance. Once implementation starts, a changed requirement creates a new revision and invalidates affected work.
3. Give each task a stable ID, prerequisite IDs, scenario references, allowed write scope and named checks. Store human-owned planning information in `tasks.md` or the capability specs. Materialize the execution graph from them at intake. Where an existing plan lacks metadata, the planner proposes the missing mapping in the change before dispatch. Reject cycles, missing references and unknown check IDs. OpenSpec's artifact dependencies determine when *documents* can be authored. The controller's task dependencies determine when *code* can be worked on.
4. Publish verified task results and integrated candidate acceptance to the run's own report. Applying its patch, updating shared delivery checkboxes, syncing specs and archiving have distinct effects. Require a matching grant for each requested effect and use the [delivery closure protocol](#select-a-delivered-run-for-closure) before changing shared progress or closing an active change. A spec-only change can remain active across coding sessions. Raw machine logs stay in protected storage.

For the bootstrap, developers and their ordinary coding agents follow these same OpenSpec artifacts manually. Once the harness is qualified, it can take a small change to its own code as a target. Pin the running supervisor, policy and acceptance fixtures **outside** that candidate checkout. A candidate controller becomes eligible to supervise a subsequent run only after separate verification. This breaks the circular dependency in testing a harness with itself.

#### Start a local intake

With Node 24 selected, run `bun ci` and `node --run build` from the harness checkout. The following commands use the compiled intake CLI. The first reads an existing change. The second creates a new stock OpenSpec change and saves the requirement verbatim in its README.

```sh
node --run start -- --project ../shop --change fix-export
node --run start -- --project ../shop --spec-root backend/openspec --change add-export --requirement "Preserve zero when exporting a stored quantity."
```

`--spec-root` defaults to `openspec` and resolves relative to the selected project. An absolute path can select a root inside that project. Existing-change intake preserves authored files. A new change is prepared with OpenSpec 2.2.0 and published as a complete directory. Its `.harness-start` receipt identifies the original creation inputs so a repeated request can use the existing change. A different requirement for that change ID reports a conflict.

Keep task descriptions and stable IDs in the ordinary OpenSpec checkboxes. Add one fenced `harness-tasks` JSON block in the change's `tasks.md` to bind those IDs to the inputs the controller needs. This example binds the checkbox `- [ ] 1.1 Preserve zero` to a scenario and a named check.

```harness-tasks
{
  "1.1": {
    "dependsOn": [],
    "scenarios": ["export#Format%20zero/Stored%20zero"],
    "writeScope": ["src/export.ts"],
    "checks": ["unit"]
  }
}
```

Declare the project's available check names in `<spec-root>/harness.json`, for example `{"checks":["unit"]}`. Intake resolves names only. Scenario IDs combine the capability path, a `#`, and the URL-encoded requirement and scenario headings separated by `/`. Intake computes the effective scenarios for every capability touched by a delta and every baseline capability referenced by a task. It uses the pinned OpenSpec merge and Markdown parsers in memory to retain unchanged scenarios within those capabilities.

The JSON result names the selected project, root and change. `planning_required` lists missing artifacts or mappings and offers zero tasks for dispatch. A required proposal or design containing only whitespace counts as missing. Intake ignores task checkboxes and mappings inside HTML comments. Task references must identify a declared `#### Scenario:` under its owning requirement. A bad reference or dependency cycle fails with the task ID.

Before returning `ready`, intake runs the pinned OpenSpec change validator in strict mode. A mapped scenario needs a WHEN or GIVEN trigger and a THEN outcome, including when its text comes from the baseline. The `ready` result gives the scheduler complete task mappings and lists unchecked tasks with no prerequisites in `initialTaskIds`. A checked box alone cannot release a dependent task.

#### Start and resume a deterministic run

After `node --run build`, a caller can keep a request key before submission, replay the same command after a lost reply, and resume by the returned UUID. Each deliberate new start uses a fresh key. When the caller omits the key, the CLI generates one and prints it to standard error before submitting the request.

```sh
node dist/cli/index.js start --project ../shop --change fix-export --request-key export-attempt-1
node dist/cli/index.js resume --run <returned-uuid>
```

`start` returns the intake, UUID, report path, base revision, manifest digest and pending invocation ID. Each `resume` advances at most one qualified deterministic stage from that saved run. An interrupted fixture remains pending.

When intake succeeds, the controller checks the effective policy under the same SQLite writer lock that commits the observation and admits the first delivery invocation. The built-in `Plan` entry covers the entire change. It can be queued when intake offers at least one task, all initially ready tasks have current grants, and every unfinished task starts with Plan under the pinned policy. Architecture-first work and outstanding decisions hold this shared entry. The policy status still shows the route and eligibility of each task.

The Plan invocation binds the sealed requirements and records the initial intent as its cause. On explicit resume, a missing entry goes through the same admission check. For an existing entry, resume reconstructs the invocation from the original seal and compares the complete receipt. A conflict preserves the stored row. A later policy decision can block execution of a previously admitted entry. The receipt remains inspectable, and the dispatcher must check current policy again before running the stage. Start-key replay and status only read the recorded entry.

The first Implement fixture requires the zero/blank export scenarios and exactly one ready task that maps the stored-zero scenario and covers `src/export.ts`. The controller reads the known source blob from the sealed tree. A captured tracked file with a Git-normalized digest can qualify when that digest and its mode match the tree. The controller also compares the separately captured task definition and its mode using the same progress and line-ending normalization as candidate observation. Substantive content or mode changes, additions and deletions hold the stage. Decisions for unrelated ready tasks leave the fixture task independently eligible.

The adapter returns an in-memory replacement with no tool access. It produces candidate A with the stored-zero behavior and the missing-value defect required by the review fixture. At claim and acceptance, the selected task's edit grant must cover its sealed scope and authorize the run manifest or the equivalent sealed Git commit. Acceptance also requires the same grant identity captured at claim. The controller records a `candidate@1` replacement with the base and Plan identities and the original file digest. The result and the pinned graph's Verify invocation commit together. Resume revalidates the committed handoff from the ledger. Verify remains pending at this checkpoint.

The local controller holds an OS-released SQLite lock for each run from ownership acquisition through dispatch and result commit. When a new controller acquires that lock, it can replace a previous owner that used the same protocol even if its PID now belongs to another process. A legacy owner without a lock can be replaced only when its PID is gone. The persisted generation still fences late results.

The default state directory is under the user's local application data on Windows or XDG state directory on Linux. Pass the same `--state-dir <directory>` outside the target project to both commands when selecting another location. Both commands check the canonical state directory and database against the target project and reject dangling database links. Resume uses the stored project before acquiring ownership or dispatching. SQLite stores the run and its initial dispatch in one transaction. A separate local SQLite writer lock serializes fresh-start preparation across processes. A matching committed request can replay immediately. The change's `runs/.ledger` binds its reports to the original local store, including during index recovery. Initial publication uses a hard link within the change directory to create a complete file exclusively. Subsequent report updates use an atomic rename on that filesystem.

The initial manifest pins the selected planning files, effective scenarios and tasks, named checks, fixture policy and intake toolchain. Its digest covers the exact intake snapshot, including the task IDs offered to the fixture. The base digest excludes generated reports and task progress. For a project rooted at a Git worktree with a commit, the manifest records HEAD and the tracked working-tree changes in scope by digest. For a project without that base, `baseRevision` identifies the selected planning files. Future worker materialization must verify source bytes against the pinned base before using them. Supply `--revision` to require a particular base revision and `--workflow delivery` to select the built-in workflow explicitly.

### Stage contracts and handoffs

**The controller calls a stage and consumes its result.** A trusted registry defines each versioned stage's named inputs, permitted outcomes, required outputs per outcome, and maximum capabilities. A workflow selects stages and declares how each outcome binds artifacts to the next stage's inputs. Planning, implementation, checks, reviews and human decisions all use this interface. A stage can be backed by a model, a command or a human response. The controller owns routing, authorization and final acceptance.

For v1, use a local call for built-in handlers. Across the adapter process boundary, the controller wrapper sends and receives the [same JSON messages](#v1-handoff-schema) as newline-delimited JSON over private standard I/O. The wrapper keeps logs and provider-specific events off this protocol channel. The controller dispatches an invocation only after durably recording it. SQLite holds invocation metadata, accepted results, transition decisions and pending dispatches. A protected content-addressed store holds artifact bytes. This works with the sequential runner and requires no queue service.

| Direction | What crosses the boundary |
| --- | --- |
| Controller → stage | An **invocation** names the run, workflow node and unique attempt. Its `inputs` map contains immutable, typed artifact references. The attempt record binds these inputs to the OpenSpec change revision, scope, policy, grants, budget and causal predecessor. The broker resolves only references granted to this attempt. |
| Stage → controller | A **result** echoes the identity, declares one outcome and supplies the named output references for that outcome. The adapter publishes outputs through the broker, which hashes their bytes and records their origin. An outcome can carry a plan, findings, a sealed candidate or observations according to the stage contract. |
| Controller → next attempt | The controller validates the envelope, matches the active attempt, validates the declared outcome, artifact types, contents, provenance and freshness, and applies the workflow's output-to-input bindings. Required inputs may also come from the pinned run context or a previously accepted output. It commits the result, selected transition and next pending invocation together. |

**Delivery graph format.** The current built-in delivery workflow uses format v2. The proposed HITL workflow uses v3. Request-key replay and resume retain the sealed graph, stage contracts and pending invocation. A missing or unsupported delivery pin stops execution before dispatch or a change to run state. Stage protocol and SQLite schema versions are independent. A database upgrade preserves stored history. Resuming a delivery run requires a supported graph pin.

**Loop headers (task 1.5).** Pin each loop's member nodes, single header, back edges, traversal limit and exhaustion outcome with the workflow. Loops may be disjoint or nested. At intake, verify that incoming edges enter at the header and each owned back edge returns to it. Reject overlapping loops without a nesting relationship and jumps from an inner loop directly to an enclosing loop's header. An inner loop exits through its declared outcome and the enclosing flow chooses its next edge. The controller retains the run-wide bound. In delivery, when policy and both budgets permit repair, `Review.changes_requested` starts a fresh `Implement` attempt at the repair loop's header with the reviewed candidate and findings. A timeout uses the separate retry policy. Task prerequisites within a plan remain acyclic.

Allocate a loop activation when execution enters its header from outside. Its ledger record binds the run, workflow execution, loop ID and enclosing activation. A back edge reuses the activation and atomically charges its counter and the run-wide counter when the traversal commits. An exit closes only the loops it leaves. A later outer pass creates a fresh inner activation. Resume restores the same open activations and spent counters from the ledger.

**Subflow calls and returns (task 1.5).** Pin the callee version, call site, returned outcomes and typed bindings in the workflow. At the call site, commit the suspended caller checkpoint, a unique call ID and the pending entry invocation together. The call ID identifies the callee execution. Every accepted transition records that ID on its successor, including retries. A nested call gets its own ID linked to the waiting attempt in its parent's execution. The controller resolves ownership from the ledger using the existing worker envelopes.

Accept a terminal result under the current ownership fence. In one transaction, resolve the terminal attempt's recorded execution, verify the declared terminal outcome and outstanding call, record the result and output references, and enqueue one continuation keyed by the call ID. Resume the saved caller after the call with those outputs. Commit consumption of the continuation and its next decision together. Replay returns the recorded disposition, and a stale or conflicting result cannot advance the caller. A fresh process can claim a pending continuation after a crash. Exactly-once applies to committed caller progress.

#### Worked handoff from review to repair

| Step | Controller action |
| --- | --- |
| 1. Review candidate A | Invoke `Review` with the pinned requirements, sealed candidate A and its verification evidence. |
| 2. Review returns `changes_requested` | Accept a `review-findings@1` artifact containing finding F1, its scenario ID, candidate A's digest and supporting evidence. The workflow maps `Review.findings` to `Implement.feedback`. It also supplies the accepted plan and candidate A to the new invocation. |
| 3. Implement repairs F1 | A new `Implement` attempt consumes those inputs and emits candidate B. Keep the findings and evidence for A in the history. Verify B and review B before using either result to accept B. |
| 4. Interruption or repeated finding | On restart, dispatch the committed pending invocation. An identical result replay receives its recorded disposition. Conflicting, stale or superseded results cannot advance the workflow. When F1 recurs without progress, take the bounded escalation edge. |

The workflow definition, stage versions and outcome bindings are pinned when a run starts. At intake, check every edge for compatible artifact versions and complete inputs, every loop for a finite limit, and every terminal outcome for its policy obligations. Adding a trusted stage requires registering its contract and handler and wiring it into the chosen workflow. The scheduler handles the same protocol.

#### Human-in-the-loop (HITL) gate

**Proposed contract.** Register one controller-owned `hitl-gate@1` stage. Its `request` port takes an `operator-request@1` describing the decision, action, scope and subject revision. Its `evidence` port takes an `operator-evidence@1` manifest referencing the supporting artifacts and preceding attempts. Every outcome emits a `decision` port of type `operator-decision@1` bound to the request ID, run UUID, gate invocation and subject. The handler can read the bound material and collect the operator's choice. The controller owns grants, budget charges, candidate access and successor dispatch. [Issue 42](https://github.com/Gerras/agentic-sdlc/issues/42)

The workflow author declares each placement's question, available outcomes, source bindings and route for each choice. In the proposed first version a placement selects from `approved`, `declined` and `replan_requested`. Intake checks the request and evidence sources on every reachable entry, including exhaustion, and rejects missing, incompatible or ambiguous bindings and choices without a route. At dispatch the controller constructs the two gate inputs from the accepted artifacts, current scope and committed attempt history. It verifies their provenance and subject digest. Downstream consumers retain the original artifact references and producer identities through the gate.

A workflow author can place the same gate wherever a decision is needed and the graph can supply its request and evidence. For example, a workflow that defines a Merge step can wire `Review → HITL gate → Merge`.

**Operator feedback.** The operator can submit free-text feedback alongside any choice. Store the optional `feedback` field in the same immutable `operator-decision@1` artifact as the outcome. On a route that requests another pass, bind the gate's `decision` output to a declared input on the returning node. Intake requires that binding on re-entry, even if first entry needs no decision. On its next attempt the node reads the operator's words alongside the plan or candidate being revised. For a model-backed node the adapter includes both in that attempt's context. The text guides the work within the existing scope and grants. A terminal choice retains the feedback in the decision record.

| Placement | What the operator sees | Example routing |
| --- | --- | --- |
| After Plan | Whether to implement this plan, its digest, requirements revision and task scope | `approved` releases the plan to Implement. `replan_requested` sends the reviewed plan and the operator's feedback back to Plan. `declined` stops this path. |
| Repair allowance spent | Whether to replan for B's outstanding finding, with B's digest, Verify evidence and the attempts on A and B | `replan_requested` takes the enclosing loop's back edge to Plan if both budgets and current policy allow it. `declined` records a stop with the finding open. |
| Before Accept | Whether to submit this candidate and its existing check evidence and Review approval to Accept | `approved` releases the named submission to Accept, which evaluates its own evidence requirements. |
| Before Merge | “Approve merging `abc123` into `main` at `def456`?” The request seals the full candidate SHA, destination repository and ref, its reviewed tip SHA, and the diff, checks and Review decision for that pair. | `approved` permits the policy-authorized Merge to update the destination ref atomically only if its tip still equals the reviewed SHA. `declined` stops the merge. A new candidate, destination or tip requires current evidence and a fresh decision. |

**Worked v3 binding for Plan approval.** V2 requires the direct `Plan.planned → Implement` edge, and its resolver reads transition inputs from the immediate predecessor. For v3, the graph can satisfy that same delivery obligation through a gate. Intake validates the two edges together. The incoming edge must bind the original Plan output, and only the approved route can release that subject to Implement. [V2 delivery obligations](https://github.com/Gerras/agentic-sdlc/blob/ddbd34b0bf3fa170720ef6af94d25b58ad13e38b/src/controller/workflow/delivery-obligations.ts) · [Transition resolver](https://github.com/Gerras/agentic-sdlc/blob/ddbd34b0bf3fa170720ef6af94d25b58ad13e38b/src/controller/workflow/dispatch-path.ts)

| Transition | Binding and controller check |
| --- | --- |
| `Plan.planned → gate` | Bind the request's named `plan` source to the accepted `Plan.planned` output port `plan`. For plan A, persist run R, node Plan, attempt P1, output port `plan`, type `plan@1` and digest A in gate invocation G1's immutable request. Also bind P1's `revision` output and its digest. G1's decision covers both references. |
| `gate.approved → Implement` | Bind `Implement.plan ← request_source.plan`. This v3 source reads the named producer reference from G1's committed request. Resolve R/P1's accepted output at that port, verify its type, digest, sealed bytes and scope against the approved subject, then supply the original `plan@1` to Implement. Retain G1's decision as the cause. A missing origin or a substituted Plan attempt or digest blocks dispatch, including on resume. |

**Revised plan authority.** V3 keeps the `plan@1` task payload. The same Plan result emits a second, required `revision` port of type `plan-revision@1`. Its artifact binds the proposed plan digest and requirements revision. The initial revision names the sealed intake as its source. A replan names its immediate parent revision by accepted producer, port and digest, includes the decision that requested rework, and lists each split as a pair of `childTaskId` and `sourceTaskId`. For example, the pair `(check-missing, export-missing)` names a child in the proposed plan and its source in that specific parent revision.

Before issuing the approval request, the controller verifies both outputs came from the same Plan invocation, the parent is current, and each new split task has exactly one existing source task in that parent. Reject missing, duplicate, unknown or ambiguous mappings. Check the child's scope, required checks and inherited policy against the named source even when other parent tasks have identical paths and checks. Validate the full task graph for unique IDs, known acyclic prerequisites and required scenario coverage. The planner cannot grant permission or mark new work complete. The operator approves the plan and revision digests together. After restart the controller reloads the approved mapping for dispatch. Changing just the mapping requires another approval. V2 retains its original Plan contract and task selection. [Plan validator](https://github.com/Gerras/agentic-sdlc/blob/ddbd34b0bf3fa170720ef6af94d25b58ad13e38b/src/adapters/plan-role.ts) · [Policy task source](https://github.com/Gerras/agentic-sdlc/blob/ddbd34b0bf3fa170720ef6af94d25b58ad13e38b/src/controller/runs/run-policy.ts)

In the Plan approval workflow, a valid replacement returns to the gate with its own request. It becomes authoritative when the controller commits approval of that exact revision, selects it as the run's active plan and records the continuation in one transaction. Until then the affected work waits. An invalid revision leaves the prior record intact. Policy, status and dispatch derive task IDs, dependencies and scopes from the active revision and recheck current grants. Carry a completion forward only for an unchanged task with current evidence. Fence old pending dispatches by plan revision. Resume reconstructs the same selection from the ledger, including tasks introduced by the split. The sealed intake and prior revisions remain available as history.

**Exhaustion routing.** Delivery v2 pins a terminal exhaustion disposition. V3 can route exhaustion to a gate. Review still returns its assessment of the candidate. On accepted findings the controller checks the repair activation and run-wide budget in the same writer transaction. If a traversal is available and authorized, commit the back edge, both charges and its unique successor together. If either counter is spent, commit the finding and evidence, the attempted work and one declared disposition. A gate route records one pending request. A terminal route records the blocker. Replay recovers that disposition without charging a refused traversal. A later replan draws on its own loop and the same run-wide counter. [Current graph contract](https://github.com/Gerras/agentic-sdlc/blob/ddbd34b0bf3fa170720ef6af94d25b58ad13e38b/src/controller/workflow/definition.ts) · [Delivery repair loop](https://github.com/Gerras/agentic-sdlc/blob/ddbd34b0bf3fa170720ef6af94d25b58ad13e38b/src/controller/workflow/delivery.ts)

At v3 intake, find all nodes reachable through ordinary and exhaustion routes, including nodes reached after a charged back edge. For each attempted back edge, include an uncharged edge from its originating node to its declared exhaustion destination when either budget refuses the traversal. Remove only the successful back edges that charge both budgets. The remaining stage routes must be acyclic. Reject a cycle before creating an invocation or operator request and identify the loop and route. This permits Review exhaustion to reach a gate whose refused replan ends at a stop. It rejects a refusal that returns to the gate directly or through other nodes. [Current cycle check](https://github.com/Gerras/agentic-sdlc/blob/ddbd34b0bf3fa170720ef6af94d25b58ad13e38b/src/controller/workflow/workflow-index.ts)

**Operator authority.** In a single-user installation the trusted operator uses the local host CLI outside worker isolation. Only that interface can submit a gate response to the controller. A request ID identifies the record in status and the report. Workers, role adapters and candidate processes have no decision-submission capability or write access to the operator channel or ledger. Qualify that boundary with the same valid ID from a worker and from the operator.

**Waiting and recovery.** Persist the request with the pending invocation before publishing it in CLI status and the run report. Release the worker while the request waits. The built-in Plan covers its whole change. While run A waits for Plan approval, all Implement work under that plan waits too. The fixture resumes a separately authorized task in run B on a different change and observes it commit while A's original request stays pending. [Shared Plan scope](https://github.com/Gerras/agentic-sdlc/blob/ddbd34b0bf3fa170720ef6af94d25b58ad13e38b/src/controller/runs/plan-entry.ts)

When the operator answers, recheck the invocation, action, scope and revision or candidate against the ledger. In one writer transaction record the typed response and graph disposition, including the pending successor or terminal stop. An identical replay returns the receipt. A conflicting response or stale request cannot authorize another invocation. The existing task-level `observe` and `decide` records remain inputs to policy checks. A workflow continuation requires a decision for its own gate request.

#### Validate input sources by path

Start at each supported entry and follow the declared outcome transitions. Count the sources that can supply each port together on that path, including explicit imports, pinned run inputs and edge bindings. A required port needs exactly one type-compatible source. An optional port allows zero or one. Keep mutually exclusive outcomes separate. At a loop header, validate first entry before considering anything the loop body produces, then check the bindings on re-entry. Report the node, port, incoming path and missing or competing bindings before any worker starts.

The delivery workflow declares two mandatory bindings on `Review.changes_requested → Implement`. Bind `Implement.feedback` to the accepted result's `Review.findings` and `Implement.candidate` to the sealed candidate input of that very review invocation. `Implement.feedback` remains optional on first entry. Validate the edge against the registered delivery contract even if the workflow omits a binding or the run context offers another candidate of the right type. At dispatch resolve both references from the same accepted review, check the finding's scenario, supporting evidence and candidate digest, and record the review result as the repair's cause. The accepted plan may come from the in-flow planner or a compatible import on mutually exclusive entries.

**Task 1.4 implementation.** A fresh `start` validates the delivery graph before publishing a new change or committing the initial intent. The run manifest seals the graph, outcome bindings and contracts for the stage versions it uses. Replaying a committed request key retains its original pin. Dispatch preparation restores that graph and checks the installed stage contracts against it. An older run without a graph pin can still replay its report and resume its original intake observation. [Fresh start](https://github.com/Gerras/agentic-sdlc/blob/ddbd34b0bf3fa170720ef6af94d25b58ad13e38b/src/controller/runs/start-run.ts) · [Workflow restoration](https://github.com/Gerras/agentic-sdlc/blob/ddbd34b0bf3fa170720ef6af94d25b58ad13e38b/src/controller/workflow/restore.ts)

The controller builds the requirements reference from the sealed OpenSpec scenarios. For other inputs it resolves the selected run, entry or accepted attempt and port through a controller-owned reader. Artifact bytes must match the reference, change, requirements revision, Git or planning base revision and captured base digest. The base digest distinguishes two runs at the same commit with different local edits. A repair finding identifies its scenario, reviewed candidate digest and a typed evidence attachment registered under the same review attempt. Preparing a repair returns the invocation and that attempt's identity together. Task 1.5 persists the decision and invokes the worker. [Dispatch boundary](https://github.com/Gerras/agentic-sdlc/blob/ddbd34b0bf3fa170720ef6af94d25b58ad13e38b/src/controller/runs/stage-dispatch.ts) · [Review evidence](https://github.com/Gerras/agentic-sdlc/blob/ddbd34b0bf3fa170720ef6af94d25b58ad13e38b/src/controller/workflow/dispatch-review.ts)

After the first live delivery, two v1 conformance fixtures exercise reuse. A planning-only run can finish with `plan@1`. A delivery run can import that plan after checking its origin, owning change, requirements revision and relevant repository base. Its implementation node consumes the same input type it would receive from an in-flow planner. A completed planning run reports “planned” and leaves the feature's delivery status open.

A future `DeployWatch` stage could take a release identity, rollout ID and observation policy, then return `healthy`, `unhealthy` or `inconclusive` with an observation artifact tied to that rollout. A release workflow could map `unhealthy` to a separate `Rollback` stage when policy grants it access to that environment and release. After an interrupted rollback, reconcile the provider's operation ID before retrying. Qualification in v1 uses a simulated watcher and rollback recorder. Production integration belongs in a later OpenSpec change.

### Decision 2 — Separate the model connection from code execution

Host policy sets the maximum permissions and allowed credential modes. A repository profile selects check IDs, immutable runner definitions, risk rules and role defaults within that ceiling. A change can narrow those grants. A repository that requests a wider boundary receives a decision request scoped to that revision. The first operator interface is a local CLI for start, status, pause, resume, cancel and report. A Pi command can call those entry points. Gate decision submission belongs to the trusted host operator interface.

Use the Pi SDK in a dedicated local adapter process. Pass a controller-owned `SettingsManager` (such as `SettingsManager.inMemory`), an explicit resource loader, scoped model runtime and an allowlist of broker-backed tools to the session factory. Use a controller-owned working directory and agent resources, with a fresh in-memory session per role attempt. Load the target's diff and scenario artifacts as data through the broker. This matters because Pi 1.7.0 constructs a settings manager from the working directory when one is omitted, independently of the supplied loader, and its file-backed manager trusts project settings by default. [Pi session factory](https://github.com/earendil-works/pi/blob/v1.7.0/packages/coding-agent/src/core/sdk.ts#L200) · [Pi settings manager](https://github.com/earendil-works/pi/blob/v1.7.0/packages/coding-agent/src/core/settings-manager.ts#L337)

The adapter alone handles inference credentials. Candidate extensions, scripts and model-requested executable operations stay outside that process. Qualify the actual adapter twice through the normal target-selection path using a clean repository and one with conflicting `.pi/settings.json` and a harmless `.pi/extensions` activation marker. Show that the marker works in a disposable positive control with synthetic credentials. Compare effective tools, model, retry limits and loaded resources and verify the marker stays absent and a prior conversation sentinel is unseen in the fresh role. A fresh read-only reviewer receives the specification, actual candidate diff and check results.

Configure roles by responsibility. Initial candidates are Astra/high for architecture, Sol/medium for planning, Terra for implementation, Sol/high for review, Sol for acceptance and Sol then Astra for troubleshooting. Resolve each to a concrete provider ID, effort and credential profile at startup. Record what actually ran. Both catalogs on this machine contain the three model families, but account support and effort representations can differ by adapter. Use the least costly qualified route according to **usage per accepted change**, including retries. [Capability assessment](assessment.md)

Pi's `openai-codex` login is the first subscription route to qualify. Keep the credential store private to the adapter and let Pi handle refresh. On a refresh failure, suspend the affected run with a reauthentication reason. Retry a transient provider failure within budget. A route change must preserve the allowed account, billing mode, isolation and required capabilities. The official `codex exec` fallback gets the same adapter contract. Initially qualify it for a read-only role. Writable roles require a separate test of Codex's own tool loop. Keep API-key use explicitly configurable. [Pi subscriptions](https://docs.pi.dev/latest/subscriptions) · [Codex non-interactive mode](https://developers.openai.com/codex/noninteractive/)

### Decision 3 — Establish the local trust boundary before autonomous writes

The trusted base consists of the controller binary, effective host policy, broker, verifier launcher, pinned runtime dependencies and host OS/container engine. Treat model output, repository instructions, candidate code, test output and workspace-supplied plugins as untrusted inputs. A local administrator or a compromised host can alter the controller and its evidence. Digests identify what was tested within this trust boundary.

- At intake, snapshot the selected base and explicitly included local changes. Record file identities and detect working-tree drift before any integration. Preserve staged, unstaged and untracked user work. Exclude credentials, Git administration and unrelated files. If inclusion is ambiguous, run from the agreed base or obtain a scope decision. Return a patch against the captured base. Applying it to a changed checkout requires reconciliation.
- On this machine, try Linux containers under Docker Desktop for candidate operations and checks. Give the runner a private workspace, ephemeral scratch space, a restricted user and explicit CPU/time/disk limits. Disable outbound networking for repo commands. Keep the host home, Docker socket, Git credentials, controller state and raw evidence outside the worker's mounts. Prepare dependencies from pinned inputs in a separate authorized step. Network access for model inference belongs to the adapter.
- Keep approved requirements, test baselines, check commands, policy, runner definitions and build inputs that can redefine a gate under controller protection. Permit new implementation tests in scoped locations. Run authoritative checks from a fresh candidate with protected inputs overlaid read-only. Check the identity of the tests actually run, including zero-test and skipped cases. A legitimate change to a protected artifact travels through a separately authorized OpenSpec revision and invalidates prior evidence.
- Grant only named operations and normalize paths at the execution boundary, including link targets and Windows junctions or equivalent reparse points. Seal the candidate and stop its writer before verification. Read-only reviewers have no file-write tool. Explicit local Git grants govern integration. Publishing, remote pushes and deployment require their own authorization.
- Reuse Pi tool hooks for diagnostics. The external runner enforces the restrictions even when a repository test invokes another process. Docker availability and Codex's Windows sandbox documentation are evidence for candidate backends. Qualify each profile with the same boundary fixtures before enabling it. [Pi isolation](https://docs.pi.dev/latest/containerization) · [Codex Windows sandbox](https://developers.openai.com/codex/windows/)

Qualification records identify the tested binary version and effective configuration. For the actual Codex reviewer profile, demonstrate an allowed candidate read, a denied write and a denied read of a synthetic credential outside its grants through its normal tools. Record an unsupported profile if it permits the credential read. Windows sandbox modes differ in read enforcement. For both Docker worker and check profiles, exercise child processes, permitted and protected mounts (including links), denied egress and credential isolation. Record a successful permitted edit or check as the control for its profile. Make protected mounts explicitly read-only, since a Docker bind mount is writable by default. [Codex Windows sandbox](https://developers.openai.com/codex/windows/) · [Docker bind mounts](https://docs.docker.com/engine/storage/bind-mounts/#considerations-and-constraints)

The check-profile qualification uses a fixed Node test fixture and temporary host inputs. It requires an absolute Docker executable, a local context and an installed image ID, with pulls disabled. The launcher resolves the local socket from the named context, then uses a fresh private Docker CLI config and a minimal child environment. Before start it checks the container's configured environment against the pinned Node image's three expected entries. This keeps client proxy settings out of the check, including when the client normally injects them with networking disabled. [Docker CLI proxy configuration](https://docs.docker.com/engine/cli/proxy/#configure-the-docker-client)

The public inputs have explicit traversal and read permissions and are mounted read-only. The launcher keeps its private temporary parent, config and marker outside the mounts. The 16 MiB `/tmp` mount is the check's writable scratch budget. Docker's `--ipc=none` removes the separate `/dev/shm` mount. The launcher screens both bounded output streams and emits only validated evidence or a launcher-generated error. A unique name and ownership label allow cleanup after a lost create reply. [Docker IPC settings](https://docs.docker.com/reference/cli/docker/container/run/#ipc-settings---ipc)

On Windows with the qualified image already installed, rerun it with the following commands. The [task 0.3 record](controller-checkpoints.md#0-qualify-the-runtime-and-the-trust-boundary) lists the observed controls and remaining worker qualification.

```powershell
$docker = (Get-Command docker.exe -CommandType Application | Select-Object -First 1).Source
$image = & $docker --context desktop-linux image inspect node:24.22.3-bookworm --format '{{.Id}}'
node scripts/qualify-docker-check.ts $docker desktop-linux $image
```

The first CLI Verify route runs the built-in `unit` check for candidate A of the zero/blank fixture. After Implement commits, pass `--docker-cli <absolute-executable> --docker-context <local-context>` to `resume`. This route pins the qualified Docker CLI and engine version and the local Node image ID. It binds only the accepted replacement source and the supervisor-owned test. The test checks stored zero. The separate missing-value scenario remains for independent review. The check must exit successfully with one observed passing test and zero skips. Verify snapshots the current task grant on claim, checks it again on acceptance and stores the check definition, toolchain, outcome, times and input digests with the passing result. Raw check output stays private. Each attempt's Docker name and ownership label permit cleanup when a fresh process retries that attempt on the same daemon.

Before starting the check, Verify inspects the daemon's retained CPU, memory, swap, PID and scratch limits. A daemon that discarded a limit is unavailable. Verify keeps the container until it can compare the attached CLI's exit with the daemon's observed exit and confirm the Node TAP summary is complete. Only an observed nonpassing check spends the fixture allowance. A refused start or an unconfirmed exit releases the lease with the allowance intact.

A passing result and exactly one Review invocation commit together in the stage ledger. Restart validates the recorded `check-evidence@1` definition and runner metadata, artifact digest, sealed inputs and successor without using the installed runner's current definition. The receipt records the check definition's expected test count alongside the observed counts. For earlier B receipts, resume uses the count tied to the original definition's file and digest.

The next resume runs the deterministic reviewer on the sealed edit and scenarios when the task's current route includes Review. The controller checks that stage selection and the task grant when claiming Review and again in the acceptance transaction. The reviewer recognizes the missing-value fallback in the sealed source. It holds a candidate outside that fixture pattern with the repair allowance available. The `review-findings@1` artifact keeps the typed supporting observation with the finding. The repair dispatch resolves that attachment under the originating Review attempt and checks its digest, scenario and candidate against the selected inputs.

The Prisma writer transaction commits the Review result and its unique repair successor together. For the fixture's single active repair loop, each committed Review-to-Implement receipt spends one traversal against the pinned limit. Resume revalidates the accepted finding and dispatches the repair with the same Plan and reviewed source under the current task grant. Both dispatch and receipt recovery validate the edit against the reviewed source. The recorded `beforeDigest` still identifies the original Git source. The repair result and fresh Verify invocation commit together. A repair that restores the Git source can be recovered. The fixture Verify keeps it pending because the source does not implement both scenarios.

Verify for B uses the same isolated Docker profile with a supervisor-owned test definition that checks both stored zero and a missing quantity. It requires two observed passes and zero skips. The fresh Review examines B's sealed source, checks both return branches and binds its approval to B, the two scenario IDs and B's passing Verify evidence. The approved Review and one Accept invocation commit together. Resume checks the saved receipts and stops at Accept. The loop's exhaustion route and richer failed-check evidence are later checkpoints.

`RunStore.stages` owns delivery-stage transactions and shares the run ledger connection. The checkpoint module defines the receipt and validates its bindings. The result module reads and persists the validated receipts through Prisma.

Verify publishes a private staging owner record beside the ledger before writing any check inputs. It publishes a separate socket record immediately before asking Docker to create the container. Both records become visible only after their full contents have been written, and a previous unpublished temporary can be reclaimed. A failed lookup on a fresh attempt leaves no socket claim, so a later resume can select a healthy local context. After create could have been issued, recovery under the writer lock reconciles the matching container on the recorded socket before replacing its old bind sources. Foreign ownership and a different claimed socket leave staging intact. Docker's CSV mount arguments preserve commas in the absolute ledger path while keeping both binds read-only. [Docker CLI mount parser](https://github.com/docker/cli/blob/v29.4.1/opts/mount.go#L24-L49)

### Decision 4 — Model completion as a transaction over evidence

#### Fence worker ownership during takeover

Each lease acquisition for a replacement worker advances a persisted generation. Bind the broker grant and private result channel to the run, attempt, worker and generation in trusted controller state. The broker checks that binding before admitting each mutation. The controller checks it again in the transaction that accepts a result, seals or publishes a candidate, or records authoritative evidence. IDs echoed by a worker cannot establish ownership. A replay of an already accepted result may return its recorded disposition and produces no new transition.

An ownership check cannot stop a filesystem write that already began. Revoke A's grants and isolate its writable workspace and descendants before B can use a candidate. Start B from the last sealed checkpoint in a separate workspace, or drain A and reconcile its workspace against that checkpoint before reuse. An unresolved drain with no isolation keeps the replacement blocked. A's late reply cannot publish its workspace. B keeps the run UUID and can commit once under its own generation.

#### Run store

Use Prisma ORM 7 as the typed data-access layer over the local SQLite ledger. Map the Prisma models to the existing v1 tables and columns. The controller awaits `RunStore` methods. The store uses generated queries for request deduplication, history, lease acquisition and result acceptance. Store large SQLite integers without narrowing them to 32 bits. Keep the existing safe-integer checks at the JavaScript boundary.

Keep database-enforced uniqueness, foreign keys, strict tables and check constraints. Open existing ledgers in place and preserve their ledger IDs. Use versioned SQL where SQLite-specific schema features require it. The separate start-admission file coordinates filesystem preparation through a native SQLite lock. Qualify write serialization on the selected Prisma adapter before dispatch and report publication. The cost of type checking queries and managing schema evolution is an extra dependency, generated-client build step and client startup work. Measure fresh-process and warm-operation latency on the same fixture and machine. [Prisma 7 SQLite connector](https://www.prisma.io/docs/orm/v7/core-concepts/supported-databases/sqlite) · [Prisma release status](https://www.prisma.io/docs/orm/release-status)

The pinned adapter opens deferred transactions. At the start of a write transaction, update the ledger singleton to its existing value and verify one matching row. This acquires SQLite's writer lock before reading the lease, allocating a run or publishing reports. Read related runs and intents in the same transaction so both come from one snapshot. Within one Node process, queue operations by canonical database path because a native busy wait would otherwise block the event loop that holds the other connection's transaction.

Use the adapter's pinned `better-sqlite3` driver for ledger bootstrap as well. Both connections then share the library's POSIX file-lock bookkeeping. Exercise lock contention from a separate process to match concurrent CLI invocations. [SQLite file-locking guidance](https://sqlite.org/howtocorrupt.html#multiple_copies_of_sqlite_linked_into_the_same_application)

Use a small local SQLite store under the developer's application-data directory. Keep large logs and patches as files keyed by digest. Transactions, a single active writer per change, and uniqueness of attempt IDs are worth the dependency even for a sequential worker. A hand-edited status file would need its own solution for torn writes, repeated starts and two processes racing on resume. The store can rebuild human-readable projections. It can never reconstruct missing test evidence from checked boxes.

| Record | Minimum contract |
| --- | --- |
| Run and task | Run UUID, committed start sequence, schema version, project and OpenSpec root, change and task IDs, prerequisites, scenario/requirement refs, risk, base and candidate digests, effective spec/policy/check-set digests, grants and budgets. |
| Attempt and decision | Unique attempt ID, role, adapter/binary version, resolved provider/model/effort, workspace, start/end, observed usage, diagnosis, finding IDs, retry lineage, approval scope or blocker. |
| Subflow call and continuation | Run, call ID, suspended caller attempt and checkpoint, pinned call site and return point, callee entry and terminal attempts, accepted result and references, and continuation consumption. Record the owning call on each callee attempt. Enforce one accepted return and one committed continuation per call. |
| Call reservation | Run and attempt, unique send ID, route and enforced retry bound, reserved capacity, dispatch state, observed submissions or reconciliation evidence and disposition. |
| Closure selection | Change revision, selected run, selection generation, verified candidate and gate-input digests, destination, authorized actions and operation receipts. |
| Evidence | Producer identity and kind, scenario/check ID, exact command definition, input digests including toolchain and fixtures, start/end, observed exit or timeout, test counts where applicable, outcome, artifact digests and redacted log references. |
| Acceptance and handoff | Scenario-by-scenario disposition on the integrated candidate, required reviewer findings and resolutions, surviving risks, patch digest and a reference to the reproducible evidence bundle. |

#### Run identity and report history

The caller creates and retains a unique request key before submitting an intentional start. The controller fingerprints the canonical start inputs, including the target project and change, requested revision, workflow selection and parameters. Exclude transport metadata and mutable controller defaults from that fingerprint. This lets the caller replay the original request after losing a reply. A deliberate second start gets a fresh key even when its inputs are identical.

In one SQLite transaction insert the unique request key, fingerprint, new lowercase UUIDv4, owner, start sequence and first pending dispatch. The uniqueness constraint arbitrates concurrent submissions. For an existing key, return its committed UUID if the fingerprint matches, or return a conflict on a mismatch. Both paths preserve the original dispatch and history position. Retry a generated UUID collision with a fresh UUID under the same request key. Publish the report and its index from that one committed run. Resume looks up the run by UUID and acquires its lease. Repair adds an attempt under that UUID. Runs may share identical artifact bytes by digest while retaining separate manifests, status and evidence.

Inside the owning OpenSpec change, `runs/<runId>/verification.md` is the stable report for that run. Initialize it with the UUID and starting status, then update it from that run's committed records. The change's top-level `verification.md` is an index with a **Latest run** link and a history of relative report links, ordered by committed start sequence. A paused, failed or in-progress run is also eligible to be latest. Finishing or resuming an older run preserves that ordering. Relative links continue to work when the whole change is archived.

Serialize first-start report claims and report publication with a per-change SQLite lock that the OS releases when a process exits. A provisional claim identifies the original ledger until the first start commits. Under that lock, another state directory may replace a provisional claim only after a read-only check of the matching ledger proves it has no committed run for this change. The Prisma store reads the ledger ID and run existence from one snapshot at the recorded canonical path. That connection cannot create or update the ledger. Preserve a committed claim or a claim whose original ledger cannot be verified. Publication atomically replaces the provisional claim with a ledger ID. Retry transient Windows sharing errors briefly while retaining the per-change lock. Recheck the previous claim bytes before each attempt and preserve a changed or missing marker. Keep the provisional locator and lock out of reports, candidate fingerprints and portable evidence.

Publish the run report before publishing its index entry. Under the change's writer lease and a database write transaction, read the committed run history and atomically replace each generated file. On a transient Windows sharing error, release the transaction before waiting and read fresh history in the next attempt. Check the previously observed report owner and contents before replacing a file. After interruption, regenerate any missing report before rebuilding the index. Keep both reports and the index outside the candidate fingerprint.

As soon as the first shareable attachment is published, trace a private synthetic diagnostic marker through the shareable report, linked attachments and available export surfaces. Include a public control in the attachment so an empty export fails. Repeat across all attachments, logs and session exports in the unpacked portable bundle at release qualification. The report identifies omissions, and missing required evidence keeps its recorded gate disposition.

The default delivery workflow runs intake → plan → implementation → verification → review → acceptance. Other workflows define their own stages and terminal outcomes. Only a delivery outcome that meets the applicable change-level policy can mark a feature verified. A finding goes to remediation and then back through affected checks. Paused, awaiting decision, blocked, cancelled and incomplete are distinct outcomes. For every required gate, distinguish passed, failed, skipped, missing, inconclusive and stale. Record risk-approved exclusions with a reason. Only current passes on every applicable gate, resolved blocking findings and complete scenario coverage permit verification.

Record attempt intent before dispatch. Write blobs before committing their manifest and state transition together. On restart acquire the run lease, reconcile any old worker, and recover completed transitions. Treat an interrupted check as unknown and rerun it against the sealed candidate. A partially edited workspace is quarantined until its diff is reconciled, or recreated from the last accepted snapshot. Confirm the outcome of any interrupted external side effect before retrying it. A changed candidate, requirement, toolchain or policy invalidates dependent evidence. Rerun the whole final gate set in v1. Keep superseded evidence for audit.

Fingerprint task definitions independently of their checkbox state. Exclude controller-generated reports and progress marks from the candidate identity. Otherwise, recording a successful check would invalidate the evidence it just produced. OpenSpec 2.2.0 reports ordinal IDs in its apply view, so use the stable task label in the plan across insertions and reordering. Derive requirement and scenario references from the capability path and headings. Treat a rename as a new input until its mapping is reconciled.

#### Select a delivered run for closure

A verified run can publish its report and patch immediately. The change's latest link answers which run started last. To change shared delivery progress, record an explicit selection of the run UUID, current change revision, sealed candidate, gate inputs, named destination and permitted actions. The controller versions the selection under the per-change writer lease. A deliberate new start, selection replacement or governing revision change invalidates earlier closure authority. A replay of an existing start leaves the selection in place. Selecting an older verified run again requires a fresh decision. Before moving the active change, resolve any competing run that still needs it. Record whether that run finished or an authorized decision superseded it, and preserve its report in both cases.

Before writing shared checkboxes or syncing or archiving, compare the selection generation and current change revision under the same lease. Verify the destination's integrated tree against the sealed candidate manifest, including relevant base files, effective criteria, toolchain and check inputs. An unapplied patch, patch ID alone or a different destination tree cannot establish delivery. On relevant drift, leave shared state open and seal and verify the intended destination before selecting it. Applying a patch requires a separate integration grant. Exclude only the already-defined generated reports and progress marks from the relevant fingerprints.

Record pending closure intent before the first shared write. Serialize competing starts, revision updates and closure through reconciliation. Persist the operation ID, selected run and generation, canonical active and expected archive paths, the source delta digests, and the before and expected after state of each shared task or spec effect (including an absent file). Use the pinned CLI's integrated sync-and-archive for an uninterrupted closure.

**Identify the child and its claim.** Coordinate harness archives by canonical archive directory as well as by change. Launch the pinned OpenSpec CLI directly under a supervisor that records the actual child PID and OS process creation identity against the operation. While that process is identifiable, capture a durable receipt for its newly created `.openspec-archive.lock` in that directory. Bind the file identity and exact contents (child PID and CLI-generated nonce) to the operation and observed process instance. A pre-existing claim belongs outside this launch. OpenSpec 2.2.0 creates the file exclusively, refuses an existing claim, and checks file identity and contents before releasing it in `finally`. A hard stop can leave the claim behind. [Claim path, acquisition and release checks](https://github.com/Fission-AI/OpenSpec/blob/v2.2.0/src/core/archive.ts#L772-L849) · [Final release](https://github.com/Fission-AI/OpenSpec/blob/v2.2.0/src/core/archive.ts#L2346-L2348)

**Recover ownership before retrying.** If the recorded child is alive, wait for it and reconcile its outcome. A live foreign owner keeps its claim until it finishes. A foreign, unreadable or ambiguous claim, including a missing receipt or uncertain process identity, leaves closure pending with the owner evidence available to the operator. Reclaim only after proving the recorded process instance has exited and the current file still matches its receipt by identity, PID and nonce. Remove that specific file through an identity-preserving filesystem operation that leaves any replacement untouched. If the host cannot guarantee that, leave the claim in place. A PID, elapsed time or the per-change lease alone cannot prove ownership. If the claim has already gone, proceed to inspect effects. Every new CLI invocation must acquire its own exclusive claim.

**Reconcile the writes and move.** With the original child gone, recheck selection, authorization, destination proof and the recorded file states. Record an observed after-state as a completed effect. A file still at its before-state needs its authorized update. For a partial sync, retry only if the pinned CLI will treat completed deltas as no-ops and apply exactly the missing effects at the recorded paths. If all specs are current and only the move remains, use the CLI's move-only archive path (`--skip-specs`) after checking those digests. If the active path is gone and the expected archive, specs and report index match, record completion without relaunching the CLI. Unexpected content, conflicting paths or a changed archive target leave the operation pending for reconciliation. Before committing closure, verify the archived index resolves every run report and its latest link still follows committed start order. [Spec writes and already-synced deltas](https://github.com/Fission-AI/OpenSpec/blob/v2.2.0/src/core/archive.ts#L2013-L2037) · [Integrated move](https://github.com/Fission-AI/OpenSpec/blob/v2.2.0/src/core/archive.ts#L2254-L2259) · [Skip-specs branch](https://github.com/Fission-AI/OpenSpec/blob/v2.2.0/src/core/archive.ts#L1683-L1694)

### Decision 5 — Match supervision to risk and stop unproductive work

| Risk | Required path by default |
| --- | --- |
| Low | A short OpenSpec change, bounded edit and targeted executable checks covering the scenario. The controller may accept directly. |
| Medium | Plan, checks and independent diff review. Verify the combined scenarios before closure. |
| High | Architecture, plan, independent review and feature acceptance from a fresh context. Derive acceptance cases independently of the implementing agent. |
| Critical | High-risk path plus the human decision required by project policy for the affected boundary or irreversible action. |

Assess risk from declared intent **and** observed paths, contract changes and command grants. Reassess on each candidate diff and stop the affected task before broader access. An informational review records a decision for later inspection. A blocking approval binds the human decision to the action, candidate or policy revision. An escalation asks for a decision when available routes cannot establish correctness. Independent tasks can remain eligible while a specific task waits.

At start, the deterministic controller seals the effective `riskPolicy` from the selected OpenSpec root's `harness.json` alongside the task inputs. A project can set its default risk and classify repository paths, task IDs and privileged actions. Task IDs can recur in different changes, so shared task rules can only raise the project default. For example, this profile sends changes under `public-types/` through the high-risk route.

```json
{
  "checks": ["unit"],
  "riskPolicy": { "defaultRisk": "low", "paths": { "public-types": "high" } }
}
```

Use `status --run <uuid>` to inspect eligible tasks, required stages, pending checks and the scope of each prospective grant. Use `observe --run <uuid> --task <id> --candidate <full-commit-id>` to reassess a task from an immutable Git diff against its captured base. A requested `--scope` can accompany that observation or describe a prospective edit before a commit exists. The controller includes the known candidate's changed paths when reassessing a scope request. An action can be an `edit`, `contract_change`, `privileged_command` or `external_effect`.

An operator records an informational review or escalation with `decide --run <uuid> --task <id> --kind informational|escalate --reason <text>`. The CLI and report show the same action, revision, scope and key for pending and approved decisions. A privileged command or external effect also requires an exact operation and destination. Supplying only its class records the risk and leaves the action awaiting those details. Approving it takes `--kind approve --request-key <key>` on the same run and task. Changing those inputs expires the approval, even if a later request returns to the original scope. Withdrawing an unapproved expansion restores routine eligibility when the current scope, privileges and risk allow it. An unresolved escalation still needs a decision. The controller appends each decision against the observed event version in the run ledger, so two concurrent decisions cannot overwrite one another. The CLI and the run report reconstruct routing from the sealed policy and committed history.

The prospective grant binds the full observed commit ID. Selecting a different commit requires reassessment even when the changed scope is identical. Later delivery gates bind their evidence to the sealed candidate manifest described above. If report publication fails after a decision commits, the CLI returns the durable routing state and its publication error. Running `status` regenerates the report after its destination is repaired.

Task 1.3 records prospective authority. The stage dispatcher and execution broker consume it in later tasks. Runs started before policy capture retain their intake history, report and resume behavior. A fresh run pins the policy needed to issue task grants.

Set configurable hard limits on elapsed time, attempts, replans and escalations. Start the fixture with one routine repair, one stronger-model diagnosis and one replan. Persist counters across resumes. Time-limit individual commands and cancel descendants. Use provider token counts when available and combine hard call/time limits with conservative reservations when accounting is delayed. Repeat of the same failure signature on the same candidate ends the routine retry path. A design defect can return to planning or architecture within budget. On exhaustion the graph can stop with a blocker or hand the relevant diff, findings and attempts to the HITL gate. Expose current stage, pending checks, role route, usage, retries and decisions via a local CLI and the change report. Price estimates and subscription consumption are separate fields.

Reserve call capacity in SQLite before enabling any live adapter, including route qualification. In one transaction check remaining capacity and reserve the maximum outbound inference submissions for a unique send ID under the run and attempt. Persist “may have been sent” before provider I/O. A trustworthy completion settles once. Proof of no send or an established smaller submission count can release the corresponding unused capacity. After an interrupted send, hold the unresolved reservation, expose it in status and reconcile from trustworthy transport or provider evidence if available. With one call left, an ambiguous result prevents another send after restart. A retry with capacity remaining requires a new reservation and a reconciled or isolated prior sender. Report observed usage separately from outstanding reservations.

Pi exposes separate agent and provider retry policies, and its Codex transport can retry a WebSocket path or fall back to SSE. Exercise the actual selected transport against a controlled endpoint with synthetic credentials. Count inference submissions at the endpoint, including re-submissions before any response or on fallback, independently of the number of adapter invocations. Include format repair and any permitted route fallback in the same run budget. Disable unbounded retry paths or reserve a qualified upper bound for each dispatch. Choose a fixed transport if that is the profile that can be bounded. A route with an unknown bound stays disabled. [Pi retry settings](https://github.com/earendil-works/pi/blob/v1.7.0/packages/coding-agent/docs/settings.md#L123-L139) · [Pi Codex transport](https://github.com/earendil-works/pi/blob/v1.7.0/packages/ai/src/api/openai-codex-responses.ts#L313-L407)

## End-to-end acceptance example

The target change requires a stored zero to render as `0` and a missing value to render blank. In the first CLI milestone, deterministic planner, implementer and reviewer fixtures use the ordinary controller and a real isolated check runner. A passes pre-review units. The reviewer examines its diff, returns `changes_requested` and identifies the missing-value scenario, A's digest and supporting evidence. Stop after that decision commits and before dispatch. Resume under the same UUID and observe exactly one repair caused by the accepted review, with the accepted plan, A and its finding. B requires fresh review and independent passing evidence for both original scenarios. Apply B's exported patch to a disposable clean copy at the pinned base and reproduce both outcomes.

Repeat the review-driven path with the fresh live reviewer in Phase 2. In a separate check-driven fixture, an executable pre-review check catches the missing-value defect on A and records its own cause for remediation. Each demonstration identifies the component that rejected A and links B's scenario results to B's digest. Shared closure uses the separate selection and destination proof above.

## V1 handoff schema

Both directions use this JSON Schema. The registry supplies the second validation layer for each stage, including its allowed outcomes and the required artifact types on each named port. The controller looks up producer identity and input lineage in the store. A matching hash establishes byte identity. Authority depends on the producer and the active grants.

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "required": ["version", "runId", "nodeId", "attemptId"],
  "properties": {
    "version": { "const": 1 },
    "runId": {
      "type": "string",
      "maxLength": 36,
      "pattern": "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"
    },
    "nodeId": { "$ref": "#/$defs/id" },
    "attemptId": { "$ref": "#/$defs/id" }
  },
  "oneOf": [
    {
      "required": ["message", "inputs"],
      "properties": {
        "message": { "const": "invoke" },
        "inputs": { "$ref": "#/$defs/ports" }
      }
    },
    {
      "required": ["message", "outcome", "outputs"],
      "properties": {
        "message": { "const": "result" },
        "outcome": { "$ref": "#/$defs/id" },
        "outputs": { "$ref": "#/$defs/ports" }
      }
    }
  ],
  "unevaluatedProperties": false,
  "$defs": {
    "id": { "type": "string", "minLength": 1 },
    "ports": {
      "type": "object",
      "propertyNames": { "$ref": "#/$defs/id" },
      "additionalProperties": {
        "type": "object",
        "required": ["type", "digest"],
        "additionalProperties": false,
        "properties": {
          "type": { "type": "string", "pattern": "^[a-z][a-z0-9-]*@[1-9][0-9]*$" },
          "digest": { "type": "string", "pattern": "^sha256:[0-9a-f]{64}$" }
        }
      }
    }
  }
}
```

For example, this review result returns one findings artifact. The digest illustrates the wire format. The next invocation is constructed from the committed workflow edge and the accepted artifact manifest.

```json
{
  "version": 1,
  "message": "result",
  "runId": "be54cc91-b1d9-4cd4-9ccf-3484b422ba0d",
  "nodeId": "review",
  "attemptId": "review-1",
  "outcome": "changes_requested",
  "outputs": {
    "findings": {
      "type": "review-findings@1",
      "digest": "sha256:1111111111111111111111111111111111111111111111111111111111111111"
    }
  }
}
```

The repair invocation below reuses the exact findings reference. It also carries the sealed requirements, accepted plan and reviewed candidate. The broker resolves the full artifacts when the implementation stage reads its inputs.

```json
{
  "version": 1,
  "message": "invoke",
  "runId": "be54cc91-b1d9-4cd4-9ccf-3484b422ba0d",
  "nodeId": "implement",
  "attemptId": "implement-2",
  "inputs": {
    "requirements": {
      "type": "requirements@1",
      "digest": "sha256:4444444444444444444444444444444444444444444444444444444444444444"
    },
    "plan": {
      "type": "plan@1",
      "digest": "sha256:2222222222222222222222222222222222222222222222222222222222222222"
    },
    "candidate": {
      "type": "candidate@1",
      "digest": "sha256:3333333333333333333333333333333333333333333333333333333333333333"
    },
    "feedback": {
      "type": "review-findings@1",
      "digest": "sha256:1111111111111111111111111111111111111111111111111111111111111111"
    }
  }
}
```

## Risks, open decisions and decision points

| Risk or open decision | Proposed default | Evidence that settles or changes it |
| --- | --- | --- |
| Is Pi's subscription route usable for every intended role on this account? | Start with Pi. Keep the desktop Codex executable as the official fallback candidate. | Phase 0 measures isolated profiles and transport bounds with fixtures. Task 2.1 runs a real structured turn per enabled route and effort behind the qualified reservation ledger and checks auth failure. Record unsupported routes individually. |
| Does the runner isolate both implementation and verification on Windows? | Linux containers first. Support a repository only when its checks can run there. | Prove denied writes, inaccessible credentials and blocked egress, and exercise a real repository check. A Windows-only toolchain triggers a separately qualified native backend. |
| Can an agent obtain a false green by changing the executed test set? | Pin the gate launcher, accepted fixtures and discovery expectations. Preserve independent end-to-end scenarios. | A fixture with passing unit tests and a missing acceptance behavior must stay incomplete. Qualify custom build/test loaders per repository. |
| Can a user inspect a completed change after machine-local evidence is lost? | Keep a redacted verification summary and patch identity in OpenSpec. Export a portable evidence bundle before archive when retention policy requires it. | The pilot must identify which checks can be reproduced from the change and bundle on a fresh checkout. Redaction or missing output must remain visible. |
| What warrants more infrastructure? | One controller, one writer per run, one worker at a time. | Add Pi Durable if interrupted long turns dominate wasted usage. Add App Server for interactive client needs. Consider parallel scheduling only after measured queue time outweighs integration and re-verification cost. |

The [phased implementation tasks](controller-checkpoints.md) identify when these decisions must be settled. Phase 2 is the smallest useful live demonstration. Phase 4 is the release qualification against the vision.
