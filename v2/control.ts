export const ControlAction = { Pause: "pause", Cancel: "cancel", Close: "close" } as const;
export const OperatorRequest = { Pause: Symbol("pause"), Cancel: Symbol("cancel") } as const;
export const PauseStatus = { Requested: "requested", Paused: "paused" } as const;

/** A pause intent is separate from the phase snapshot, but committed in the same native Run. */
export type PauseRecord = {
  runId: string;
  taskId: number;
  status: (typeof PauseStatus)[keyof typeof PauseStatus];
};

/** Recognizes only explicit control requests, preserving ordinary AbortSignal shutdown behavior. */
export function controlAction(signal?: AbortSignal) {
  const reason: unknown = signal?.reason;
  if (reason === OperatorRequest.Pause) {
    return ControlAction.Pause;
  }
  if (reason === OperatorRequest.Cancel) {
    return ControlAction.Cancel;
  }
  return ControlAction.Close;
}
