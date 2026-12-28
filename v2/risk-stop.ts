import type { ConversationId, Tx } from "@earendil-works/pi-durable";
import { requireAdmissionRisk, riskSummary, writeRisk } from "./risk.js";
import { Role } from "./roles.js";
import {
  RunStatus,
  readTransactionalRun,
  requireWriter,
  type WriterExecution,
  WriterExecutionStatus,
  writeRun,
} from "./workflow-state.js";

/** Retires the current writer and records the exact escalation before the tool can mutate anything. */
export async function stopWriter(
  tx: Tx,
  id: ConversationId,
  role: Role,
  execution: WriterExecution,
  path: string,
) {
  const state = await readTransactionalRun(tx, id);
  requireAdmissionRisk(state.admission);
  const writer = (role === Role.Repair ? state.executions : state.implementations).at(-1);
  requireWriter(writer, execution, role);
  const risk = writeRisk(state.admission, path);
  if (!writer || !risk || state.escalation || state.status !== RunStatus.Running) {
    throw new Error("Stale writer risk decision");
  }
  writer.status = WriterExecutionStatus.Failed;
  state.escalation = {
    ...risk,
    invocationId: writer.invocationId,
    generation: writer.generation,
    requirementsDigest: state.admission.requirementsDigest,
    originalLevel: state.admission.risk.level,
    originalScope: state.admission.task.writeScope,
  };
  state.status = RunStatus.Unverified;
  const reason = riskSummary(state.escalation)?.handoff;
  if (!reason) {
    throw new Error("Missing escalation handoff");
  }
  state.reason = reason;
  await writeRun(tx, id, state);
  return undefined;
}
