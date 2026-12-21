# Task 8.1 verification — prepare the first pilot

## Approved pilot

The active [add-resume-help-example](../add-resume-help-example/proposal.md) change has four stock spec-driven artifacts and one outstanding task, 1.1. Its mapped scenario is `cli-help#Worked%20resume%20command/Worked%20resume%20example` and the only writable path is `v2/cli.ts`. The named pre-review check `resume-help` specifies exactly one registered test in the protected [scenario file](../add-resume-help-example/resume-help.test.mjs). The check profile is in [harness.json](../../harness.json). The change, its mappings, the check profile and file, and the supervisor are outside the pilot write scope.

The future pilot will add the standalone command below to the existing help.

```sh
node --run start -- --resume 123e4567-e89b-42d3-a456-426614174000 --state-dir ./run-state
```

The pilot task remains open. No production source was edited, no live inference ran, and no subscription credentials were used.

## Qualification of the prepared Git base

From the repository root after the normal build/test compilation, run the explicit qualification against a committed preparation revision with the pilot task still open and the help example absent.

```powershell
$env:PI_PILOT_BASE = "<prepared Git commit SHA>"
node --test .test-build/tests/pi-pilot-intake.qualify.js
```

The [qualification](../../../tests/pi-pilot-intake.qualify.ts) clones the entire selected Git tree into a disposable directory, exercises the ordinary supervisor command with the prototype dispatcher disabled, observes actual HTTP arrivals and reopens Pi Durable's native store. It also runs the protected scenario under the existing Docker runner independently of the Plan-only workflow. The explicitly red-base qualification is separate from the normal green test glob so it can still be used with the historical preparation revision once the example is delivered.

On Windows Node 24.22.3, the qualification passed (one qualification test, 20.1 seconds) on temporary local snapshot `d5d2f3f1f47e19fb534a0383218b9d4585c1bafa`, tree `b03990452ebe92cc04a9152a3f2e90ceb13040a5` based on origin/main `0da6ab5d69e0cd976edb3e149981b5336adcb450`. The snapshot is the staged pilot inputs prior to adding this verification record. The CLI source blob was identical to main (`4f41e6ddb614076d153b554f05ea6a1538f18c53`), and the protected check blob was `40830b9fe8394bd81467ec6cdd220e3da0423eb9`. The existing .gitattributes pins TypeScript and JSON to LF. The supervisor clones with core.autocrlf=false and the no-Git check snapshot reproduced the exact candidate digest.

Observed native run `aa74e0e4-1b7f-4595-bcfe-163e9631619a`:

- Stock OpenSpec intake was ready with exactly one runnable task (1.1), no prerequisites, the expected named check, scenario and file scope. The ordinary CLI selected the same task and recomputed the governing requirements digest `da4514d4b9b2caac3d2de8a2d847b430faada5a6bed5f9d04d0afd5f72752245`.
- An unqualified synthetic local profile using the localhost alias was refused by the existing model initialization policy before Run admission, with zero endpoint arrivals. Both profiles used synthetic credentials and the controlled loopback endpoint only.
- The allowed controlled profile dispatched a native Pi coding-agent 1.7.0 Plan. It received two actual, independently counted POSTs, with a successful native read of v2/cli.ts and a separate returned Plan. Both reservations settled against the same Plan invocation and native session; both exhausted the admitted maximum of two. The accepted Plan, invocation `512de732-1ad6-4bc0-b6cc-3dd508bf2472`, digest `2168e622d27b14f610f86d23fcb0ad2b50c1261bff8b261688015bd9aba35a46`, retained exactly the approved task mapping.
- The next role's inference gate refused admission. There were zero Implement POSTs, no candidate edit, no sealed attempts, no patch and no check launch. The derived report was budget_blocked. Reopening the native Durable 1.7.0 SQLite document with a model-free registry recovered the same Plan, mapped requirements, check definitions, protected paths and reservations. Fresh CLI resume returned the same report with no additional POST. Both the adopting and candidate Git checkouts remained clean with original digest `d18a7f56fffce3646fbe505c85e1263ed8ff55de521d3f6d8ecc966a830f83bc`.
- No native SDK or Durable capability gap needed custom runtime code. The existing Plan binding, role tooling, inference admission, native document and check runner established the guarantees.

## Independent red scenario

The existing pinned isolated check runner used Docker 29.10.1 client and server and image `node@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f`, daemon image ID `sha256:223d29a9310af711a8ce0f8c735f6388794920047b3e6f61aed2edf8ef0f08cf`. The production inspector established the required networkless, read-only profile, unprivileged UID, pinned Node 24.23.0 environment, fixed reporter and sole sealed source mount. The check executes the actual CLI entry module via Node 24 type stripping, avoiding dependency installation and generated files in the isolated check.

The native exit was 1. TAP and the supervisor-owned observations reported one registered test failure, zero passes, zero skips/todos/cancellations, and unsuccessful file and global summaries. The specific assertion was `Missing worked resume example`; both existing usage lines passed their assertions. The input digest remained identical and the owned container was reconciled. Separately the built public `node --run start -- --help` exited 0 and emitted both existing usage lines with no worked command.

This establishes the expected red baseline independently of the future Pi-produced patch. Task 8.3 will need the green isolated check, a fresh independent reviewer, the full Node 24 repository check, and the developer's disposition of the live patch.

## Repository verification

- Frozen Bun 1.4.5 install passed.
- Strict OpenSpec validation for both active changes passed.
- Node 24.22.3 node --run check passed formatting, lint, typecheck and all 317 tests (zero failures, cancellations or skips, 524.7 seconds). The intentionally red scenario is outside the normal test glob.
- git diff --check and staged diff check passed. The Windows worktree needed existing CRLF check/formatter inputs normalized to committed LF bytes, with no tracked changes to those files.
