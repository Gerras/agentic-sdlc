import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Prisma } from "../generated/prisma/client.js";
import { connectRunDatabase, createRunDatabaseClient, openRunDatabase } from "./run-database.js";
import type { ChangeIdentity } from "./run-record.js";

// SQLite can wait up to ten seconds at either end of a write transaction.
const transactionTimeoutMs = 30_000;
const pending = new Map<string, Promise<void>>();

/** Limits normal transactions to the ledger's mutable and readable models. */
export type RunQueries = Pick<
  Prisma.TransactionClient,
  | "run"
  | "initialIntent"
  | "policyEvent"
  | "workflowDispatchIntent"
  | "workflowStageResult"
  | "workflowStageFailure"
  | "workflowArtifact"
>;

export interface RunConnection {
  readonly ledgerId: string;
  readonly databasePath: string;
  close(): Promise<void>;
  read<T>(operation: (db: RunQueries) => Promise<T>): Promise<T>;
  write<T>(operation: (db: RunQueries) => Promise<T>): Promise<T>;
}

function canonicalRunDatabasePath(path: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
      throw error;
    }
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw error;
    }
    return join(realpathSync(dirname(path)), basename(path));
  }
}

// The SQLite adapter waits synchronously on a busy database. Queue local connections so a wait
// on one cannot stop another from resuming its transaction on this event loop.
async function queueDatabaseOperation<T>(key: string, operation: () => Promise<T>) {
  const next = (pending.get(key) ?? Promise.resolve()).then(operation);
  const settled = next.then(
    () => undefined,
    () => undefined,
  );
  pending.set(key, settled);
  try {
    return await next;
  } finally {
    if (pending.get(key) === settled) {
      pending.delete(key);
    }
  }
}

function databaseQueueKey(canonicalPath: string): string {
  return process.platform === "win32" ? canonicalPath.toLowerCase() : canonicalPath;
}

export function readOnlyRunConnection<T>(
  path: string,
  operation: (db: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return queueDatabaseOperation(databaseQueueKey(path), async () => {
    if (!lstatSync(path).isFile() || realpathSync(path) !== path) {
      throw new Error("The original ledger is no longer at its recorded location");
    }
    // An inspection can only read an existing ledger. It cannot initialize or upgrade it.
    const client = createRunDatabaseClient(path, true);
    try {
      return await client.$transaction(operation, { timeout: transactionTimeoutMs });
    } finally {
      await client.$disconnect();
    }
  });
}

export function readRunLocation(path: string, runId: string) {
  return readOnlyRunConnection(path, async (db) => {
    // Select only v1 columns so a run can be located before any migration.
    const run = await db.run.findUnique({ where: { runId }, select: { project: true } });
    if (!run) {
      throw new Error(`Unknown run ${runId}`);
    }
    const ledger = await db.runStore.findUnique({
      where: { singleton: 1n },
      select: { ledgerId: true },
    });
    if (!ledger) {
      throw new Error("Run store has no ledger ID");
    }
    return { project: run.project, ledgerId: ledger.ledgerId };
  });
}

/** Checks for a run without altering the ledger layout and verifies its original identity. */
export function hasCommittedRun(
  databasePath: string,
  ledgerId: string,
  { specRoot, change }: ChangeIdentity,
): Promise<boolean> {
  return readOnlyRunConnection(databasePath, async (db) => {
    const ledger = await db.runStore.findUnique({
      where: { singleton: 1n },
      select: { ledgerId: true },
    });
    if (ledger?.ledgerId !== ledgerId) {
      throw new Error("The original ledger identity changed");
    }
    const run = await db.run.findFirst({
      where: { specRoot, changeId: change },
      select: { runId: true },
    });
    return run !== null;
  });
}

export async function openRunConnection(
  path: string,
  expectedLedgerId?: string,
): Promise<RunConnection> {
  const canonicalPath = expectedLedgerId === undefined ? canonicalRunDatabasePath(path) : path;
  const key = databaseQueueKey(canonicalPath);
  const { client: initialClient, ledgerId } = await queueDatabaseOperation(key, () => {
    if (expectedLedgerId !== undefined && realpathSync(path) !== path) {
      throw new Error("Run store ledger location changed before opening");
    }
    return openRunDatabase(canonicalPath, expectedLedgerId);
  });
  let client: typeof initialClient | undefined = initialClient;
  let closed = false;

  const disconnect = async () => {
    await client?.$disconnect();
    client = undefined;
  };

  const transaction = <T>(operation: (db: Prisma.TransactionClient) => Promise<T>) =>
    queueDatabaseOperation(key, async () => {
      if (closed) {
        throw new Error("Run store connection is closed");
      }
      if (!client) {
        if (canonicalRunDatabasePath(canonicalPath) !== canonicalPath) {
          throw new Error("Run store ledger changed while open");
        }
        client = await connectRunDatabase(canonicalPath, ledgerId);
      }

      try {
        // Keep multi-query Prisma relation reads on one SQLite snapshot.
        return await client.$transaction(operation, { timeout: transactionTimeoutMs });
      } catch (error) {
        // A busy COMMIT can leave SQLite's transaction open even after Prisma releases its
        // adapter mutex. Close the native connection before the next queued operation can run.
        try {
          await disconnect();
        } catch (disconnectError) {
          closed = true;
          throw new AggregateError(
            [error, disconnectError],
            "Run store transaction cleanup failed",
          );
        }
        throw error;
      }
    });

  return {
    ledgerId,
    databasePath: canonicalPath,
    close: () =>
      queueDatabaseOperation(key, async () => {
        closed = true;
        await disconnect();
      }),
    read: transaction,
    write: (operation) =>
      transaction(async (db) => {
        // Prisma begins a deferred transaction. Writing the singleton's existing value takes
        // the SQLite writer lock before any decision or report read, including across processes.
        const ledger = { ledgerId };
        const rows = await db.runStore.updateMany({
          where: { singleton: 1n, ...ledger },
          data: ledger,
        });
        if (rows.count !== 1) {
          throw new Error("Run store ledger changed while open");
        }
        return operation(db);
      }),
  };
}
