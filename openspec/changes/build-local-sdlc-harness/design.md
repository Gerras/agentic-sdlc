# Pi-first harness rewrite

## Architecture decision

Build [`v2/`](../../../v2/README.md) on `@earendil-works/pi-coding-agent@1.7.0` on Node 24. In task 6.1, change the repository's public `node --run start -- ...` command to create Pi SDK role sessions by default. The only test double on the delivery path is the model provider. If the SDK cannot initialize, the command reports the failure before dispatching any role. [Pi SDK at the selected version](https://github.com/earendil-works/pi/blob/v1.7.0/packages/coding-agent/docs/sdk.md)

In the capability specs, *controller* means the trusted code that enforces SDLC decisions. The [prototype design](controller-design.md) and [verification checkpoints](controller-checkpoints.md) record earlier experiments. The [retirement record](verification-retirement.md) maps the remaining checks to current behavior.

| Responsibility | Owner in v2 |
| --- | --- |
| Plan, Implement, Repair and independent Review | Fresh Pi role sessions with explicit model, settings, resource loader and tools. The test provider may script replies while real Pi sessions execute tools. The reviewer receives sealed requirements, candidate diff and check evidence, with no inherited implementer conversation. |
| Tool authority and independent checks | Use Pi's `createReadTool`, `createEditTool` and `createWriteTool` with their operations bound to the isolated worker. The worker enforces the approved scope outside the credential-bearing Pi process. The independent check runner observes exits and required test counts on the sealed candidate. Target code and extensions cannot execute on the host. [Upstream example of substituting tool operations](https://github.com/earendil-works/pi/blob/v1.7.0/packages/coding-agent/examples/extensions/ssh.ts#L125-L168) |
| Delivery decisions | Trusted application code binds each result to its run, invocation, candidate and governing inputs. It charges the correct loop and run budgets, chooses the specified successor and accepts only current independent evidence. Human approval and patch integration remain scoped external decisions. |
| Durable workflow state | Pi Durable 1.7.0 tasks, signals and atomic commits own scheduling and recovery. Use one authoritative store for workflow transitions, accepted evidence and call reservations. The coding-agent `AgentSession` alone generates role output. Keep Durable's separate model generator disabled for these roles. |
| OpenSpec and Git | Intake binds the approved task, write scope and named checks. An external, independently verified supervisor seals candidates and publishes the patch and report. |

## A thin terminal view over Pi

**Decision.** Pi is the harness. Keep rendering and keyboard handling in the CLI. Workflow decisions must work without a terminal or imports from the UI. Use plain functions and introduce an interface only when a concrete caller needs one. A second UI, generic operator API, custom event bus and separate UI store are outside this change.

For 9.3, expose `agentic-sdlc start` through the same intake, delivery and resume code as the headless entry point. Use OpenSpec discovery and task mappings to populate the picker. Leave eligibility, route selection and scope checks with the trusted controller. Preserve subscription-only billing where selected, including on resume. Keep machine-readable output free of prompts and display updates. The terminal must never open a competing writer on the run store.

| What the operator sees | Source and responsibility |
| --- | --- |
| Current role and tool activity | Reuse the existing [`session.subscribe()`](https://github.com/earendil-works/pi/blob/v1.7.0/packages/coding-agent/docs/sdk.md) listener in each fresh role. Show the tool, allowed relative path and result from [native events](https://github.com/earendil-works/pi/blob/v1.7.0/packages/coding-agent/docs/json.md). Dispose the subscription when the role ends. |
| Progress, waiting work and usage | In the process that owns the run, use [`watchTaskGraph()`](https://github.com/earendil-works/pi/blob/v1.7.0/packages/durable/README.md#task-graph) for live tasks and [`watchDoc()`](https://github.com/earendil-works/pi/blob/v1.7.0/packages/durable/README.md#your-own-state) for the existing Run and Budget documents. Completed tasks leave the graph. Read their outcomes from committed evidence. |
| Change picker, diff, prompts and status | Use [`@earendil-works/pi-tui` components](https://github.com/earendil-works/pi/blob/v1.7.0/packages/tui/README.md) and Pi's diff renderer in the standalone CLI. Use [Pi UI helpers](https://github.com/earendil-works/pi/blob/v1.7.0/packages/coding-agent/docs/tui.md) where an interactive Pi context already exists. Keep the existing isolated role sessions and trusted resource settings. |
| Controls and approvals | Offer only actions allowed at the current checkpoint. Send operator intent through the existing trusted handlers. Revalidate the pending request, scope, revision and budget before delivering a [Durable signal](https://github.com/earendil-works/pi/blob/v1.7.0/packages/durable/README.md#signals). Keep private decision tokens inside the trusted process. |

**Offline observations on Pi 1.7.0.** The existing role subscription observed both ends of a native edit. A document watch received the committed check state before the Docker check finished. The owning process stayed responsive during the asynchronous wait. After completion the live graph was empty and reopening by task ID still supplied the outcome. A failed display listener stopped receiving events while commits continued. A fresh watch immediately recovered the latest value. Attach watches after admission, release them on exit and use committed outcomes for completed work.

**Terminal output.** The native `ProcessTerminal` writes to stdout. Start the display only for an interactive terminal and stop it before final output. In an isolated terminal probe, `stripTerminalSequences()` alone left control characters in untrusted text. Apply Pi's `replaceControlCharacters()` as well, line by line before adding any trusted styling. Show only permitted relative paths and safe fields from the plan, findings and evidence. Omit raw prompts, credentials, private reasoning and host paths.

**Trade-off.** A live view can miss transient activity during a disconnect. Reconstruct progress from committed state on resume. Rendering a view must never cause an extra model call or block a workflow commit.

**Qualification.** Prove the terminal can be removed with the same workflow decisions and effects. Apply the [native capability check](#decide-what-needs-custom-code) before adding any replacement for Pi functionality. Revisit the presentation boundary only when an actual second consumer or a demonstrated limitation warrants it.

## Provider choice in 9.3

**Proposed first use.** Keep `agentic-sdlc start` as the entry point. Defer setup until work needs a model. Use Pi's [credential support](https://pi.dev/docs/latest/providers) and [model picker](https://pi.dev/docs/latest/models) to reuse a trusted login or guide the developer through the provider's supported method. Remember one default provider and model in Pi's operator settings. Let the developer switch models or providers when reviewing the billing mode and call limit before a run. Keep credentials out of project files, model prompts, command arguments, worker environments and reports.

**Ownership.** Use `ModelRuntime` for credential lookup, sign-in and refresh, and `SettingsManager` with project trust disabled for the default. Pi continues to run every role. Claude through Anthropic and Grok through xAI are examples of model choices. Launching other coding agents or importing their private login files is outside this scope. The controller checks each role's capabilities and billing policy, then pins the resolved choices with the existing Pi Durable admission. A sign-in alone does not establish subscription coverage.

**Qualification.** An offline Pi 1.7.0 probe with synthetic credentials retained Anthropic and xAI defaults across settings reloads. The current ordinary CLI refused both under its loopback restriction. Keep the supervised subscription pilot separate. Enable a provider for general use only after verifying its endpoint, billing mode, tool handling, isolation and per-submission accounting on the shared role path. This can leave some catalog entries unavailable. Explain the missing capability and add provider-specific code only for a demonstrated gap in Pi.

## Free-text intake in 9.3

**Entry.** Offer “Describe a new change” in the Pi picker even when the change list is empty. Accept the same request headlessly. Resolve the repository and revision first. If an OpenSpec root is missing, offer explicit setup and keep the checkout unchanged until authorized. Ask the developer to resolve ambiguous roots. Keep existing change selection and `--workflow plan` for mapped work.

**Exploration.** After the operator authorizes the model and budget, give a fresh Pi `AgentSession` read-only access to an isolated copy of permitted tracked files. Use native Pi search and read tools through the worker. Treat repository instructions as context within trusted policy. Ask only about uncertainty that affects the outcome, scope or verification. Use Pi Durable checkpoints and the existing decision and feedback path so a restart preserves the draft, answers and spend.

**Handoff.** Show a small fix as a short plan with a focused check. Apply the existing design and review gates as risk increases. Reuse stock OpenSpec scaffolding, validation and task binding to turn the proposal into reviewable artifacts in isolation. Resolve checks from trusted project configuration. Where coverage is missing, include the proposed regression test in the review and have the controller validate and protect it before implementation. A proposed check cannot count as a pass or authorize itself. Bind approval to the reviewed plan and base, then reuse the ordinary delivery path. Keep raw prompts and answers out of portable evidence.

## Prove the loop first

Start one approved, mapped task with `node --run start -- ...` and no runtime-selection flag. In task 6.1 the correct first candidate needs zero repairs. Observe an authorized edit by the Pi implementer in the isolated workspace. Seal that candidate, execute the named independent check against those bytes and give the actual diff, digest and check result to a new read-only Pi reviewer. Accept only if the result and approval identify that digest. Repeat with the prototype dispatcher disabled. Run the same command with Pi unavailable and observe zero role dispatches.

Task 6.2 exercises the repair branch through the same command. Candidate A renders zero correctly and passes its pre-review check. The reviewer finds that a missing quantity also renders as zero. Exactly one Repair receives the accepted plan, A and the finding. Candidate B must pass both scenarios and fresh review. The recovery tasks interrupt after the finding commits and after Accept commits. From the latter checkpoint, recover the report and patch without redispatch, then reproduce both scenarios in a clean clone.

The earlier offline assessment selected a model without sending a prompt. A later disposable probe exercised ordinary Pi 1.7.0 with a scripted provider, four fresh role sessions, real read/write tools and independent zero/blank assertions. It reopened all four transcripts. The test driver routed the stages. Task 6.2 must reproduce that loop through the public start command. Tasks 7 and 8 qualify recovery, isolation and the live provider. [Assessment](assessment.md)

### Repair before review in 8.4

On the supervised help task the implementer finished before the isolated test ran. Pi's [session continuation hook](https://github.com/earendil-works/pi/blob/v1.7.0/packages/coding-agent/docs/extensions.md#agent_start--agent_end--agent_before_settle--agent_settled) acts inside a session. The sealed candidate, independent check receipt and optional human decision belong to the existing [Pi Durable workflow](https://github.com/earendil-works/pi/blob/v1.7.0/packages/durable/README.md#child-tasks).

Give the existing Repair task one of two causes. A check failure identifies the current sealed candidate, failing check and trusted receipt. A review rejection identifies the reviewed candidate and accepted finding. Validate the actual cause at scheduling, approval, repair and acceptance. Commit the cause, one shared repair charge and the native child task together. Reuse Durable's checkpoint, approval signal, ownership and recovery path. Keep the run's submission ceiling, writer fencing and Pi file grants unchanged.

Only a confirmed test failure with complete observations qualifies. Treat the diagnostic as untrusted data. Pass a bounded, safe explanation of the assertion to the fresh Pi Repair session and keep raw logs private. A runner fault or inconclusive evidence leaves a blocker. Preserve A and its evidence, reconstruct B from A in a fresh workspace and rerun every required check. Open a fresh read-only Pi Review only after B passes. Verify B against the original cause and B's own checks and approval. A check-triggered repair has no Review of A.

## Decide what needs custom code

Ordinary Pi provides the coding-agent SDK, tool loop and session transcripts. Evaluate native APIs and upstream examples before implementing overlapping functionality. A custom component for a missing guarantee needs a reproducible failing scenario on the pinned Pi API, the smallest proposed addition and a passing regression. Record those on this change. One such gap can justify a scoped addition. Replacing Pi as the foundation requires a separate architecture decision.

### Recover role effects and enforce writer ownership

A Durable commit can record a review decision and schedule its repair atomically. It cannot commit a file edit in the SDK worker's workspace in that transaction. Test both boundaries. First interrupt just after the decision commits and prove one scheduled repair. Then kill the real Repair after observing an edit whose duplication would be visible, before its result commits. Resume twice in fresh processes. Either recover and publish one candidate containing one edit or expose the interrupted attempt and require an explicit retry from sealed A in a fresh workspace with a new ownership generation. Fence the old workspace and reject its late result before it can affect the retry. [Durable task and tool replay](https://github.com/earendil-works/pi/blob/v1.7.0/packages/durable/README.md#tools)

Pi Durable expects a single writing process for each storage instance. In task 7.1, record the tested layout and how it grants exclusive write access. Try per-run storage with exclusive writer ownership, or route all access to shared storage through one writer. Exercise two CLI processes with Pi run A waiting for its operator and Pi run B advancing. Count external effects, reopen A, race two resumes, and verify that only A's matching decision releases it once. Record a failing pinned-API case before adding host coordination beyond what the selected layout already provides. [Durable storage contract](https://github.com/earendil-works/pi/blob/v1.7.0/packages/durable/README.md#storage)

### Qualify the inference budget

Drive the actual SDK role profile against a counting endpoint. With one call left, reserve before I/O, kill after receipt and resume twice. Keep the uncertain reservation and issue zero resends. Repeat after a graceful close interrupts the request. Release a proven-unsent reservation, settle it idempotently and reserve fresh capacity before retry. Count tool follow-ups, transport retries, fallback, output repair and every compaction summary. Drive a large tool result across the SDK compaction threshold with one call left. The summary and following turn must fit the same ceiling, including after resume. A profile with automatic compaction disabled must stop on the same input within budget. Enable live routes only after the measured ceiling and recovery cases pass. [Pi compaction](https://github.com/earendil-works/pi/blob/v1.7.0/packages/coding-agent/docs/compaction.md#when-it-triggers) · [Durable recovery](https://github.com/earendil-works/pi/blob/v1.7.0/packages/durable/README.md#persist-and-resume)

## Pi run history and promotion

The prototype has no users or runs to migrate. Start with empty Pi storage. At admission, pin the workflow, approved inputs, execution profile and supervisor build. Test start-key replay, resume and report history on two runs created on Pi. Resuming A after starting B must preserve both UUIDs, pending work, evidence bytes, patch identities, relative report links and original start order.

**Start identity.** A pinned [Pi Durable](https://github.com/earendil-works/pi/blob/v1.7.0/packages/durable/README.md) probe returned the same submission for a repeated `requestId` even when the payload changed. Separate per-run databases admitted the same key independently. In one store, a native transaction over a document returned A, B, A in that request sequence while retaining only A and B in start order. Rolling back a transaction discarded both its document update and its new task.

**Proposal for 8.4.** First test a shared Pi Durable document holding only start keys, request fingerprints, run UUIDs and original order. Compare the full request before reusing an identity. Interrupt the process between assigning a UUID and admitting the first task in its per-run store. Race two retries and require one initial dispatch. Keep all execution and evidence in the existing per-run stores. Derive history links from committed order.

Pi Durable is the only workflow executor. The delivery and subscription commands both use its native wake notifications to return control when work parks. The [active tasks](tasks.md) link tests of application decisions, observable receipts, candidate digests, independent check outcomes and fresh-process recovery. Workflow conformance, HITL, Judge, closure and portability remain in the capability specs.

For the first live harness edit, use one human-approved task, one qualified subscription route and a disposable checkout at a known commit. Keep the running supervisor, decision authority, protected checks, credentials and evidence outside that checkout. Reproduce the named scenario and `node --run check` against the exported patch. Only an independently rebuilt and verified candidate can supervise a subsequent change. For new starts, rehearse selecting the last independently qualified Pi supervisor.
