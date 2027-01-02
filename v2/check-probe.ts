import {
  arr,
  bool,
  compile,
  lit,
  nul,
  num,
  obj,
  type Static,
  str,
  union,
} from "@earendil-works/pi-schema";

const textLimit = 200;
const caseLimit = 8;
const argumentLimit = 6;
const pathLimit = 240;
const exportLimit = 80;
const literal = union([
  str({ maxLength: textLimit, pattern: "^[^\\x00-\\x1F\\x7F-\\x9F\\u2028\\u2029]*$" }),
  num(),
  bool(),
  nul(),
  obj({ negativeZero: lit(true) }),
]);

export const probeSchema = obj({
  file: str({
    maxLength: pathLimit,
    pattern: "^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*/)*[a-zA-Z0-9_][a-zA-Z0-9_.-]*\\.(?:m?[jt]s)$",
  }),
  exportName: str({ maxLength: exportLimit, pattern: "^[A-Za-z_$][A-Za-z0-9_$]*$" }),
  cases: arr(obj({ args: arr(literal, { maxItems: argumentLimit }), expected: literal }), {
    minItems: 1,
    maxItems: caseLimit,
  }),
});
const validated = compile(probeSchema);

/** A draft can describe calls to one source function using only bounded JSON literals. */
export type DraftProbe = Static<typeof probeSchema>;

/** Refuses nonportable numbers, ambiguous inputs and unsafe Markdown before sealing a draft. */
export function requireProbe(probe: DraftProbe) {
  if (!validated.check(probe) || probe.file.split("/").includes("node_modules")) {
    throw new Error("Invalid proposed regression");
  }
  const inputs = new Set<string>();
  for (const { args, expected } of probe.cases) {
    const key = JSON.stringify(args);
    if (inputs.has(key)) {
      throw new Error("Duplicate regression arguments");
    }
    inputs.add(key);
    for (const value of [...args, expected]) {
      if (typeof value === "number" && (!Number.isFinite(value) || Object.is(value, -0))) {
        throw new Error("Use finite numbers and an explicit negativeZero marker");
      }
      if (typeof value === "string" && /<!--|\x60\x60\x60|~~~|\p{Cf}/u.test(value)) {
        throw new Error("Expected plain regression literals");
      }
    }
  }
}
