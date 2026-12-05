import { realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { QualificationError } from "../src/runner/docker-check-command.ts";
import { type QualificationTarget, qualifyDockerCheck } from "./docker-check-profile.ts";

/** Requires explicit selection of a Docker executable, local context and installed image ID. */
function readTarget(args: readonly string[]): QualificationTarget {
  const [executable, context, image] = args;
  if (
    args.length !== 3 ||
    executable === undefined ||
    !isAbsolute(executable) ||
    context === undefined ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/u.test(context) ||
    image === undefined ||
    !/^sha256:[a-f0-9]{64}$/u.test(image)
  ) {
    throw new QualificationError(
      "Usage: node scripts/qualify-docker-check.ts <absolute docker executable> <local context> <sha256 image ID>",
    );
  }
  return { executable: realpathSync(executable), context, image };
}

try {
  const fixture = fileURLToPath(new URL("./fixtures/docker-check-probe.mjs", import.meta.url));
  const evidence = qualifyDockerCheck(readTarget(process.argv.slice(2)), fixture);
  console.log(JSON.stringify(evidence, null, 2));
} catch (error) {
  const message = error instanceof QualificationError ? error.message : "Qualification failed";
  console.error(message);
  process.exitCode = 1;
}
