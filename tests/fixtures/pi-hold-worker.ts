import cp from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";

/** Adds timing instrumentation only to the actual generation-one worker write. */
const original = cp.spawnSync;
cp.spawnSync = new Proxy(original, {
  apply(target, receiver, args: Parameters<typeof cp.spawnSync>) {
    const argv = args[1];
    const repair =
      Array.isArray(argv) &&
      argv.some(
        (arg) =>
          typeof arg === "string" && /candidate-repair-1[\\/]src[\\/]quantity\.mjs$/u.test(arg),
      );
    const initial =
      Array.isArray(argv) &&
      argv.some(
        (arg) => typeof arg === "string" && /[\\/]candidate[\\/]src[\\/]quantity\.mjs$/u.test(arg),
      ) &&
      String(args[2]?.input).includes("retired-effect") &&
      String(args[2]?.input).includes("return String(quantity)");
    if (Array.isArray(argv) && argv.includes("write") && (repair || initial)) {
      const probe = new URL("./pi-held-worker.js", import.meta.url);
      args[1] = ["--import", probe.href, `--allow-fs-read=${fileURLToPath(probe)}`, ...argv];
      if (process.platform === "win32") {
        // Node 24's spawnSync accepts this native spawn option despite its type declaration.
        const options = { ...args[2] };
        Reflect.set(options, "detached", true);
        args[2] = options;
      }
    }
    return Reflect.apply(target, receiver, args);
  },
});
syncBuiltinESMExports();
