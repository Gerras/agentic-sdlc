# Task 9.1 repeated assertions

The [repeated Review change](verification-9.1-review-repeat.md) records a second rejection of the same scenario. This increment extends the same handoff to repeated assertions in independently verified checks. The existing stop, repair allowance and evidence remain in place.

The baseline CLI returned the same generic failure for two visits to one assertion and two different assertions on the same line. The native Node reporter already had the column in its stack frame. Retaining it distinguished line 4, column 27 twice from line 4, columns 68 and 92. Two registered tests with the same title and site can also alternate failures. The comparison uses the pinned check, native test ordinal among all completions, test identity, line, column and operator. It declines incomplete observations. A subset of the original sites repeating is reported separately.

The [controlled CLI cases](../../../tests/pi-repeated-failure.test.ts) exercised all four variants with real Pi tools and Docker checks. Each made six submissions, charged one repair, kept both candidates and replayed the same report without further requests. The terminal used fixed guidance and omitted private test names and logs.

The [check-to-Review counterexample](../../../tests/pi-check-repair.test.ts) made eight submissions and stopped after one repair with no repeat. Independent coordinator probes confirmed the distinction across six CLI cases, including partial progress and swapped test ordinals.

This increment leaves 9.1 open for bounded escalation, replanning, changing risk and higher-risk acceptance.

Frozen Bun 1.4.5 and Node 24.22.3 `node --run check` passed all 376 tests with zero failures, cancellations or skips. The initial lint run flagged four files converted to CRLF at checkout. Restoring their exact LF Git blobs resolved it. Strict OpenSpec validation passed all three changes and `git diff --check` passed.

## Controlled provider fixture cleanup

The [delivery script](../../../tests/fixtures/pi-script.ts) now parses and dispatches each turn to Plan, Implement, Repair or Review. An independent offline comparison against `8199950` interleaved two provider instances in each of the 18 modes. All 320 serialized replies and 366 assertion rejections matched. This comparison ran separately from the regression suite.

The focused suite passed 34 tests. Frozen Bun 1.4.5, Node 24.22.3 `node --run check` (376/376), strict OpenSpec validation (3/3) and Git diff checks passed.

## Handoff after Review rejects B

The [production CLI cases](../../../tests/pi-repair.test.ts) exercised a new finding on B after A's missing-quantity finding. Both checks passed on B. The fresh Review rejected stored zero, so the run stopped unverified with one repair spent, ten submissions and four remaining. The terminal identified each scenario and candidate, assigned the developer the remaining work and kept reviewer prose private. Reopening preserved the report bytes and made no new submission.

The same scenario still registers as a repeat. A [check-triggered repair](../../../tests/pi-check-repair.test.ts) followed by a valid rejection also handed off B, with eight submissions and no repeat. Stale and incompatible Review responses produced no verified handoff. The native Run retains the original receipts and stop reason. The report derives the handoff from that evidence.

Frozen Bun 1.4.5, Node 24.22.3 `node --run check` (377/377), ten focused cases, strict OpenSpec validation (3/3) and Git diff checks passed.

## Repair and run traversal limits

The [traversal requirement](specs/openspec-lifecycle/spec.md#requirement-feedback-creates-bounded-recoverable-attempts) applies to the single Repair edge. Admission pins one Repair traversal and one run-wide traversal. The existing native transaction reads the current Run and commits the cause, one charge and one child together. Both balances use the committed Repair count. A paid child can still proceed after approval or a fenced retry. The terminal displays the two traversal balances separately from inference submissions.

The [crash and retry cases](../../../tests/pi-durable.test.ts) retained one charge after process loss, explicit retry in generation two and repeated reopen. A second charge was refused even with submissions left. The [approval case](../../../tests/pi-start-wait.test.ts) rejected changes to either admitted limit before sending the decision. Restoring the original bounds allowed exactly one continuation. The [terminal cases](../../../tests/pi-terminal-acceptance.test.ts) verified the stored limits and identical replay. The [interactive comparison](../../../tests/pi-progress.test.ts) displayed both exhausted traversal balances with 54 inference submissions still available.

Frozen Bun 1.4.5, eight focused cases, Node 24.22.3 `node --run check` (377/377), strict OpenSpec validation (3/3) and Git diff checks passed. Task 9.1 stays open for escalation, replan, changing risk and higher-risk acceptance.
