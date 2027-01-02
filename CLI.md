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

Bare `start` begins by inspecting the Git commit at HEAD without contacting a model or modifying the working tree. It looks for a committed `openspec/config.yaml` or `config.yml`. When there are several roots, run it inside the relevant subproject. Redirect stdout for the change list as JSON.

In an interactive terminal, use the arrow keys and Enter to inspect a change. Escape closes the picker. Selecting a change shows task eligibility and dependencies or tells you which planning inputs are missing. It grants no permission to edit.

The change view includes prior runs in start order. It labels the most recently started run and shows report references relative to the state directory. The installed picker uses `~/.agentic-sdlc/runs` by default. Set `AGENTIC_SDLC_STATE_DIR` to a private absolute directory outside the project to see runs created with that `--state-dir`. Select a **Report** row to inspect a compact summary directly from Pi Durable, even without a model configured. Inspection never resumes a run or rewrites its report and patches.

For explicit task inspection run the second command at the Git root. Substitute your change name and add `--spec-root apps/store/openspec` for a nested root. The [task mapping and check requirements](v2/README.md#run-the-delivery-workflow) apply. Explicit options go to the existing Pi workflow. The local model route uses a controlled loopback endpoint. The older Codex subscription command remains restricted to the supervised pilot. The ordinary picker uses the separate Sign in with ChatGPT flow.

## Describe a bug or feature

1. In the project, run `agentic-sdlc start` and select **Describe a new change**. For example, type “Negative values look wrong. Can you fix this?” If there is no OpenSpec root, choose **Set up privately** to keep setup outside the checkout.
2. Check the model, billing and budget. For a hosted model, your description and the committed files Pi reads can leave your machine. Keep private data out of the request. Select **Plan** to proceed or **Cancel** to leave without model usage. Planning defaults to 14 submissions across all turns.
3. The terminal wraps the full question to fit its width. If Pi asks for an example, choose **Answer** and describe what you saw and what you expected. For example, “I see `-$0.00` when the amount rounds to zero. Show `$0.00`. Keep genuine negatives and leave missing amounts blank.”
4. Inspect the proposed steps, cited files, risk and regression check. Choose **Revise** to send feedback, or **Save and exit**. Escape also leaves the saved turn intact. Reopen it with `agentic-sdlc start --continue-request RUN_ID` from the same repository.
5. For a small bug in one standalone JS or TS export, inspect the proposed function calls and expected values. If they are absent or incorrect, choose **Revise**. Ask for the affected export, a failing case and the cases to preserve. Use `{"negativeZero":true}` for a signed-zero argument. Review the private `tasks.md` for any shortened details.
6. With the [pinned Docker image](v2/README.md#run-the-delivery-workflow) available, choose **Review implementation**, verify the model and remaining budget, then choose **Approve and implement**. Cancel is the default. This preview supports one low or medium risk source module without a configured harness profile. The module must load under Node 24 in the isolated repository without installing dependencies. Use the existing mapped change route for configured checks.
7. Review the printed patch and report under the external state directory. Only the isolated copy is edited. Implementation requires a confirmed assertion failure on the original commit. A passing or inconclusive check, altered draft or different commit blocks it. A Repair needs its own decision. Reopening an approval and retrieving delivery reuses the original run.

Pi works on the selected commit. Local edits are invisible to the planner. File filters exclude hidden paths and some common sensitive filenames, but ordinary tracked source may still contain secrets. Only use a provider approved for that source. The full proposal, design, specs and tasks are saved under the printed path relative to the private state directory. Saving a proposal registers no check and starts no implementation. Keep state private, including prompts, answers and model output.

For an unattended request, configure the loopback model described below and capture stdout as private JSON. Add `--private-setup` if the project has no OpenSpec root. Use the returned run ID and current token to answer a question or revise a draft. Arguments can appear in shell history.

```sh
agentic-sdlc start --request "Negative values look wrong" --request-key signed-zero --max-submissions 14
agentic-sdlc start --continue-request RUN_ID --turn TURN_TOKEN --answer "A tiny negative amount displays a minus sign at zero cents."
```

After checking the current steps, exact write scope and proposed function examples, a loopback operator can run `agentic-sdlc start --continue-request RUN_ID --turn TURN_TOKEN --approve`. This can spend the remaining approved submissions. The controller requires a failing regression on the pinned commit before delivery in an isolated checkout. Repeating the same approval retrieves its original delivery. A different revision or an edited draft requires a new request.

Use a fresh request key for a different report. Repeating an identical start key retrieves the same run. Inspection with only `--continue-request RUN_ID` never submits an answer.

## Run one eligible task

For delivery, prepare Linux Docker and the [pinned check image](v2/README.md#run-the-delivery-workflow). For a local model, set `AGENTIC_SDLC_PI_PROFILE` to the absolute path of a trusted Pi profile outside the adopting repository. Set `AGENTIC_SDLC_PI_MODEL` to its `provider/model` entry for a local OpenAI-compatible server at `http://127.0.0.1:<port>/v1`. Keep `models.json` and any `auth.json` as ordinary private files. Leave both unset to use the hosted picker.

For **ChatGPT plan usage**, select **Sign in with ChatGPT**. Open the printed OpenAI link yourself and authorize plan access. If the callback cannot complete, paste the final redirect URL only into Pi’s hidden terminal prompt. Keep both URLs private. Pi lists the supported models visible to your account. Pick one, then verify **ChatGPT plan** on the confirmation screen. Plan limits apply. A missing login, failed refresh or unavailable model stops the request. The command cannot switch that run to an API key. Pi uses its own login and never reads your Codex credentials.

For **paid API access**, choose an OpenAI or xAI entry marked **API key**. Enter its key at the hidden prompt. The provider bills that API account separately.

Pi remembers the selected model outside the project in `~/.agentic-sdlc/pi`. Protect that directory, including the separate ChatGPT and API key credentials. Select **Change model or key** at confirmation to switch providers for a new run or reconnect the selected login. Cancel leaves the saved settings in place without sending a model request. Resume retains the original model and billing mode.

1. Run `agentic-sdlc start` in your project. Choose a change and an eligible task.
2. Check the commit, task, model and submission limit. The default is **Cancel**. Select **Start** and press Enter to authorize delivery. This uses the existing 64-submission limit for a single task. For local delivery you can use explicit options for a lower limit.
3. Watch Pi plan, edit the isolated checkout, check the candidate and review it. Press `p` to pause, Ctrl+X to cancel or Ctrl+C to close.
4. Inspect the private report and candidate patch under the displayed run UUID in the state directory. The command leaves your working tree untouched. Acceptance covers only the selected task.

## Resume a paused task

Run `agentic-sdlc start` again and choose the same change. Select its **Report** row, even if another run is newer. A local paused run with the original profile and model offers **Resume** after displaying the summary. Check the original commit, UUID, remaining submissions and held requests. Cancel is the default.

Resume continues from the saved checkpoint. It keeps the original budget and start order. Any pending approval still needs its own decision. Use the explicit resume and decision commands in `agentic-sdlc start --help` for other waiting states.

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
