# Pi-first Agentic SDLC harness

Task 6.1 delivers one approved OpenSpec task with native Pi 1.7.0 implementer and reviewer sessions. The trusted start command admits the task, creates an isolated checkout of a Git commit, runs its named check in a read-only Linux container and accepts the candidate only when the check and fresh review cover its exact digest.

## Run task 6.1

Use Node 24.22.3, Bun 1.4.5, Git and local Linux Docker. From the harness repository, install and build with these commands.

```sh
bun ci
docker pull node@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
node --run build
```

Set `AGENTIC_SDLC_PI_PROFILE` to an operator-controlled Pi profile directory containing `models.json` and `AGENTIC_SDLC_PI_MODEL` to its `provider/model` selection. Task 6.1 enables the qualification route using an OpenAI-compatible loopback endpoint at `http://127.0.0.1:<port>/v1`. Use the native Pi model configuration format. The [controlled provider fixture](../tests/fixtures/pi-start.ts) shows a working configuration.

```sh
node --run start -- --project /path/to/project --change approved-change --revision HEAD --state-dir /path/to/run-state
```

Starting the approved change authorizes its single outstanding task. The selected commit must contain its stock OpenSpec planning artifacts, `harness-tasks` mapping, satisfied dependencies, write scope and one named check in `openspec/harness.json`. A check declaration can use this shape.

```json
{
  "checks": ["quantity"],
  "checkProfiles": {
    "quantity": {
      "file": "checks/quantity.test.mjs",
      "tests": 1
    }
  }
}
```

The check file is protected from candidate edits. Pi file paths with ambiguous normalization and patches that cannot be represented byte-for-byte as UTF-8 fail closed. The candidate checkout, JSON report and exportable patch are kept under a unique run directory outside the source repository. Check and review failures return an unverified report and a nonzero exit code. Acceptance leaves shared OpenSpec task completion and integration for the operator.

The normal `node --run check` includes the production-command qualification with a real Docker check and controlled model provider. See the [active tasks](../openspec/changes/build-local-sdlc-harness/tasks.md) and [architecture decision](../openspec/changes/build-local-sdlc-harness/design.md) for repair, workflow persistence, broader isolation qualification and live inference milestones.
