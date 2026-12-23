# CLI help

## Purpose

Help developers recognize a pending repair approval and grant it for the intended run without sharing a private decision token.

## ADDED Requirements

### Requirement: Repair approval guidance

The ordinary CLI help SHALL show how to approve a single repair attempt when a run is waiting for that decision. It SHALL preserve existing help output and use only illustrative values.

#### Scenario: Approve one pending repair

- **WHEN** a developer invokes `node --run start -- --help`
- **THEN** the command succeeds, preserves the existing usage and resume example and explains that `pending.kind` must be `approve-repair`
- **AND** it tells the developer to inspect the review finding and patch before using `pending.token` from the same run's private `report.json`
- **AND** it shows `node --run start -- --resume 123e4567-e89b-42d3-a456-426614174000 --state-dir ./run-state --decision "<pending-token>"` on its own line
- **AND** it identifies the example ID, directory and token as values to replace, says to keep the token private and explains that only a run originally started with `--subscription-delivery` needs that flag when resuming
- **AND** it explains that the decision allows one repair attempt and leaves patch integration to the developer. Reading help never opens a saved run or submits a decision.
