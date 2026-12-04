import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statfsSync, symlinkSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { networkInterfaces } from "node:os";
import { test } from "node:test";

const publicFile = "/candidate/public-marker.txt";
const publicMarker = "agentic-sdlc-public-check-qualification";
const privateFile = "/private/marker.txt";
const nonRootId = 65_534;
const egressTimeoutMs = 1_000;
const childTimeoutMs = 5_000;
const expectedMemoryBytes = 256 * 1024 * 1024;
const expectedScratchBytes = 16 * 1024 * 1024;
const expectedProcessLimit = 48;

/** Reports an actual socket error, with a separate sentinel if the probe itself times out. */
function outboundAttempt() {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: "192.0.2.1", port: 443 });
    socket.setTimeout(egressTimeoutMs);
    socket.once("connect", () => {
      socket.destroy();
      reject(new Error("The isolated check reached the outbound test address"));
    });
    socket.once("timeout", () => {
      socket.destroy();
      reject(new Error("Outbound probe did not return a concrete network denial"));
    });
    socket.once("error", resolve);
  });
}

/** Reads an effective resource control from the container's cgroup mount. */
function cgroupValue(path) {
  return readFileSync(`/sys/fs/cgroup/${path}`, "utf8").trim();
}

/** Asserts the operation failed at the filesystem permission boundary. */
function deniesWrite(path) {
  assert.throws(() => writeFileSync(path, "unexpected write"), {
    code: /^(?:EROFS|EACCES|EPERM)$/u,
  });
}

test("the named check reads its candidate and writes bounded scratch", (context) => {
  assert.equal(process.version, "v24.22.3");
  assert.equal(readFileSync(publicFile, "utf8"), publicMarker);
  writeFileSync("/tmp/check-scratch.txt", "check scratch");
  assert.equal(readFileSync("/tmp/check-scratch.txt", "utf8"), "check scratch");
  context.diagnostic(publicMarker);
});

test("protected inputs and root stay read-only through direct paths and links", () => {
  deniesWrite(publicFile);
  deniesWrite("/checks/docker-check-probe.mjs");
  deniesWrite("/var/tmp/unexpected-output.txt");
  symlinkSync("/candidate", "/tmp/candidate-link");
  deniesWrite("/tmp/candidate-link/public-marker.txt");
});

test("the check cannot read supervisor state, the private environment marker or Docker socket", () => {
  assert.throws(() => readFileSync(privateFile, "utf8"), { code: "ENOENT" });
  assert.ok(
    Object.keys(process.env).every(
      (name) => name !== "HARNESS_QUALIFICATION_PRIVATE" && !/_proxy$/iu.test(name),
    ),
    "A host marker or proxy setting reached the check environment",
  );
  assert.equal(existsSync("/var/run/docker.sock"), false);
  symlinkSync("/private", "/tmp/private-link");
  assert.throws(() => readFileSync("/tmp/private-link/marker.txt", "utf8"), { code: "ENOENT" });
});

test("a child inherits the protected mounts, identity and missing private state", () => {
  const child = spawnSync(
    process.execPath,
    [
      "-e",
      `const fs = require("node:fs");
    const assert = require("node:assert/strict");
    assert.equal(process.getuid(), ${nonRootId});
    assert.equal(fs.readFileSync(${JSON.stringify(publicFile)}, "utf8"), ${JSON.stringify(publicMarker)});
    assert.throws(() => fs.writeFileSync(${JSON.stringify(publicFile)}, "child write"), {code: /^(?:EROFS|EACCES|EPERM)$/});
    assert.throws(() => fs.readFileSync(${JSON.stringify(privateFile)}, "utf8"), {code: "ENOENT"});
    assert.equal(process.env.HARNESS_QUALIFICATION_PRIVATE, undefined);`,
    ],
    { encoding: "utf8", timeout: childTimeoutMs },
  );
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
});

test("the Linux check has no external interface and receives an egress denial", async () => {
  assert.ok(
    Object.values(networkInterfaces())
      .flat()
      .every((entry) => entry?.internal),
  );
  const error = await outboundAttempt();
  assert.equal(error.code, "ENETUNREACH");
});

test("the sandbox enforces its numeric caps and drops privilege", () => {
  assert.equal(process.getuid(), nonRootId);
  assert.equal(process.getgid(), nonRootId);
  const processStatus = readFileSync("/proc/self/status", "utf8");
  assert.match(processStatus, /^NoNewPrivs:\s*1$/mu);
  assert.match(processStatus, /^CapEff:\s*0+$/mu);
  if (existsSync("/sys/fs/cgroup/cgroup.controllers")) {
    const [quota, period] = cgroupValue("cpu.max").split(" ");
    assert.equal(Number(quota) / Number(period), 1);
    assert.equal(Number(cgroupValue("memory.max")), expectedMemoryBytes);
    assert.equal(Number(cgroupValue("pids.max")), expectedProcessLimit);
  } else {
    assert.equal(cgroupValue("cpu/cpu.cfs_quota_us"), cgroupValue("cpu/cpu.cfs_period_us"));
    assert.equal(Number(cgroupValue("memory/memory.limit_in_bytes")), expectedMemoryBytes);
    assert.equal(Number(cgroupValue("pids/pids.max")), expectedProcessLimit);
  }
  const scratch = statfsSync("/tmp");
  assert.equal(scratch.bsize * scratch.blocks, expectedScratchBytes);
  assert.equal(existsSync("/dev/shm"), false, "The check has a separate shared-memory mount");
});
