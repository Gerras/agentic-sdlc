# Task 7.4 verification

## Native acceptance and publication boundary

The normal start command uses pinned Pi coding-agent 1.7.0 for all role sessions and the model-free Pi Durable 1.7.0 Harness for native task scheduling, the original Run document, budget reservation document and native task outcome. The ordinary CLI path in these tests disables the prototype dispatcher and uses a controlled loopback model.

The installed Durable TaskRuntime.commit and TaskOutcome declarations allow a completed task to carry a durable application result in the same transaction as a document update. On the 7.3 implementation, terminal acceptance committed the Run document with a null completed-task result, while the attempt patch file was written before the writer result committed. Reopening regenerated the JSON report but did not recreate a missing patch. The normal supervisor also called Harness.resume on every reopen. The existing native outcome is sufficient to bind the original committed delivery evidence. [Pinned Durable persistence and resume](https://github.com/earendil-works/pi/blob/v1.7.0/packages/durable/README.md#persist-and-resume) · [Native task APIs](https://github.com/earendil-works/pi/blob/v1.7.0/packages/durable/README.md)

The terminal transition now validates the actual producer, Plan mapping and governing input digest, current candidate, complete current observed check results and the original fresh Review response and its bound check snapshot. Candidate A requires the original pre-review approval plus every deferred check on the same candidate. Candidate B additionally requires A's accepted finding and producer linkage and a fresh approval of B after all required checks. Every accepted Review is reparsed against its original, fully validated binding. The compact native completed-task result binds the workflow task and any repair task, original OpenSpec task and requirements, Plan, candidate digest and tree, exact patch digest, required check evidence and independent approval, verified scenario IDs, and a hash of the original committed terminal Run document.

The completed outcome and evidence commit atomically. The Run document remains the single workflow evidence record, while the native budget document retains the 7.2 reservation history. Repair applies the committed A patch through native Git stdin. The original patch bytes remain in the committed candidate evidence. The supervisor derives report and attempt patches after commit using unique same-directory temporary files and atomic replacement, preserving unchanged regular files. Replacement does not write through an existing hard link or symbolic link. A terminal reopen compares its native completed result with the compact projection of the original committed record and repopulates the derived files without resuming the task scheduler. The original acceptance remains bound to its recorded check profile and results, including when the installed supervisor profile changes.

## Native test-runner evidence

The pinned check image remains `node@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f` (local daemon image ID `sha256:223d29a9310af711a8ce0f8c735f6388794920047b3e6f61aed2edf8ef0f08cf`). Its actual Node binary is `/usr/local/bin/node`, version 24.23.0. The host used Node 24.22.3, Bun 1.4.5 and Docker client/daemon 29.10.1. The effective networkless, read-only check profile and daemon/container ownership qualified in task 7.3 remain in place. The native runner's exact new arguments and reporter identity are inspected before container start and retained with the original evidence.

A raw native Node 24.23.0 Docker probe demonstrated the synthetic file-wrapper gap. A legitimate registered test and an empty or successful-exit-only file both produce global summary tests=1, pass=1 and exit 0 with native TAP. Only the registered test produces the native file-specific test summary. A separately configured native reporter on the pinned image observed the following results.

| Actual test file behavior | Native exit | File summary | Global summary | Observed result |
| --- | ---: | --- | --- | --- |
| Comment-only | 0 | Absent | 1 passed | Unverified |
| process.exit(0) | 0 | Absent | 1 passed | Unverified |
| Printed TAP and fabricated structured success | 0 | Absent | 1 passed | Unverified |
| Registered skip | 0 | 1 skipped | 1 skipped | Unverified |
| Registered todo | 0 | 1 todo | 1 todo | Unverified |
| Two actual tests, expected one | 0 | 2 passed | 2 passed | Unverified |
| Registered failure with a printed pass | 1 | 1 failed | 1 failed | Unverified |
| Genuine registered suite test with incidental diagnostic logs | 0 | 1 passed | 1 passed | Verified |

The native command uses `--test` with its normal TAP reporter on stdout and a supervisor-owned native event reporter on stderr. The reporter projects completed native test:pass/fail events and file/global test:summary events. In the dual-reporter probe, a candidate's printed fake summary on stderr and printed TAP on stdout both arrived as escaped TAP comments on stdout. A passing registered test emitted its actual completion and both file and global summaries on the dedicated reporter stream. The host validates exact completed-test count, file and global counts, zero skips, todos, failures or cancellations, the native TAP summary and matching independently observed Docker exit. Acceptance re-derives the check verdict from the raw recorded observations instead of trusting a pass flag.

The profile establishes actual native test registration, completed results and matching process exit for the named protected test input. Its checks remain governed by the adopting project's committed acceptance criteria. Arbitrary malicious check code or candidate code capable of deliberately subverting Node's internal test protocol is outside this qualification claim. The isolated container and worker boundaries retain their task 7.3 protections. [Node test runner report events](https://nodejs.org/download/release/v24.23.0/docs/api/test.html#test-reporters)

## Real interruption, replay and independent reconstruction

The production CLI tests in `tests/pi-terminal-acceptance.test.ts` stop the actual CLI synchronously at its audit marker after the awaited native terminal acceptance commit. The transparent test preload matches the actual CLI PID and flushes the marker before sending SIGKILL. No production runtime switch is used. The trace observes real AgentSession.prompt, native Harness.resume/signal, native worker subprocess attempts, Git commands and Docker create/start-attach commands.

| Accepted path | Actual model POSTs | Native role sessions | Native check launches | Operator decisions |
| --- | ---: | ---: | ---: | ---: |
| Correct first candidate | 6 | 3 | 2 | 0 |
| Repaired candidate B after explicit Repair approval | 10 | 5 | 3 | 1 |

For correct-first the terminal commit exists with the report and final patch unpublished. For Repair, the persisted prior waiting report predates terminal acceptance, and the B patch is absent. The tests read the original native task outcome and Run document in a fresh process, remove the candidate roots and provider model configuration from their expected paths, and reopen twice through the public command. The first reopen regenerates every missing attempt patch and damaged or absent report from exact original evidence. The second replaces actual hard-linked damaged outputs while both external sentinel bytes remain intact. The accepted report and patch bytes are identical, original native task record, budget and decisions remain unchanged, and the complete dispatch/effect trace and endpoint submissions remain unchanged. The stale Repair approval token is rejected without a new signal.

A test-only simulated installed-profile revision changes the actual built CLI's current check output limit on the completed reopens. Both reopens still reproduce the old accepted evidence. Deliberately changing one original terminal check observation through a native transaction then deleting the derived outputs causes native binding verification to refuse publication, without repeating an effect. The coordinator independently reproduced terminal A and B, missing workspaces/provider, damaged report and patches, hard-linked outputs, and an additional kill between publishing patches and renaming the report. Two fresh reopens of the latter restored the original bytes with no child executions.

Each repaired and correct-first accepted patch was independently applied through Git to a fresh clone of its pinned base. The exact SHA-256 patch identity, reconstructed Git tree ID and file-and-mode digest equal the native accepted result. A separate Docker invocation of the actual pinned profile on the reconstructed tree ran both named zero and missing-as-blank scenarios. Each emitted one genuine native passing test and the named scenario's observed result. This execution is independent of the stored acceptance receipts. The original staged index, staged file, unstaged source and untracked file remain unchanged across the delivery, interruption, publication and reconstruction.

## Acceptance regressions

- `tests/pi-check-evidence.test.ts` runs the real SDK Implement and pinned isolated check for the eight native cases above. Every negative case stops before Review with four actual model submissions. The honest suite with diagnostics accepts with six.
- `tests/pi-acceptance-evidence.test.ts` arrests the actual CLI after a genuine candidate A pre-review pass and independent approval have committed. It exercises a wrong Review binding, previously true pass flag with missing native registered-test observations, missing prior check receipt and altered sealed candidate bytes. Each fails acceptance with the original six submissions unchanged. A separate real Repair with A's check receipt delivered against B also remains unverified without another Review call.
- `tests/pi-terminal-acceptance.test.ts` verifies both terminal paths, original identity and evidence, two fresh replay publications, link safety, historical evidence, changed native terminal evidence refusal and independent patch reconstruction.

The 15 added production checks passed in targeted Windows Node 24 runs. The initial Review reparse used a field-equivalent binding constructed in a different JSON key order, which changed the existing artifact digest. The corrected verification validates every field before reparsing with the original binding. The timing observer also forwards the native custom-promisified execFile implementation through its own trace wrapper, so the Docker attach observation exercises the original process call. The coordinator independently reproduced the real native failure and successful suite cases, the corrected Review reparse, terminal result restoration and separate clone qualification. The production native model, tool, check and task effects remain real, with the controlled endpoint as the model substitute and transparent timing/evidence probes used only within qualification.

## Verification results

- Frozen `bun ci` on Bun 1.4.5 completed successfully with the existing lockfile, including Pi coding-agent SDK and Pi Durable 1.7.0.
- The first complete Node 24.22.3 check passed 311 tests in 462.5 seconds of test execution. After the final native task/status/close-order and replacement-size guards, the exact staged-source `node --run check` passed again with 311 passes, zero failures, zero cancelled and zero skipped in 455.5 seconds of test execution. This includes lint, typecheck, production build and the compiled repository test suite. Biome's advisory 200-line warnings remain below the blocking 250-line limit.
- Strict OpenSpec validation of `build-local-sdlc-harness` succeeded with zero issues. Working and staged `git diff --check` passed. The final production tests left no owned check containers.
- Task 7.4 and milestone 7 are complete on the owning change. Milestone 8 remains pending separate authorization.
