# Task 9.1 qualification

The scoped delivery path at `706621a` used Pi 1.7.0, native Durable state,
controlled loopback providers, disposable Git repositories and the pinned
Docker checks. The linked records describe the behavior at each checkpoint.

- [Controls and retry parity](verification-9.1-controls.md) cover pause,
  resume, cancellation, elapsed time and recovery. Terminal and headless
  retries produced the same results with capacity left and both refused
  a retry at the ceiling.
- [Repeated Review](verification-9.1-review-repeat.md) and [assertion
  evidence](verification-9.1-progress.md) distinguish repeat failures
  from changed findings. The developer receives both attempts, the
  remaining work and the spent allowances.
- [Exhaustion and replan](verification-9.1-exhaustion.md) cover the
  single Repair limit and the optional second traversal for a read-only
  proposal. Reopen preserves the charge, evidence and submission budget.
- [Risk and acceptance](verification-9.1-risk.md) cover requested and
  observed scope changes, stale decisions, and independent assessment of
  the final candidate. A green zero check and approved Review did not
  override a failed missing-value scenario. [Isolation](../../../tests/pi-isolation.test.ts)
  exercised denied mutations through actual roles and the check runner.

Local high-risk and critical edits require Architecture review and a
separate assessment of every mapped scenario. Critical work also needs
explicit developer approval for the exact edit. New-file-only scopes
cannot satisfy the required existing-source read. The grant excludes
expanded scope, protected files, new privileges, integration and external
effects. The subscription pilot retains its separate restrictions.

The coordinator independently interrupted a critical run after Architecture
approval and changed its isolated source. Reopen and replay kept the two
original submissions. High- and low-risk runs changed after admission
but before the first role both stopped at zero submissions on reopen.

## Final checks

Frozen Bun 1.4.5, strictly validated OpenSpec changes (3/3) and Git diff
checks passed. Node 24.22.3 `node --run check` passed all 231 tests in
[Linux CI](https://github.com/Gerras/agentic-sdlc/actions/runs/52350627599)
and in the two-processor Windows rerun, with zero failures, cancellations
or skips.

The first Windows run passed 230 of 231 tests. The first resume after the
committed Review and Repair scheduling interruption exited 1 instead of 0.
The native fault was `Docker could not create the isolated check`. The
underlying cause remains unknown. The unchanged case passed in isolation
and again in the full rerun.

## Critical edit guidance follow-up

On `d7585e7`, the terminal still suggested approval after cancelling a
parked critical edit and hid the pause instructions while paused. The
focused Node 24.22.3 rerun passed three CLI cases. Pausing preserves the
request and plain resume restores its choices. Cancellation clears the
request and leaves unfinished work for developer review. The interactive
summary and private report matched their respective replays byte for byte.
Declining the edit retained the explicit refusal. The critical cases
made zero model requests.

The first draft (`20a2f7b`) replaced the specific remaining steps with
generic review guidance. Linux CI passed 230 of 231 cases. The terminal
key cancellation test expected the unfinished Plan, and the Windows run
also failed that assertion. The correction preserves the existing list
of unfinished steps and keeps developer review in the next action.
All four focused CLI cases passed on the corrected code, including the
original terminal key cancellation test with its assertion unchanged.
