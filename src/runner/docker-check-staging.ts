import {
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
const stagedDirectories = ["candidate", "checks", "docker-config"] as const;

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

/** Revalidates a bounded, regular claim record at the deterministic path. */
function assertClaim(root: string, claim: string) {
  assertLocalDirectory(root);
  const path = join(root, claimFile);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (
    !stat?.isFile() ||
    stat.size !== Buffer.byteLength(claim) ||
    readFileSync(path, "utf8") !== claim
  ) {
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

/** Reserves or reopens staging under the run writer lock before publishing any input files. */
export function openCheckStaging(
  { directory, key, ledgerId }: FixtureCheckStaging,
  endpoint: string,
) {
  assertLocalDirectory(directory);
  if (!/^[a-f0-9]{64}$/u.test(key)) {
    throw new QualificationError("Verify staging requires a valid attempt key");
  }
  const root = join(directory, `${fixtureCheckContainerPrefix}${key}`);
  const claim = JSON.stringify({ ledgerId, key, endpoint });
  if (!lstatSync(root, { throwIfNoEntry: false })) {
    mkdirSync(root, { mode: 0o700 });
  }
  assertLocalDirectory(root);
  // A stop after mkdir and before its claim cannot have staged any input files.
  if (readdirSync(root).length === 0) {
    writeFileSync(join(root, claimFile), claim, { flag: "wx", mode: 0o600 });
  }
  assertClaim(root, claim);

  return {
    root,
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
      for (const child of stagedDirectories) {
        removeChild(root, child);
      }
      if (readdirSync(root).some((name) => name !== claimFile)) {
        throw new QualificationError("Verify staging contains an unexpected file");
      }
      unlinkSync(join(root, claimFile));
      rmdirSync(root);
    },
  };
}
