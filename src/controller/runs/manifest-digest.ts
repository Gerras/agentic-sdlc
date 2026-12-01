import { createHash } from "node:crypto";
import { readTaskDocument } from "../intake/task-document.js";

export function digestBytes(value: string | Uint8Array): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

export function digestRecord(value: object): string {
  return digestBytes(JSON.stringify(value));
}

export function digestTasks(text: string): string {
  const { checkboxes } = readTaskDocument(text);
  const taskLines = new Set(checkboxes.map(({ line }) => line));
  const lines = text.split(/(\r\n?|\n)/);
  for (const [index, line] of lines.entries()) {
    if (index % 2 === 0 && taskLines.has(index / 2 + 1)) {
      lines[index] = line.replace(/^(\s*(?:[-*+]|\d{1,9}[.)])\s*\[\s*)[xX](\s*\])/u, "$1 $2");
    }
  }
  return digestBytes(lines.join(""));
}
