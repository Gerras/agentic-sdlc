# Retiring the prototype

The comparison starts at [the pre-cleanup stack](https://github.com/Gerras/agentic-sdlc/tree/aab4ad3d935ccaf92a9241dfc5d6944c45ecb283). Pi runs the roles and tools. Pi Durable owns the workflow tasks, signals, checkpoints and SQLite state. The application still decides whether a particular OpenSpec task, effect, decision or patch is allowed.

## Clean build

- Removed the prototype CLI, scheduler, adapters, fixture runner, claims, reports, Prisma client generation, schema and migration copying. No user run directory was migrated or removed.
- A clean index export of `ec33246` installed 185 packages with Bun 1.4.5, down from 344. Node 24.22.3 passed all 198 cases before the focused test changes. [CI](https://github.com/Gerras/agentic-sdlc/actions/runs/52060266518) also passed 198/198.
- A second clean export at `4d80123` passed 194/194 after the two hosts began sharing the [Pi Durable wake callback](../../../v2/durable-wake.ts). A parked decision can be live while no work is runnable.
- At `8843c67`, a fresh frozen install contained none of the five retired database dependencies. The build emitted 62 files under `dist/v2`, all byte-identical to the previous build, plus ten shared files for intake, byte handling and Docker. The 12 policy and graph modules remain available to the tests. The compiled help command and both OpenSpec help scenarios passed.

## Coverage

| Product rule | Where to check it |
| --- | --- |
| Map scenarios, prerequisites and protected checks | [Intake](../../../tests/intake-cli.test.ts) and [task mappings](../../../tests/intake-tasks.test.ts) call the product functions directly. |
| Protect the source checkout, check runner and operator state | [Git isolation](../../../tests/pi-candidate.test.ts), [the active Docker profile](../../../tests/pi-check-profile.test.ts) and [interrupted checks](../../../tests/pi-check-interruption.test.ts) exercise the relevant boundary. |
| Bind one repair to the current evidence | [Review validation](verification-retire-review.md) and [recovery](../../../tests/pi-durable.test.ts) use the committed cause, charge and native child. The in-memory Review gate is gone. |
| Reject invalid Plan, Review and acceptance evidence | [Receipt variants](../../../tests/fixtures/pi-evidence.ts) use a copy of a genuine accepted run. [Changed bytes and stale checks](../../../tests/pi-acceptance-evidence.test.ts) still run through the CLI. |
| Classify check results and repeated assertions | [Fixed reporter examples](../../../tests/pi-check-evidence.test.ts) exercise check policy locally. Untrusted candidates stay in Docker. [Site matching](../../../tests/pi-repeated-failure.test.ts) compares reordered and partial failures directly and verifies same-line coordinates through two real repairs. |
| Keep display faults separate from workflow outcomes | [Display faults](../../../tests/fixtures/pi-display-fault.ts) exercise the view directly. [Pipe closure and live status](../../../tests/pi-progress-disconnect.test.ts) still use the CLI. |
| Bound actual external effects | [Send accounting](../../../tests/pi-budget-transport.test.ts), [scoped tools](../../../tests/pi-isolation.test.ts) and [writer handoff](../../../tests/pi-writer-handoff.test.ts) check our restrictions and recovery. |

Removed five tests of Pi itself covering native retries, redirects, working-directory behavior, scheduler semantics and default SQLite ownership. The duplicate start with the old dispatcher disabled is gone too. Sixteen variations now run at the decision they exercise. The full suite still uses real Pi sessions with controlled providers for workflow integration.

## Verification

The clean export of `8843c67` passed `node --run check` on Windows with Node 24.22.3. All 194 tests passed in 269.2 seconds with no failures, cancellations or skips. OpenSpec 2.2.0 validated all three active changes with `--all --strict`. The three milestone 9 tasks remain open.

The [original CI test phase](https://github.com/Gerras/agentic-sdlc/actions/runs/52040906856) took 405.9 seconds for 377 cases. The [same job after the test changes](https://github.com/Gerras/agentic-sdlc/actions/runs/52061685948) took 204.3 seconds for 194 cases. Both ran on Ubuntu with Node 24.22.3 and Bun 1.4.5. These individual runs show elapsed test time, which varies with runner load.

All repository-relative file links in the active change, development guide and v2 README resolved. Checked 89 historical references against files at their recorded revisions. The original controller commit is available on its historical branch.

## Remaining scope

- The [scope and risk rules](../../../tests/policy-decisions.test.ts) and [graph contracts](../../../tests/workflow-contracts.test.ts) exercise static policy. Higher-risk enforcement, saved Plans, nested execution, dirty-worktree handling and destination-specific publication still require the [milestone 9 checks](tasks.md#9-qualify-the-remaining-openspec-behavior-before-routine-use).
- Keep the isolated resource loader. Pi 1.7.0's default resource loader still resolves packages and can discover ambient prompt files. The explicit subscription diagnostic and pinned pilot grant stay restricted. All cleanup verification used controlled providers.
- The assessment's 17 local design references are external to this repository. They were outside the file-link check.
