import { createContextKey } from "@earendil-works/chord/context";
import type { Role } from "./roles.js";

export const ActivityKind = {
  Role: "role",
  ToolStart: "tool-start",
  ToolEnd: "tool-end",
  RoleEnd: "role-end",
} as const;

/** Ephemeral native role activity, without prompts, tool output or unverified argument paths. */
export type RoleActivity =
  | { kind: typeof ActivityKind.Role; role: Role; provider: string; model: string; effort: string }
  | { kind: typeof ActivityKind.ToolStart; role: Role; tool: string }
  | { kind: typeof ActivityKind.ToolEnd; role: Role; tool: string; error: boolean; path?: string }
  | { kind: typeof ActivityKind.RoleEnd; role: Role };

/** An optional process-local view carried through the existing native task context. */
export type RoleActivitySink = (activity: RoleActivity) => void;
export const roleActivityKey = createContextKey<RoleActivitySink>("sdlc.role-activity");

/** Correlates worker-confirmed paths with native session events for this fresh role only. */
export interface RoleObservation {
  sink: RoleActivitySink;
  approvedPaths: Map<string, string>;
}

/** A failed or disconnected observer must never alter the native role's execution. */
export function observeRole(observer: RoleObservation | undefined, activity: RoleActivity) {
  try {
    observer?.sink(activity);
  } catch {
    // Presentation is optional. The native session keeps its own receipt.
  }
}
