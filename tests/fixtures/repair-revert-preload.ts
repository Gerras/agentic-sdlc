import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

registerHooks({
  /** Makes the repair worker restore the original Git source after Review rejects A. */
  load(url, context, nextLoad) {
    if (url.endsWith("/adapters/fixture-implementer.js")) {
      const source = readFileSync(new URL(url), "utf8");
      const updated = source.replace(
        "input.source.replace(missingValueReturn, blankPreservingReturn)",
        "fixtureExportBase",
      );
      assert.notEqual(updated, source);
      return { format: "module", source: updated, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});
