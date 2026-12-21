# Tasks

## 1. CLI help

- [ ] 1.1 Add the worked resume example to CLI help in v2/cli.ts. Pass the named resume-help check.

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
