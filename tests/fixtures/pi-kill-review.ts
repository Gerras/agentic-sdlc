import { writeSync } from "node:fs";

// This preload is only used by the process-interruption qualification. The production
// marker is emitted after the awaited native cause/charge/child commit. Kill in that
// same process before its next phase can reserve an external effect.
process.stderr.write = new Proxy(process.stderr.write, {
  apply(target, receiver, args) {
    const chunk: unknown = args[0];
    const marker =
      typeof chunk === "string"
        ? /^(?:Review|Check repair) committed [0-9a-f-]+ Repair \d+ PID (\d+)\n$/u.exec(chunk)
        : null;
    if (typeof chunk === "string" && marker?.[1] && Number(marker[1]) === process.pid) {
      // The parent observes the actual committed marker even on a hard process termination.
      writeSync(process.stderr.fd, chunk);
      process.kill(process.pid, "SIGKILL");
      return true;
    }
    return Reflect.apply(target, receiver, args);
  },
});
