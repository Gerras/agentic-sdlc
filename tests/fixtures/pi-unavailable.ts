import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@earendil-works/pi-coding-agent") {
      throw new Error("Pinned Pi SDK is unavailable");
    }
    return nextResolve(specifier, context);
  },
});
