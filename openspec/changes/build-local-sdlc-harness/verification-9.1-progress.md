# Task 9.1 repeated assertions

The [repeated Review change](verification-9.1-review-repeat.md) records a second rejection of the same scenario. This increment extends the same handoff to repeated assertions in independently verified checks. The existing stop, repair allowance and evidence remain in place.

The baseline CLI returned the same generic failure for two visits to one assertion and two different assertions on the same line. The native Node reporter already had the column in its stack frame. Retaining it distinguished line 4, column 27 twice from line 4, columns 68 and 92. Two registered tests with the same title and site can also alternate failures. The comparison uses the pinned check, native test ordinal among all completions, test identity, line, column and operator. It declines incomplete observations. A subset of the original sites repeating is reported separately.

The [controlled CLI cases](../../../tests/pi-repeated-failure.test.ts) exercised all four variants with real Pi tools and Docker checks. Each made six submissions, charged one repair, kept both candidates and replayed the same report without further requests. The terminal used fixed guidance and omitted private test names and logs.

The [check-to-Review counterexample](../../../tests/pi-check-repair.test.ts) made eight submissions and stopped after one repair with no repeat. Independent coordinator probes confirmed the distinction across six CLI cases, including partial progress and swapped test ordinals.

This increment leaves 9.1 open for bounded escalation, replanning, changing risk and higher-risk acceptance.

Frozen Bun 1.4.5 and Node 24.22.3 `node --run check` passed all 376 tests with zero failures, cancellations or skips. The initial lint run flagged four files converted to CRLF at checkout. Restoring their exact LF Git blobs resolved it. Strict OpenSpec validation passed all three changes and `git diff --check` passed.
