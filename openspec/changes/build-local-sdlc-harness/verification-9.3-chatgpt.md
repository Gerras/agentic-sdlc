# ChatGPT plan access in 9.3

## Native provider and billing

Pi 1.7 includes [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source) in the standard OpenAI provider. This uses the public [Responses API and account model catalog](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference). The supervised Codex pilot keeps its own route. The operator must grant plan access. Existing Codex login files are never imported.

A disposable native probe confirmed that the standard provider has both OAuth and API key authentication. Re-registering that provider with only its existing subscription OAuth method disabled the ambient key path. Pi handles login, credential writes and refresh. The harness restricts the token exchange to its public endpoint, checks the credential mode and direct-use grant, and intersects the account list with supported physical models.

Two offline tests passed on Node 24.22.3. Synthetic markers covered an ambient API key, a paid profile, missing or malformed plan credentials, a changed outbound bearer and filtered model visibility. The expired fixture refused a redirected refresh and then accepted a clean synthetic renewal. No real account or model was contacted.
