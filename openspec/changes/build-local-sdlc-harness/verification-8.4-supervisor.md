# Task 8.4 supervisor preparation

## Previously qualified build selection

The coordinator explicitly selected a separate clean LF checkout at `67f0613fe02df076cf581332b885da4507558d89` (the accepted first pilot, previously qualified by 339 tests) for a new controlled start while main advanced.

| Identity | Value |
| --- | --- |
| Git tree | `8b90719e67f9cacd5dbc34308b5c34e208bddc60` |
| CLI SHA-256 | `43dbca4f11ac1eeb2fa33d774a12bf181838b1dec189b831d9ff2d7dd2037f14` |
| Lock SHA-256 | `7fe9f3f7a59343111229c82735168b55f16f7a0baaa569079deb3135fa5cd065` |
| Frozen rebuild digest | `52f962bf65d380dccc189518f36d20ba9b7a2ea7e1c288eaabfbecbe0099db42` |

Node 24.22.3 and Bun 1.4.5 produced the build. The original resume-help scenario passed 1/1 and built help passed. The ordinary CLI from that checkout used fresh state and a counted controlled local endpoint. The fix-quantity task 1.1, run `d16f8c84-78bb-40dd-b943-9782351731d2`, accepted the original candidate with six settled submissions, zero held, a passing real Docker quantity check and an independent Review bound to the same digest. Its exported patch SHA-256 was `58b1e80258e7a86142e0ad1e135819811c7bf09fcaecbfcd84a3a5f609631f7f`. Explicit same-build resume reproduced the original report bytes with zero additional requests. The supervisor build digest remained unchanged.

## Prepared next task

The next separate OpenSpec change is [add-repair-approval-help](../add-repair-approval-help/proposal.md), task 1.1. Its single write grant stays `v2/cli.ts`. Its protected pre-review check has one native Node test over the sealed tree, launching the TypeScript CLI help branch directly as in the original pilot. The old resume-help check remains registered. The new check requires the existing six help lines before inspecting the illustrative approval command and guidance. On the unchanged source, the original scenario passed 1/1 and the new test failed only with `Missing worked repair approval example`. The red scenario is an explicit qualification command, outside the ordinary green test suite.

The existing subscription admission manifest now pins the new change's exact task, scenario, check and approved input Git blobs. The prior completed task is no longer the selected pilot. The route, model/effort, native Pi sessions, per-run Durable ownership, 14-submission limit and explicit Repair approval remain unchanged. The controlled Codex SSE fixture holds a frozen byte-identical snapshot of the prepared mapping, independent of whether the actual task later closes or archives. It tests scoped native edits and reads, genuine check results, fresh Review, a private bound decision, synthetic authentication interruption, supervisor/route drift and terminal replay. The terminal assertions check that approved file activity is visible, while denied paths, decision tokens, raw findings and host locations are omitted.

Independent review found the first scenario assertions required incidental words and punctuation. The corrected check pins blob `7840b62f6151be52557514a61fcd789c324a409a`. A disposable regression accepts equivalent guidance with alternate wording, punctuation in field names, reversed instruction order and “one attempt to repair.” Seven omissions fail independently, covering a prior help line, the worked command and each of five guidance instructions. The frozen fixture bytes match all eight pinned Git blobs and the original resume-help check. Review assesses the meaning of the guidance alongside the observed check result.

The first full run of the new wording regression exposed a native Node test-runner behavior: a nested `node --test` inherited `NODE_TEST_CONTEXT`, issued a recursive-run warning and skipped its input with exit zero. The fixture now removes that context only for its disposable child and requires a TAP summary of one executed test with the expected pass/fail counts. Running the corrected regression under the outer native test runner observed all nine child cases.

To qualify a committed still-red base with the ordinary CLI, native Plan and real Docker runner after the normal build and test compilation, use:

```powershell
$env:PI_PILOT_CHANGE = 'add-repair-approval-help'
$env:PI_PILOT_BASE = git rev-parse HEAD
node --test .test-build/tests/pi-pilot-intake.qualify.js
```

This uses a synthetic loopback profile, proves exactly two Plan submissions and stops at the admitted ceiling before Implement. It independently runs the protected scenario in the real pinned Docker profile. No real subscription credentials or model calls are involved. After integration, two independently frozen LF builds of the exact merged supervisor are required before the next live dispatch. That dispatch and the repair-approval help edit remain subject to the developer's separate explicit approval.

The corrected staged support tree was qualified using a disposable Git commit (`d92f7b562d44b9314023b4f4c4c86ac4ab9e4d61`, temporary ref removed). Requirements digest `bac9aa14999bc31925e49272da849e3362222142ff8b79a22e3f9688b1e89359` bound to the accepted Plan, two settled submissions, a clean original candidate and no Implement or patch. Explicit reopen preserved the same checkpoint without sending again. Docker 29.10.1 with image ID `sha256:223d29a9310af711a8ce0f8c735f6388794920047b3e6f61aed2edf8ef0f08cf` produced one actual failed test, zero skips/cancellations/todos, and consistent file/global summaries. The only failure was `Missing worked repair approval example`.

Final verification: Node 24.22.3, Bun 1.4.5 frozen install, node --run check 355/355 (zero failures, cancellations or skips, 614.7 seconds for tests with four logical processors), all seven subscription cases and the corrected wording regression passed. OpenSpec 2.2.0 strict validation passed all three changes. git diff --check passed. The preceding full run had 354/355 with the diagnosed nested Node test issue; the correction is test-only. The production CLI source is byte-identical to the accepted prior build's source at the start of this increment.
