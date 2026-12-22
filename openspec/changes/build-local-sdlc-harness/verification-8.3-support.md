# Task 8.3 supervisor preparation — synthetic qualification

The first pilot itself remains open for the real Pi implementer and independent reviewer. This preparation qualifies the separate external supervisor for the already approved `add-resume-help-example` task. It has not performed live inference, read the live credential profile, implemented the real example, or integrated a patch.

## Pinned native findings

The Pi 1.7.0 synthetic native probe used a fresh actual Implement session, the built-in Codex Responses adapter and synthetic OAuth. The existing delivery inference hook rejected the subscription route because only the 8.2 no-tool role was enabled. The unmodified session selected minimal reasoning when passed off. Its first actual native payload contained the cwd tag and absolute candidate root. After a real native read of an unavailable file, the following function-call output also contained the absolute root through the worker's underlying error. No real provider request was made in this probe.

The pinned Codex adapter emits native function tool definitions in an additional_tools developer item for this catalog model, then the developer and user inputs, then the session's actual reasoning, tool calls and tool results. This was observed through the actual native payload callback. The new policy therefore retains Pi's model, session, tools and native response translation, checks the fixed developer/user inputs and role-specific native declarations, denies private host paths at the actual decoded payload boundary, and uses native before_agent_start and tool_result hooks to supply the cwd-free prompt and safe tool results. The scoped worker independently refuses reads outside the exact pilot file and retains its existing write grants and protected paths.

Full private CheckEvidence contains the Docker executable and launch metadata. The live Review and Repair input now carries the exact candidate diff and historical binding and the approved check names, expected count, actual independent observations, exit, candidate digest, image identity and original receipt digest instead of host launch details. Original receipts, exact patches, and role responses remain in the private Durable document for acceptance validation.

## Explicit admission and authentication

The ordinary CLI gains the explicit `--subscription-delivery` activation for the single approved task. The external supervisor must be a clean independently built checkout of the exact requested Git commit, with its original compiled dist tree and dependency lock fingerprint. The native Run document retains the admitted supervisor and subscription route. The approval is restricted to the exact task, one mapped scenario and check, and the known Git blob identities of the 8.1-approved artifacts, profile and scenario file. The disposable adopter must have the same pinned base; the evidence directory is external. The only live role read and write scope is `v2/cli.ts` (Plan and Review read-only), and any sealed candidate must change only that file. Admission requires explicit bounded inference (at most 14) and repair approval. Normal resume cannot activate a subscription. Active subscription resume must verify the admitted build and route; terminal replay bypasses inference.

The native 8.2 OAuth route, exact endpoint, medium effort, zero retry, one-shot SSE transport, actual fetch reservation, observed usage and closed ambient refresh-only network scope are reused. Pi's AgentSession remains the only role generator. The existing native Durable delivery task, child Repair task, budget document, check runner, effect memos and generation ownership still apply. There is no second workflow scheduler or persisted budget.

Subscription authorization failure at the role boundary, before a new model dispatch or tool effect, now commits a Sleeping native task checkpoint with its current phase and a fresh scoped wake key in the original Run document. The key is private. The same run can be explicitly resumed after the operator restores the dedicated subscription. This is independent of Repair approval. Implement performs authentication after ownership reconciliation and before the effect memo; Repair checks its prior interrupted-effect evidence before authentication and commits a new effect memo only after authorization. A Review pause keeps the original committed independent check receipt. At a spent budget, no subscription authorization or inference is dispatched. Failures after an already attempted role send or tool effect use the existing bounded inference and writer-recovery policies.

The public pilot report is a redacted projection from the authoritative private native report. It retains task, run, supervisor, route, session/invocation/receipt and check bindings, sealed tree/patch digests, usage and the non-secret pending decision or authentication metadata. Raw prompts, responses, host paths and credentials are omitted. The actual approval token is available only through private local evidence, and raw unexpected faults are replaced by an actionable safe status and private diagnostic digest.

## Offline qualification

The seven production-command cases in [pilot delivery](../../../tests/pi-live-pilot.test.ts) and [authentication recovery](../../../tests/pi-live-pilot-auth.test.ts) passed with the pinned native Pi SDK, native Durable store, real scoped tools and actual Docker independent runner. The counted controlled endpoint detours only the fixed Codex and OAuth URLs to loopback using synthetic credentials. It counts physical arrivals, decodes the real zstd native requests, validates model/effort and exact fresh context, and observes successful and failed native tool follow-ups. No fixture edits the real pilot file. The synthetic Git supervisor and adopter have a deliberately trivial CLI source and frozen readable approval data, independent of the actual pilot's later completion or archive, including shallow CI. The correct-first case also passed from a disposable test runner with no OpenSpec directory or production source at all.

- Correct-first: two Plan, three Implement and two independent Review submissions, seven total settled with observed usage. The approved native Plan, actual read/edit, real scenario check, exact diff, check binding and new reviewer session all completed. Native failed same-file edit, unknown read and forbidden protected write produced safe decoded follow-ups. The adopter's original file and unrelated operator work stayed intact. Fresh terminal reopen had zero additional requests.
- Repair: same original review finding and one traversal charge. The public report omitted the operator capability token. The private matching token released the child exactly once. Ordinary resume, changed compiled supervisor, changed supervisor Git revision and altered admitted route all failed before any new request. The restored authorized continuation created the correct B with distinct fresh checks and Review. Twelve counted submissions and two remaining; a terminal replay reproduced the result without spending.
- Swapped target Git base/extra task and changed supervisor approval blobs refused admission with zero requests.
- Absent credentials at initial Plan paused at zero submissions. Repeated explicit resume without credentials retained the task and budget; restoring synthetic OAuth and resuming accepted the same UUID with seven total.
- After two settled Plan submissions, the controlled endpoint expired the synthetic credential. One actual failed native refresh paused Implement, preserved the accepted Plan/session and original reservation list, and resumed after restoration with five additional inference submissions. The prior Plan was not replayed.
- After five settled submissions, the same failed refresh paused Review A. The original completed independent check receipt was retained and only two subsequent inference requests verified A.
- After seven submissions in the repair case, the original explicit Repair approval was charged once. Failed refresh paused its existing generation before the effect memo. The previous approval token could not wake authentication. Explicit reauthentication resumed that same generation and invocation, with one original decision/charge and twelve total inference submissions plus the one failed refresh.

The native probe and final targeted suite used Node 24.22.3. Seven targeted cases passed in 60.3 seconds with zero failures or skips. The standalone actual pilot scenario remains intentionally red on the support source: its one registered test failed solely on `Missing worked resume example`, with both original usage lines intact.

## Supervised run to be authorized separately

From an independently rebuilt, clean external supervisor on the reviewed merged support commit, use a separate disposable adopter at that exact commit, the dedicated Pi subscription profile, and an external private state directory:

```sh
node --run start -- --subscription-delivery --project <disposable-adopter> --change add-resume-help-example --revision <exact-supervisor-commit> --state-dir <private-external-state> --max-submissions 14 --await-repair-approval
```

The new run will use only the already-qualified native openai-codex subscription OAuth gpt-6.2-sol medium SSE route and the exact single approved task. If necessary, resume that UUID with `--subscription-delivery --resume` and the same state directory. A waiting Repair requires the private current decision token; a waiting authentication checkpoint requires explicit resume after the subscription is restored. No new run or automatic billing fallback is authorized.

Task 8.3 and the real pilot task 1.1 remain open. The one live delivery, independent reconstruction and checks, and the developer's disposition are separate evidence to record after review of this preparation.

## Repository verification

- Frozen Bun 1.4.5 install passed.
- Strict OpenSpec validation for both active changes passed.
- Full Node 24.22.3 node --run check passed formatting, lint, typecheck and all 339 tests (zero failures, cancellations or skips, 529.7 seconds).
- Working and staged git diff --check passed. Existing Windows CRLF formatter inputs were normalized to the committed LF bytes without tracked changes.

GitHub CI on the initial support commit exposed a POSIX fixture setup error before dispatch. Git did not treat a dependency symlink inside the disposable supervisor as an ignored directory. The fixture now places that link in its disposable parent, using native Node module resolution while retaining the production clean-supervisor check. All seven targeted cases passed again on Node 24.22.3 in 70.3 seconds. The repeated full `node --run check` passed all 339 tests with zero failures, cancellations or skips (356.7 seconds), and strict OpenSpec validation passed both active changes.
