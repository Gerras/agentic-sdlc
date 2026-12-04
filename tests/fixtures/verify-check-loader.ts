import { registerHooks } from "node:module";

const alternate = new URL("./verify-check-result.js", import.meta.url).href;

registerHooks({
  /** Substitutes the external Docker execution only, leaving CLI admission and SQLite real. */
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith("/docker-fixture-check.js")) {
      return { url: alternate, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
