# Phased implementation plan

**Current checkpoint:** The architectural assessment is available for review. The implementation tasks below are open. Start at **0.1**. Each phase ends with a demonstration and evidence recorded on this change. A phase can be reviewed without creating a standing approval gate. The requirement groups are [OpenSpec lifecycle](specs/openspec-lifecycle/spec.md), [bounded execution](specs/bounded-execution/spec.md) and [verified delivery](specs/verified-delivery/spec.md).

The three refinements from the [prior platform assessment](assessment.md#lessons-from-the-prior-agentic-platform) are in scope for v1. Tasks 1.2 and 1.6 cover start replay, task 1.4 covers binding on first entry and repair, and tasks 0.3 and 3.2 cover worker takeover. The existing qualification tasks below exercise adapter call limits, effective permissions and exported evidence. At the earlier stage-contract checkpoint, the JSON Schema accepted the documented review result and repair invocation and rejected eight malformed messages.

## 0. Qualify the runtime and the trust boundary

This phase can proceed independently of a production controller. Use a disposable fixture repository, a compatible Node 24 runtime, pinned OpenSpec 2.2.0 and Pi 1.7.0 as the initial reproducible baseline. Use a compatible, explicitly selected official Codex binary for the fallback evaluation.

- [ ] 0.1 Qualify the Pi subscription route. Run a no-tool turn for each distinct model/effort pair, record the route and observed usage, and verify a fresh reviewer sees no previous conversation. Exercise unavailable-model and failed-refresh fixtures without changing billing mode. For adapter-internal retries, document which model calls are observable. Verify a hard call bound using the actual retry configuration or qualify the route with internal retries disabled.
- [ ] 0.2 Evaluate the official fallback. Use the selected Codex binary and its actual read-only configuration for a structured fixture turn. Exercise a permitted read and a denied write through the normal tool path. Attach the binary version, effective configuration identity and both observed results to the profile record. Verify terminal failure and cancellation. Enable only qualified roles.
- [ ] 0.3 Qualify worker and verification profiles on the actual executable and configuration. Record a permitted operation and a denied operation through each profile's normal tool path. Exercise protected files, links, child processes, network denial, hidden credentials, resource caps and protected evidence from worker and repo-check processes. Include a permitted edit and a passing test as controls. Use the runner fixture to demonstrate isolation of an in-flight write at takeover, and put a private synthetic marker in diagnostics for the export check in 4.3.

**Exit evidence:** A route matrix and isolation results with binary/runtime versions, observed outcomes and remaining limitations. Enable autonomous edits only on a worker profile that passes 0.3. A failed optional adapter does not block work through a qualified Pi route.

## 1. Build the controller with a deterministic fixture adapter

Depends on the OpenSpec change format. This work can proceed while Phase 0 resolves provider access.

- [ ] 1.1 Implement start and intake for a new requirement and an existing change. In fixtures, resolve both a project-root and nested OpenSpec directory, preserve existing artifacts, respect deltas against a baseline, and reject a bad dependency or unknown check with its task ID.
- [ ] 1.2 Implement immutable input manifests, transactional run state, start-request deduplication, single-writer ownership and the role adapter contract. Race identical submissions, lose the reply after commit, and replay the same key and inputs. Verify one UUID and one initial dispatch intent. Reject changed inputs under that key. A fresh key produces a distinct UUID even with an injected UUID collision. Drive the fake adapter through success, invalid output and interruption. Concurrent resumes of one UUID yield one owner and one committed transition.
- [ ] 1.3 Implement policy-based stage selection, structured status and prospective grants. Verify that a low-risk change takes the short path, an observed contract change raises risk, and an informational review leaves eligible tasks runnable. Verify a blocking decision expires when its scope changes.
- [ ] 1.4 Implement the handoff schema, stage registry and per-path input validation. Reuse the same planner in two workflows and import a compatible saved plan. Reject stale or wrongly typed artifacts, required feedback missing on first entry, and two simultaneous candidate bindings on repair. Accept optional feedback on entry with findings supplied on repair, and alternative plan sources on mutually exclusive entries. Register a simulated rollout watcher without changing the scheduler. Exercise all three observation outcomes and rollback with and without a grant.
- [ ] 1.5 Implement bounded outcome routing and durable dispatch. Drive review of candidate A back to implementation with the original plan, candidate and finding. Require fresh verification for candidate B. Restart between accepting the finding and dispatching repair, replay a result, submit two conflicting results and exhaust the loop budget. Observe one accepted transition per attempt and the declared escalation or stop outcome.
- [ ] 1.6 Publish each run's report at `runs/<runId>/verification.md` and the relative-link index at the change's `verification.md`. Start and pause A, then start B with a fresh key. Replay A's original start after a lost reply and verify one entry for A, one for B, B still latest and A's report intact. Resume A and verify only its report advances. Interrupt index publication, recover it, and follow both history links before and after archive.

**Exit evidence:** Run a fixture twice from recorded inputs and compare the task order, gate decisions and terminal state. Record the targeted failure cases in this change.

## 2. Deliver the smallest useful live change

Depends on 0.1, 0.3 and Phase 1. Demonstrate a local developer starting from an existing OpenSpec change and receiving an inspectable patch and acceptance record.

- [ ] 2.1 Connect the Pi adapter, scoped broker and workspace snapshot. Run the planner and implementer on the zero/blank export fixture in the design. Verify authorized edits land only in the candidate and that pre-existing staged, unstaged and untracked user files survive unchanged.
- [ ] 2.2 Add the independent check runner and evidence manifests. Capture actual exits, required test counts, candidate and input digests, check output and fixture identity. Seed bad results for timeout, missing tool, skipped tests and a successful zero-test run. Confirm none satisfies the required gate.
- [ ] 2.3 Complete one medium-risk feature through implementation, independent review, remediation and integrated acceptance. Seed a candidate whose units pass while the missing-value scenario fails. Verify the first result stays open, then repair and rerun on the new digest. Compare the final patch with the tested candidate and follow each scenario from the OpenSpec change to its evidence.

**Exit evidence:** One locally runnable feature demonstration, a rejected candidate, a verified candidate, the patch and its acceptance record. This is the first useful release slice.

## 3. Qualify recovery, governance and bounded autonomy

Depends on Phase 2. These controls extend the happy path into an unattended workflow.

- [ ] 3.1 Add persisted budgets, escalation, replanning and human handoffs. Have a fixture adapter request a second model call to repair malformed output. With budget left, charge both calls to the same run. With the cap spent, prove the extra call never starts, including after restart. Force a repeated finding, use a stronger role and exhaust the limit. Verify the handoff retains the failure and independent work can proceed.
- [ ] 3.2 Implement pause, cancel, inspect, resume and projection recovery. Interrupt after dispatch, mid-edit, mid-check and between acceptance and report publication. Suspend A with a write in flight, transfer ownership to B, then release A. Reject A's new mutation and late result. Verify B's sealed candidate and evidence exclude A's late write, and B commits once under the original UUID. Check for duplicate effects, stranded writers and stale passes after code, requirement or policy edits.
- [ ] 3.3 Exercise protected-artifact and false-completion cases through normal role and check entry points. Test an attempted criteria or test change, an unqualified fallback, a fabricated pass, a widened write request and unauthorized external action. Verify denial or an incomplete outcome with intact evidence. Verify a separately authorized specification revision reruns the affected gates.
- [ ] 3.4 Add a higher-risk feature fixture with independent acceptance cases. Verify all component tasks can appear successful while the combined feature remains blocked, and that the report shows the outstanding scenario and decision owner.

**Exit evidence:** A failure/recovery matrix with expected and observed states, costs or observed usage where available, and outstanding blockers.

## 4. Use the harness on itself and demonstrate portability

Depends on Phase 3. Keep a known-good supervisor outside the candidate during self-hosting.

- [ ] 4.1 Run one small change to the harness through its own OpenSpec development cycle. From a clean bootstrap, demonstrate proposal or existing-change intake, candidate implementation, independent checks, a redacted verification record and a reviewable patch. Verify a candidate supervisor cannot modify the running supervisor or accept itself.
- [ ] 4.2 Run the same released controller on a second disposable repository using a different check command or language and a nested OpenSpec root. Verify only the project configuration changes, evidence is attributed to the correct project, and drift in the target checkout prevents accidental overwrite.
- [ ] 4.3 Rehearse closure, export and reproduction on a fresh checkout. Follow the report, identify the candidate and rerun required checks. Unpack the portable bundle and inspect every shareable artifact, including the report, linked attachments, bundled logs and any session exports. Verify 0.3's private diagnostic marker is absent throughout, a public control is present, and withheld evidence is identified. Verify an incomplete change stays open and an authorized verified change syncs and archives once.

**Release criterion:** A developer can start, interrupt, resume and inspect a verified change in both projects using OpenSpec. The record identifies the model routes, checks, unresolved risks and usage actually observed. Use measured recovery costs, queue delays and review needs to decide whether to revisit Durable, parallel agents or App Server.
