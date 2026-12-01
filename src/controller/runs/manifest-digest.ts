import { createHash } from "node:crypto";

export function digestBytes(value: string | Uint8Array): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

export function digestRecord(value: object): string {
  return digestBytes(JSON.stringify(value));
}
