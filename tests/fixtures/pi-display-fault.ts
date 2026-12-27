import assert from "node:assert/strict";
import { withProgress } from "../../v2/progress.js";
import { ActivityKind, roleActivityKey } from "../../v2/role-activity.js";
import { Role } from "../../v2/roles.js";

// Exercise the real view in its own process so no stream or listener reaches the test runner.
const mode = process.argv[2];
assert.ok(mode === "throw" || mode === "backpressure");
Object.defineProperty(process.stderr, "isTTY", { value: true });
let writes = 0;
process.stderr.write = () => {
  writes++;
  if (mode === "throw") {
    throw new Error("Synthetic display sink unavailable");
  }
  return false;
};

const failure = new Error("Original workflow fault");
await assert.rejects(
  withProgress(async (context) => {
    const emit = context.value(roleActivityKey);
    assert.ok(emit);
    emit({ kind: ActivityKind.RoleEnd, role: Role.Planner });
    emit({ kind: ActivityKind.RoleEnd, role: Role.Implementer });
    throw failure;
  }),
  (error) => error === failure,
);
assert.equal(writes, 1);
