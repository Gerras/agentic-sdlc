# Tasks

## 1. CLI help

- [ ] 1.1 Add the repair approval guidance and worked command to the existing help output in v2/cli.ts. Preserve existing lines and pass the protected repair-approval-help check.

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
