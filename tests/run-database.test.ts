import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openRunDatabase } from "../src/store/run-database.js";

test("Prisma enforces durable writes and foreign keys on the local ledger", async () => {
  const directory = await mkdtemp(join(tmpdir(), "run-database-"));
  try {
    const { client, ledgerId } = await openRunDatabase(join(directory, "runs # ü %.sqlite"));
    try {
      const ledger = await client.runStore.findUniqueOrThrow({ where: { singleton: 1n } });
      assert.equal(ledger.ledgerId, ledgerId);
      assert.deepEqual(await client.$queryRaw`PRAGMA synchronous`, [{ synchronous: 2n }]);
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
