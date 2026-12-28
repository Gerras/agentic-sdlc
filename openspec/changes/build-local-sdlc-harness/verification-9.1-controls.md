# Task 9.1 execution controls

This increment covers the [operator checkpoint scenarios](specs/bounded-execution/spec.md#requirement-operator-controls-respect-the-current-checkpoint). The remaining 9.1 work covers bounded escalation, replanning, no-progress detection, risk changes and higher-risk acceptance. The task stays open.

## Native behavior and boundary

Disposable Node 24.22.3 processes used Pi 1.7.0 with the existing exclusive SQLite connection and an empty Durable model registry. In a parent task waiting for a child, the child committed an effect memo and waited on its native abort signal. Closing the Harness signalled the child, rejected its late commit and retained its checkpoint. A fresh owner recovered the original memo. Calling `resume()` enabled scheduling, so inspecting a paused run must happen before that call.

A second probe called `abortTask` on the parent. Durable signalled the child, rejected the late write, then ran the child and parent abort handlers once. A repeated abort returned `terminal`. With scheduling still disabled, aborting a sleeping task committed `abortRequested` before its handler ran. A fresh owner could join the abort with `waitForTask` without dispatching the sleeping phase. This supplies the cancellation authority.

The SDK has no separate pause transition. A probe wrote a pause flag into the phase's state snapshot, then let the child commit its older snapshot. The flag disappeared. A sibling field of the same native Run document survived the stale write and reopening. The owner now commits a task-bound request there, closes the Harness and confirms the pause on a fresh exclusive open. A crash after the request leaves history at `pausing`. The next reopen confirms the pause before any dispatch. The original native task and budget remain authoritative. A committed terminal outcome takes precedence, followed by a marked abort, then the pause.

Pi TUI's `ProcessTerminal` handles input only with `--controls` and three terminal streams. A Windows pseudoterminal probe confirmed restoration of the previous terminal mode on stop. Native key matching can also match release and repeat events. The CLI excludes them and bracketed paste, accepts only the first action and restores input before the final summary. Redirected input uses complete lines. Ordinary shutdown reasons keep their graceful close semantics. Elapsed time uses the native task's first start and terminal end, including waits. The view recomputes the interval at render, including after a fresh open.

## Production observations

The [control cases](../../../tests/pi-controls.test.ts) and [effect cases](../../../tests/pi-control-effects.test.ts) run the ordinary CLI against a counted loopback provider, actual SDK tools, Durable storage and the pinned Docker runner. The terminal regression sets TTY attributes on disposable pipes to exercise the native parser. The interruption preload observes the real commit boundary and kills only its own test CLI. Independent Windows PTY probes exercised a real terminal. No live provider or real profile was used.

| Operator action | Observed outcome |
| --- | --- |
| Pause a held Plan with maximum one, then cancel the dormant UUID | The active owner refused a competing cancel. Pause, retained lookup, cancellation and terminal replay kept one received POST, one held reservation and zero remaining. No Plan or decision was fabricated. |
| Kill after the pause request and again after native abort marking | History showed `pausing`, then `paused`, then `cancelling`. Retained lookup did not release the abort. Explicit reopen finished cancellation with the original held send and no second POST. |
| Pause a pending repair approval | A token could not lift the pause. Plain resume restored the original approval unchanged. Cancellation retired the child. The old token was refused, with six arrivals, zero repair executions and zero decisions. |
| Cancel a synthetic subscription login wait | A mismatched route was refused. The original route cancelled with zero authentication or model arrivals. |
| Pause after the initial Implement edit | The fourth POST was held. The first workspace retained the actual edit. Retained lookup stayed at four arrivals. Explicit resume retired generation 1, accepted generation 2 with one sealed candidate, zero repairs and eight total submissions including the original hold. |
| Pause or cancel while Docker ran the named check | The prior process disappeared. Pause preserved its launch. Resume checked the same digest in one fresh container with a single receipt and six total POSTs. Cancel retained the stopped launch with zero fabricated receipts and four POSTs. Attempting to cancel the already accepted run returned the same report bytes. |
| Pause or cancel after the native Repair edit | The eighth POST was held. Pause followed by resume exposed the interrupted generation and a scoped retry. A stale token did nothing. One authorized retry produced a second private workspace, one edit per workspace, one repair charge, one decision and twelve total arrivals. Cancellation instead left one interrupted generation with eight arrivals. The [ceiling cases](../../../tests/pi-budget-repair.test.ts) refused a retry at maximum eight without a second workspace. |

The terminal showed a provisional request and the confirmed disposition, outstanding effects, spent and held calls, remaining work, responsible developer and a private report reference. The coordinator's independent PTY run held the fourth request after the Implement edit. The interval from the first Plan request arrival to CLI exit was 12.991 seconds. The corrected final display showed 13 seconds. The regression also verifies a fixed terminal elapsed value on reopening. The existing [terminal and headless comparison](../../../tests/pi-progress.test.ts) checks matching candidate digests, patches, check observations, decisions, charges and usage.

## Verification

On the merged 8.4 baseline `1a29c80`, the frozen Bun 1.4.5 install and the focused control and presentation checks passed. An initial run caught a compact output field named `attempts` and a README formatting error. The compact view now uses `candidateHistory` and the README passes Biome.

The final `node --run check` on Node 24.22.3 with four logical processors passed lint, typecheck and all 372 tests with zero failures, cancellations or skips. The coordinator independently ran both protected help scenarios successfully. OpenSpec strict validation passed all three changes. Both the working and staged Git diff checks passed.

## Terminal and headless retry parity

The coordinator independently ran four controlled CLI cases on `aa36ff5`.
The full-TTY fixture sent `p`, and the headless `--controls` case sent the
pause line while the eighth Repair POST was held. Both used real Pi sessions,
native storage and Docker checks. At a ceiling of 14, an explicit scoped
retry accepted with 12 arrivals, 11 settled and one held. Both had one
Repair charge, two fenced generations and matching patch digests, checks
and usage. At a ceiling of eight both refused the retry with seven settled,
one held, one generation and no additional effects.
