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

## Written decisions and recovery

Pi Durable 1.7.0 reports duplicate signals by key. The local owner
commits the exact outcome and feedback in the Run with its native signal
and checks the receipt digest when the task wakes. Four CLI cases passed.
After interruption at signal commit, changed feedback was refused at two
requests. Exact retry accepted once at six, with identical terminal replay.
A prior Plan approval left a later Repair approval waiting at six requests.

## Terminal review

The local CLI displayed the Plan steps, scope, digest and invocation
without showing the private token or project path. Escape left the
same request at two submissions. The next prompt recorded the operator's
Stop and exact feedback, with no writer or additional submission. The
terminal reported readiness for review followed by the developer's refusal.
The 13-path fixture displayed the final path and its mapped scenario.
The standalone terminal probe also confirmed Escape and Ctrl+C leave
the decision pending, and explicit approval with feedback accepted at six.
