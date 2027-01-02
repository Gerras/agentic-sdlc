# Try the local CLI

## Install from a trusted checkout

Use Node 24.22.3, Bun 1.4.5 and Git. From a clean harness checkout, build and install the local archive. This keeps the build and its dependencies outside the repository you want Pi to work on.

```sh
bun ci
node --run build
bun pm pack --destination ..
bun add --global ../agentic-sdlc-0.0.0-dev.tgz
agentic-sdlc start --help
```

The package is private. The install uses Bun’s global bin directory, which must be on your PATH. The archive contains the compiled code and CLI guides. Build from a fresh checkout when upgrading so removed modules cannot remain in `dist`.

## Inspect a project

In an adopting Git repository, run the following commands. Inspection needs neither a model nor Docker.

```sh
agentic-sdlc start
agentic-sdlc start --list-tasks --change fix-quantity
agentic-sdlc start --help
```

Bare `start` reads the Git commit at HEAD without contacting a model or modifying the working tree. It looks for a committed `openspec/config.yaml` or `config.yml`. When there are several roots, run it inside the relevant subproject. Redirect stdout for the change list as JSON.

In an interactive terminal, use the arrow keys and Enter to inspect a change. Escape closes the picker. Selecting a change shows task eligibility and dependencies or tells you which planning inputs are missing. It grants no permission to edit.

The change view includes prior runs in start order. It labels the most recently started run and shows report references relative to the state directory. The installed picker uses `~/.agentic-sdlc/runs` by default. Set `AGENTIC_SDLC_STATE_DIR` to a private absolute directory outside the project to see runs created with that `--state-dir`. Opening the view never resumes a run.

For explicit task inspection run the second command at the Git root. Substitute your change name and add `--spec-root apps/store/openspec` for a nested root. The [task mapping and check requirements](v2/README.md#run-the-delivery-workflow) apply. Explicit options go to the existing Pi workflow. The local model route uses a controlled loopback endpoint. Subscription delivery remains restricted to the supervised pilot.

## Save a Plan before deciding to run it

Inspection needs no Pi profile. Planning makes model requests. For a mapped low- or medium-risk task, configure the local profile and model as described in the [workflow guide](v2/README.md#run-the-delivery-workflow). Run this from the adopting Git root with a private state directory outside the repository.

```sh
agentic-sdlc start --change fix-quantity --task 1.1 --workflow plan --state-dir ../run-state --max-submissions 14
```

When the status is `planned`, inspect the steps, scope and checks in `../run-state/<run UUID>/report.json`. No writer has run. To authorize implementation in an isolated checkout, substitute that UUID for `PLAN_RUN_ID` and keep the original project, commit, task, model and limit.

```sh
agentic-sdlc start --change fix-quantity --task 1.1 --from-plan PLAN_RUN_ID --state-dir ../run-state --max-submissions 14
```

Delivery gets its own run ID and reuses the recorded Pi Durable Plan. The original planning requests count against the 14 submissions in this example. Review the resulting patch before integrating it.
