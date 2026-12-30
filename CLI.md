# Try the local CLI

With Node 24 and Bun 1.4.5, run `bun ci` and `node --run build` in the trusted harness checkout. Its package command points to `dist/v2/command.js`. Use an isolated development shell with that command linked, or run `node /absolute/path/to/agentic-sdlc/dist/v2/command.js start` from an adopting project.

```sh
agentic-sdlc start
agentic-sdlc start --list-tasks --change fix-quantity
agentic-sdlc start --help
```

Bare `start` reads the Git commit at HEAD without contacting a model or modifying the working tree. It looks for a committed `openspec/config.yaml` or `config.yml`. When there are several roots, run it inside the relevant subproject. Redirect stdout for the change list as JSON.

In an interactive terminal, use the arrow keys and Enter to inspect a change. Escape closes the picker. Selecting a change shows task eligibility and dependencies or tells you which planning inputs are missing. It grants no permission to edit.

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
