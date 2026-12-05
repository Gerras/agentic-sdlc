import {
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { QualificationError } from "./docker-check-command.js";

export const fixtureCheckContainerPrefix = "agentic-fixture-verify-";
const claimFile = "owner.json";
const socketFile = "container.json";
const claimTemporary = `${claimFile}.pending`;
const socketTemporary = `${socketFile}.pending`;
const stagedDirectories = ["candidate", "checks", "docker-config"] as const;
const ownedStagingEntries = new Set<string>([
  ...stagedDirectories,
  claimFile,
  socketFile,
  claimTemporary,
  socketTemporary,
]);

/** Identifies one Verify attempt's staging in its canonical, project-external ledger directory. */
export type FixtureCheckStaging = {
  readonly directory: string;
  readonly key: string;
  readonly ledgerId: string;
};

/** Validates a staging directory before any of its contents can be reused or removed. */
function assertLocalDirectory(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat?.isDirectory() || realpathSync(path) !== path) {
    throw new QualificationError("Verify staging is not an owned local directory");
  }
}

/** Checks a bounded, regular claim file against the expected bytes. */
function matchesClaim(path: string, claim: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  return (
    stat?.isFile() && stat.size === Buffer.byteLength(claim) && readFileSync(path, "utf8") === claim
  );
}

/** Removes only a regular publication temporary, optionally checking its partial claim bytes. */
function discardTemporary(path: string, expected?: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined) {
    return;
  }
  if (
    !stat.isFile() ||
    (expected !== undefined &&
      (stat.size > Buffer.byteLength(expected) || !expected.startsWith(readFileSync(path, "utf8"))))
  ) {
    throw new QualificationError("Verify staging has a foreign claim temporary");
  }
  unlinkSync(path);
}

/** Publishes a complete claim atomically and preserves any file already at the final path. */
function publishClaim(path: string, bytes: string) {
  const temporary = `${path}.pending`;
  writeFileSync(temporary, bytes, { mode: 0o600, flag: "wx" });
  linkSync(temporary, path);
  unlinkSync(temporary);
}

/** Confirms the owned root and its published metadata have not changed before filesystem writes. */
function assertClaim(root: string, expected: string) {
  assertLocalDirectory(root);
  if (!matchesClaim(join(root, claimFile), expected)) {
    throw new QualificationError("Verify staging ownership or Docker socket does not match");
  }
}

/** Removes a known child only beneath a validated root, rejecting a replaced directory. */
function removeChild(root: string, name: (typeof stagedDirectories)[number]) {
  const path = join(root, name);
  if (lstatSync(path, { throwIfNoEntry: false })) {
    assertLocalDirectory(path);
    rmSync(path, { recursive: true });
  }
}

/** Reopens owned staging and identifies whether a call may have created a container. */
export function openCheckStaging(
  { directory, key, ledgerId }: FixtureCheckStaging,
  endpoint: string,
) {
  assertLocalDirectory(directory);
  if (!/^[a-f0-9]{64}$/u.test(key)) {
    throw new QualificationError("Verify staging requires a valid attempt key");
  }
  const root = join(directory, `${fixtureCheckContainerPrefix}${key}`);
  const owned = JSON.stringify({ ledgerId, key });
  const legacy = JSON.stringify({ ledgerId, key, endpoint });
  if (!lstatSync(root, { throwIfNoEntry: false })) {
    mkdirSync(root, { mode: 0o700 });
  }
  assertLocalDirectory(root);
  const ownerPath = join(root, claimFile);
  if (!lstatSync(ownerPath, { throwIfNoEntry: false })) {
    // Without a published owner, only an interrupted publication can be reclaimed.
    if (readdirSync(root).some((name) => name !== claimTemporary)) {
      throw new QualificationError("Verify staging ownership or Docker socket does not match");
    }
    discardTemporary(join(root, claimTemporary), owned);
    publishClaim(ownerPath, owned);
  }
  const legacyOwner = matchesClaim(ownerPath, legacy);
  const claim = legacyOwner ? legacy : owned;
  assertClaim(root, claim);
  const socketPath = join(root, socketFile);
  const socketClaim = JSON.stringify({ endpoint });
  const hasSocket = lstatSync(socketPath, { throwIfNoEntry: false }) !== undefined;
  if (hasSocket && !matchesClaim(socketPath, socketClaim)) {
    throw new QualificationError("Verify staging ownership or Docker socket does not match");
  }
  discardTemporary(join(root, claimTemporary), owned);
  // A create can only follow publication of container.json. An unpublished temporary is unused.
  discardTemporary(join(root, socketTemporary));

  return {
    root,
    mayHaveContainer: legacyOwner || hasSocket,
    /** Pins the socket before Docker can accept a create, including when its reply is lost. */
    claimContainer() {
      assertClaim(root, claim);
      if (lstatSync(socketPath, { throwIfNoEntry: false })) {
        if (!matchesClaim(socketPath, socketClaim)) {
          throw new QualificationError("Verify staging ownership or Docker socket does not match");
        }
        return;
      }
      publishClaim(socketPath, socketClaim);
    },
    /** Recreates a private CLI config before contacting the claimed local daemon. */
    prepareConfig() {
      assertClaim(root, claim);
      removeChild(root, "docker-config");
      const config = join(root, "docker-config");
      mkdirSync(config, { mode: 0o700 });
      writeFileSync(join(config, "config.json"), "{}", { mode: 0o600 });
      return config;
    },
    /** Clears previous input files only after the caller reconciles the prior container. */
    resetInputs() {
      assertClaim(root, claim);
      removeChild(root, "candidate");
      removeChild(root, "checks");
    },
    /** Removes staged files before the claim so interrupted cleanup remains recoverable. */
    remove() {
      assertClaim(root, claim);
      if (readdirSync(root).some((name) => !ownedStagingEntries.has(name))) {
        throw new QualificationError("Verify staging contains an unexpected file");
      }
      const socket = lstatSync(socketPath, { throwIfNoEntry: false });
      if (socket && !matchesClaim(socketPath, socketClaim)) {
        throw new QualificationError("Verify staging ownership or Docker socket does not match");
      }
      for (const child of stagedDirectories) {
        removeChild(root, child);
      }
      if (socket) {
        unlinkSync(socketPath);
      }
      discardTemporary(join(root, socketTemporary));
      discardTemporary(join(root, claimTemporary), owned);
      unlinkSync(ownerPath);
      rmdirSync(root);
    },
  };
}
