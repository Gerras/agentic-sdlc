import { registerHooks } from "node:module";

const mode = new URL(import.meta.url).search;
const docker = new URL(`./verify-docker-simulator.js${mode}`, import.meta.url).href;
const upgrade = new URL("./verify-runner-upgrade.js", import.meta.url).href;

registerHooks({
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
      context.parentURL?.endsWith("/runs/verify-result.js")
    ) {
      return { url: upgrade, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
