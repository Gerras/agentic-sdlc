# Task 9.2 qualification

The operator selects an eligible OpenSpec task at a specific commit.
Pi supplies the terminal controls and fresh role sessions. Pi Durable owns
the tasks, signals, checkpoints, storage and recovery. The controller checks
the selected evidence, permissions and remaining budgets before advancing.

## What was verified

| Scenario | Observed behavior |
| --- | --- |
| [Task selection](verification-9.2-selection.md) and [change inspection](verification-9.2-command.md) | The picker and explicit task ID selected the same work. A blocked task, moved revision or dismissed prompt started no work. |
| [Plan approval](verification-9.2-plan.md) and [exhausted Review](verification-9.2-exhaustion.md) | Both prompts reopened with the same evidence after dismissal. The trusted CLI recorded the decision and written feedback together. The next permitted attempt received the feedback. Neither a worker holding the token nor a stale prompt could release work. |
| [Gate inputs](verification-9.2-gates.md) | The same versioned gate receives the trusted run request and either the accepted Plan or the unresolved second Review. Missing, duplicate and swapped inputs failed validation. An unsupported native task version stopped before signaling. |
| [Revised task graph](verification-9.2-revisions.md) and [split recovery](verification-9.2-split-dispatch.md) | The approved child waited for its named prerequisite across restart. Each writer ran once. Cumulative checks and a fresh Review covered the final diff. Invalid mappings, substituted evidence and increased scope blocked dispatch. |
| [Saved Plan](verification-9.2-saved-plan.md) and [producer selection](verification-9.2-plan-binding.md) | Planning ended with a Plan. Implement consumed exactly one matching Plan from the current or saved run. The saved run retained its outcome. Both original submissions counted toward the delivery limit. |
| [Simulated rollout](verification-9.2-rollout.md) | A matching grant was required for a simulated rollback. A new outer pass renewed only its inner allowance. Restart preserved all charges. The second caller rejected the first caller’s wake and result, then continued once on its own result. |

## Upgrade and restart checks

The first three CLI experiments upgraded a run from [the rollout build](https://github.com/Gerras/agentic-sdlc/commit/51c8b83b8d404c2519b1ab74689962b65c2b5116)
to the reviewed [shared gate code](https://github.com/Gerras/agentic-sdlc/pull/148).
The last two used the shared gate build alone. All five preceded the
final input checks in [#149](https://github.com/Gerras/agentic-sdlc/pull/149)
and [#150](https://github.com/Gerras/agentic-sdlc/pull/150).

1. Run A waited for Plan approval after two submissions. Run B completed
   a different change in a second Git repository using the same state
   directory. A still had its original request and no writer. Approving
   with feedback took A to six submissions. An identical reply returned
   the same report without another submission.
2. A run that passed Plan approval and separate Repair consent reopened
   with the identical second Review request at ten submissions. Changing
   the original Plan feedback failed. Replaying it exactly left the later
   request pending. Stop resolved that request without another submission.
3. A saved Plan crossed the build boundary and delivered at six total
   submissions, including its original two. The source report was unchanged.
4. After the approved split was committed and the process stopped, a
   replacement Plan with identical steps and a different producer was
   refused before Implement on both reopens. The submission count stayed at four.
5. A second interrupted split with different steps and a recomputed
   receipt was also refused twice before Implement at four submissions.

## Checks and scope

On Windows, 13 focused CLI cases passed on the shared gate code. Two
terminal cases later timed out in a parallel run during development of
PR #149. Both passed sequentially with unchanged assertions. The cause of
the timeouts is unknown. The final combined Windows check was stopped
to avoid opening additional windows. The complete result below comes
from GitHub’s Linux runner.

[GitHub Harness checks](https://github.com/Gerras/agentic-sdlc/actions/runs/53086611252)
passed 282/282 tests on Node 24.22.3 after a frozen Bun 1.4.5 install.
The check ran lint, type checking, build and compiled tests. There were
no failures, skips or cancellations. The checked code is the tree merged
in [#150](https://github.com/Gerras/agentic-sdlc/pull/150). All three
active changes passed strict OpenSpec validation before this checklist
update.

The saved Plan and split routes cover local work at low or medium risk
with a controlled provider. A split supports one prerequisite and one
dependent child under the original authority. The rollout records simulated
results only. These checks used disposable Git repositories, controlled
local providers and isolated Docker checks. No live model, deployment or rollback was invoked.
Task 9.3 covers installation and routine use in another repository.
