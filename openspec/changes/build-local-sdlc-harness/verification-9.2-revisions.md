# Task revision verification

## Decision imports

The #119 build contained reciprocal imports between the shared response handler and both decision phases. The Plan approval validator also depended on the delivery module that called it. The trusted caller now selects the validator and the existing transaction runs it against current state. Plan choice construction and validation use a leaf module.

On Node 24.22.3, traversing the emitted relative imports from `operator-response`, `plan-decision` and `exhaustion` found no paths back to any of those modules. The twelve Plan, Review B and prompt cases passed with frozen Bun 1.4.5 dependencies. They cover repeated decisions, changed feedback, separate Repair consent, cancellation of a prompt and stale responses.

## Unbound task graphs

The previous Plan parser returned the plain Plan digest when a model appended a task array. This included a cyclic child, a wider scope and an unknown check. The ordinary CLI accepted the cyclic fixture and ran a writer. The parser now requires the declared result fields before accepting a steps-only Plan.

All five Plan revision cases passed with the controlled endpoint. An unbound graph stopped before a writer at two submissions on initial Plan and four on revision. Both reports survived reopening byte for byte without new submissions. Existing steps-only revision, recovery and traversal limits remained covered.

## Local split proposal

The original Plan and revision decision bind the proposed split to one admitted source. The prerequisite retains the stored-zero scenario and its quantity check. Its dependent child carries the missing-value scenario and blank check. Intake validates the graph, and the controller requires exact coverage, a fresh task ID, the original write scope and no increase in authority.

The ten split, revision and replan cases passed. At four submissions the ordinary CLI retained both Plans and the exact scope, parent, decision and dependency. The only offered choice was Stop. An attempted approval was refused, reopening preserved the request and Stop closed it without a writer. Dispatch of an approved split and prerequisite recovery remain open.

## Parent receipt and terminal inspection

The original receipt now passes the same producer, mapping and digest checks as the current Plan before the local prompt opens or a response is applied. Changing just the retained parent steps or just its receipt invocation previously passed validation. Both changes now block the prompt and Stop, preserving the waiting report. After restoring the original receipt the terminal recorded Stop with no additional submissions. Both controlled split tests passed.

## Invalid mappings and Windows qualification

The direct Plan validation regression rejects missing, ambiguous and substituted sources, occupied IDs, increased risk, invalid dependencies, lost coverage and expanded scope. The approved decision contributes to the revised digest. The corrected pending-Plan inspection path passed all seven focused CLI cases. GitHub CI passed on each of the first four drafts.

The preliminary Windows run used the earlier inspection condition and passed 257 of 258 tests. The synthetic subscription close case timed out awaiting a process effect after 94.055 seconds. The focused repeat on the corrected tree timed out in the same case after 93.535 seconds. Both left a held loopback connection. Only the isolated synthetic qualifier and its test process were stopped to release the fixture. The cause is under investigation. The Windows rerun uses the final source and unchanged expectations.

## Synthetic subscription fixture

The coordinator reproduced the delay with Node 24.22.3 and forced garbage collection after loopback receipt. The production request's signal fired, but the extra Request copies in the test fixture missed the abort. The fixture now forwards the original signal directly to the loopback fetch and keeps the URL and redirect guards.

All fifteen subscription tests passed, including the held request, two reopens, redirect refusal and failed refresh. Four additional disposable CLI probes each ran three forced collections on the close input and exited without a response from the held endpoint. The assertions, timeouts and production transport stayed unchanged.
