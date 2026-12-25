# Task 8.4 verification

The developer approved [PR #64](https://github.com/Gerras/agentic-sdlc/pull/64) after reviewing the Pi patch and requesting one wording change. The integrated CLI explains how to inspect either a failed check or a review finding before approving one repair. The original Pi approval applies to the first commit only.

## Qualification before the live run

- [Admission and ordered history](verification-8.4-admission.md) exercised two starts on one build. A retained its UUID, pending decision, evidence and uncertain spend across replay and resume after B started. An occupied writer prevented duplicate effects. History still listed both reports in start order with B latest. Pi Durable holds identity and order in the catalog and owns the work in each run's store.
- [Terminal and headless execution](verification-8.4-terminal.md) used controlled requests and the real isolated check. Pi session events and Durable watches supplied the terminal view while work was active. The accepted patch matched headless execution. Disconnecting the display did not change the decision or trigger more work.
- [Supervisor selection](verification-8.4-supervisor.md) exercised a new controlled start from the previously qualified build at `67f0613`. An explicit resume reproduced its report without another request. The next approved task was [repair approval guidance](../add-repair-approval-help/tasks.md), with a write grant for `v2/cli.ts` alone.
- The first live attempt on `5c06eb0`, run `026a7afc-42c7-4d02-aa8a-9e621709bd09`, omitted the instruction for leaving a run waiting. The protected check failed before Review. Five of fourteen submissions settled and none remained held. That run stays unverified and its patch was excluded.
- [Pre-review repair verification](verification-8.4-check-repair.md) reproduced the omission offline. The failed assertion skipped Review of A. One scoped decision released one Pi Repair. B passed the isolated check and a fresh Review. Terminal replay made no further requests.

## Separately approved run

The external supervisor and disposable target were clean LF checkouts of [`bd94c37`](https://github.com/Gerras/agentic-sdlc/commit/bd94c37ac77d7a1089520bf1a5f121561088c161). The independent supervisor builds matched with Node 24.22.3 and a frozen Bun 1.4.5 install. The protected check retained Git blob `7840b62f6151be52557514a61fcd789c324a409a`.

| Bound input | SHA-256 |
| --- | --- |
| Supervisor build | `90d5649c9f16cd35564f10185fdd93341bc1466509ca42ff3176e1b180ed3072` |
| Dependency lock | `7165092c30baf89000c19e0198794d7db9510a08d603bc8f7ffdba3b27182319` |
| Task requirements | `b1ac975261919c4b72a0b218918fa851341ad28f8ec01b2f4ef418fcfd62b1df` |

After fresh developer approval, run `68c1393d-902b-47db-9590-1502a7b9eb0e` used Pi 1.7.0 with the Codex subscription route, `gpt-6.2-sol` and medium effort. The terminal showed the following work as it happened.

| Phase | Observed result | Settled submissions |
| --- | --- | ---: |
| Plan | Read the CLI and produced a plan for task 1.1 | 2 |
| Implement | Read and edited `v2/cli.ts`, then sealed candidate A | 3 |
| Check | The protected Docker check `repair-approval-help` passed 1/1 | 0 |
| Review | A fresh read-only session approved A on the checked digest | 2 |

The run settled seven HTTP 200 responses out of fourteen allowed. Seven remained available, none were held and no repair ran. Observed usage totaled 26,432 tokens across 23,862 input, 1,290 output and 1,280 cached reads. The developer retained the integration decision.

## Integration

The [original commit](https://github.com/Gerras/agentic-sdlc/commit/0f5250b78e7bdc3d91fb25561b5072ec2e4befda) reproduced candidate `48b730502ca072c64361be2a8b43739221885bfabe012efc28a6a3d906f494d4` in a clean checkout, with Git tree `6e60e7a7c7fc591ff81d7b5e7e4afcb05f8683e3`. The 1,275-byte full-index binary diff from `bd94c37` matched the exported patch SHA-256 `1c462659107db2e7e8a907fabd262e2fba2cdca215f3ddcdabadcd7ea7d7be04`.

The implementer changed one line at the developer's request in [`4847765`](https://github.com/Gerras/agentic-sdlc/commit/48477658f11617b6685bec3529f7b0a888eed85a). The revised guidance covers both possible causes of Repair. The developer approved that revision. The full local check and [GitHub check](https://github.com/Gerras/agentic-sdlc/actions/runs/51624532473) each passed all 360 tests with zero failures, cancellations or skips.

[Final CI](https://github.com/Gerras/agentic-sdlc/actions/runs/51720398102) passed 360/360 before the squash merge to [`851d50a`](https://github.com/Gerras/agentic-sdlc/commit/851d50a959412cab80dffe0abdd11eaa4aa3957e). The merged tree `8cd4ee31d6d484d7b7bef1bc0f4c34044f14596c` matched the reviewed revision. Its 1,301-byte full-index binary diff from `bd94c37` has SHA-256 `43308851743b2b19c5b30ace2e368bb41f5f771338609ef1ed18a9a36fadd452`.

Both named scenarios passed on the merged source, 2/2 with Node 24.22.3 and 2/2 in the isolated pinned Node image. A frozen Bun 1.4.5 install and rebuild succeeded. The ordinary `node --run start -- --help` output retained the resume example and included both repair causes and the worked command.

Checking off task 1.1 changes a pinned input. The historical supervisor qualification and live permission remain scoped to the original run. Another live run requires fresh developer approval.
