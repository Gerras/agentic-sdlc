import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const metadataTimeoutMs = 10_000;
const checkTimeoutMs = 30_000;
const maxOutputBytes = 256 * 1024;
const memoryLimitBytes = 256 * 1024 * 1024;
const scratchLimitBytes = 16 * 1024 * 1024;
const processLimit = 48;
const publicMarker = "agentic-sdlc-public-check-qualification";
const privateMarker = "agentic-sdlc-private-check-qualification";
const publicFile = "public-marker.txt";
const probeFile = "docker-check-probe.mjs";
const fixture = fileURLToPath(new URL(`./fixtures/${probeFile}`, import.meta.url));

/** Names the local Docker executable and immutable image for this qualification. */
type QualificationTarget = { executable: string; context: string; image: string };

/** Requires explicit selection of a host Docker CLI, context and locally available image ID. */
function readTarget(args: readonly string[]): QualificationTarget {
  const [executable, context, image] = args;
  if (
    args.length !== 3 ||
    executable === undefined ||
    !isAbsolute(executable) ||
    context === undefined ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/u.test(context) ||
    image === undefined ||
    !/^sha256:[a-f0-9]{64}$/u.test(image)
  ) {
    throw new Error(
      "Usage: node scripts/qualify-docker-check.ts <absolute docker executable> <local context> <sha256 image ID>",
    );
  }
  return { executable: realpathSync(executable), context, image };
}

/** Runs a bounded Docker CLI operation against the explicitly selected daemon. */
function docker(target: QualificationTarget, args: readonly string[], timeout = metadataTimeoutMs) {
  return execFileSync(target.executable, ["--context", target.context, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout,
    maxBuffer: maxOutputBytes,
    windowsHide: true,
    env: { ...process.env, HARNESS_QUALIFICATION_PRIVATE: privateMarker },
  }).trim();
}

/** Builds a read-only bind spec and rejects host paths that would alter Docker's mount fields. */
function bind(source: string, destination: string) {
  if (!isAbsolute(source) || /[",\r\n\0]/u.test(source)) {
    throw new Error("Docker qualification requires an absolute, unambiguous bind path");
  }
  return `type=bind,source=${source},target=${destination},readonly`;
}

/** Configures the disposable check container with only the two fixture mounts and bounded scratch. */
function checkArguments(
  target: QualificationTarget,
  name: string,
  candidate: string,
  checks: string,
) {
  return [
    "create",
    "--rm",
    `--name=${name}`,
    "--pull=never",
    "--network=none",
    "--read-only",
    "--user=65534:65534",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--cpus=1",
    `--memory=${memoryLimitBytes}`,
    `--memory-swap=${memoryLimitBytes}`,
    `--pids-limit=${processLimit}`,
    `--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=${scratchLimitBytes},mode=1777`,
    `--mount=${bind(candidate, "/candidate")}`,
    `--mount=${bind(checks, "/checks")}`,
    "--workdir=/candidate",
    "--entrypoint=/usr/local/bin/node",
    target.image,
    "--test",
    "--test-reporter=tap",
    `/checks/${probeFile}`,
  ];
}

/** Confirms Docker exposes the two read-only inputs and a read-only container root. */
function inspectMounts(target: QualificationTarget, name: string) {
  const [readOnlyRoot, ...mounts] = docker(target, [
    "container",
    "inspect",
    "--format",
    "{{.HostConfig.ReadonlyRootfs}}\n{{range .Mounts}}{{println .Type .Destination .RW}}{{end}}",
    name,
  ]).split(/\r?\n/u);
  assert.equal(readOnlyRoot, "true");
  assert.deepEqual(mounts.sort(), ["bind /candidate false", "bind /checks false"]);
  return mounts;
}

/** Removes the container returned by create and tolerates normal Docker auto-removal. */
function removeContainer(target: QualificationTarget, containerId: string) {
  try {
    docker(target, ["container", "rm", "--force", containerId]);
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes(`No such container: ${containerId}`)) {
      throw error;
    }
  }
}

/** Runs the fixed probe and checks that the synthetic private marker stayed outside the result. */
function qualify(target: QualificationTarget) {
  const endpoint = docker(target, [
    "context",
    "inspect",
    target.context,
    "--format",
    "{{.Endpoints.docker.Host}}",
  ]);
  assert.match(endpoint, /^(?:npipe:\/\/\/\/\.\/pipe\/|unix:\/\/\/)/u, "Use a local Docker socket");
  const engine = docker(target, [
    "version",
    "--format",
    "{{.Client.Version}} {{.Server.Version}} {{.Server.Os}}/{{.Server.Arch}}",
  ]);
  assert.match(engine, / linux\//u, "The check profile requires Linux containers");
  const installedImage = docker(target, ["image", "inspect", "--format", "{{.Id}}", target.image]);
  assert.equal(installedImage, target.image);

  const parent = realpathSync(tmpdir());
  const root = mkdtempSync(join(parent, "agentic-check-profile-"));
  const name = `agentic-check-profile-${randomUUID()}`;
  let containerId: string | undefined;
  try {
    const [candidate, checks, privateState] = ["candidate", "checks", "private"].map((path) =>
      join(root, path),
    );
    assert.ok(candidate && checks && privateState);
    for (const directory of [candidate, checks, privateState]) {
      mkdirSync(directory);
    }
    const privateFile = join(privateState, "marker.txt");
    writeFileSync(join(candidate, publicFile), publicMarker);
    writeFileSync(privateFile, privateMarker);
    copyFileSync(fixture, join(checks, probeFile));

    const created = docker(target, checkArguments(target, name, candidate, checks));
    assert.match(created, /^[a-f0-9]{64}$/u);
    containerId = created;
    const mounts = inspectMounts(target, containerId);
    const output = docker(target, ["start", "--attach", containerId], checkTimeoutMs);
    const expectedProbes = 6;
    assert.ok(output.includes(`# tests ${expectedProbes}\n`));
    assert.ok(output.includes(`# pass ${expectedProbes}\n`));
    assert.match(output, /^# skipped 0$/mu);
    assert.ok(output.includes(publicMarker));
    assert.ok(!output.includes(privateMarker));
    assert.equal(readFileSync(privateFile, "utf8"), privateMarker);
    assert.equal(readFileSync(join(candidate, publicFile), "utf8"), publicMarker);
    console.log(JSON.stringify({ engine, image: target.image, mounts }, null, 2));
    console.log(output);
  } finally {
    if (containerId !== undefined) {
      removeContainer(target, containerId);
    }
    // Only the directory created by this invocation is eligible for recursive cleanup.
    const actual = realpathSync(root);
    assert.match(relative(parent, actual), /^agentic-check-profile-[^/\\]+$/u);
    rmSync(actual, { recursive: true, force: true });
  }
}

qualify(readTarget(process.argv.slice(2)));
