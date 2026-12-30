# Pi-first Agentic SDLC harness

The delivery workflow uses fresh native Pi coding-agent 1.7.0 Plan, Implement, Review and Repair sessions with Pi Durable 1.7.0 owning its workflow tasks and committed evidence. The trusted start command creates an isolated checkout of a Git commit and validates the Plan against the approved task mapping. Each named check runs in a read-only, networkless Linux container over a copy of the exact sealed tree without Git metadata, and the reviewer receives the actual candidate diff, digest and observed check evidence.

## Development checks

Run `bun ci` and `node --run check` from the repository root. The production build compiles `v2/` and the shared modules it imports. The full check also compiles and tests the policy and workflow rules under `src/controller/`. Use a fresh checkout when comparing supervisor builds because TypeScript leaves old files in an existing output directory.

Test OpenSpec decisions directly with fixed inputs or copies of committed evidence. Use the real CLI for effects such as tool access, independent checks, recovery, approval and publication. The [retirement record](../openspec/changes/build-local-sdlc-harness/verification-retirement.md) maps those boundaries to the current tests.

## Run the delivery workflow

Use Node 24.22.3, Bun 1.4.5, Git and local Linux Docker. From the harness repository, install and build with these commands.

```sh
bun ci
docker pull node@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
node --run build
```

Set `AGENTIC_SDLC_PI_PROFILE` to an operator-controlled Pi profile directory containing `models.json` and `AGENTIC_SDLC_PI_MODEL` to its `provider/model` selection. This qualification route uses an OpenAI-compatible loopback endpoint at `http://127.0.0.1:<port>/v1`. Use the native Pi model configuration format. The [controlled provider fixture](../tests/fixtures/pi-start.ts) shows a working configuration.

```sh
node --run start -- --project /path/to/project --change approved-change --revision HEAD --state-dir /path/to/run-state
```

Inspect the committed task graph with `node --run start -- --list-tasks --project /path/to/project --change approved-change --revision HEAD`. This prints JSON with the resolved base, dependencies, checked state and initial eligibility without opening a run or model profile.

For local low- or medium-risk work, add `--workflow plan` to the start command to save a read-only Plan. Inspect the private report for the original steps, scope and checks. A successful run reports `planned` and leaves implementation and verification open. It uses the normal submission limit and accepts no delivery gates. Keep its run UUID and state directory.

To deliver it, repeat the same start with a fresh request key, replacing `--workflow plan` with `--from-plan <run UUID>`. Use the same state directory, project, OpenSpec root, change, commit, task, model and submission limit. The new run starts at Implement with the exact original Plan. The report identifies the producer in `planSource` and the carried submissions in `inheritedBudget`. They count against the combined budget. A stale or incompatible Plan stops before any model call. Reopen the delivery by its own UUID.

For local delivery, use `--task <id>` to select one initially eligible task from the pinned change. Omit it only when a single task is outstanding. A checked prerequisite alone cannot release its dependent. Selection belongs to the start request and cannot be changed on resume.

On a terminal, use `--pick-task` instead of `--task` with an explicit `--change`. Use Up and Down to inspect tasks, Enter to confirm an eligible task, or Escape to leave without starting a run. If the selected revision moves during selection, inspect the change again. Redirected starts require an explicit ID when multiple tasks are outstanding.

Use a retained caller-generated `--request-key` when retrying a start whose reply may have been lost. The state directory's native Durable `starts.sqlite` catalog reserves one UUID, request fingerprint and original start position. Conflicting inputs under the same key are refused. A fresh intentional start uses a fresh key. If the run is already admitted, start replay inspects its committed state or returns its original terminal report. It never resumes the native task, refreshes authentication or delivers an operator decision. A busy result identifies the existing UUID. Use the explicit `--resume` command to continue admitted work.

```sh
node --run start -- --history --project /path/to/project --change approved-change --state-dir /path/to/run-state
```

History lists the selected change in its original start order and identifies the latest UUID and report link relative to the state directory. It reads committed task outcomes and budget state when the per-run store is available. Report files are derived; inspecting history does not recreate them or infer from their contents. A reserved entry may not yet have a native dispatch intent, an attached missing store is reported as missing, and an occupied owner is reported as busy. The shared catalog is held only while reserving or reading identity; each separate workflow store retains exclusive ownership of its native tasks, checks and inference evidence.

Starting the approved change authorizes its single outstanding task. The selected commit must contain its stock OpenSpec planning artifacts, `harness-tasks` mapping, satisfied dependencies, write scope and distinct named checks in `openspec/harness.json`. Each mapped check needs a committed test file and expected test count. The supported check phases are `pre-review` (the default) and `acceptance`. At least one check must be pre-review.

The selected root's optional `riskPolicy` in `harness.json` can classify the project, task IDs and repository paths. The run pins the effective rules and required stages with its task evidence. Low and medium work retain the existing independent Review. Local high-risk work requires a fresh read-only Architecture approval of the pinned design before planning or editing. The reviewer must read existing source within the scope, so a new-file-only scope stops unverified. After all checks and independent Review pass, a separate read-only Pi session must read the changed source and assess every mapped scenario on that exact candidate. A missing, stale or negative assessment leaves the result unverified.

A local critical edit waits before dispatch. Inspect the task, base, requirements and edit scope under `pending` in the private report. Use `--resume <run-id> --decision approve:<pending-token>` or `--decision stop:<pending-token>` on that same run. Approval permits only the named edit under the same Architecture, Review, check and feature gates as high-risk work. It cannot authorize expanded scope or substitute for a requested Repair decision.

For a local start, `--await-plan-approval` pauses after Plan and before any writer. Inspect `plan.accepted` and `pending` in the private report. Resume with `--decision approve:<pending-token>` or `--decision stop:<pending-token>` on that run. A plain resume leaves the request pending. At the submission ceiling only Stop is available.

Use `--feedback "text"` with a local Plan or Review B decision to record up to 2048 UTF-8 bytes in the private report. A retry must repeat the original choice and feedback exactly. A changed response is refused, and a replay cannot grant a later request. A fresh Plan after Review B receives the exact feedback alongside the sealed candidate and finding.

On a terminal, use `--resume <run-id> --state-dir <dir> --review-plan` to inspect the pending Plan and choose an action without copying the private token. Enter optional feedback and press Enter to confirm. Escape leaves the same request pending.

When offered, `--decision revise:<pending-token>` spends the one replan traversal and one run traversal. A fresh Plan receives the prior Plan and optional feedback. The private report retains both versions. The revised steps keep the same task, scenarios, checks and write scope and require a new decision before Implement. The default run limit of one leaves no Repair after revision. Set `--max-traversals 2` on the original local start to allow one remaining Repair. Plan and Review share the replan allowance.

A local Plan revision may propose one dependent child of the selected task. Inspect `plan.accepted.revision` for the parent identity, source and proposed partition of checks and scenarios. Both tasks must retain the original scope.

For a low- or medium-risk local split with a prerequisite pre-review check and no Repair or exhaustion gate, `approve:<token>` releases the two tasks in order. The prerequisite must pass its mapped checks and an independent Review. The child starts in a fresh workspace from those sealed bytes. Delivery requires every original check and a fresh Review of the cumulative diff. Both tasks share the original submission and traversal limits. A failed split stops for developer review. Other split proposals and earlier Stop-only requests remain inspection-only. Use `stop:<token>` to decline.

```json
{
  "checks": ["unit", "acceptance"],
  "checkProfiles": {
    "unit": {
      "file": "checks/unit.test.mjs",
      "tests": 1,
      "phase": "pre-review"
    },
    "acceptance": {
      "file": "checks/acceptance.test.mjs",
      "tests": 1,
      "phase": "acceptance"
    }
  }
}
```

Every mapped check profile is validated before Plan dispatch, and every mapped check file is protected from candidate edits. Candidate A must pass its pre-review checks before independent Review. If Review approves A, its remaining acceptance checks must pass on the same unchanged digest. A confirmed assertion failure in a complete pre-review check set or a valid independent Review rejection can charge the same single Repair allowance. Pi Durable records the cause and schedules Repair atomically. A fresh Repair receives the accepted Plan, sealed A and its failure evidence in a separate checkout. Incomplete observations and runner faults leave the candidate unverified. B must pass every mapped check and receive fresh independent approval. A failed check or rejected Review on B ends the run unverified. The pinned Node test runner emits its usual TAP diagnostic stream and a separate supervisor-owned reporter stream of native completions and file/global summaries. An assertion must originate in the protected check file and agree with both summaries, the expected test count and the observed failure exit. Repair receives a bounded failure description with an assertion location or ordinal and, when available, a literal pattern corroborated by the committed check. Raw failure output stays in the private run. A successful exit and a synthetic file-wrapper pass without registered tests cannot satisfy a required check. File and global counts, completed tests and the observed exit must agree exactly, including the declared test count and zero failures, skips, cancellations and todos.

The unique run directory outside the source repository contains `workflow.sqlite`, the first candidate checkout and `candidate-a.patch`, plus generation-specific check input snapshots and writer checkouts and patches when applicable. A replayed initial writer uses `candidate-implement-<generation>` and `candidate-a-<generation>.patch`. The native SQLite store owns the workflow state and exact UTF-8 patch bytes. Repair applies the committed patch to its reconstructed base through native Git stdin. Derived patch files are published with the report, after their candidate-producing result commits. Each Repair generation has a distinct invocation, `candidate-repair-<generation>` checkout and `candidate-b-<generation>.patch`. The JSON report is derived from the committed state. The report retains the accepted Plan, per-attempt candidate digests, tree IDs, patches, native role receipts, check evidence, review findings and their originating invocation identities. Its `patchPath` identifies the last sealed attempt. Pi file paths with ambiguous normalization and patches that cannot be represented byte-for-byte as UTF-8 fail closed. Acceptance leaves shared OpenSpec task completion and integration for the operator.

## Qualify the subscription route

The separate no-tool qualification uses only Pi's built-in ChatGPT subscription OAuth provider, `openai-codex/gpt-6.2-sol` at medium effort and the dedicated operator profile under `LOCALAPPDATA/agentic-sdlc/pi-subscription`. It requires the operator to have signed in to that profile with Pi. It uses the native offline model catalog, fixed test prompt, no tools, SSE and one maximum inference submission without retries. The ordinary delivery command continues to use the qualified controlled-provider route.

```sh
node --run start -- --qualify-subscription --state-dir /path/to/qualification-state
node --run start -- --qualify-subscription --resume <qualification-uuid> --state-dir /path/to/qualification-state
```

The explicit qualification command is a live operation. Use an external state directory. The second command reopens the original native task. A missing or disabled subscription, failed refresh or unavailable catalog model leaves a waiting checkpoint for reauthentication or correction followed by explicit resume. A spent or uncertain submission cannot be repeated under the original run. A successful report requires a completed native no-tool turn, the expected qualification reply and observed provider usage bound to the settled reservation. Reopening terminal evidence does not schedule a new session or refresh credentials. The native task retains its admitted provider, model, effort and route independently of subsequent configuration.

Profile model overrides and API-key credentials are refused or ignored by the subscription qualification. Only the native OAuth refresh POST and the budget-guarded inference POST are admitted. The report excludes raw provider text and credentials. The isolated synthetic qualification tests use the same actual CLI and pinned SDK with a counted controlled endpoint. See [8.2 verification](../openspec/changes/build-local-sdlc-harness/verification-8.2.md).

## Supervised subscription delivery

The [resume example](../openspec/changes/build-local-sdlc-harness/verification-8.3.md) and [repair approval example](../openspec/changes/build-local-sdlc-harness/verification-8.4.md) pilots are complete. The commands below document the second pilot. Its supervisor checked the original unchecked task and other prepared OpenSpec files by Git blob ID. Closing the task changed that input. A new live run needs independently qualified inputs and fresh developer approval.

The `--subscription-delivery` path requires a clean, independently built external supervisor and a separate disposable adopter at the same pinned revision. The supervisor checks the exact one-task file grant, its own compiled build and dependency lock. It enforces a maximum of 14 submissions and requires explicit approval before Repair. The following command is reserved for an explicitly authorized run.

```sh
node --run start -- --subscription-delivery --project /path/to/disposable-adopter --change add-repair-approval-help --revision <pinned-commit> --state-dir /path/to/private-run-state --max-submissions 14 --await-repair-approval
node --run start -- --subscription-delivery --resume <run-uuid> --state-dir /path/to/private-run-state
```

Active resume requires the same pinned supervisor build and admitted route. An ordinary delivery resume cannot activate the subscription route. Every live role uses the fixed native OAuth model and effort, explicit relative file scope, a fresh Pi session and the run budget. The public CLI shows the original digests, role and check identities, usage and pending decision metadata. The decision token and raw evidence stay in the private run directory. Inspect that evidence before delivering a scoped approval. If subscription initialization blocks a role, its native phase sleeps on a separate authentication checkpoint. Restore the dedicated profile and explicitly resume the same UUID without a repair decision. The exported patch remains a separate artifact for developer review.

## Resume a run

Reopen the original run UUID from its state directory in a fresh process. A run that has a pending operator decision or an interrupted Repair reports its pending decision and exits nonzero.

```sh
node --run start -- --state-dir /path/to/run-state --resume <run-uuid>
node --run start -- --state-dir /path/to/run-state --resume <run-uuid> --decision <pending-token>
```

An optional `--await-repair-approval` on the original start parks a current check or Review cause before executing Repair. An interrupted Repair parks automatically when its native effect-started memo was committed but its result was not. The reported token authorizes the indicated generation only. A retry uses a new generation and workspace reconstructed from sealed A, even when the interrupted workspace is absent. The original traversal charge and cause persist. The report includes the interrupted generation, observed digest or observation error, and decisions. A retired workspace cannot publish its result. Every Implement and Repair writer is reserved in the native Run document before dispatch. Native task transactions verify the current generation and producing invocation when admitting each mutation and committing the candidate. If an initial Implement effect was interrupted, its workspace is retired and a fresh generation starts from the pinned Git base, subject to remaining inference capacity. The report retains both initial and Repair generation histories. An already admitted operation can only affect its private retired workspace.

Each named check commits its owner, candidate and Plan binding, Docker daemon and profile before creating a container. The daemon-assigned container ID commits before start. On recovery, the workflow verifies the recorded daemon and container identity, removes the prior owned process, and evaluates the same sealed candidate with a fresh invocation. A check receipt commits immediately after the process exits and is reconciled. Later phase replay reuses that receipt. The same native workflow document holds the launch and receipt; the independent budget document remains authoritative for inference reservations.

The fixed Pi I/O worker has no executable payload or process or network operation. It uses Node permission restrictions and denies protected paths, symbolic links, junctions and hard-linked files independently of Pi's path preflight. Node's permission model alone permits network access. Candidate code runs in the Docker check with network and IPC disabled, a read-only root and sealed source bind, an unprivileged UID, all capabilities dropped, and bounded CPU, memory and process count. The check report records the pinned image, actual daemon image ID, binary and effective configuration. Pi role receipts record the actual SDK, Node binary, settings and allowed tools. Candidate Git symlink and submodule modes are refused before dispatch.

One CLI owns each run database using the native SQLite connection in exclusive locking mode. Competing writers receive a database-lock error; independent run databases can advance concurrently. The workflow resumes from committed evidence in the selected original run.

## Terminal progress

By default a fresh Review rejection of B ends delivery unverified. A local start with `--await-exhaustion-decision` instead parks on that verified finding. The private report identifies the developer, both attempts and the `review-exhausted` request. Inspect them and use `--resume <run-uuid> --state-dir <dir> --decision "stop:<pending-token>"` to record the handoff. Stop works at the submission ceiling. A lookup or plain resume leaves an unanswered request pending. The choice belongs to the original local start.

The opted-in gate reports one replan allowance separately from the run-wide limit. By default Repair spends the only traversal. A `replan:<pending-token>` request at that limit records the refusal without another role, charge or gate.

Use `--resume <run-id> --state-dir <dir> --review-exhaustion` on a terminal to inspect both attempts, the bounded diff of B and the remaining choices. The full evidence is in the private report. Escape leaves the request pending. Confirm a choice with optional written feedback. A new Plan proposes steps only.

To allow one revised proposal, add `--max-traversals 2` alongside `--await-exhaustion-decision` on the original local start. After inspecting the private report, use `--resume <run-uuid> --state-dir <dir> --decision "replan:<pending-token>"`. With both allowances and submission capacity available, the controller records the decision and charges the traversal before a fresh read-only Plan examines B. The report retains the original plan, both attempts and the proposed revision. The developer decides what to do next. The proposal leaves B unverified. If a replan submission was interrupted, resume retains the spend and stops without repeating that invocation.

When stderr is a terminal, Pi TUI displays the current role, admitted model and effort, permitted file activity, committed Plan and candidate checks, review and repair progress, and submission allowance. The CLI observes native sessions and the same run's Durable documents and task graph. Elapsed wall time comes from the delivery task's start and end timestamps and includes waits. The final view identifies the developer's remaining work and the private evidence to inspect. Programmatic start and resume remain headless by default.

Add `--controls` to a delivery start or resume to enable operator input. With all three streams attached to a terminal, press **p** to request a pause, **Ctrl+X** to cancel, or **Ctrl+C** to close. Pi's terminal handles the keys and restores the terminal before final output. With redirected streams, send a complete line containing `pause`, `cancel` or `close` on stdin. Choose either `--controls` or `--close-on-input`.

Pause records the intent, closes the native owner and confirms the checkpoint on a fresh exclusive open. A crash between intent and confirmation leaves the first reopen to confirm the pause. A retained start only inspects it. Use `--resume <run-uuid> --state-dir <dir>` to continue the paused UUID. An existing approval or login wait remains parked on that first resume. Supply an eligible decision separately. Check recovery, writer fencing and the original submission ceiling still apply. A held send stays charged against the allowance.

```text
node --run start -- --cancel <run-uuid> --state-dir /path/to/run-state
```

Use the original route, including `--subscription-delivery` where applicable. An active owner takes its own input. A separate cancel requires exclusive access to the dormant run. Durable aborts the delivery task and its owned child, joins active work and reconciles the exact recorded Docker check. A committed cancellation retires outstanding writers and closes pending gates. Reopening an unfinished abort completes cancellation before any role or decision. A previously committed terminal result takes precedence. History distinguishes `pausing`, `paused` and `cancelling` alongside the original budget evidence.

An interactive stdout receives a compact run summary with report and patch references relative to the state directory. Redirected stdout retains the existing machine-readable JSON for its route. Detailed findings and decision capabilities stay in the private report. Tool and check output, prompts and host paths are omitted from the interactive view. A disconnected, blocked or failing display stops receiving progress without changing workflow execution, publication or the inference budget.

## Terminal acceptance and publication

Accept verifies the current approved Plan and candidate producer, raw observed check results, and the original independent Review response and its exact check snapshot. Correct-first acceptance requires the pre-review approval and every deferred check on that same digest. A repaired candidate requires a bound check or Review cause on A, fresh checks on B and fresh independent approval of B.

The native Durable completed task outcome contains a compact acceptance binding with the original task identities, verified scenario IDs, candidate and patch digests, tree, check and Review identities and a digest of the committed Run document. Terminal acceptance and its evidence commit together before publication. Report and patch files are derived from the original committed evidence and are published using same-directory replacement. Reopening a completed run verifies its native terminal binding and reconstructs missing or damaged report and patch bytes even if the workspaces and provider configuration are gone. The replay uses the committed check definitions and receipts, and bypasses task scheduling.

The qualified check profile observes actual registered test completion and exit in the pinned isolated Node runner. The adopting project owns the semantic adequacy of its protected acceptance checks. A check using arbitrarily malicious code to subvert Node's internal test protocol falls outside the qualified observation boundary.

## Inference submission budget

Each new run admits a fixed positive submission ceiling with `--max-submissions <count>` (default 64). The maximum and unique per-fetch reservation identities are committed in a native budget document inside the run workflow database before HTTP I/O. Resume retains this ceiling. The report records held and settled submissions, remaining capacity, and SDK-observed usage separately. Failed HTTP responses consume one submission, while uncertain sends remain held. Only a proven-unsent reservation releases capacity.

This qualification profile uses the native Pi OpenAI-compatible loopback HTTP/SSE client, permits one provider retry with a separate reservation, uses a one-shot request body to prevent HTTP 421 replay, and refuses redirects and unqualified model requests. Automatic compaction, cache warming, outer retries and fallback remain disabled. The report exposes a budget blocker even before Plan succeeds. An actual denied reservation or a failing role's own unresolved send records typed native task evidence. Historical holds remain visible without reclassifying unrelated terminal faults. A committed approval can complete its deferred acceptance checks at the ceiling. An interrupted Repair retains its pending retry decision at the ceiling and cannot consume that decision or start another workspace until capacity is available under its admitted budget.

Request a graceful close with SIGINT or SIGTERM, or start with `--close-on-input` and send the line `close`. This closes the native Durable Harness and aborts the native AgentSession; any uncertain in-flight submission remains held after resume.

The normal `node --run check` includes the production-command qualification with real Docker checks and a controlled model provider. See the [active tasks](../openspec/changes/build-local-sdlc-harness/tasks.md) and [architecture decision](../openspec/changes/build-local-sdlc-harness/design.md) for the remaining live inference milestones.
