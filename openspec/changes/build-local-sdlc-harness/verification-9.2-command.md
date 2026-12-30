# CLI preview for local task inspection

On the reviewed split delivery build, passing `start` to the compiled CLI failed as an unexpected positional argument. The package had no executable mapping. The preview adds a package entry that keeps the adopting working directory and runs the existing CLI in the same process for explicit options. No extra provider, workflow or state store is needed.

The shared Git helper now requests a hidden child window on Windows. The compiled package command passed the external project case from a fresh worktree with build, tests and validation redirected to logs.

Bare `agentic-sdlc start` inspects only committed changes. The pinned OpenSpec CLI supplies change names and task counts from an isolated checkout. Git supplies the repository and commit. An enclosing configured project disambiguates multiple roots. Redirected output is JSON.

The external Git fixture ran from a directory containing spaces with two nested roots, no configured model and uncommitted task edits. Selecting from the ambiguous parent stopped. From the relevant subproject the new command read committed progress, and explicit `--list-tasks` reported the eligible task through normal intake. The working tree retained its original edits.

This preview supports task 9.2. Routine installation, route qualification for additional repositories and delivery closure remain open in 9.3. No subscription dispatch was used.
