import { parseMappings, type TaskMapping, taskMappingFence } from "./task-mapping.js";

type Checkbox = { description: string; done: boolean; line: number };
type Fence = { marker: string; line: number; mappingLines?: string[] };

// OpenSpec 2.2.0 exposes its task parser inside the distribution, not at the package entry.
const openSpecEntry = import.meta.resolve("@fission-ai/openspec");
const pinnedOpenSpecTasks: { parseLocatedTaskLines(markdown: string): Checkbox[] } = await import(
  new URL("./utils/task-progress.js", openSpecEntry).href
);

function commentStart(line: string, offset: number): number {
  if (line.indexOf("<!--", offset) === -1) {
    return -1;
  }
  // Skip escaped delimiters and code spans with matching backtick runs.
  const tokens = /\\[\\`<]|(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)|<!--/g;
  tokens.lastIndex = offset;
  for (const { 0: token, index } of line.matchAll(tokens)) {
    if (token === "<!--") {
      return index;
    }
  }
  return -1;
}

function maskCommentLine(line: string, inComment: boolean): [visible: string, inComment: boolean] {
  const beginsWithComment = inComment || line.trimStart().startsWith("<!--");
  let visible = "";
  let offset = 0;
  while (offset < line.length) {
    if (inComment) {
      const end = line.indexOf("-->", offset);
      if (end === -1) {
        break;
      }
      offset = end + 3;
      inComment = false;
    } else {
      const start = commentStart(line, offset);
      if (start === -1) {
        visible += line.slice(offset);
        break;
      }
      visible += line.slice(offset, start);
      offset = start + 4;
      inComment = true;
    }
  }
  return [beginsWithComment ? "" : visible, inComment];
}

export function readTaskDocument(markdown: string): {
  checkboxes: Checkbox[];
  mappings: Map<string, TaskMapping>;
} {
  const lines = markdown.replace(/^\uFEFF/, "").split(/\r\n?|\n/);
  let mappings: Map<string, TaskMapping> | undefined;
  let fence: Fence | undefined;
  let inComment = false;
  for (const [index, line] of lines.entries()) {
    const [, marker, trailing] = /^\s*(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    const info = trailing?.trim();
    if (fence !== undefined) {
      lines[index] = "";
      if (marker?.startsWith(fence.marker) && info === "") {
        if (fence.mappingLines !== undefined) {
          mappings = parseMappings(fence.mappingLines, fence.line);
        }
        fence = undefined;
      } else {
        fence.mappingLines?.push(line);
      }
      continue;
    }
    const invalidBacktickFence = marker?.startsWith("`") && info?.includes("`");
    if (marker !== undefined && !inComment && !invalidBacktickFence) {
      const isTaskMapping = info === taskMappingFence;
      if (isTaskMapping && mappings !== undefined) {
        throw new Error(
          `Duplicate ${taskMappingFence} block at tasks.md line ${index + 1}. Keep one block.`,
        );
      }
      fence = {
        marker,
        line: index + 1,
        ...(isTaskMapping ? { mappingLines: [] } : {}),
      };
      lines[index] = "";
      continue;
    }
    [lines[index], inComment] = maskCommentLine(line, inComment);
  }
  if (fence?.mappingLines !== undefined) {
    throw new Error(`Unclosed ${taskMappingFence} block at tasks.md line ${fence.line}.`);
  }
  // OpenSpec's parser counts fenced and commented checkboxes. Keep source line numbers.
  return {
    checkboxes: pinnedOpenSpecTasks.parseLocatedTaskLines(lines.join("\n")),
    mappings: mappings ?? new Map(),
  };
}
