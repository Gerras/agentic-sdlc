# Task revision verification

## Decision imports

The #119 build contained reciprocal imports between the shared response handler and both decision phases. The Plan approval validator also depended on the delivery module that called it. The trusted caller now selects the validator and the existing transaction runs it against current state. Plan choice construction and validation use a leaf module.

On Node 24.22.3, traversing the emitted relative imports from `operator-response`, `plan-decision` and `exhaustion` found no paths back to any of those modules. The twelve Plan, Review B and prompt cases passed with frozen Bun 1.4.5 dependencies. They cover repeated decisions, changed feedback, separate Repair consent, cancellation of a prompt and stale responses.

## Unbound task graphs

The previous Plan parser returned the plain Plan digest when a model appended a task array. This included a cyclic child, a wider scope and an unknown check. The ordinary CLI accepted the cyclic fixture and ran a writer. The parser now requires the declared result fields before accepting a steps-only Plan.

All five Plan revision cases passed with the controlled endpoint. An unbound graph stopped before a writer at two submissions on initial Plan and four on revision. Both reports survived reopening byte for byte without new submissions. Existing steps-only revision, recovery and traversal limits remained covered.
