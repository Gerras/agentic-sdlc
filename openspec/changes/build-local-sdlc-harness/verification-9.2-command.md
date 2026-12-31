# CLI preview for local task inspection

On the reviewed split delivery build, passing `start` to the compiled CLI failed as an unexpected positional argument. The package had no executable mapping. The preview adds a package entry that keeps the adopting working directory and runs the existing CLI in the same process for explicit options. No extra provider, workflow or state store is needed.

The shared Git helper now requests a hidden child window on Windows. The compiled package command passed the external project case from a fresh worktree with build, tests and validation redirected to logs.

Bare `agentic-sdlc start` inspects only committed changes. The pinned OpenSpec CLI supplies change names and task counts from an isolated checkout. Git supplies the repository and commit. An enclosing configured project disambiguates multiple roots. Redirected output is JSON.

The external Git fixture ran from a directory containing spaces with two nested roots, no configured model and uncommitted task edits. Selecting from the ambiguous parent stopped. From the relevant subproject the new command read committed progress, and explicit `--list-tasks` reported the eligible task through normal intake. The working tree retained its original edits.

This preview supports task 9.2. Routine installation, route qualification for additional repositories and delivery closure remain open in 9.3. No subscription dispatch was used.

## Interactive inspection

The picker reuses the existing Pi terminal, SelectList, prompt cleanup and eligibility checks. The scratch checkout stays pinned while the menu is open. Two command cases and all five task picker regressions passed on Node 24.22.3 with frozen Bun 1.4.5. Enter displayed the selected task, Escape dismissed it, and neither action admitted a run. An independent Windows pseudoterminal showed all three changes in this repository and reported missing task mappings for the development plan.

## Combined qualification for 9.2

The seven drafts from #132 through #138 passed GitHub Harness checks. [The combined run on b024ade](https://github.com/Gerras/agentic-sdlc/actions/runs/52788826561) passed 272/272 without skips or cancellations. All three active OpenSpec changes passed strict validation.

The locally installed preview used that same build and Node 24.22.3 in a separate Git project. Bare inspection and explicit task listing agreed on the base and the eligible task. With a controlled loopback provider, `--workflow plan` returned `planned` after two requests. Delivery with `--from-plan` accepted after four more requests, carried the original Plan and two reservations, and left the adopter clean. Both replays matched their original reports without another request. No live inference was used.

### Cross-build Plan replay

The proposed #133 commit `02e7bb6` saved a Plan without its model digest. Reopening it on #134 or #138 failed after the original two controlled requests. Moving the existing model pin into #133 before merge fixed this. A Plan from merged #133 (`dfe284d`) reopened on both builds with matching reports and two total submissions. Delivery from that Plan accepted at six. The final #138 sources stayed unchanged.

### Windows regression suite

| Source | Passed | Observed failure |
| --- | --- | --- |
| Before the hidden Git window setting | 271/272 | Docker could not create the isolated check in the correct-first terminal replay test. |
| Combined CLI code with the hidden window setting | 270/272 | The synthetic repair stopped after sealing B. The retained-start test received incomplete or empty JSON. |
| Same code with two logical processors | 271/272 | The earlier three cases passed. The contract-repair test received incomplete or empty JSON. |

All four affected cases passed separately on the combined code with unchanged assertions. The logs do not establish a common cause. An initial Docker probe lacked the pinned image. After pulling it, the full Windows check on #138 (`fd8f3b4`) passed 272/272 on Node 24.22.3 with two logical processors in 2260.2 seconds, with zero failures, skips or cancellations.
