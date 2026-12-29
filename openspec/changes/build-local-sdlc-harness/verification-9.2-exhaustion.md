# Review B decisions

## Shared operator response

On the #115 tree the local controlled run reached Review B at ten submissions. The CLI refused feedback on that request. The existing Plan path records the full response with its native signal because a duplicate signal key alone does not establish which answer was sent.

The first change extracts this path without changing the Plan contract. With Bun 1.4.5 frozen dependencies and Node 24.22.3, the build, typecheck and all five Plan decision tests passed. These include a lost reply, changed feedback, a later Repair wait, terminal dismissal and a Stop without a writer.

## Reviewed candidate and written response

The private Review B request binds the exact run, task, approved scope, revision, requirements, Review invocation and candidate. The evidence digest also covers the earlier Plan, Repair consent and both attempts. The owner commits the outcome and optional feedback with the Pi Durable signal. Both dispatch and result validation for the fresh read-only Plan check that signal against the recorded response.

The ordinary CLI retained Plan feedback and separate Repair consent through a later Stop at ten controlled submissions. The replan test killed the owner after the signal and again after the successor checkpoint. The two new submissions used the exact B finding and feedback, and equivalent replay, conflicting Stop and changed feedback caused no additional sends. A first assertion compared the inspection-only resume hint with ordinary resume, and a subsequent Repair completion produced empty stdout with no captured cause. The test now compares durable evidence and includes stderr if the child produces no report.
All nine exhaustion and replan tests then passed sequentially on Node 24.22.3.
