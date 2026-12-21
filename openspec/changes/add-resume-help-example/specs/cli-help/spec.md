# CLI help

## Purpose

Help developers recover a delivery run by showing the existing command syntax and an example they can adapt.

## ADDED Requirements

### Requirement: Worked resume command

The ordinary CLI help SHALL include a concrete resume command, preserving the existing start and resume usage lines and supported options.

#### Scenario: Worked resume example

- **WHEN** a developer invokes `node --run start -- --help` from the harness
- **THEN** help succeeds and lists the existing start and resume usage lines
- **AND** it displays `node --run start -- --resume 123e4567-e89b-42d3-a456-426614174000 --state-dir ./run-state` as a standalone example command
