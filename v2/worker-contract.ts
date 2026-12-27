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

/** Normalizes grant paths for the candidate filesystem's case and separator rules. */
export function canonical(path: string) {
  const normalized = path.replaceAll("\\", "/");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

/** Uses identical membership rules for the worker grant and the resulting Git paths. */
export function within(path: string, grant: string) {
  const name = canonical(path);
  const normalized = canonical(grant);
  return normalized === "." || name === normalized || name.startsWith(`${normalized}/`);
}
