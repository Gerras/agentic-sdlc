import { createHash } from "node:crypto";
import { consumeGitBlob, readGitText } from "./git-reader.js";

const lineEndings = { Raw: "raw", Text: "text", Auto: "auto" } as const;
export type LineEndings = (typeof lineEndings)[keyof typeof lineEndings];

function textAttribute(value: string | undefined): LineEndings | undefined {
  switch (value) {
    case "unset":
      return lineEndings.Raw;
    case "set":
    case "input":
      return lineEndings.Text;
    case "auto":
      return lineEndings.Auto;
    default:
      return undefined;
  }
}

export async function gitLineEndings(
  project: string,
  paths: readonly string[],
): Promise<ReadonlyMap<string, LineEndings>> {
  const [attributes, autoCrlf] = await Promise.all([
    // check-attr resolves pattern rules without invoking clean or smudge filters.
    readGitText(
      project,
      ["check-attr", "-z", "--stdin", "text", "crlf", "eol"],
      `${paths.join("\0")}\0`,
    ),
    readGitText(project, [
      "config",
      "--type=bool-or-str",
      "--default=false",
      "--get",
      "core.autocrlf",
    ]),
  ]);
  const automatic = ["true", "input"].includes(autoCrlf.trim());
  const configured = automatic ? lineEndings.Auto : lineEndings.Raw;
  const fields = attributes.split("\0");
  const policies = new Map<string, LineEndings>();
  for (let index = 0; index + 8 < fields.length; index += 9) {
    const [path, textName, text, crlfPath, crlfName, crlf, eolPath, eolName, eol] = fields.slice(
      index,
      index + 9,
    );
    if (
      path === undefined ||
      path !== crlfPath ||
      path !== eolPath ||
      textName !== "text" ||
      crlfName !== "crlf" ||
      eolName !== "eol"
    ) {
      throw new Error("Invalid Git line-ending attributes");
    }
    const attribute = textAttribute(text) ?? textAttribute(crlf);
    const explicitEol = eol === "lf" || eol === "crlf";
    policies.set(path, attribute ?? (explicitEol ? lineEndings.Text : configured));
  }
  if (policies.size !== paths.length || fields.length !== paths.length * 9 + 1) {
    throw new Error("Incomplete Git line-ending attributes");
  }
  return policies;
}

class LineEndingDigest {
  private readonly lf = createHash("sha256");
  private trailingCr = false;
  private lastByte: number | undefined;
  private hasCrlf = false;
  private binary = false;
  private printable = 0;
  private nonprintable = 0;

  constructor(private readonly automatic: boolean) {}

  update(bytes: Buffer): void {
    // Latin-1 is a reversible byte mapping. Preserve a trailing CR until the
    // next chunk determines whether it is the first half of a CRLF pair.
    if (bytes.length === 0) {
      return;
    }
    this.lastByte = bytes.at(-1);
    let text = `${this.trailingCr ? "\r" : ""}${bytes.toString("latin1")}`;
    this.trailingCr = text.endsWith("\r");
    if (this.trailingCr) {
      text = text.slice(0, -1);
    }
    const normalized = text.replaceAll("\r\n", "\n");
    this.hasCrlf ||= normalized.length !== text.length;
    this.lf.update(normalized, "latin1");
    if (this.automatic && !this.binary) {
      this.gatherTextStats(normalized);
    }
  }

  private gatherTextStats(text: string): void {
    // Git treats a NUL or lone CR as binary and tolerates a few other controls.
    for (let index = 0; index < text.length; index += 1) {
      const byte = text.charCodeAt(index);
      if (byte === 0 || byte === 0x0d) {
        this.binary = true;
        return;
      }
      if (byte === 0x0a) {
        continue;
      }
      if (byte === 0x7f || (byte < 0x20 && ![0x08, 0x09, 0x0c, 0x1b].includes(byte))) {
        this.nonprintable += 1;
      } else {
        this.printable += 1;
      }
    }
  }

  normalizable(): boolean {
    const nonprintable = this.nonprintable - Number(this.lastByte === 0x1a);
    return (
      this.hasCrlf &&
      (!this.automatic ||
        (!this.trailingCr && !this.binary && Math.floor(this.printable / 128) >= nonprintable))
    );
  }

  digest(): string {
    if (this.trailingCr) {
      this.lf.update("\r");
    }
    return `sha256:${this.lf.digest("hex")}`;
  }
}

export function lineEndingDigest(policy: LineEndings | undefined): LineEndingDigest | undefined {
  return policy === undefined || policy === lineEndings.Raw
    ? undefined
    : new LineEndingDigest(policy === lineEndings.Auto);
}

export async function useNormalizedLineEndings(
  project: string,
  policy: LineEndings | undefined,
  indexBlob: string | undefined,
  digest: LineEndingDigest,
): Promise<boolean> {
  if (!digest.normalizable()) {
    return false;
  }
  if (policy !== lineEndings.Auto || indexBlob === undefined) {
    return true;
  }
  // Git preserves existing text CRLF in the index under automatic conversion.
  return consumeGitBlob(project, indexBlob, async (stream) => {
    const staged = new LineEndingDigest(true);
    for await (const bytes of stream) {
      staged.update(bytes);
    }
    return !staged.normalizable();
  });
}
