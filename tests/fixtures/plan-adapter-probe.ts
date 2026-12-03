import { registerHooks } from "node:module";

// Substitute only the Plan adapter in the compiled CLI. A marker distinguishes a worker call
// from a controller that correctly stops before dispatch.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith("/src/adapters/fixture-planner.js")) {
      return nextLoad(url, context);
    }
    return {
      format: "module",
      shortCircuit: true,
      source: `
        export function createFixturePlanner() {
          return {
            async invoke({ scope, input, ...identity }) {
              const behavior = process.env.HARNESS_TEST_PLAN_BEHAVIOR;
              process.stderr.write("Planner invoked\\n");
              if (behavior === "failed") {
                throw new Error("Injected planner failure");
              }
              if (behavior === "invalid_output") {
                return { ...identity, kind: "succeeded", output: {} };
              }
              const { requirementsDigest, tasks, scenarios } = input;
              process.stderr.write(JSON.stringify(scenarios) + "\\n");
              return { ...identity, kind: "succeeded", output: { requirementsDigest, tasks } };
            },
          };
        }
      `,
    };
  },
});
