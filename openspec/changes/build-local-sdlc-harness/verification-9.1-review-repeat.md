# Task 9.1 repeated Review rejection

The [remediation requirement](specs/verified-delivery/spec.md#requirement-remediation-respects-budgets-and-progress) calls for a handoff when the same problem survives repair. The original route reported only “Repair review did not approve”. The existing Pi Durable terminal commit now records a repeated scenario when both validated Reviews reject the same mapped scenario. The terminal and report explain that the single repair is spent and direct the developer to both attempts.

The [controlled CLI cases](../../../tests/pi-repair.test.ts) exercised real Pi sessions and Docker checks. The second reviewer used different wording for the same scenario. Both candidates and their evidence survived the unverified stop after ten submissions and one repair. A stale Review and an incompatible finding produced no repeat. Independent coordinator probes also used identical wording for different scenarios and confirmed no match. Reopening spent no further submissions.

Task 9.1 remains open for assertion repeats, escalation, replanning, changing risk and higher-risk acceptance.

Frozen Bun 1.4.5, Node 24.22.3 `node --run check` (372/372), strict OpenSpec validation (3/3) and Git diff checks passed.
