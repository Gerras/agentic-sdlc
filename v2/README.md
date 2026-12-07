# Pi-first Agentic SDLC harness

Build the replacement here using the Pi coding-agent SDK. The first implementation slice runs real Pi sessions and tools through the normal v2 entry point. A scripted provider is appropriate for deterministic tests. Production agent roles run through Pi.

Start with the [active tasks](../openspec/changes/build-local-sdlc-harness/tasks.md) and the [architecture decision](../openspec/changes/build-local-sdlc-harness/design.md). Reuse the existing OpenSpec scenarios and regression assertions to prove each replacement. The original controller under `src/` and its tests provide reference behavior and compatibility for old runs.

Pi owns the agent loop. Evaluate Pi Durable first for workflow persistence and recovery. Keep OpenSpec mapping, scoped permissions, independent checks and final acceptance in trusted application code. Demonstrate any missing Pi capability with a failing scenario before adding a substitute. The directory name is independent of persisted delivery workflow versions.
