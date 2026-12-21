import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";

const write = fs.writeFileSync;
const root = process.argv[2];
if (!root) {
  throw new Error("Missing held worker root");
}
const wait = new Int32Array(new SharedArrayBuffer(4));
const timeoutMs = 90_000;
const intervalMs = 50;
/** Holds the actual write after the worker has admitted its path and read the payload. */
fs.writeFileSync = new Proxy(write, {
  apply(target, receiver, args: Parameters<typeof fs.writeFileSync>) {
    write(join(root, ".write-admitted"), String(process.pid));
    const deadline = Date.now() + timeoutMs;
    while (!fs.existsSync(join(root, ".release-write")) && Date.now() < deadline) {
      Atomics.wait(wait, 0, 0, intervalMs);
    }
    if (!fs.existsSync(join(root, ".release-write"))) {
      throw new Error("Held worker timed out");
    }
    const value = Reflect.apply(target, receiver, args);
    write(join(root, ".write-finished"), "1");
    return value;
  },
});
syncBuiltinESMExports();
