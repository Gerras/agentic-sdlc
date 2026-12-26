export const ObservationKind = { Summary: "summary", Test: "test" } as const;

/** One native Node test-runner summary. A file summary identifies actual registered tests. */
export interface TestSummary {
  kind: typeof ObservationKind.Summary;
  file: string | null;
  success: boolean;
  counts: {
    tests: number;
    passed: number;
    failed: number;
    cancelled: number;
    skipped: number;
    todo: number;
    topLevel: number;
    suites: number;
  };
}

/** A completed native test event, separate from suite events and ordinary process output. */
export interface TestCompletion {
  kind: typeof ObservationKind.Test;
  name: string;
  passed: boolean;
  skipped: boolean;
  todo: boolean;
  assertion?: { operator?: string; line?: number; column?: number; expectedMatch?: string };
}

/** The trusted reporter's two compact native event projections. */
export type TestObservation = TestSummary | TestCompletion;

// Node's own test runner executes candidate code in a child process. The reporter runs
// in the parent and emits only structured test events. Candidate logs reach native TAP
// as comments rather than this separate reporter destination.
const patternLimit = 160;
const assertionOperators = [
  "match",
  "doesNotMatch",
  "strictEqual",
  "notStrictEqual",
  "deepStrictEqual",
  "notDeepStrictEqual",
  "equal",
  "deepEqual",
  "==",
  "fail",
  "throws",
  "rejects",
];
const reporterSource = `
export default async function* (source) {
  for await (const event of source) {
    const data = event.data;
    if (event.type === "test:summary") {
      yield JSON.stringify({kind:"summary",file:data.file??null,success:data.success,counts:data.counts})+"\\n";
    } else if (
      (event.type === "test:pass" || event.type === "test:fail") &&
      data.details?.type === "test"
    ) {
      const error = data.details.error;
      const cause = error?.cause;
      const nodeAssertion = event.type === "test:fail" && error?.code === "ERR_TEST_FAILURE" &&
        error.failureType === "testCodeFailure" && cause?.name === "AssertionError" &&
        cause.code === "ERR_ASSERTION" && typeof cause.generatedMessage === "boolean";
      const frames = nodeAssertion && typeof cause.stack === "string" ? cause.stack.split("\\n").slice(1) : [];
      const prefix = "file://" + data.file + ":";
      const frame = frames.find((entry) => entry.trimStart().startsWith("at "));
      const site = /^([0-9]+):([0-9]+)/.exec(frame?.split(prefix)[1] ?? "");
      const line = Number(site?.[1]);
      const column = Number(site?.[2]);
      const assertion = nodeAssertion && Number.isSafeInteger(line) && line > 0;
      const pattern = assertion && cause.operator === "match" && cause.expected instanceof RegExp
        ? String(cause.expected) : "";
      const operator = assertion && ${JSON.stringify(assertionOperators)}.includes(cause.operator)
        ? cause.operator : undefined;
      yield JSON.stringify({kind:"test",name:data.name,passed:event.type==="test:pass",
        skipped:Boolean(data.skip),todo:Boolean(data.todo),
        ...(assertion ? {assertion: {operator,line,column,
          expectedMatch:pattern && pattern.length <= ${patternLimit} ? pattern : undefined}} : {})})+"\\n";
    }
  }
}
`;

export const checkReporter = `data:text/javascript;base64,${Buffer.from(reporterSource).toString("base64")}`;

/** Runs the native CLI runner and its own TAP plus the trusted structured event reporter. */
export function checkArguments(file: string) {
  return [
    "--test",
    "--test-reporter=tap",
    "--test-reporter-destination=stdout",
    `--test-reporter=${checkReporter}`,
    "--test-reporter-destination=stderr",
    `/candidate/${file}`,
  ];
}

/** Narrows the independent reporter's external JSON at the host boundary. */
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Validates native aggregate values, retaining the observed counts without inference from printed TAP. */
function summary(value: Record<string, unknown>): TestSummary | undefined {
  const counts = value.counts;
  if (
    (value.file !== null && typeof value.file !== "string") ||
    typeof value.success !== "boolean" ||
    !record(counts)
  ) {
    return undefined;
  }
  const keys = [
    "tests",
    "passed",
    "failed",
    "cancelled",
    "skipped",
    "todo",
    "topLevel",
    "suites",
  ] as const;
  if (
    keys.some(
      (key) =>
        typeof counts[key] !== "number" ||
        !Number.isSafeInteger(counts[key]) ||
        Number(counts[key]) < 0,
    )
  ) {
    return undefined;
  }
  // All eight numeric fields were checked above against the native summary contract.
  return {
    kind: ObservationKind.Summary,
    file: value.file,
    success: value.success,
    counts: Object.fromEntries(keys.map((key) => [key, counts[key]])) as TestSummary["counts"],
  };
}

/** Validates a single native completed test without accepting suite or ordinary output as a test. */
function completion(value: Record<string, unknown>): TestCompletion | undefined {
  const assertion = value.assertion;
  if (
    typeof value.name !== "string" ||
    typeof value.passed !== "boolean" ||
    typeof value.skipped !== "boolean" ||
    typeof value.todo !== "boolean" ||
    (assertion !== undefined &&
      (value.passed ||
        !record(assertion) ||
        (assertion.operator !== undefined &&
          (typeof assertion.operator !== "string" ||
            !assertionOperators.includes(assertion.operator))) ||
        [assertion.line, assertion.column].some(
          (value) =>
            value !== undefined &&
            (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1),
        ) ||
        (assertion.expectedMatch !== undefined &&
          (typeof assertion.expectedMatch !== "string" ||
            assertion.expectedMatch.length > patternLimit))))
  ) {
    return undefined;
  }
  return {
    kind: ObservationKind.Test,
    name: value.name,
    passed: value.passed,
    skipped: value.skipped,
    todo: value.todo,
    ...(assertion
      ? {
          assertion: {
            ...(typeof assertion.operator === "string" && { operator: assertion.operator }),
            ...(typeof assertion.line === "number" && { line: assertion.line }),
            ...(typeof assertion.column === "number" && { column: assertion.column }),
            ...(typeof assertion.expectedMatch === "string" && {
              expectedMatch: assertion.expectedMatch,
            }),
          },
        }
      : {}),
  };
}

/** Returns the actual reporter events, or null if the separate evidence stream is malformed. */
export function observeTestRunner(stderr: string): TestObservation[] | null {
  const observations: TestObservation[] = [];
  try {
    for (const line of stderr.trim().split(/\r?\n/u)) {
      const value: unknown = JSON.parse(line);
      if (!record(value)) {
        return null;
      }
      let observation: TestObservation | undefined;
      if (value.kind === ObservationKind.Summary) {
        observation = summary(value);
      } else if (value.kind === ObservationKind.Test) {
        observation = completion(value);
      }
      if (!observation) {
        return null;
      }
      observations.push(observation);
    }
  } catch {
    return null;
  }
  return observations;
}

/** Counts complete native tests, excluding all skipped, incomplete and non-assertion failures. */
export function observedAssertionFailures(
  observations: TestObservation[] | null,
  file: string,
  expected: number,
) {
  if (!observations) {
    return undefined;
  }
  const summaries = observations.filter((event) => event.kind === ObservationKind.Summary);
  const completed = observations.filter((event) => event.kind === ObservationKind.Test);
  const [fileSummary, totalSummary] = summaries;
  const failures = completed.filter((event) => !event.passed).length;
  const valid =
    summaries.length === 2 &&
    fileSummary?.file === `/candidate/${file}` &&
    totalSummary?.file === null &&
    summaries.every(
      ({ counts, success }) =>
        success === (failures === 0) &&
        counts.tests === expected &&
        counts.passed === expected - failures &&
        counts.failed === failures &&
        counts.cancelled === 0 &&
        counts.skipped === 0 &&
        counts.todo === 0,
    ) &&
    JSON.stringify(fileSummary.counts) === JSON.stringify(totalSummary.counts) &&
    completed.length === expected &&
    completed.every((event) => (event.passed || event.assertion) && !event.skipped && !event.todo);
  return valid ? failures : undefined;
}
