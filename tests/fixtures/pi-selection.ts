import { change } from "./pi-project.js";
import { commitFixture } from "./pi-risk.js";

/** Commits a second stable task while leaving the working tree's single-task mapping intact. */
export function addTask(
  target: { project: string; base: string },
  dependsOn: string[],
  checked: boolean,
  separateCheck = false,
) {
  const path = `openspec/changes/${change}/tasks.md`;
  const scenario = "quantity#Preserve%20zero/Stored%20zero";
  const task = { scenarios: [scenario], writeScope: ["src/quantity.mjs"], checks: ["quantity"] };
  const mapping = {
    "1.1": { ...task, dependsOn: [] },
    "1.2": separateCheck
      ? {
          dependsOn,
          scenarios: ["quantity#Preserve%20blank/Missing%20quantity"],
          writeScope: ["src/quantity.mjs", "checks"],
          checks: ["blank"],
        }
      : { ...task, dependsOn },
  };
  const tasks = `## Tasks

- [${checked ? "x" : " "}] 1.1 Render zero
- [ ] 1.2 Check zero

\`\`\`harness-tasks
${JSON.stringify(mapping)}
\`\`\`
`;
  commitFixture(target, path, tasks);
}
