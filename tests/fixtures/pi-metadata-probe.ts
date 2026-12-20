import fs from "node:fs";
import promises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = process.env.PI_METADATA_PROBE_ROOT;
const log = process.env.PI_METADATA_PROBE_LOG;
if (!root || !log) {
  throw new Error("Missing metadata probe configuration");
}
const key = resolve(root).toLowerCase();
fs.appendFileSync(log, "installed\n");

/** Records only metadata calls touching the synthetic outside directory, then invokes the real API. */
function observe<T extends (...args: never[]) => unknown>(name: string, original: T): T {
  return new Proxy(original, {
    apply(target, receiver, args) {
      const first: unknown = args[0];
      const path = first instanceof URL ? fileURLToPath(first) : first;
      if (typeof path === "string") {
        const normalized = resolve(path).toLowerCase();
        if (normalized === key || normalized.startsWith(`${key}${sep}`)) {
          fs.appendFileSync(log ?? "", `${name} ${path}\n`);
        }
      }
      return Reflect.apply(target, receiver, args);
    },
  });
}
promises.access = observe("access", promises.access);
promises.realpath = observe("realpath", promises.realpath);
promises.stat = observe("stat", promises.stat);
promises.lstat = observe("lstat", promises.lstat);
fs.accessSync = observe("accessSync", fs.accessSync);
fs.realpathSync = observe("realpathSync", fs.realpathSync);
if (
  !Reflect.set(fs, "statSync", observe("statSync", fs.statSync)) ||
  !Reflect.set(fs, "lstatSync", observe("lstatSync", fs.lstatSync))
) {
  throw new Error("Could not install metadata observer");
}

syncBuiltinESMExports();
