# Working on Agentic SDLC

Use the repository's OpenSpec workflow for changes to the harness. Start with [project guidance](openspec/config.yaml) and the active change's proposal, capability specs, design and tasks. The [vision](agentic-sdlc-vision.md) explains the product intent.

When resuming, use `openspec list` and read the relevant change's first outstanding task and its prerequisites. Keep implementation gaps and verification results with that change. Close a task when its stated check passes. The [initial change](openspec/changes/build-local-sdlc-harness/proposal.md) is the entry point for the architectural assessment.

## Building the harness

These conventions apply to this repository. When the harness runs against another repository, use that project's declared toolchain and named checks.

- Write TypeScript for Node 24. Use the project's pinned Bun version to manage dependencies, commit `bun.lock` with dependency changes, and run `bun ci` for a frozen install.
- Let Biome format TypeScript with two-space indentation and a 100-column target. Wrap expressions at natural boundaries. A long URL, literal or fixture can stay intact when splitting it would obscure or change its value.
- Enable TypeScript `strict`, `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`. Receive external JSON as `unknown` and validate it at the boundary. Use discriminated unions for stage outcomes and handle each case exhaustively. Give a local justification for a type assertion or lint suppression when the tool cannot express an invariant.
- Apply SOLID at the boundaries that vary. The controller decides whether a run advances. Adapters call providers, the store persists transitions, and the check runner observes executions. Give callers only the operations they need. A deterministic adapter and a live adapter must honor the same contract, including failure and cancellation. Prefer plain functions and composition inside each component. Introduce an interface when a caller needs that boundary.
- Once bootstrapped, run `node --run check` on Node 24 before declaring a harness code task complete. It checks formatting and lint with Biome, types with `tsc --noEmit`, and compiled tests with `node --test`. Use `node --run format` for intentional formatting edits. Record the checks and scenario results on the owning OpenSpec change.
