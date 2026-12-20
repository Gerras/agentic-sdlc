# Task 6.2 verification

## Production delivery path

Task 6.2 begins at PR 46's squash commit `c4b9f410cad673d5b10801783a668da085ad20ca` and continues through the same default `node --run start -- ...` command. The [production-command regression](../../../tests/pi-repair.test.ts) disables the prototype dispatcher and uses the [controlled model provider](../../../tests/fixtures/pi-provider.ts) as the only substitute. Real Git, OpenSpec, native Pi 1.7.0 agent sessions and tools, scoped workers and independent Docker checks execute on the normal entry path.

The application owns the small synchronous delivery decision loop. Native `AgentSession`, `SessionManager.inMemory`, the scoped native tool definitions and the trusted `tool_call` hook from 6.1 own model interaction, tool execution and conversation lifecycle. Session IDs and initial message counts are observed from the pinned SDK. Each Plan, Implement, Review and Repair role opens its own session. The Plan and both reviewers receive read-only tools. Application-side validation of final Pi results supplies the accepted Plan, exact producer/invocation bindings and one repair allowance. The review gate admits identical repeated results without a successor and rejects conflicting or stale results. The pinned Pi API already supplies the necessary session and tool primitives for this slice.

The approved task's complete named check set is validated before Plan. Its check profiles use `pre-review` (default) and `acceptance` phases, and every mapped test file is protected from writes. The first candidate runs pre-review checks. A reviewer approval permits remaining required checks on that same unchanged candidate, while one accepted `changes_requested` with a valid finding permits Repair. B runs all required named checks before fresh review. Failed checks, invalid binding or exhausted review allowance prevent acceptance.

## Executable qualification

| Scenario | Observed production evidence |
| --- | --- |
| Review-driven repair | Five distinct native session IDs, empty initial conversations, accepted Plan matching the task mapping, A passing the zero check, a fresh finding for missing values tied to A's candidate and check digests, exactly one Repair with the accepted Plan, A and that finding, B passing both independent checks, fresh Review approving B, accepted report. |
| Correct A | Pre-review zero check and Review pass, remaining same-digest blank check passes, accepted with zero repairs. |
| Approved A with a deferred failure | A receives approval, the required blank check fails, unverified with zero repairs. |
| Stale approval and one-repair exhaustion | B passes fresh checks. A's reused Review binding is rejected against B. A separate fresh B rejection consumes no extra repair and leaves the run unverified. |
| Invalid Review results | A wrong finding digest, missing check-evidence binding, wrong candidate digest and absent finding all refuse acceptance and grant no Repair. |
| Invalid Plan and check inputs | Missing Plan binding, stale requirements digest, missing mapped check in Plan and missing named check profile stop before Implement. The missing profile stops before Plan dispatch. |
| Duplicate and conflicting result delivery | The production review gate is exercised with the actual Pi A and B receipts. Identical replay of the accepted A result yields no successor, a conflicting decision for that invocation fails, stale A against B fails, and identical replay of approved B yields no new acceptance. |
| Patch identity and protected checks | A remains in its own sealed workspace and B in a separate checkout. The test exports and reapplies both patches in separate clean clones, checking each Git tree and file digest. Repair is dispatched only after applying A's patch to the original base reproduces A's exact tree and digest. Native attempts to alter each mapped test file are blocked. |

The controlled provider's requests demonstrate that Repair receives the actual accepted Plan artifact with its producer and digest, A's sealed diff/tree/digest, current pre-review check receipts and the accepted Review finding bound to A. B's candidate binding cites the A candidate producer and the causal Review invocation and result digest. Each check's receipt cites the Plan and exact candidate producer. Each Review result cites its own invocation, that Plan and candidate, and the exact check-evidence digest. The report retains both workspaces, patches, per-attempt native receipts and checks, and the review snapshot independently. The operator's original checkout remains untouched.

Workflow recovery, durable writer ownership, inference call reservations and expanded isolation qualification remain assigned to the later tasks. During this slice the gate and repair allowance belong to one synchronous start invocation; its duplicate regression exercises the same trusted gate with actual production receipts.

## Results

- Frozen `bun ci` passed with Bun 1.4.5 and the existing Pi 1.7.0 lockfile.
- `node --run check` passed on Node 24.22.3 with 258 tests, zero failures, cancellations, skips or todos (284.89 seconds). All 22 Pi tests passed, comprising the eleven prior delivery and boundary regressions and the eleven new 6.2 production cases.
- The first full run passed 257 of 258 tests. The sole failure was the unchanged prototype's injected Windows verification-index sharing failure. The final full run reduced the launching process's CPU affinity from six to four CPUs to reduce contention and the existing test passed.
- Strict OpenSpec change validation passed.
- The coordinator independently applied A and B's exports to separate clean clones, compared their tree IDs and file digests and ran both Docker checks on each. A passed zero and failed blank with its assertion, B passed both, and all five native Pi sessions had distinct IDs and empty initial histories.

The prior 6.1 qualification remains covered. Task 6.2 completes the synchronous accepted-first and single-repair paths. Durable recovery and further qualifications remain governed by the next OpenSpec tasks.
