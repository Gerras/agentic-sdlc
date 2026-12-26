import { writeFileSync } from "node:fs";
import "./pi-process-signal.js";

// Fixture-only terminal attributes on the real CLI's own piped standard streams.
// Rendering, native session events, Durable and check execution remain production code.
if (/[\\/]dist[\\/]v2[\\/]cli\.js$/u.test(process.argv[1] ?? "")) {
  Object.defineProperty(process.stderr, "isTTY", { value: true });
  Object.defineProperty(process.stderr, "columns", {
    value: Number(process.env.PI_TEST_TTY_WIDTH ?? 160),
  });
  if (process.env.PI_TEST_STDOUT_TTY === "1") {
    Object.defineProperty(process.stdout, "isTTY", { value: true });
  }
  if (process.env.PI_TEST_STDIN_TTY === "1") {
    Object.defineProperty(process.stdin, "isTTY", { value: true });
  }
  const sink = process.env.PI_TEST_DISPLAY_SINK;
  const marker = process.env.PI_TEST_DISPLAY_MARKER;
  process.stderr.write = new Proxy(process.stderr.write, {
    apply(target, receiver, args) {
      const chunk: unknown = args[0];
      if (typeof chunk === "string" && chunk.startsWith("[pi] ") && marker) {
        if (sink === "throw") {
          writeFileSync(marker, "throw");
          throw new Error("Synthetic display sink unavailable");
        }
        if (sink === "backpressure") {
          writeFileSync(marker, "backpressure");
          return false;
        }
      }
      return Reflect.apply(target, receiver, args);
    },
  });
  // Observe the actual native pipe error without installing an error handler that
  // could mask a production listener failure.
  process.stderr.emit = new Proxy(process.stderr.emit, {
    apply(target, receiver, args) {
      const error: unknown = args[1];
      if (
        marker &&
        sink === "disconnect" &&
        args[0] === "error" &&
        error &&
        typeof error === "object" &&
        "code" in error
      ) {
        writeFileSync(marker, String(error.code));
      }
      return Reflect.apply(target, receiver, args);
    },
  });
}
