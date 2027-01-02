import { posix } from "node:path";
import { createFindToolDefinition, defineTool } from "@earendil-works/pi-coding-agent";
import { git } from "./candidate.js";
import type { DeliveryInputs } from "./invoke.js";

const sourceFile =
  /\.(?:[cm]?[tj]sx?|vue|svelte|cs|razor|cshtml|fs|go|py|rb|rs|java|kt|swift|dart|php|scala|md|mdx|css|scss|html)$/iu;
const manifest = /^(?:package\.json|Cargo\.toml|go\.mod|pyproject\.toml|requirements\.txt)$/u;
const privatePart =
  /^(?:\.|node_modules$|vendor$|build$|dist$|coverage$)|(?:^|[._-])(?:secrets?|credentials?|private[-_]?key)(?:[._-]|$)/iu;
const readablePath = /^[\p{L}\p{N}_@/+(). -]+$/u;

/** Limits exploration to committed source and project guidance under the selected OpenSpec project. */
export function discoveryFiles(root: string, base: string, specRoot: string) {
  const project = posix.dirname(specRoot);
  const prefix = project === "." ? "" : `${project}/`;
  return git(root, "ls-tree", "-r", "-z", "--name-only", base)
    .split("\0")
    .filter(
      (file) =>
        file.startsWith(prefix) &&
        readablePath.test(file) &&
        !file.split("/").some((part) => privatePart.test(part)) &&
        (sourceFile.test(file) ||
          manifest.test(posix.basename(file)) ||
          (posix.dirname(file) === specRoot && /^config\.ya?ml$/u.test(posix.basename(file)))),
    );
}

/** The planner has a file list for discovery and no write grant or pilot authorization. */
export type DiscoveryInputs = Pick<
  DeliveryInputs,
  "pi" | "root" | "directory" | "project" | "endpoint" | "activity" | "budget" | "protectedPaths"
> & {
  discoveryFiles: readonly string[];
  pilot?: never;
};

/** Runs Pi's native find against the same immutable path grant as read, without a host scan. */
export function discoveryFind(root: string, files: readonly string[]) {
  return defineTool(
    createFindToolDefinition(root, {
      operations: {
        exists: (path) => path === root,
        glob(pattern, cwd, { limit }) {
          if (cwd !== root || !/^[\p{L}\p{N}_@/.*? -]+$/u.test(pattern)) {
            throw new Error("Use a simple relative file pattern");
          }
          const matches: string[] = [];
          for (const file of files) {
            if (posix.matchesGlob(pattern.includes("/") ? file : posix.basename(file), pattern)) {
              matches.push(file);
              if (matches.length >= limit) {
                break;
              }
            }
          }
          return matches;
        },
      },
    }),
  );
}
