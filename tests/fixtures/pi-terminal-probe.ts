import cp from "node:child_process";
import { appendFileSync, writeSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { AgentSession } from "@earendil-works/pi-coding-agent";
import { Harness } from "@earendil-works/pi-durable";

const trace = process.env.PI_TERMINAL_EFFECTS;
const boundary = process.env.PI_TEST_KILL_AT;

/** Observes the actual SDK, scheduler and child process entry points without substituting them. */
function note(effect: string) {
  if (trace) {
    appendFileSync(trace, `${effect}\n`);
  }
}

AgentSession.prototype.prompt = new Proxy(AgentSession.prototype.prompt, {
  apply(target, receiver, args) {
    note("role");
    return Reflect.apply(target, receiver, args);
  },
});
Harness.open = new Proxy(Harness.open, {
  async apply(target, receiver, args) {
    const harness: Awaited<ReturnType<typeof Harness.open>> = await Reflect.apply(
      target,
      receiver,
      args,
    );
    harness.resume = new Proxy(harness.resume, {
      apply(method, instance, parameters) {
        note("scheduler");
        return Reflect.apply(method, instance, parameters);
      },
    });
    const originalRoot = harness.root.bind(harness);
    harness.root = async (...args) => {
      const root = await originalRoot(...args);
      const commit = root.commit.bind(root);
      root.commit = async (change, context, options) => {
        let decision = false;
        const result = await commit(
          (tx) => {
            const signal = tx.signal.bind(tx);
            tx.signal = (...parameters) => {
              decision = true;
              note("decision");
              return signal(...parameters);
            };
            return change(tx);
          },
          context,
          options,
        );
        const stopAfterSignal =
          boundary === "Replan committed" ||
          boundary === "Critical decision" ||
          boundary === "Plan decision";
        if (stopAfterSignal && decision && result === "delivered") {
          writeSync(process.stderr.fd, "Decision signal committed\n");
          process.kill(process.pid, "SIGKILL");
        }
        return result;
      };
      return root;
    };
    return harness;
  },
});

/** Observes actual child process calls before forwarding to Node. */
function noteChild(args: unknown[]) {
  const executable = args[0];
  const argv = args[1];
  if (typeof executable === "string" && /(?:^|[\\/])docker(?:\.exe)?$/iu.test(executable)) {
    if (Array.isArray(argv) && argv.includes("create")) {
      note("check-create");
    } else if (Array.isArray(argv) && argv.includes("start") && argv.includes("--attach")) {
      note("check-attach");
    } else {
      note("docker");
    }
  } else if (typeof executable === "string" && /(?:^|[\\/])git(?:\.exe)?$/iu.test(executable)) {
    note("git");
  } else if (
    Array.isArray(argv) &&
    argv.some((value: unknown) => typeof value === "string" && /[\\/]worker\.js$/u.test(value))
  ) {
    note("tool");
  }
}

cp.spawnSync = new Proxy(cp.spawnSync, {
  apply(target, receiver, args) {
    noteChild(args);
    return Reflect.apply(target, receiver, args);
  },
});
cp.execFileSync = new Proxy(cp.execFileSync, {
  apply(target, receiver, args) {
    noteChild(args);
    return Reflect.apply(target, receiver, args);
  },
});
const nativeExecFile = cp.execFile;
// The native custom promisify property is nonconfigurable. Forward the original
// overloads through a wrapper with its own traced custom property.
const observedExecFile = ((...args: unknown[]) => {
  noteChild(args);
  return Reflect.apply(nativeExecFile, cp, args);
}) as typeof cp.execFile;
const nativePromisified: unknown = Reflect.get(nativeExecFile, promisify.custom);
if (typeof nativePromisified !== "function") {
  throw new Error("Missing native execFile promisify implementation");
}
Object.defineProperty(observedExecFile, promisify.custom, {
  value: new Proxy(nativePromisified, {
    apply(method, receiver, args) {
      noteChild(args);
      return Reflect.apply(method, receiver, args);
    },
  }),
});
cp.execFile = observedExecFile;
syncBuiltinESMExports();

// Model an installed-profile revision during completed replay. Import the actual
// built CLI module, not the test build. The production terminal projection must
// depend on its original committed evidence, independently of this new setting.
const cli = process.argv[1];
if (
  boundary === "Acceptance committed" &&
  cli &&
  /[\\/]dist[\\/]v2[\\/]cli\.js$/u.test(cli) &&
  process.argv.includes("--resume") &&
  !process.argv.includes("--decision")
) {
  const module: unknown = await import(new URL("./check-container.js", pathToFileURL(cli)).href);
  if (
    !module ||
    typeof module !== "object" ||
    !("checkProfile" in module) ||
    !module.checkProfile ||
    typeof module.checkProfile !== "object" ||
    !Reflect.set(module.checkProfile, "outputLimitBytes", 1)
  ) {
    throw new Error("Could not simulate an installed check-profile revision");
  }
  writeSync(process.stderr.fd, "Test installed profile revision active\n");
}

// The production audit marker follows the awaited native transition. Only this test
// process is stopped synchronously before the next application statement.
process.stderr.write = new Proxy(process.stderr.write, {
  apply(target, receiver, args) {
    const chunk: unknown = args[0];
    const marker =
      typeof chunk === "string" &&
      /^(Acceptance committed|Architecture approved|Review approved|Replan committed|Plan revision committed|Split approved|Prerequisite committed)(?: [0-9a-f-]+)? PID (\d+)\n$/u.exec(
        chunk,
      );
    if (
      typeof chunk === "string" &&
      marker &&
      (marker[1] === boundary ||
        (boundary === "Split handoff" &&
          (marker[1] === "Split approved" || marker[1] === "Prerequisite committed"))) &&
      Number(marker[2]) === process.pid
    ) {
      writeSync(process.stderr.fd, chunk);
      process.kill(process.pid, "SIGKILL");
      return true;
    }
    return Reflect.apply(target, receiver, args);
  },
});
