import { resolve } from "node:path";
import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import BetterSqlite3 from "better-sqlite3";
import { PrismaClient } from "../generated/prisma/client.js";
import { initializeRunSchema } from "./run-schema.js";

const busyTimeoutMs = 10_000;

export async function openRunDatabase(
  databasePath: string,
  expectedLedgerId?: string,
): Promise<{ client: PrismaClient; ledgerId: string }> {
  const path = resolve(databasePath);
  // On POSIX a separate SQLite library could release this driver's locks when closing the file.
  const bootstrap = new BetterSqlite3(path, {
    fileMustExist: expectedLedgerId !== undefined,
    timeout: busyTimeoutMs,
  });
  let ledgerId: string;
  try {
    bootstrap.pragma("synchronous = FULL");
    ledgerId = initializeRunSchema(bootstrap, expectedLedgerId);
  } finally {
    bootstrap.close();
  }

  return { client: await connectRunDatabase(path, ledgerId), ledgerId };
}

export function createRunDatabaseClient(path: string, readOnly = false): PrismaClient {
  // This adapter takes a native file path and only strips a leading "file:".
  const adapter = new PrismaBetterSqlite3({
    url: path,
    timeout: busyTimeoutMs,
    readonly: readOnly,
    fileMustExist: true,
  });
  return new PrismaClient({ adapter });
}

export async function connectRunDatabase(path: string, ledgerId: string): Promise<PrismaClient> {
  const client = createRunDatabaseClient(path);
  try {
    await client.$executeRaw`PRAGMA synchronous = FULL`;
    const ledger = await client.runStore.findUnique({ where: { singleton: 1n } });
    if (ledger?.ledgerId !== ledgerId) {
      throw new Error("Run store ledger changed while open");
    }
    return client;
  } catch (error) {
    await client.$disconnect();
    throw error;
  }
}
