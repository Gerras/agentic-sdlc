import { existsSync, writeSync } from "node:fs";

// Windows does not deliver POSIX SIGTERM to a Node child through process.kill.
// Emit the same actual process event after the parent observes a held endpoint request.
const path = process.env.PI_TEST_SIGNAL_FILE;
const signal = process.env.PI_TEST_SIGNAL;
if (
  path &&
  (signal === "SIGINT" || signal === "SIGTERM") &&
  /[\\/]dist[\\/]v2[\\/]cli\.js$/u.test(process.argv[1] ?? "")
) {
  const timer = setInterval(() => {
    if (!existsSync(path)) {
      return;
    }
    clearInterval(timer);
    // Exercise signal-exit's registered listener as well as the CLI listener.
    if (process.listenerCount(signal) < 2) {
      throw new Error("Missing actual process signal listeners");
    }
    writeSync(process.stderr.fd, `Qualification process event ${signal}\n`);
    process.emit(signal, signal);
  }, 20);
  timer.unref();
}
