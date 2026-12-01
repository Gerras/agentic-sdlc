import { cpSync } from "node:fs";
import { resolve } from "node:path";

const storeOutput = process.argv[2];
if (!storeOutput) {
  throw new Error("Expected the compiled store directory");
}

cpSync(new URL("../src/store/migrations", import.meta.url), resolve(storeOutput, "migrations"), {
  recursive: true,
});
