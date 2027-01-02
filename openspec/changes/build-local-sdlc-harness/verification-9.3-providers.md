# Provider setup in 9.3

## Model and credential selection

The first hosted choices are xAI Grok 4.3 and OpenAI GPT-5.4 mini. Both use Pi 1.7.0's physical Responses models and API-key billing. The supervised subscription profile remains separate. More catalog entries require their own transport evidence.

An offline probe on Node 24.22.3 confirmed both providers request a secret through Pi's API key login. The application test `pi-hosted-model` passed with synthetic credentials. It exercised the missing key, command and environment references, mismatched provider and alternate endpoint. A qualified key resolved even with an unusable model override file. Selection alone enables no CLI dispatch.

## Admission and resume

Model resolution now lives in `pi-model.ts`. The ordinary environment-configured route continues to require loopback. An API-key start requires an external operator profile and the digest of the model shown for approval. Explicit activation of an open run verifies the original stored key is available before lifting a pause or consuming a decision. Report inspection, cancellation and replay of completed work bypass this check.

The focused routing test also rejected a hosted start without a confirmed digest and blocked a missing credential before activation. No HTTP requests were made.

## Native Responses transport

Two controlled Plans used real Pi sessions, native read tools and Pi Durable with synthetic credentials. Each observed exactly two distinct reservations, two settled POSTs, 50 reported tokens and zero remaining submissions. The fixture checked the exact host, key, model, tool, redirect mode and non-storage flag at the final fetch. No network connection was made.

The transport rejects private host paths before reserving a submission. Hosted roles use the same scoped tools, isolated worker, check summaries and per-request budget accounting as delivery. Ambient organization and project headers are removed from the outgoing request. The interactive authorization screen follows separately.

## First use and reuse

After task selection, the installed command uses Pi's native terminal input, ModelRuntime login and operator settings. No secrets are rendered or copied into settings. Cancel is the default for a new paid start. A resumed run stays on its original model.

The 13 focused picker, history, provider and CLI cases passed on Node 24.22.3. A disposable home and blocked network exercised Escape, pasted synthetic keys, saving and changing providers across repositories and cancelling before spend. Supported hosted choices in this increment use paid API keys. General subscription access and provider-specific OAuth setup remain open. No real credentials or live calls were used.

## Delivery through the confirmed picker

Both installed-command provider tests passed with a disposable home and an in-process synthetic Responses transport. The two deliveries used separate adopters and the real Plan, edit, independent check and fresh Review paths. Each finished with six settled requests, 150 observed tokens and no holds. Both exported a patch without changing the adopter or disclosing the marker in the terminal or report. The fixture checks the provider, endpoint, credential selection and send ID on every request. This does not qualify an actual provider account.
