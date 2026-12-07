import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks, syncBuiltinESMExports } from "node:module";

const mode = new URL(import.meta.url).search;
const docker = new URL(`./verify-docker-simulator.js${mode}`, import.meta.url).href;
const upgrade = new URL("./verify-runner-upgrade.js", import.meta.url).href;

if (mode === "?fault=interrupt-owner") {
  const write = fs.writeFileSync;
  Object.defineProperty(fs, "writeFileSync", {
    /** Stops after the exclusive open and before the ownership record has any bytes. */
    value(...args: Parameters<typeof write>) {
      const [file] = args;
      if (typeof file === "string" && file.endsWith("owner.json.pending")) {
        fs.closeSync(fs.openSync(file, "wx", 0o600));
        process.exit(75);
      }
      return write(...args);
    },
  });
  syncBuiltinESMExports();
}

registerHooks({
  /** Writes the original receipt format to exercise recovery of already populated ledgers. */
  load(url, context, nextLoad) {
    if (mode === "?fault=legacy-evidence" && url.endsWith("/runs/verify-result.js")) {
      const source = fs.readFileSync(new URL(url), "utf8");
      const legacy = source.replace("expectedTests: check.tests,", "");
      assert.notEqual(legacy, source);
      return { format: "module", source: legacy, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
  /** Injects a Docker boundary condition or a later runner definition into a fresh CLI. */
  resolve(specifier, context, nextResolve) {
    if (
      specifier === "./docker-check-command.js" &&
      context.parentURL?.endsWith("/runner/docker-fixture-check.js")
    ) {
      return { url: docker, shortCircuit: true };
    }
    if (
      mode === "?fault=upgrade" &&
      specifier === "../../runner/fixture-check.js" &&
      (context.parentURL?.endsWith("/runs/verify-result.js") ||
        context.parentURL?.endsWith("/runs/advance-verify.js"))
    ) {
      return { url: upgrade, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
