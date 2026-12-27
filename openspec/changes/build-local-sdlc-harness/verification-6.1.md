# Task 6.1 verification

## Production path

Starting from merge commit `9a9d6f00a88ddad97e6addd6d1fe745968057fa2`, the built public `node --run start -- ...` command enters [v2](../../../v2/README.md). It uses the pinned `@earendil-works/pi-coding-agent@1.7.0` SDK, the existing stock OpenSpec intake and mapping logic, a Git checkout of the approved commit, and native Pi read, edit and write tool definitions. File content operations execute in a separate Node candidate worker whose permissions and write grants are supplied by the trusted caller.

The [production-command tests](../../../tests/pi-start.test.ts) use a [controlled OpenAI-compatible streaming provider](../../../tests/fixtures/pi-provider.ts) over loopback HTTP. Git, OpenSpec, Pi sessions and tool calls, the worker, the Docker check and acceptance code execute for real. The [command fixture](../../../tests/fixtures/pi-start.ts) creates a committed change with one mapped task and one protected Node test. The check receipt and reviewer input carry the sealed candidate's SHA-256 digest. The receipt records the actual Git tree, binary-capable patch and patch digest, check exit and TAP, role models and tool events, reviewer prompt and decision.

The test suite exercises the following outcomes.

| Scenario | Expected evidence |
| --- | --- |
| Default production start | Native edit, independent Docker check with one executed passing test, fresh reviewer with a successful candidate read and matching digest approval, accepted status, zero repairs, source checkout unchanged, applicable export patch. |
| Prototype dispatcher disabled | Same production command and evidence. The [test module hook](https://github.com/Gerras/agentic-sdlc/blob/aab4ad3d935ccaf92a9241dfc5d6944c45ecb283/tests/fixtures/pi-disable.ts) rejects prototype dispatcher imports. |
| Pi SDK unavailable | Import failure reported before any role sends a model request. |
| Configured Pi model unavailable | Real SDK model lookup fails before any role sends a model request. |
| Wrong approval digest | A passing check and approval of another digest leave the run unverified. |
| Reviewer rejection | A passing check and `changes_requested` leave the run unverified. |
| Failed check | The named independent check executes and fails. Reviewer approval for the current digest still leaves the run unverified. |
| Unscoped native tool | The pinned SDK reads a synthetic file outside its configured cwd. The scoped production cases deny a protected write and an outside-candidate reviewer read while permitting their legitimate operations. |

## Observed SDK boundary

The executable pinned-API probe creates a candidate directory and a synthetic sentinel file beside it, then calls `createReadTool(candidate).execute("outside-probe", { path: outside })`. Pi 1.7.0 returns the outside sentinel. Its cwd is a path-resolution base. Pi's native factories accept pluggable file operations, so v2 delegates content reads and writes to the scoped worker and supplies only the read tool to the reviewer. The production provider requests a prohibited protected check write and a prohibited read of a synthetic provider configuration outside the candidate. Both calls return errors, and the allowed edit and reviewer read succeed. Full filesystem/process and credential-boundary qualification remains part of 7.3.

TypeScript 6 reported TS1543 in the SDK's transitive Pi AI model declaration JSON imports and missing web platform types in the GenAI declaration files. The project keeps its strict source type checks and enables `skipLibCheck` for dependency declarations. Native `defineTool` supplies the SDK's heterogeneous custom tool definition types.

## Results

Verified on Windows using Node 24.22.3, Bun 1.4.5, Pi coding-agent 1.7.0, OpenSpec 2.2.0 and Docker Engine 29.10.1 (Linux/amd64). The pinned check image contains Node 24.23.0.

- `bun ci` passed with the frozen lockfile.
- `node --run check` passed formatting, lint, strict source typechecking, production build and all 244 compiled tests, including the eight task 6.1 qualification cases. Zero failures, skips, cancellations or todos. Test execution took 210.98 seconds. The 13 existing nonblocking file-length warnings remained.
- Strict OpenSpec change validation passed.
- The initial full suite had two intermittent reviewer completion failures. The affected cases passed independently. The controlled HTTP provider now closes each streaming connection and the role error includes Pi's observed stop reason.
- A subsequent run exposed a Windows system-wide Git FSMonitor hang in a disposable Pi fixture and an unrelated prototype subprocess timeout. The new fixture disables FSMonitor, pins its checkout settings and bounds Git operations. The final full check ran with the launching PowerShell process restricted to six CPUs to reduce test-process contention.

The implementation reports a zero-repair accepted candidate and exports its patch. Task 6.2 retains the Plan and repair-loop work, with persistence and expanded isolation and provider qualification governed by their later tasks.

## PR 46 review corrections

The [production-command regressions](../../../tests/pi-start.test.ts) cover all three review findings.

- An operator's disposable alternate index is populated at a newer revision with an unrelated staged marker. The run selects the earlier approved commit, accepts the candidate with its own index and preserves the alternate index byte-for-byte. Every candidate Git subprocess receives a platform-value allowlist and supervisor-owned Git settings, excluding inherited Git repository, index, worktree and configuration variables.
- A Latin-1 comment containing byte `0xe9` on the edited line reproduces a Git patch with invalid UTF-8. The supervisor captures the raw patch bytes, requires a byte-exact UTF-8 round trip for review and text export, and hashes the original bytes. The invalid patch stops before review or acceptance. Accepted UTF-8 patch files are checked against the reported patch digest and Git's apply check.
- A host-owned Pi `tool_call` handler independently preflights the requested path in the isolated worker before native Pi read resolution or edit/write mutation-queue registration. It rejects ambiguous argument normalization and passes an admitted fixed relative path to Pi. The worker checks exact existence for reads using the same F_OK access as Pi's first lookup, so quoted and accented candidate roots remain usable. In the 6.1 execution profile the native edit/write tools can edit or create regular files, the candidate starts without symlinks, and the independent check mounts it read-only. These granted effects cannot remove the exact file between preflight and Pi's lookup. Concurrent external changes and stale-worker ownership remain part of the 7.3 qualification.
- The [metadata observer](../../../tests/fixtures/pi-metadata-probe.ts) traces real host filesystem access, realpath, stat and lstat APIs for synthetic outside paths. Its positive control confirms observation of actual access and realpath calls. The production model requests denied direct and Pi-normalization-aliased read, edit and write calls with a candidate root containing both an apostrophe and an accented character. The native hook blocks each before host metadata access. The approved edit, new-file write and reviewer read succeed, and the outside files remain intact. Worker operations still enforce every access independently.

The correction tests passed with the full `node --run check` on Node 24.22.3, with 247 tests, zero failures, skips, cancellations or todos (244.05 seconds). All eleven Pi qualification cases passed. As in the initial qualification, the local check process used six CPUs. Strict OpenSpec validation passed.
