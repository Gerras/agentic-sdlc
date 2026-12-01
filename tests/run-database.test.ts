import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readOnlyRunConnection } from "../src/store/run-connection.js";
import { openRunDatabase } from "../src/store/run-database.js";

test("Prisma enforces durable writes and foreign keys on the local ledger", async () => {
  const directory = await mkdtemp(join(tmpdir(), "run-database-"));
  try {
    const databasePath = join(await realpath(directory), "runs # ü %.sqlite");
    const { client, ledgerId } = await openRunDatabase(databasePath);
    try {
      const ledger = await client.runStore.findUniqueOrThrow({ where: { singleton: 1n } });
      assert.equal(ledger.ledgerId, ledgerId);
      assert.deepEqual(await client.$queryRaw`PRAGMA synchronous`, [{ synchronous: 2n }]);
      await assert.rejects(
        readOnlyRunConnection(databasePath, (db) =>
          db.runStore.update({ where: { singleton: 1n }, data: { ledgerId: "overwrite" } }),
        ),
        /readonly database/,
      );
      assert.deepEqual(await client.runStore.findUnique({ where: { singleton: 1n } }), ledger);
      await assert.rejects(
        client.initialIntent.create({
          data: { runId: "missing-run", invocationId: "orphan", stage: "Intake" },
        }),
        { code: "P2003" },
      );
      assert.equal(await client.initialIntent.count(), 0);
    } finally {
      await client.$disconnect();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
