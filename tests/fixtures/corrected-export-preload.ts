import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { correctedExportReturn } from "./intake-export.js";

registerHooks({
  /** Supplies a corrected producer while leaving the verifier and reviewer modules intact. */
  load(url, context, nextLoad) {
    if (url.endsWith("/adapters/fixture-implementer.js")) {
      const source = readFileSync(new URL(url), "utf8");
      const updated = source.replace("return String(quantity ?? 0);", correctedExportReturn);
      assert.notEqual(updated, source);
      return { format: "module", source: updated, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});
