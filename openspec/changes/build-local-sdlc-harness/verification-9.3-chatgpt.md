# ChatGPT plan access in 9.3

## Native provider and billing

Pi 1.7 includes [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source) in the standard OpenAI provider. This uses the public [Responses API and account model catalog](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference). The supervised Codex pilot keeps its own route. The operator must grant plan access. Existing Codex login files are never imported.

A disposable native probe confirmed that the standard provider has both OAuth and API key authentication. Re-registering that provider with only its existing subscription OAuth method disabled the ambient key path. Pi handles login, credential writes and refresh. The harness restricts the token exchange to its public endpoint, checks the credential mode and direct-use grant, and intersects the account list with supported physical models.

Two offline tests passed on Node 24.22.3. Synthetic markers covered an ambient API key, a paid profile, missing or malformed plan credentials, a changed outbound bearer and filtered model visibility. The expired fixture refused a redirected refresh and then accepted a clean synthetic renewal. No real account or model was contacted.

## Route binding and the ordinary role loop

The approved OpenAI plan models are GPT-6.2 Sol and GPT-5.4, subject to the signed-in account's visible model list. Paid OpenAI and xAI selections keep their earlier IDs and digests. The subscription digest explicitly includes plan billing. Approval, revision, resume and role activation require the original selection, and each outbound plan request must carry the current OAuth bearer before a submission is reserved.

Investigation of a failed controlled Plan showed that Pi places tools in an initial developer declaration on GPT-6.2 Sol. The existing payload validation now accepts that native shape when the physical model supports it and checks the exact tool names. The old key test's synchronous exception assertion was changed to await the now asynchronous access guard. All five focused cases passed. Four simulated model selections made two distinct metered requests each, with a native read and zero unused allowance. No remote inference took place.

## Installed command

The terminal offers Sign in with ChatGPT separately from paid key entry. Pi's native login manages registration, state, callback, token exchange and refresh. Its trusted settings supply a stable installation ID. The operator opens the sign-in link and only Pi receives the hidden redirect. Escape cancels and no browser is launched. Role dispatch and the final confirmation use the original named selection.

The controlled first-use rehearsal reached the ChatGPT plan confirmation, cancelled without inference and remembered the selection in a second project. Five other command and request prompt tests passed. The next test change retains that rehearsal. Account access and model availability still require separate, explicitly authorized live qualification.

## Login cancellation and reuse

The retained CLI test uses an isolated home, a system-assigned loopback port in the fixture and fully simulated token and model-list responses. The native prompt consumed the synthetic redirect without printing it. A separately cancelled login left no usable plan credential. A second repository used the original choice with an ambient API key present. The fixture rejects unexpected network requests.

## Controlled draft through delivery

In a disposable repository without OpenSpec, a Canadian cents example exposed negative zero. The saved draft used two simulated submissions. After the default model changed, substituting a paid credential for the original subscription failed with the count still at two. Restoring the original synthetic subscription allowed explicit approval, isolated Docker examples, implementation and independent Review at eight total. Reopening returned the same patch without another request. The checkout stayed clean. The first replay test sent an extra Down key on a shorter menu. Correcting the input made it select the recorded patch and the test now checks its path.

On the combined stack, Node 24.22.3 passed all 315 tests under Linux. The isolated Bun install passed 11 command cases. Strict OpenSpec validation passed 3/3. There were no failed, skipped or cancelled tests in the final runs. The first installed rehearsal passed only 2/11 because the disposable terminal preload matched the compiled filename but missed Bun's executable symlink. Resolving that path in the external test copy restored the simulated terminal. The installed package was unchanged.

The Windows preview's files and checksums were verified without running its launcher. No real account, live inference or external project was used. Subscription eligibility and live provider behavior still require operator approval to verify. Task 9.3 remains open.
