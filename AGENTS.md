# Working on Agentic SDLC

Use the repository's OpenSpec workflow for changes to the harness. Start with [project guidance](openspec/config.yaml) and the active change's proposal, capability specs, design and tasks. The [vision](agentic-sdlc-vision.md) explains the product intent.

When resuming, use `openspec list` and read the relevant change's first outstanding task and its prerequisites. Keep implementation gaps and verification results with that change. Close a task when its stated check passes. The [initial change](openspec/changes/build-local-sdlc-harness/proposal.md) is the entry point for the architectural assessment.

## Pi-first rewrite

Build new harness runtime features in [`v2/`](v2/README.md) on the Pi coding-agent SDK. Begin with the first open [Pi-first task](openspec/changes/build-local-sdlc-harness/tasks.md). Use real Pi sessions and tools through the normal entry point from the first slice. A Pi dependency, CLI wrapper or provider call that delegates the delivery loop to the old controller does not satisfy this requirement.

Use the [architecture decision](openspec/changes/build-local-sdlc-harness/design.md) and the existing capability scenarios and regression tests as the contract. Keep the old controller available for comparison and compatible runs. Evaluate Pi Durable before building workflow persistence. Record a failing scenario against the pinned API before adding custom runtime machinery. Maintain one workflow state owner.

## Building the harness

These conventions apply to this repository. When the harness runs against another repository, use that project's declared toolchain and named checks.

- Write TypeScript for Node 24. Use the project's pinned Bun version to manage dependencies, commit `bun.lock` with dependency changes, and run `bun ci` for a frozen install.
- Let Biome format TypeScript with two-space indentation and a 100-column target. Wrap expressions at natural boundaries. A long URL, literal or fixture can stay intact when splitting it would obscure or change its value.
- Separate logical steps with a blank line and give an involved condition a descriptive name when its purpose is unclear.
- When adding or changing a named function or method, including a private helper, put a short `/** ... */` comment immediately above its declaration. Explain what it does and why a caller uses it. Mention side effects, failure behavior, or ordering requirements when callers depend on them.
- When adding or changing an interface or named type alias, put a short `/** ... */` comment immediately above its declaration explaining what it represents in the harness. Document individual fields when readers need context about units, lifecycle, or relationships between fields.
- When changing a function, method, interface, or named type alias, review its existing comments and any documentation or examples that describe it. Update affected material in the same change so it reflects the current signature, behavior, and constraints.
- Give numeric policy limits names that explain their purpose and units, such as `gitOutputLimitBytes` or `admissionPollIntervalMs`. Define each fixed limit once near the code that owns it. Keep the calculation in the constant declaration and pass the named value to the option. Ordinary indexing and arithmetic can stay inline.
- Enable TypeScript `strict`, `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`. Receive external JSON as `unknown` and validate it at the boundary. Use discriminated unions for stage outcomes and handle each case exhaustively. Give a local justification for a type assertion or lint suppression when the tool cannot express an invariant.
- Define each set of harness contract values once in its owning module. Use an `as const` object for named outcomes, statuses and IDs, then derive the value type with `(typeof Values)[keyof typeof Values]`. An ordered list can use an `as const` tuple and `(typeof values)[number]`. Use the named members in messages, comparisons, and switch cases, and reuse generated values such as Prisma's `IntentStatus`. Keep diagnostics and ordinary text inline. Wire-format fixtures and assertions may spell out expected values independently to catch compatibility changes.
- Apply SOLID at the boundaries that vary. Trusted SDLC code decides whether a run advances. Pi owns agent execution and the check runner observes independent executions. Give callers only the operations they need. Controlled-provider and live runs must honor the same role contract, including failure and cancellation. Prefer plain functions and composition inside each component. Introduce an interface when a caller needs that boundary.
- For maintenance of the original controller, use the generated Prisma client inside `RunStore` for ledger reads, writes and transactions. Keep model and migration changes together. Qualify them against a populated ledger from the previous version. Document any SQLite-specific schema or locking operation beside its implementation and verify the behavior it protects.
- Once bootstrapped, run `node --run check` on Node 24 before declaring a harness code task complete. It checks formatting and lint with Biome, types with `tsc --noEmit`, and compiled tests with `node --test`. Use `node --run format` for intentional formatting edits. Record the checks and scenario results on the owning OpenSpec change.

### Creating commits and naming pull requests

Create a Git commit when you finish a coherent change and its applicable checks pass. Review the staged diff first and include only the files or hunks that belong to that change.

Use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) for every new commit subject and pull request title. Use `type(scope): description` with an optional scope. The allowed types are `feat`, `fix`, `perf`, `build`, `ci`, `docs`, `refactor`, `test`, `chore`, `style`, and `revert`.

Choose the type by its effect on users. A backward-compatible bug fix (`fix`) signals a patch release. A backward-compatible feature (`feat`) signals a minor release. A breaking change of any type signals a major release. Use `type(scope)!: description` for a breaking title and explain the incompatibility with a `BREAKING CHANGE:` footer in the commit or pull request body.

Squash-merge into `main` using the pull request title as the squash commit subject. Choose that title for the combined change so its release signal survives the merge.

The Harness checks workflow validates pull request titles. Check a proposed commit subject or pull request title locally with `node scripts/check-commit-title.ts "feat(intake): accept an existing change"`.

### Blocking Biome rules

Start with Biome's recommended preset. Configure the rules below as errors in their specified scopes, with an earlier warning for file length.

| Scope | Rules | Convention |
| --- | --- | --- |
| Maintained source, scripts and tests | `style/noExcessiveLinesPerFile` | Biome warns above 200 lines. `node --run lint` fails above 250. Blank lines and comments count. Split files by responsibility. |
| Maintained source, scripts and tests | `style/useBlockStatements`, `style/useExplicitLengthCheck`, `style/noNestedTernary` | Use braces for control-flow bodies, compare lengths explicitly, and use separate branches for decisions that would require nested ternaries. |
| Maintained TypeScript source and tests | `suspicious/noExplicitAny` | Accept untrusted inputs as `unknown` and validate them before use. |
| Maintained production TypeScript under `src/` | [Contract literal rule](scripts/contract-literals.grit) | Use named members in contract fields such as `kind`, `status`, `stage`, and `workflow`, including in comparisons and switch cases. Derive contract types such as `RolloutStatus` from their values. The rule recognizes names and syntax. Apply the same convention when passing or returning a value under another name. |
| Maintained production TypeScript under `src/` | [Resource limit rule](scripts/resource-limits.grit) | Give options such as `maxBuffer`, `timeout`, and `maxAttempts` a named value. Write the size conversion or other arithmetic in the declaration. |
| Controller and adapter code | `nursery/noFloatingPromises`, `nursery/noMisusedPromises` | Await required writes and permission decisions. Return a promise when the caller owns completion. A bare `void persist()` can pass lint and still lose a checkpoint. |
| Code that routes stage outcomes | `nursery/useExhaustiveSwitchCases` with `requireExplicitCase: true` | Give each declared outcome an explicit case, including when the switch has a `default` branch. |
| Worker protocol code | `suspicious/noConsole` | Use the protocol writer for messages and the designated logger for diagnostics. The user-facing CLI can print normally. |
| Harness-owned tests | `suspicious/noFocusedTests`, `suspicious/noSkippedTests` | Run the full intended test set. Scope any skip exception to the fixture that demonstrates skipped-test detection and document why it is intentional. |
