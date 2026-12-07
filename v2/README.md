# Pi-first Agentic SDLC harness

Build the replacement here using the Pi coding-agent SDK. Task 6.1 makes the public `node --run start -- ...` command run Pi by default. Start one approved OpenSpec task, observe Pi edit the isolated candidate, execute its named check, then give the diff and check result to a fresh read-only Pi reviewer. Acceptance requires both to cover the same candidate digest. Use a controlled model provider to test that path.

Start with the [active tasks](../openspec/changes/build-local-sdlc-harness/tasks.md) and the [architecture decision](../openspec/changes/build-local-sdlc-harness/design.md). Reuse the prototype's behavioral scenarios and regression assertions. Start, resume and report history apply to runs created on Pi.

Pi owns the agent loop. Connect its native tool factories to the isolated worker. Evaluate Pi Durable first for workflow persistence and recovery. Trusted application code owns OpenSpec mapping, scoped permissions, independent checks and final acceptance. Demonstrate a missing guarantee on the pinned API before adding custom code.
