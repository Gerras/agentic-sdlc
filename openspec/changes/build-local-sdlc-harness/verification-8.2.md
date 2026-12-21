# Task 8.2 verification — qualify the Pi subscription route

## Native SDK boundary

The user authorized the dedicated Pi ChatGPT/Codex subscription OAuth route. The single enabled qualification selects the built-in `openai-codex/gpt-6.2-sol` model, medium effort, SSE, one total inference submission, zero provider retries and zero tools. The profile is the operator-controlled dedicated Pi subscription profile. The ordinary delivery workflow remains on its controlled-provider route until the supervised live delivery task.

The installed Pi coding-agent, Pi AI and Pi Durable packages are pinned at 1.7.0. The native APIs were inspected and probed with synthetic credentials only before the live gate.

- `ModelRuntime.create({ modelsPath: null, allowModelNetwork: false, refreshOnCreate: false })` avoids profile model composition and network catalog retrieval. The native credential snapshot initially reported subscription false. A scoped native offline `refresh({ providers: ["openai-codex"], allowNetwork: false })` produced both OAuth and subscription true, and native `getAuth` returned source OAuth. The physical catalog model supported medium effort at `https://chatgpt.com/backend-api` with API `openai-codex-responses` and no API-key handler. The native credential metadata check requires a dedicated OAuth-only profile. No credential values are inspected by application code.
- The pinned SDK [ModelRuntime](https://github.com/earendil-works/pi/blob/v1.7.0/packages/coding-agent/src/core/model-runtime.ts) owns auth, model resolution and native streaming. A synthetic fresh AgentSession with no tools reached its native payload callback with the exact model and effort. Before the native `before_agent_start` system-prompt override, the SDK appended a cwd tag and absolute path. The same probe with the override emitted only the fixed developer and user input. The production payload guard requires that exact input and denies unqualified fields, model, effort, tools and explicit auth overrides.
- The pinned [Codex Responses adapter](https://github.com/earendil-works/pi/blob/v1.7.0/packages/ai/src/api/openai-codex-responses.ts) supplies a zstd-compressed SSE POST through its native fetch option. The existing inference reservation/settlement hook now accepts the exact subscription route with maxRetries zero and one-shot body/redirect refusal. Provider usage is observed only from terminal response events; native initialized or provisional zero counts do not count. Pi's native adapter maps an in-progress status to a stop reason, so qualification additionally requires the native completed status, expected reply and observed usage.
- The pinned [native OAuth refresh](https://github.com/earendil-works/pi/blob/v1.7.0/packages/ai/src/auth/oauth/openai-codex.ts) uses the global fetch at a fixed auth endpoint and offers no per-request fetch or redirect policy. The narrow qualification lifetime guard allows only that native refresh POST with one-shot body and redirect error. Only the validated, durably reserved inference hook uses the captured native fetch for the exact inference POST. The guard is restored after native work drains. Native Pi exclusively reads and renews credentials.

The explicit no-tool command admits a separate native Pi Durable task and the existing native Budget document in one SQLite store. The native task input preserves the actual approved route and effort. Its authentication checkpoint sleeps on a native scoped retry signal until explicit resume, and the terminal outcome supplies redacted evidence. A held or spent reservation prevents another inference attempt before credential initialization, including native phase replay. The terminal projection reads the admitted route and verifies the successful receipt against the same committed budget. No alternative agent loop, OAuth client, model registry or external inference ledger is introduced.

## Offline production CLI qualification

The 15 [subscription regressions](../../../tests/pi-subscription.test.ts) passed on Node 24.22.3. They execute the ordinary CLI with synthetic isolated profiles and the real native SDK, native task, budget store and transport callback. The transparent test-only fetch preload remaps only the two fixed HTTPS URLs to a controlled loopback listener, preserving the native one-shot body and redirect setting. The independent listener counts actual HTTP arrivals before decoding. It reads only synthetic test credentials; neither the tests nor CI use the live profile.

- The native zstd SSE request decoded to precisely the fixed developer and user input, gpt-6.2-sol medium, no tools, no cwd or ambient profile context, and one synthetic OAuth request with the correct reservation identity. A genuine terminal usage event settled one submission and recorded the native normalized token counts. The report reproduced on fresh reopens even when the synthetic credential was changed to expired.
- Missing terminal usage (including provisional zero usage on response.created) and an in-progress status with reported usage did not qualify. Received HTTP 429, 421 and 404 each settled a single submission and issued no retry or fallback. HTTP 307 retained its single hold and did not reach the redirect. Two reopens preserved the original identities and counts in each case.
- Missing or API-key credentials left an actionable sleeping native checkpoint at zero submissions. A missing native catalog model was exercised through a test-only SDK catalog restriction and also waited with zero submissions. The user can restore the dedicated OAuth profile and explicitly resume. A changed supervisor effort could neither wake the original waiting route nor relabel the completed route, and no request was made on mismatch.
- An expired synthetic OAuth credential invoked the native refresh POST. The controlled 401 or 307 response left a reauthentication checkpoint with one refresh arrival, no second hop and zero inference submissions. After installing a fresh synthetic OAuth credential, the matching native retry signal released one original run, leading to exactly one inference POST. Configured ambient API keys and conflicting profile model configuration did not substitute another route.
- Hard kill and graceful close after observed inference receipt preserved the same uncertain reservation on two fresh resumes, including after the synthetic credential was made expired. There were no additional inference or refresh arrivals.
- Subscription qualification cannot interpret an ordinary delivery UUID, nor can the ordinary delivery resume command interpret a qualification UUID. The existing passed budget cases remain part of the normal suite. Both original CLI usage lines remain, and the 8.1 pilot scenario still fails solely for the missing worked resume example.

## Authorized live qualification

The coordinator authorized one live no-tool start after all 15 offline cases passed. On 2026-12-21 the command below ran against the dedicated operator profile with no test preload or route overrides.

```powershell
node --run start -- --qualify-subscription --state-dir <external-state-directory>
```

Fixed developer input: `You are performing a connectivity qualification. Reply briefly.` Fixed user input: `Reply with the word READY.` No repository data was sent. The native SDK obtained the subscription OAuth authorization and the qualified turn completed with the expected reply, no tools and genuine provider usage. The report was qualified, exit 0. The staged source tree used for the qualification and subsequent verification was `65498303ab3fb459777e2d4035562d0ef5721260` based on main `4d30addfd42f771c0c4f895277090023602c32b8` (before adding this verification record and closing the task).

| Evidence | Observed live result |
| --- | --- |
| Provider / API | openai-codex / openai-codex-responses |
| Credential mode | Native subscription OAuth |
| Model / effort | gpt-6.2-sol / medium |
| Transport / endpoint | SSE / https://chatgpt.com/backend-api/codex/responses |
| Native SDK | 1.7.0 |
| Run UUID | bc9d77e3-e052-456f-b28b-52c3fda1cf2f |
| Native invocation | 3d7ec53f-b3c5-4f12-b7e9-8377daf28e41 |
| Native session | 01a29afc-6350-737a-af3b-9f1030679677 |
| Submission identity | ac1ccaf7-977e-43dd-aa04-32de40aafae4 |
| Maximum / settled / held / remaining | 1 / 1 / 0 / 0 |
| Observed HTTP / response count | 200 / 1 |
| Observed input / output / cache read / cache write / total tokens | 26 / 5 / 0 / 0 / 31 |

Two separate fresh terminal CLI reopens returned the same qualified report with the same run, session, invocation, send and usage counts and byte-identical report SHA-256 `5cb1197d38941f6c26c3bb30f10422c027981a499e6cde336b6f789d99cbecc0`. Native terminal replay bypasses task scheduling and credential initialization, and the one submission ceiling remains exhausted. No new live run or retry was made. The raw provider response, personal paths, credentials and tokens are excluded from this record.

This qualifies only the one no-tool subscription turn and its measured boundaries. The controlled endpoint regressions establish physical arrival counts and cancellation/retry behavior; the live result observes the actual native successful response and settled reservation. Task 8.3 remains open for the separately authorized supervised pilot delivery.

## Repository verification

- Frozen Bun 1.4.5 install passed.
- Strict OpenSpec validation for both active changes passed.
- Final targeted tests passed 15/15 with no failures or skips (54.9 seconds).
- Full Node 24.22.3 node --run check passed formatting, lint, typecheck and all 332 tests (zero failures, cancellations or skips, 513.9 seconds).
- git diff --check and staged diff check passed. Existing CRLF check/formatter inputs were normalized to committed LF bytes locally, with no additional tracked changes.
