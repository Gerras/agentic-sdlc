# Task 8.4 terminal verification

## Pinned native capabilities

The offline probes used Pi coding-agent, Pi Durable, Pi TUI and Chord 1.7.0. AgentSession.subscribe delivered the actual native edit execution events. Chord context supplied to Harness.open reached the native task phase, so a transient role observer can share its owning process without adding persisted state. Durable watchDoc exposed the initial document value and subsequent commits; watchTaskGraph exposed pending and running state, then an empty graph when the task completed. Reopening the store recovered the original native outcome. An observer that held or threw did not prevent a native commit. Docker attach ran asynchronously, with a heartbeat observed while the real container was running.

Pi TUI Text.render(width) produces wrapped text without starting the interactive keyboard handler. Native stripTerminalSequences leaves some C0/C1 characters, so the view also uses Pi's replaceControlCharacters and removes Unicode format controls. Application code projects approved relative paths and committed workflow labels, bounds presentation, and independently disconnects on a failed or backpressured output stream. Plan, checks, review decisions, repair and budget claims come from the same native Run, Budget and task graph. SDK activity is provisional. On terminal recovery the outcome is validated before a watch can display its acceptance evidence.

## Controlled verification

The ordinary CLI was exercised with real Pi sessions, SQLite tasks, isolated Git candidates and the pinned Docker runner against a controlled local endpoint. The tests hold a real check open and observe its running state, actual Implement tool activity and admitted relative path before completion. They compare terminal and headless repair flows, including the deferred operator decision, fresh Review B, committed candidate and patch digests, exact patch bytes, check observations and budget. Each complete flow makes ten submissions. Synthetic private paths, tokens, raw tool output, forged check text and injected terminal escapes are excluded from the display. Interactive stdout contains only the summary and relative evidence references; redirected stdout retains the existing route-specific JSON contract.

The test process also exercises a throwing output sink, backpressure, an actual closed stderr pipe, native graceful close by stdin and SIGINT, and terminal replay. Corrupt committed acceptance is refused before displaying any check pass or review approval. The coordinator independently used an actual Windows PTY, including a controlled repair approval and explicit resume, with six then four submissions and the same run identity. The initial native terminal implementation reduced captured output from approximately 127 KB of private JSON to 6.8 KB of safe progress and summary. Further refinements keep typical budget updates on one 80-column line and avoid repeating unchanged parent stages.

The terminal is read-only. It does not capture keyboard input, create an execution controller or store UI state. It reports a selected run while its authoritative workflow is owned by the CLI process. On disconnect it stops presenting new activity. Full findings, decision tokens and sensitive evidence remain in the original private run. No live inference or subscription profile was accessed for this increment.



Verification on Node 24.22.3 and Bun 1.4.5: frozen bun ci, node --run check (353 tests, 353 passed, zero failures or skips, 449.4 seconds for tests), strict OpenSpec validation and git diff --check passed. All seven new terminal tests passed in the full run; the actual closed stderr pipe emitted EPIPE.

## CLI boundary correction

Independent review reproduced the renderer being initialized by direct programmatic start in a real PTY. The CLI now owns terminal selection, projection, cleanup and final output. Programmatic start and resume default to the native background context; the optional observer reaches the authenticated run through a transient Chord context key. The regression uses the actual SDK, Docker and fresh caller process with terminal flags, and rejects imports of the renderer modules. It accepted and reopened with six total requests and no progress output. A separate independent real Windows PTY repeated the programmatic headless path and the six-plus-four CLI repair path successfully.

The first post-correction full run had 352 passes and two failures. Both were existing tests: the controlled subscription Repair auth resume returned a redacted exit 1, and a controlled delivery explicitly reported that Docker could not create the isolated check. The auth case passed on immediate isolated rerun; its original cause remains undetermined. All eight terminal cases passed in that full run. The final full run was repeated with lower processor parallelism.

Final Node 24.22.3 node --run check passed 354/354 (zero failures or skips, 642.5 seconds for tests) with four logical processors. Both previously failing cases and all eight new terminal cases passed.
