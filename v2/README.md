# Pi-first Agentic SDLC harness

Task 6.2 delivers one approved OpenSpec task with fresh native Pi 1.7.0 Plan, Implement and independent Review sessions. The trusted start command creates an isolated checkout of a Git commit and validates the Plan against the approved task mapping. Each named check runs in a read-only Linux container, and the reviewer receives the actual candidate diff, digest and observed check evidence.

## Run the delivery workflow

Use Node 24.22.3, Bun 1.4.5, Git and local Linux Docker. From the harness repository, install and build with these commands.

```sh
bun ci
docker pull node@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
node --run build
```

Set `AGENTIC_SDLC_PI_PROFILE` to an operator-controlled Pi profile directory containing `models.json` and `AGENTIC_SDLC_PI_MODEL` to its `provider/model` selection. This qualification route uses an OpenAI-compatible loopback endpoint at `http://127.0.0.1:<port>/v1`. Use the native Pi model configuration format. The [controlled provider fixture](../tests/fixtures/pi-start.ts) shows a working configuration.

```sh
node --run start -- --project /path/to/project --change approved-change --revision HEAD --state-dir /path/to/run-state
```

Starting the approved change authorizes its single outstanding task. The selected commit must contain its stock OpenSpec planning artifacts, `harness-tasks` mapping, satisfied dependencies, write scope and distinct named checks in `openspec/harness.json`. Each mapped check needs a committed test file and expected test count. The supported check phases are `pre-review` (the default) and `acceptance`. At least one check must be pre-review.

```json
{
  "checks": ["unit", "acceptance"],
  "checkProfiles": {
    "unit": {
      "file": "checks/unit.test.mjs",
      "tests": 1,
      "phase": "pre-review"
    },
    "acceptance": {
      "file": "checks/acceptance.test.mjs",
      "tests": 1,
      "phase": "acceptance"
    }
  }
}
```

Every mapped check profile is validated before Plan dispatch, and every mapped check file is protected from candidate edits. The first candidate must pass the pre-review checks. If an independent reviewer approves it, the remaining acceptance checks must pass on the same unchanged digest. If the reviewer requests changes with a valid finding, the workflow charges one repair allowance and restores the exact reviewed candidate into a separate checkout. A fresh Repair receives the accepted Plan, that candidate and its finding. The repaired candidate must pass every mapped check and receive a fresh independent approval before acceptance. Invalid or exhausted review results and failed checks leave the run unverified.

The unique run directory outside the source repository contains the JSON report, first candidate checkout and `candidate-a.patch`, plus the repaired checkout and `candidate-b.patch` when applicable. The report retains the accepted Plan, per-attempt candidate digests, tree IDs, patches, native role receipts, check evidence, review findings and their originating invocation identities. Its `patchPath` identifies the last sealed attempt. Pi file paths with ambiguous normalization and patches that cannot be represented byte-for-byte as UTF-8 fail closed. Acceptance leaves shared OpenSpec task completion and integration for the operator.

The normal `node --run check` includes the production-command qualification with real Docker checks and a controlled model provider. See the [active tasks](../openspec/changes/build-local-sdlc-harness/tasks.md) and [architecture decision](../openspec/changes/build-local-sdlc-harness/design.md) for workflow persistence, expanded isolation qualification and live inference milestones.
