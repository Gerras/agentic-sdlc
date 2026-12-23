import cp from "node:child_process";
import { existsSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename, dirname } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { Harness } from "@earendil-works/pi-durable";
import { Run } from "../../v2/workflow-state.js";

const marker = process.env.PI_TEST_START_KILL;

/** Kills just the test CLI after storing the real committed identity, once per armed marker. */
function interrupt(boundary: string, runId: string) {
  if (marker && existsSync(marker) && readFileSync(marker, "utf8") === boundary) {
    writeFileSync(marker, runId);
    writeSync(process.stderr.fd, `Interrupted ${boundary} ${runId}\n`);
    process.kill(process.pid, "SIGKILL");
  }
}

// A completed native Git checkout can be interrupted before the initial Run transaction.
cp.execFileSync = new Proxy(cp.execFileSync, {
  apply(target, receiver, args) {
    const result = Reflect.apply(target, receiver, args);
    const command: unknown = args[0];
    const argv: unknown = args[1];
    const options: unknown = args[2];
    if (
      command === "git" &&
      Array.isArray(argv) &&
      argv.includes("checkout") &&
      argv.includes("--detach") &&
      options &&
      typeof options === "object" &&
      "cwd" in options &&
      typeof options.cwd === "string" &&
      basename(options.cwd) === "candidate"
    ) {
      interrupt("checkout", basename(dirname(options.cwd)));
    }
    return result;
  },
});
syncBuiltinESMExports();

Harness.open = new Proxy(Harness.open, {
  async apply(target, receiver, args) {
    const harness: Awaited<ReturnType<typeof Harness.open>> = await Reflect.apply(
      target,
      receiver,
      args,
    );
    harness.root = new Proxy(harness.root, {
      async apply(method, instance, parameters) {
        const root: Awaited<ReturnType<typeof harness.root>> = await Reflect.apply(
          method,
          instance,
          parameters,
        );
        root.commit = new Proxy(root.commit, {
          async apply(commit, conversation, commitArgs) {
            const result: unknown = await Reflect.apply(commit, conversation, commitArgs);
            if (
              result &&
              typeof result === "object" &&
              "fingerprint" in result &&
              "order" in result &&
              "runId" in result &&
              typeof result.runId === "string"
            ) {
              interrupt("reservation", result.runId);
            }
            if (marker && existsSync(marker) && readFileSync(marker, "utf8") === "intent") {
              const doc = await harness.snapshot(Run, root.id, context);
              if (
                doc?.state &&
                typeof doc.state === "object" &&
                "admission" in doc.state &&
                doc.state.admission &&
                typeof doc.state.admission === "object" &&
                "runId" in doc.state.admission &&
                typeof doc.state.admission.runId === "string"
              ) {
                interrupt("intent", doc.state.admission.runId);
              }
            }
            return result;
          },
        });
        return root;
      },
    });
    return harness;
  },
});

// The existing audit marker comes after the awaited initial Run/Budget/task commit.
process.stderr.write = new Proxy(process.stderr.write, {
  apply(target, receiver, args) {
    const chunk: unknown = args[0];
    if (typeof chunk === "string") {
      const admitted = /^Run admitted ([0-9a-f-]+) PID (\d+)\n$/u.exec(chunk);
      if (admitted?.[1] && Number(admitted[2]) === process.pid) {
        interrupt("admission", admitted[1]);
      }
    }
    return Reflect.apply(target, receiver, args);
  },
});
