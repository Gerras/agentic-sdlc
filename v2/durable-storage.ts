import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { openNodeSqliteDatabase } from "@earendil-works/pi-durable/storage/sqlite/node";

const writerBusyTimeoutMs = 150;

/** Recognizes the native SQLite contention error without masking other storage faults. */
export function sqliteBusy(error: unknown) {
  return error instanceof Error && "errcode" in error && error.errcode === 5;
}

/** Takes SQLite exclusive ownership on the very connection used by Pi until storage closes. */
export async function openRunStorage(path: string) {
  const database = await openNodeSqliteDatabase(path, { busyTimeoutMs: writerBusyTimeoutMs });
  try {
    // WAL SQLite holds the exclusive lock after this immediate transaction, including between commits.
    await database.exec("PRAGMA locking_mode = EXCLUSIVE");
    await database.transaction(async () => {});
    return await SqliteStorage.open(database);
  } catch (error) {
    await database.close().catch(() => {});
    throw error;
  }
}
