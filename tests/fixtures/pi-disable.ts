import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    const result = nextResolve(specifier, context);
    if (/\/src\/controller\/(runs\/start-run|workflow\/dispatch)\.js$/u.test(result.url)) {
      throw new Error("Prototype dispatcher is disabled for this qualification");
    }
    if (
      process.env.PI_QUALIFICATION_UNAVAILABLE === "1" &&
      specifier === "@earendil-works/pi-coding-agent"
    ) {
      throw new Error("Pinned Pi SDK is unavailable");
    }
    return result;
  },
});
