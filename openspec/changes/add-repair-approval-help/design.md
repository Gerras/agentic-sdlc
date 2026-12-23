# Design

## Context

The [CLI](../../../v2/cli.ts) already exits from its help branch before loading the delivery runtime. A run started with `--await-repair-approval` can park after a reviewer requests changes. The [repair task](../../../v2/durable-repair.ts) records a decision tied to that candidate and generation. The [subscription report](../../../v2/pilot-report.ts) keeps the token out of its public summary.

## Goals / Non-Goals

Make the existing operator action discoverable from help. Limit the edit to static output. Keep the approval gate, interrupted-repair retry, authentication and patch integration unchanged.

## Decisions

- Append a short example to the help branch in `v2/cli.ts`. Use the existing illustrative UUID and directory with a quoted token placeholder. State that approval permits one attempt and that the operator can leave the run waiting by withholding the decision.
- Direct the operator to the finding, patch and private report for that run. Keep the ordinary example usable without the subscription flag. Explain when the original route requires that flag.
- Before live dispatch, the supervisor must register a protected `repair-approval-help` check and observe the missing guidance on the pinned base. Compare the candidate's help with the baseline and check the new guidance using the same isolated Node entry point as the [first example](../add-resume-help-example/resume-help.test.mjs). Independently check the built package after applying the exported patch in a clean clone.

## Risks / Trade-offs

A real token typed literally can remain in shell history. Keep the example fictional and never print a stored token. A sample command cannot infer the original route or verify a pending decision. The trusted resume handler remains responsible for both. Revisit the example when an interactive approval prompt is available.
