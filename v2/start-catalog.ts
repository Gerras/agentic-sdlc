import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, defineDoc, Harness } from "@earendil-works/pi-durable";
import { openRunStorage, sqliteBusy } from "./durable-storage.js";

const catalogFile = "starts.sqlite";
const catalogDocumentKind = "sdlc.starts";
const catalogWaitMs = 10_000;
const catalogRetryMs = 25;

/** Immutable caller identity and fingerprint; the native catalog records no workflow outcomes. */
export type StartIdentity = {
  planningOnly?: true;
  fromPlan?: string;
  draftDigest?: string;
  requestKey: string;
  fingerprint: string;
  /** Present only for local starts that explicitly selected the Review exhaustion gate. */
  exhaustionTraversalLimit?: number;
  /** Present only for a start with a Plan decision and its pinned run limit. */
  planTraversalLimit?: number;
  project: string;
  specRoot: string;
  change: string;
};

/** One reserved UUID and its original start position within the state directory. */
export type StartReservation = StartIdentity & {
  runId: string;
  order: number;
  storeIdentity: string | null;
};

const Starts = defineDoc<{ entries: StartReservation[] }>({
  kind: catalogDocumentKind,
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ entries: [] }),
  checkpointWhen: () => true,
});

/** Acquires just the short-lived native catalog writer, leaving per-run ownership independent. */
async function openCatalog(directory: string) {
  const until = Date.now() + catalogWaitMs;
  for (;;) {
    try {
      return await openRunStorage(join(directory, catalogFile));
    } catch (error) {
      if (!sqliteBusy(error) || Date.now() >= until) {
        throw error;
      }
      await delay(catalogRetryMs);
    }
  }
}

/** Opens the model-free native catalog, always releasing ownership before returning to a run. */
async function withCatalog<T>(directory: string, action: (harness: Harness) => Promise<T>) {
  const storage = await openCatalog(directory);
  let harness: Harness;
  try {
    harness = await Harness.open(
      storage,
      {
        models: createModels(),
        registry: createRegistry(),
      },
      context,
    );
  } catch (error) {
    await storage.close(context);
    throw error;
  }
  try {
    return await action(harness);
  } finally {
    await harness.close(context);
  }
}

/** Atomically reserves one UUID/order or returns the exact original reservation on key replay. */
export async function reserveStart(directory: string, identity: StartIdentity) {
  return withCatalog(directory, async (harness) => {
    const root = await harness.root(context);
    return root.commit(async (tx) => {
      const catalog = await tx.doc(Starts, root.id);
      const existing = catalog.entries.find((entry) => entry.requestKey === identity.requestKey);
      if (existing) {
        if (existing.fingerprint !== identity.fingerprint) {
          throw new Error("Conflicting start request key");
        }
        return { ...existing };
      }
      const reserved = {
        ...identity,
        runId: randomUUID(),
        order: catalog.entries.length + 1,
        storeIdentity: null,
      };
      catalog.entries.push(reserved);
      return reserved;
    }, context);
  });
}

/** Re-reads the current reservation while a caller holds the specific run's writer. */
export async function findStart(directory: string, runId: string) {
  if (!existsSync(join(directory, catalogFile))) {
    throw new Error("Missing start catalog");
  }
  return withCatalog(directory, async (harness) => {
    const root = await harness.root(context);
    const catalog = await harness.snapshot(Starts, root.id, context);
    const existing = catalog?.entries.find((entry) => entry.runId === runId);
    if (!existing) {
      throw new Error("Missing reserved start");
    }
    return existing;
  });
}

/** Attaches the committed native admission identity before that Run may dispatch any effect. */
export async function attachStart(
  directory: string,
  reservation: StartReservation,
  storeIdentity: string,
) {
  if (reservation.storeIdentity === storeIdentity) {
    return;
  }
  await withCatalog(directory, async (harness) => {
    const root = await harness.root(context);
    await root.commit(async (tx) => {
      const catalog = await tx.doc(Starts, root.id);
      const entry = catalog.entries.find((item) => item.runId === reservation.runId);
      if (
        !entry ||
        entry.fingerprint !== reservation.fingerprint ||
        (entry.storeIdentity !== null && entry.storeIdentity !== storeIdentity)
      ) {
        throw new Error("Reserved run store identity changed");
      }
      entry.storeIdentity = storeIdentity;
    }, context);
  });
}

/** Reads the original order for a selected change without admitting or scheduling any task. */
export async function startHistory(
  directory: string,
  project: string,
  specRoot: string,
  change: string,
) {
  if (!existsSync(join(directory, catalogFile))) {
    return [];
  }
  return withCatalog(directory, async (harness) => {
    const root = await harness.root(context);
    const catalog = await harness.snapshot(Starts, root.id, context);
    return (catalog?.entries ?? []).filter(
      (entry) =>
        entry.project === project && entry.specRoot === specRoot && entry.change === change,
    );
  });
}
