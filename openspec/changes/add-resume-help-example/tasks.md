# Tasks

## 1. CLI help

- [x] 1.1 Add the worked resume example to CLI help in v2/cli.ts. Pass the named resume-help check.

  The developer approved [PR #56](https://github.com/Gerras/agentic-sdlc/pull/56). The [integration check](../build-local-sdlc-harness/verification-8.3.md#integration) confirmed the exported patch and the built help output on `main`.

```harness-tasks
{
  "1.1": {
    "dependsOn": [],
    "scenarios": ["cli-help#Worked%20resume%20command/Worked%20resume%20example"],
    "writeScope": ["v2/cli.ts"],
    "checks": ["resume-help"]
  }
}
```
