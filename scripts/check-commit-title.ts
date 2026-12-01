const allowedTypes = new Set([
  "feat",
  "fix",
  "perf",
  "build",
  "ci",
  "docs",
  "refactor",
  "test",
  "chore",
  "style",
  "revert",
]);

const title = process.argv[2] ?? process.env.PR_TITLE ?? "";
const header = /^(?<type>[a-z]+)(?:\((?<scope>[^()]+)\))?!?: \S.*$/u.exec(title);
const type = header?.groups?.type;
const scope = header?.groups?.scope;
const hasBlankScope = scope !== undefined && scope.trim().length === 0;

if (
  type === undefined ||
  !allowedTypes.has(type) ||
  hasBlankScope ||
  /[\r\n\u2028\u2029]/u.test(title)
) {
  console.error(
    "Expected a Conventional Commits title such as 'feat(intake): accept an existing change'.",
  );
  process.exitCode = 1;
}
