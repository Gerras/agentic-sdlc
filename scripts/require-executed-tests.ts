import type { TestEvent } from "node:test/reporters";

export default async function* requireExecutedTests(events: AsyncIterable<TestEvent>) {
  let executed = 0;
  for await (const { type, data } of events) {
    // The aggregate counts can include a passing wrapper for a file that registers no tests.
    if (type === "test:summary" && data.file !== undefined) {
      const { tests, skipped, todo } = data.counts;
      executed += tests - skipped - todo;
    }
  }

  if (executed === 0) {
    process.exitCode = 1;
    yield "No compiled tests ran. Expected an executable test in .test-build/tests/**/*.test.js.\n";
  }
}
