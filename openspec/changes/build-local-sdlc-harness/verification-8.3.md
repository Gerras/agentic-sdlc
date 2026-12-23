# Task 8.3 supervised live pilot

**Developer decision.** The developer approved [PR #56](https://github.com/Gerras/agentic-sdlc/pull/56) for integration. This approval covers the worked resume example from run `25602368-c5cd-4c29-a65f-604e909e363e` only. The next live run requires separate developer approval.

## Admitted change

- OpenSpec change `add-resume-help-example`, task 1.1.
- Implement could read and write only `v2/cli.ts`. Plan and Review had read-only access to that file.
- Requirements digest `e276645ca422d77a2e75ca5aa85c6fdca827e15800821db6206f83679926de84`.
- The named check [`resume-help`](../add-resume-help-example/resume-help.test.mjs) covers [Worked resume example](../add-resume-help-example/specs/cli-help/spec.md#scenario-worked-resume-example).
- External supervisor Git revision `a5276688933c69e87700ef035428d3d9922a2e0b`, base tree `cf98fe38ca19111465d4b1ecb8b6b2ac8f9b86ec`, independently reproduced compiled build digest `a27422254fbe5b060e0c96006a000e323372eb48083ac3b61e9364a07a5a09ce`, Bun lock SHA-256 `7fe9f3f7a59343111229c82735168b55f16f7a0baaa569079deb3135fa5cd065`.
- The run used Node 24.22.3, Bun 1.4.5 and Pi SDK and Durable 1.7.0. The coordinator independently confirmed that the named scenario failed on the unchanged LF base solely because the worked example was absent.

The following command records the single authorized run. It used a clean supervisor, a separate disposable adopter on the pinned base and a private external state directory.

```sh
node --run start -- --subscription-delivery --project <disposable-adopter> --change add-resume-help-example --revision a5276688933c69e87700ef035428d3d9922a2e0b --state-dir <private-external-state> --max-submissions 14 --await-repair-approval
```

## Redacted committed live result

Run `25602368-c5cd-4c29-a65f-604e909e363e` exited 0 in state `accepted` with one candidate, zero repairs, and native workflow task 9. The provider was `openai-codex` using native subscription OAuth, `gpt-6.2-sol` with medium effort and SSE, maximum one submission per reservation and zero SDK retries. No API-key route, billing fallback, preloads or other live calls were used in this pilot.

Seven of the fourteen admitted submissions settled with HTTP 200 and actual provider usage. Seven remained available, with zero held or released reservations.

| Role | Native invocation ID | Submissions | Observed input | Observed output |
| --- | --- | ---: | ---: | ---: |
| Plan | `2ab803a0-1bc4-4162-8a2f-161d19d49a54` | 2 | 4009 | 369 |
| Implement | `8b936b0b-0e9b-4f9b-b0e6-861296b76220` | 3 | 8904 | 188 |
| Review A | `13416588-920e-487e-84f4-a5c5ad6ff967` | 2 | 7256 | 342 |
| Total | | 7 | 20169 | 899 |

Observed total tokens were 21068, with zero cache read/write tokens. All three role receipts recorded fresh Pi sessions and zero initial messages. Plan read the scoped file, Implement read and edited it with native tools, and the independent reviewer read it with the native read-only tool. Each recorded tool completion was successful. Plan digest `418fa0fa6422c3f6136ccfd90dccc84da97c3bbb509db2404950ebb0cf444f3a` binds the approved task, protected check, scenario and exact file scope.

The independent runner executed `resume-help` on the sealed actual candidate with the pinned Docker image `node@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f` (image ID `sha256:223d29a9310af711a8ce0f8c735f6388794920047b3e6f61aed2edf8ef0f08cf`). It observed the actual registered test and both file and global summaries, one pass and zero failures, skips, cancellations or todos, exit 0. The receipt digest was `c84628ee8b060b0b90618e0859536a15eef88764277bb5b9fa9c71e9c4e5d6a6`. The fresh reviewer approved the same candidate digest and check digest `696dc045c2a57824ea7c2f961802485e244f29ec525c0be571ecfde14d9c07c3`. Review decision digest `40328c89d49194177c8146f73db46d30199baf492d28faed8ef07a980f635f44`, terminal evidence digest `f6efbac2e027198402cdbe627b9077fe77d2bd5eb6c762edfb0c750996096b25`.

## Exact accepted patch

- Export `candidate-a.patch`, SHA-256 `ad3ffa3e61f213e65b5fb268079ca7092a6a07c1f43f8d5d136e6f86abe0ffcb`.
- Sealed candidate digest `dee52e7d3bf0fa47c22d9f2af1bfecd27ea557d4b6914853a1df14fce0a1fd00`.
- Git tree `08c6edba2f4be14e9d4190913d491989b327f258`.
- Exact `v2/cli.ts` SHA-256 `43dbca4f11ac1eeb2fa33d774a12bf181838b1dec189b831d9ff2d7dd2037f14`.

Pi added four lines inside the existing help branch immediately after printing the subscription usage.

```diff
+    console.log("\nResume example:");
+    console.log(
+      "node --run start -- --resume 123e4567-e89b-42d3-a456-426614174000 --state-dir ./run-state",
+    );
```

The coordinator separately inspected the exact export, authorized host qualification, and reproduced the acceptance evidence. The original adopter was clean. The private native workflow store, private report and exact exported patch are retained locally. This record contains only the redacted evidence.

## Independent verification

Before dependency installation or building, the original accepted candidate and a separate fresh no-local Git clone of the pinned base with the exported patch applied via `git apply --check --index` and `git apply --index` reproduced the identical sealed digest, Git tree and file SHA-256 above. Each staged tree changed exactly `v2/cli.ts`.

Each tree was copied to an independent metadata-free check input and reverified with the trusted supervisor's pinned Docker check adapter (Docker client/server 29.10.1). Both exact input digests matched before and after execution, and both produced one passing registered test, file and global summary counts of one pass and zero failures or skips, exit 0. Direct Node 24.22.3 execution of the same trusted scenario also passed 1/1 in each tree. The frozen Bun 1.4.5 install succeeded for both, with 344 packages installed.

The full `node --run check` on Node 24.22.3 passed in each tree, including formatting, lint, typecheck and all 339 tests with zero failures, cancellations or skips (934.4 seconds on the original accepted candidate and 878.9 seconds on the independently reconstructed tree). The built ordinary `node --run start -- --help` printed the exact worked example and original usage lines in both. Strict OpenSpec validation passed both active changes and staged Git diff validation passed in each tree. Both tracked Git workspaces still contained only the staged exact `v2/cli.ts` change after building.

## Integration

The [reviewed commit](https://github.com/Gerras/agentic-sdlc/commit/7c6117d73e98d67aa2098cb9956af133adbc534b) reproduced the accepted tree and the exact full-index binary patch SHA-256 above. The coordinator also compared the stored Plan, check and review receipts with the accepted run.

[Original CI](https://github.com/Gerras/agentic-sdlc/actions/runs/50946854350) passed all 339 tests on the reviewed commit with zero failures, cancellations or skips.

[Final CI](https://github.com/Gerras/agentic-sdlc/actions/runs/51235831111) passed all 339 tests before the squash merge into [`main` at `67f0613`](https://github.com/Gerras/agentic-sdlc/commit/67f0613fe02df076cf581332b885da4507558d89). The plan in PR #57 had changed six documents since the pilot base, so the integrated tree differs from the sealed tree. The full-index binary diff from `3ff02aa` to `67f0613` still matched the exported patch SHA-256 exactly. The resulting CLI file, approved task, protected check and intake configuration matched the reviewed commit.

Before checking off task 1.1, the coordinator ran the named scenario on the integrated source again (1/1 pass), rebuilt with Node 24.22.3 after a frozen Bun 1.4.5 install and confirmed the ordinary package help printed the worked command. Marking the task complete changes the pinned task file. The original supervisor approval stays bound to the historical inputs.
