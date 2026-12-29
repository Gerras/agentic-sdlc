# Task 9.2 Plan decisions

On the reviewed selection tree `fcbcf21`, a two-submission local run
validated its Plan and created an Implement generation without waiting.
The optional Plan gate now commits the Plan and its scoped request in
the same native sleeping checkpoint. The writer rechecks approval.

Two CLI cases passed on Node 24.22.3 with frozen Bun 1.4.5. Plain resume,
a changed start policy and a wrong decision left the same request and
two submissions. Approval released one writer and acceptance at six.
At the submission ceiling only Stop was available. Refusal left no
writer and replay returned the original report. Both source help checks,
build, test compilation, lint and strict OpenSpec validation passed.

An independent two-run probe rejected swapped Plan tokens and a critical
edit token presented for Plan approval. Stopping the critical run after
Architecture and Plan left four submissions and no writer. The other run
kept its original request and accepted at six submissions.
