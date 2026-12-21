import type { Context } from "@earendil-works/chord/context";
import type { ConversationId, Tx } from "@earendil-works/pi-durable";
import {
  type ObservedUsage,
  releaseUnsent,
  reserveSend,
  SendAdmission,
  type SendOrigin,
  settleSend,
} from "./inference-budget.js";
import { denialMessage, type InferenceDenial } from "./inference-denial.js";
/** The portion of a native task runtime needed by the role's transport admission. */
export type BudgetWriter = {
  conversationId: ConversationId;
  signal: AbortSignal;
  commit(change: (tx: Tx) => Promise<undefined>, context: Context): Promise<void>;
};

/** Connects the native task transaction line to a single role's HTTP fetch guard. */
export function budgetAccess(runtime: BudgetWriter, context: Context) {
  let denied: InferenceDenial | undefined;
  let unresolvedSend: string | undefined;
  return {
    signal: runtime.signal,
    denial: () => denied,
    unresolved: () => unresolvedSend,
    reserve: async (origin: SendOrigin) => {
      let result: Awaited<ReturnType<typeof reserveSend>> | undefined;
      await runtime.commit(async (tx) => {
        result = await reserveSend(tx, runtime.conversationId, origin);
        return undefined;
      }, context);
      if (!result) {
        throw new Error("Inference reservation did not commit");
      }
      if (result.kind === SendAdmission.Denied) {
        denied = result.denial;
        throw new Error(denialMessage(denied));
      }
      unresolvedSend = result.sendId;
      return result.sendId;
    },
    settle: async (sendId: string, httpStatus: number, usage: ObservedUsage | null) => {
      await runtime.commit(async (tx) => {
        await settleSend(tx, runtime.conversationId, sendId, httpStatus, usage);
        return undefined;
      }, context);
      if (unresolvedSend === sendId) {
        unresolvedSend = undefined;
      }
    },
    release: async (sendId: string) => {
      await runtime.commit(async (tx) => {
        await releaseUnsent(tx, runtime.conversationId, sendId);
        return undefined;
      }, context);
      if (unresolvedSend === sendId) {
        unresolvedSend = undefined;
      }
    },
  };
}

/** The narrow reservation and cancellation operations required by the native transport. */
export type BudgetAccess = ReturnType<typeof budgetAccess>;
