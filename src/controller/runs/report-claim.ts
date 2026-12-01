import { randomUUID } from "node:crypto";
import {
  closeSync,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout } from "node:timers/promises";
import type { ChangeIdentity } from "../../store/run-store.js";
import { hasCode } from "../intake/paths.js";
import { withSqliteGate } from "./local-state.js";

const reportLedgerLock = ".ledger.lock";
const foreignHistory =
  "This change belongs to another run history. Use its original state directory.";

type ProvisionalClaim = {
  ledgerId: string;
  databasePath: string;
};

function readClaim(path: string): Buffer | undefined {
  try {
    if (!lstatSync(path).isFile()) {
      throw new Error(foreignHistory);
    }
    return readFileSync(path);
  } catch (error) {
    if (!hasCode(error, "ENOENT")) {
      throw error;
    }
    return undefined;
  }
}

function readProvisional(claim: string): ProvisionalClaim {
  try {
    const data: unknown = JSON.parse(claim);
    if (
      data &&
      typeof data === "object" &&
      "version" in data &&
      data.version === 1 &&
      "ledgerId" in data &&
      typeof data.ledgerId === "string" &&
      "databasePath" in data &&
      typeof data.databasePath === "string" &&
      isAbsolute(data.databasePath) &&
      basename(data.databasePath) === "runs.sqlite"
    ) {
      return { ledgerId: data.ledgerId, databasePath: data.databasePath };
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      throw error;
    }
  }
  throw new Error(foreignHistory);
}

function hasCommittedRun(claim: ProvisionalClaim, change: ChangeIdentity): boolean {
  const { databasePath, ledgerId } = claim;
  try {
    if (!lstatSync(databasePath).isFile() || realpathSync(databasePath) !== databasePath) {
      throw new Error("The original ledger is no longer at its recorded location");
    }
    using database = new DatabaseSync(databasePath, { readOnly: true, timeout: 10_000 });
    const owner = database.prepare("SELECT ledger_id FROM run_store WHERE singleton = 1").get();
    if (owner?.ledger_id !== ledgerId) {
      throw new Error("The original ledger identity changed");
    }
    return (
      database
        .prepare("SELECT 1 FROM runs WHERE spec_root = ? AND change_id = ?")
        .get(change.specRoot, change.change) !== undefined
    );
  } catch (error) {
    throw new Error("Cannot reconcile the report claim. Use its original state directory.", {
      cause: error,
    });
  }
}

export async function retryReportReplacement<T>(replace: () => T | Promise<T>): Promise<T> {
  const deadline = Date.now() + 1_000;
  for (;;) {
    try {
      return await replace();
    } catch (error) {
      // A Windows reader without delete sharing can briefly block atomic replacement.
      const sharingError =
        process.platform === "win32" &&
        (hasCode(error, "EPERM") || hasCode(error, "EACCES") || hasCode(error, "EBUSY"));
      if (!sharingError || Date.now() >= deadline) {
        throw error;
      }
      await setTimeout(25);
    }
  }
}

async function writeClaim(
  folder: string,
  path: string,
  previous: Buffer | undefined,
  contents: Buffer,
): Promise<void> {
  const temp = join(folder, `.ledger-${randomUUID()}.tmp`);
  writeFileSync(temp, contents, { flag: "wx", mode: 0o600 });
  if (previous !== undefined) {
    try {
      await retryReportReplacement(() => {
        if (!readClaim(path)?.equals(previous)) {
          throw new Error("The report claim changed during replacement. Retry this command.");
        }
        renameSync(temp, path);
      });
      return;
    } catch (error) {
      unlinkSync(temp);
      throw error;
    }
  }
  try {
    linkSync(temp, path);
  } finally {
    unlinkSync(temp);
  }
}

export async function claimLedger(
  folder: string,
  change: ChangeIdentity,
  ledgerId: string,
  databasePath?: string,
): Promise<void> {
  const path = join(folder, ".ledger");
  const previous = readClaim(path);
  const permanent = Buffer.from(`${ledgerId}\n`);
  if (previous?.equals(permanent)) {
    return;
  }
  if (previous !== undefined) {
    const provisional = readProvisional(previous.toString("utf8"));
    const mayReplace =
      provisional.ledgerId === ledgerId ||
      (databasePath !== undefined && !hasCommittedRun(provisional, change));
    if (!mayReplace) {
      throw new Error(foreignHistory);
    }
  }
  const contents =
    databasePath === undefined
      ? permanent
      : Buffer.from(JSON.stringify({ version: 1, ledgerId, databasePath }));
  if (!previous?.equals(contents)) {
    await writeClaim(folder, path, previous, contents);
  }
}

export function withReportGate<T>(folder: string, work: () => T | Promise<T>): Promise<T> {
  const file = join(folder, reportLedgerLock);
  try {
    closeSync(openSync(file, "wx", 0o600));
  } catch (error) {
    if (!hasCode(error, "EEXIST")) {
      throw error;
    }
  }
  if (!lstatSync(file).isFile() || realpathSync(file) !== file) {
    throw new Error("Expected a local report claim lock");
  }
  return withSqliteGate(
    file,
    "Another run is updating this change's reports. Retry this command.",
    work,
  );
}
