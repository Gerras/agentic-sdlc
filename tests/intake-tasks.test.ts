import assert from "node:assert/strict";
import { test } from "node:test";
import type { startIntake } from "../src/controller/intake/start.js";
import { bindTasks, parseTaskPlan } from "../src/controller/intake/tasks.js";

type Expect<Condition extends true> = Condition;
type Equal<Left, Right> = [Left] extends [Right] ? ([Right] extends [Left] ? true : false) : false;
type Result = Awaited<ReturnType<typeof startIntake>>;
type Ready = Extract<Result, { status: "ready" }>;
type PlanningRequired = Extract<Result, { status: "planning_required" }>;
type Mapping = Readonly<
  Record<"dependsOn" | "scenarios" | "writeScope" | "checks", readonly string[]>
>;

export type IntakeResultContract = [
  Expect<Equal<Result["status"], "ready" | "planning_required">>,
  Expect<Equal<Pick<Ready["tasks"][number], keyof Mapping>, Mapping>>,
  Expect<Equal<Pick<PlanningRequired["tasks"][number], keyof Mapping>, Partial<Mapping>>>,
  Expect<Equal<PlanningRequired["initialTaskIds"], readonly []>>,
];

const zero = "platform/export#Export%20values/Keep%20a%20stored%20zero";
const blank = "platform/export#Export%20values/Show%20blank%20for%20a%20missing%20value";
const scenarios = new Set([zero, blank]);
const checks = new Set(["export-acceptance"]);
const zeroMapping = {
  dependsOn: [],
  scenarios: [zero],
  writeScope: ["src/export.ts"],
  checks: ["export-acceptance"],
};

function plan(markdown: string, mappings: string | Record<string, unknown>): string {
  const json = typeof mappings === "string" ? mappings : JSON.stringify(mappings);
  return [markdown, "", "```harness-tasks", json, "```"].join("\r\n");
}

test("binds authored task labels and treats a checkmark as progress independent of prerequisites", () => {
  const markdown = plan(
    [
      "## Export tasks",
      "- [X] 1.2 Preserve a stored zero.",
      "  Keep the exported value numeric.",
      "  - [ ] [export-blank] Preserve blank for a missing value.",
      "",
      "~~~md",
      "- [ ] 1.2 Example that must not count as a duplicate.",
      "~~~",
    ].join("\r\n"),
    {
      "1.2": zeroMapping,
      "export-blank": { ...zeroMapping, dependsOn: ["1.2"], scenarios: [blank], writeScope: [] },
    },
  );
  const parsed = parseTaskPlan(markdown);
  assert.deepEqual([...parsed.referencedCapabilities], ["platform/export"]);
  const bound = bindTasks(parsed, scenarios, checks);
  assert.deepEqual(bound.missingMappings, []);
  assert.deepEqual(bound.tasks, [
    {
      ...zeroMapping,
      id: "1.2",
      checked: true,
      description: "Preserve a stored zero. Keep the exported value numeric.",
    },
    {
      ...zeroMapping,
      id: "export-blank",
      checked: false,
      description: "Preserve blank for a missing value.",
      dependsOn: ["1.2"],
      scenarios: [blank],
      writeScope: [],
    },
  ]);
});

test("returns actionable planning gaps for prose checkboxes and partially mapped labels", () => {
  const ordinary = ["## Export tasks", "- [x] Preserve zero.", "- [ ] 1.2 Preserve blank."].join(
    "\n",
  );
  const mapped = bindTasks(plan(ordinary, { "1.2": { scenarios: [] } }), scenarios, checks);
  assert.deepEqual(mapped.tasks, [
    { id: "1.2", description: "Preserve blank.", checked: false, scenarios: [] },
  ]);
  assert.deepEqual(mapped.missingMappings, [
    "Give the checkbox at tasks.md line 2 a stable ID, such as [export-zero].",
    "Task 1.2 needs dependsOn, writeScope, checks in the harness-tasks block.",
    "Task 1.2 needs at least one scenario in scenarios.",
  ]);
  assert.match(bindTasks(ordinary, scenarios, checks).missingMappings[1] ?? "", /Task 1\.2/);
});

test("does not bind a live mapping to a commented checkbox", () => {
  const commented = plan("<!--\r\n- [ ] 1.1 Preserve zero.\r\n-->", { "1.1": zeroMapping });
  const result = bindTasks(commented, scenarios, checks);
  assert.deepEqual(result.tasks, []);
  assert.deepEqual(result.missingMappings, [
    "Add a labeled task checkbox to tasks.md.",
    "Add a matching [1.1] checkbox to tasks.md or remove its orphaned harness-tasks mapping.",
  ]);
});

test("ignores commented mapping blocks and preserves literal comments inside fences", () => {
  const markdown = [
    "~~~md",
    "<!-- An unclosed marker in a fenced example.",
    "~~~",
    "<!--",
    "- [ ] 1.1 A withdrawn task with the same label.",
    "```harness-tasks",
    "This is not JSON.",
    "```",
    "-->",
    "- [ ] 1.1 Preserve zero.",
  ].join("\r\n");
  const literalCheck = "export-<!--literal-->";
  const mapping = { ...zeroMapping, checks: [literalCheck] };
  assert.deepEqual(
    bindTasks(plan(markdown, { "1.1": mapping }), scenarios, new Set([literalCheck])),
    {
      tasks: [{ ...mapping, id: "1.1", description: "Preserve zero.", checked: false }],
      missingMappings: [],
    },
  );
});

test("preserves literal comment openers in Markdown code spans and escaped prose", () => {
  const description = "Preserve literal `<!--` and escaped \\<!-- markers.";
  const markdown = [
    "An example description can contain ``a ` followed by <!--``.",
    `- [ ] 1.1 ${description}`,
    "- [ ] 1.2 Preserve zero. <!-- Comment",
    "- [ ] 1.3 Hidden task.",
    "-->",
  ].join("\n");
  const result = bindTasks(
    plan(markdown, { "1.1": zeroMapping, "1.2": zeroMapping }),
    scenarios,
    checks,
  );
  assert.deepEqual(result.missingMappings, []);
  assert.deepEqual(
    result.tasks.map(({ id, description }) => [id, description]),
    [
      ["1.1", description],
      ["1.2", "Preserve zero."],
    ],
  );
});

test("locates visible task and mapping diagnostics after multiline comments", () => {
  const markdown = [
    "<!--",
    "- [ ] 1.1 Hidden task.",
    "-->",
    "- [ ] Preserve zero.",
    "```harness-tasks",
    "not JSON",
    "```",
  ];
  assert.match(parseTaskPlan(markdown.slice(0, 4).join("\r\n")).missingMappings[0] ?? "", /line 4/);
  assert.throws(() => parseTaskPlan(markdown.join("\r\n")), /Invalid harness-tasks JSON.*line 5/);
});

test("reports both the affected task and the offending graph or verification reference", () => {
  const checkboxes = "- [x] 1.1 Preserve zero.\n- [ ] 1.2 Preserve blank.";
  for (const [mappings, error] of [
    [{ "1.2": { ...zeroMapping, dependsOn: ["9.1"] } }, /Task 1\.2.*prerequisite.*9\.1/],
    [
      {
        "1.1": { ...zeroMapping, dependsOn: ["1.2"] },
        "1.2": { ...zeroMapping, dependsOn: ["1.1"] },
      },
      /Task 1\.2.*cyclic prerequisite.*1\.1/,
    ],
    [
      { "1.2": { ...zeroMapping, scenarios: ["other#Missing/Scenario"] } },
      /Task 1\.2.*unknown scenario.*other#Missing\/Scenario/,
    ],
    [{ "1.2": { ...zeroMapping, checks: ["missing-check"] } }, /Task 1\.2.*check.*missing-check/],
    [
      { "1.2": { ...zeroMapping, writeScope: ["src\\..\\out"] } },
      /Task 1\.2.*writeScope.*traversal/,
    ],
  ] as const) {
    assert.throws(() => bindTasks(plan(checkboxes, mappings), scenarios, checks), error);
  }
});

test("resolves nested baseline capability names and checks scenario syntax in partial plans", () => {
  const checkbox = "- [ ] 1.2 Preserve a stored zero.";
  const nestedScenario = "Ops#Daily/Export_v2#Export%20values/Keep%20a%20stored%20zero";
  const nested = parseTaskPlan(
    plan(checkbox, { "1.2": { ...zeroMapping, scenarios: [nestedScenario] } }),
  );
  assert.deepEqual([...nested.referencedCapabilities], ["Ops#Daily/Export_v2"]);
  assert.deepEqual(bindTasks(nested, new Set([nestedScenario]), checks).missingMappings, []);
  assert.deepEqual(bindTasks(nested, undefined, checks).tasks, nested.tasks);
  assert.throws(
    () =>
      bindTasks(
        plan(checkbox, {
          "1.2": { ...zeroMapping, scenarios: ["platform/../outside#Export/Keep"] },
        }),
        undefined,
        checks,
      ),
    /Task 1\.2.*invalid scenario reference.*platform\/\.\.\/outside/,
  );
});

test("rejects repeated authored task IDs and duplicate JSON keys", () => {
  assert.throws(
    () => parseTaskPlan("- [ ] 1.1 Preserve zero.\n  - [ ] [1.1] Preserve blank."),
    /Duplicate task ID 1\.1.*line 2/,
  );
  assert.throws(
    () => parseTaskPlan(plan("- [ ] 1.1 Preserve zero.", '{"1.1":{},"1\\u002e1":{}}')),
    /harness-tasks has duplicate key "1\.1"/,
  );
  assert.throws(
    () =>
      parseTaskPlan(
        plan("- [ ] 1.1 Preserve zero.", '{"1.1":{"writeScope":[],"writeScope":["."]}}'),
      ),
    /Task 1\.1 has duplicate key "writeScope"/,
  );
});
