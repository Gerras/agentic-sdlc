# Tasks

## 1. CLI help

- [x] 1.1 Add the repair approval guidance and worked command to the existing help output in v2/cli.ts. Preserve existing lines and pass the protected repair-approval-help check.

  The developer approved [PR #64](https://github.com/Gerras/agentic-sdlc/pull/64) with guidance for both failed checks and review findings. The [integration check](../build-local-sdlc-harness/verification-8.4.md#integration) confirmed both protected help scenarios and the built CLI output on `main`.

```harness-tasks
{
  "1.1": {
    "dependsOn": [],
    "scenarios": ["cli-help#Repair%20approval%20guidance/Approve%20one%20pending%20repair"],
    "writeScope": ["v2/cli.ts"],
    "checks": ["repair-approval-help"]
  }
}
```
