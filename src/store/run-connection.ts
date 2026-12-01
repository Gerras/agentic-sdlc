import { realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Prisma } from "../generated/prisma/client.js";
import { connectRunDatabase, openRunDatabase } from "./run-database.js";

// SQLite can wait up to ten seconds at either end of a write transaction.
const transactionTimeoutMs = 30_000;
const pending = new Map<string, Promise<void>>();

export type RunQueries = Pick<Prisma.TransactionClient, "run" | "initialIntent">;

export interface RunConnection {
  readonly ledgerId: string;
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

export async function openRunConnection(path: string): Promise<RunConnection> {
  const canonicalPath = canonicalRunDatabasePath(path);
  const key = process.platform === "win32" ? canonicalPath.toLowerCase() : canonicalPath;
  const { client: initialClient, ledgerId } = await queueDatabaseOperation(key, () =>
    openRunDatabase(canonicalPath),
  );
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
      client ??= await connectRunDatabase(canonicalPath, ledgerId);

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
