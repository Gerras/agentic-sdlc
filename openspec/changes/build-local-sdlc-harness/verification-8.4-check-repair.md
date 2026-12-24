# Task 8.4 pre-review Repair verification

The first supervised task stopped unverified after the isolated check failed on the sealed help edit. The saved run and its original candidate remain evidence. This increment uses only disposable controlled runs and keeps the pilot task, check, source and subscription admission pins unchanged.

## Pinned observations

- On Node 24.22.3, real native reporter events for a failed assertion had `ERR_TEST_FAILURE`, `testCodeFailure` and a serialized `AssertionError` with `ERR_ASSERTION`. The deserialized error was not a JavaScript `AssertionError` instance. A plain thrown error had a different cause. An early exit or syntax error produced a file wrapper, and an empty file produced a synthetic wrapper pass. These paths do not establish an assertion failure.
- For a real `assert.match` the native cause retained the operator and a `RegExp` expected value. The reporter emits only a bounded pattern, allowlisted operator and numerical location from the protected check file. Repair receives that pattern only if the literal appears in the committed protected check. It also receives the test ordinal and exact receipt identity. Arbitrary names, messages, actual values, raw logs and host paths are omitted from the check diagnostic.
- Pi coding-agent 1.7.0 supplies scoped native tool calls and fresh sessions. Its in-session continuation does not own external check receipts or an operator decision after a session ends. Pi Durable 1.7.0's existing `TaskRuntime.commit`, transactional child creation, signal waits and effect memo cover the needed inter-session transition. The application only classifies the check evidence and authorizes that same Repair child against the original cause and immutable inputs.

## Offline qualification

The ordinary CLI used real Pi sessions, durable SQLite, isolated Git workspaces and the pinned Docker Node check profile with controlled local providers. The check-triggered flow records a complete failed assertion on A, occupies the same Repair allowance used by a current Review rejection and preserves A independently of B. A fresh reviewer runs only after all B checks pass.

The synthetic subscription fixture uses the original protected help check with a disposable CLI that omits the wait instruction. The actual decoded native Codex payload identifies the failed check and its `/\bwait\w*\b/iu` constraint. The fixture checks scope, a private durable approval, no Review of A, a distinct repaired candidate, genuine passing B evidence, fresh approval and zero extra calls on terminal replay. The held terminal output identifies the assertion cause and omits the token and raw test output.

The ordinary CLI regression interrupts the actual process immediately after the check cause, single charge and native child commit. Fresh processes retain the original UUID, cause and child, finish one Repair, and replay the terminal result without another request. Other regressions refuse a stale check invocation, a wrong decision, a decision at the existing inference ceiling, incomplete check evidence and an additional repair after a failed check or fresh Review rejection on B.

The coordinator independently observed three two-check routes. One assertion failure plus a passing check parked one Repair. The same assertion alongside a skipped check or plain error stayed unverified with zero repairs. All three kept the same status and four arrivals on explicit no-token reopen. A separate valid-approval probe reached a fresh rejection of B after two passing checks, stopped after one execution and reproduced the terminal report at eight arrivals.

This is offline qualification. Task 8.4 and the pilot task remain open. Any next subscription run requires independent supervisor verification and the developer's separate live approval.

Final verification passed on Node 24.22.3 and frozen Bun 1.4.5. node --run check passed all 360 tests with zero failures, cancellations or skips in 636.1 seconds using four logical processors. The focused production suite passed 33 tests, and the five check-repair cases passed on the tightened native assertion classification. Strict OpenSpec 2.2.0 validation passed all three changes. git diff --check passed, and the pilot source, protected scenario, mapping and route admission pins match 5c06eb0.
