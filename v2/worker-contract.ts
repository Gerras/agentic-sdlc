/** File operations accepted by the candidate worker. */
export const Operation = {
  Read: "read",
  Access: "access",
  EditAccess: "edit-access",
  WriteAccess: "write-access",
  Write: "write",
  Mkdir: "mkdir",
} as const;

/** A native Pi operation delegated to the candidate worker. */
export type Operation = (typeof Operation)[keyof typeof Operation];
