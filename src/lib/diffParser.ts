export interface DiffLine {
  type: "add" | "del" | "context";
  text: string;
  oldLine?: number;
  newLine?: number;
}

export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

export interface ParsedDiffFile {
  path: string;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
}

export interface SplitDiffRow {
  left?: DiffLine;
  right?: DiffLine;
}

function cleanDiffPath(raw: string): string {
  return raw
    .trim()
    .replace(/^"|"$/g, "")
    .replace(/^[ab]\//, "");
}

/**
 * Parse unified git/checkpoint diff text into structured per-file hunks
 * with line numbers and +/- stats.
 */
export function parseUnifiedDiff(diffText: string, fallbackFiles: string[] = []): ParsedDiffFile[] {
  const trimmed = diffText.trim();
  if (!trimmed) {
    return fallbackFiles.map((path) => ({
      path,
      additions: 0,
      deletions: 0,
      hunks: [],
    }));
  }

  const lines = trimmed.split(/\r?\n/);
  const files: ParsedDiffFile[] = [];
  let currentFile: ParsedDiffFile | null = null;
  let currentHunk: DiffHunk | null = null;
  let oldNum = 0;
  let newNum = 0;

  const ensureFile = (path: string): ParsedDiffFile => {
    const cleaned = cleanDiffPath(path);
    const existing = files.find((f) => f.path === cleaned);
    if (existing) {
      return existing;
    }
    const created: ParsedDiffFile = {
      path: cleaned,
      additions: 0,
      deletions: 0,
      hunks: [],
    };
    files.push(created);
    return created;
  };

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      const m = line.match(/^diff --git\s+(?:"?a\/(.+?)"?)\s+(?:"?b\/(.+?)"?)$/);
      currentFile = ensureFile(m?.[2] || m?.[1] || "unknown");
      currentHunk = null;
      continue;
    }

    if (line.startsWith("+++ ")) {
      const target = line.slice(4).trim();
      if (target !== "/dev/null") {
        if (!currentFile) {
          currentFile = ensureFile(target);
          currentHunk = null;
        } else {
          currentFile.path = cleanDiffPath(target);
        }
      }
      continue;
    }

    if (line.startsWith("--- ")) {
      const source = line.slice(4).trim();
      if (!currentFile && source !== "/dev/null") {
        currentFile = ensureFile(source);
        currentHunk = null;
      }
      continue;
    }

    if (line.startsWith("@@ ")) {
      if (!currentFile) {
        currentFile = ensureFile(fallbackFiles[0] || "session.diff");
      }
      const m = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      oldNum = m ? parseInt(m[1], 10) : 1;
      newNum = m ? parseInt(m[2], 10) : 1;
      currentHunk = { header: line, lines: [] };
      currentFile.hunks.push(currentHunk);
      continue;
    }

    if (
      line.startsWith("index ") ||
      line.startsWith("new file mode") ||
      line.startsWith("deleted file mode") ||
      line.startsWith("similarity index") ||
      line.startsWith("rename from") ||
      line.startsWith("rename to") ||
      line.startsWith("\\ No newline")
    ) {
      continue;
    }

    if (currentHunk && currentFile) {
      if (line.startsWith("+")) {
        currentFile.additions += 1;
        currentHunk.lines.push({
          type: "add",
          text: line.slice(1),
          newLine: newNum++,
        });
      } else if (line.startsWith("-")) {
        currentFile.deletions += 1;
        currentHunk.lines.push({
          type: "del",
          text: line.slice(1),
          oldLine: oldNum++,
        });
      } else if (line.startsWith(" ") || line === "") {
        currentHunk.lines.push({
          type: "context",
          text: line.startsWith(" ") ? line.slice(1) : line,
          oldLine: oldNum++,
          newLine: newNum++,
        });
      }
    }
  }

  // Append any fallback files that didn't appear in diff headers
  for (const fp of fallbackFiles) {
    const cleaned = cleanDiffPath(fp);
    if (cleaned && !files.some((f) => f.path === cleaned)) {
      files.push({ path: cleaned, additions: 0, deletions: 0, hunks: [] });
    }
  }

  return files;
}

/**
 * Convert a single hunk's lines into aligned left/right rows for Split diff mode.
 */
export function buildSplitRows(lines: DiffLine[]): SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line.type === "context") {
      rows.push({ left: line, right: line });
      i += 1;
      continue;
    }

    // Group consecutive deletions followed by consecutive additions for side-by-side pairing
    const dels: DiffLine[] = [];
    const adds: DiffLine[] = [];
    while (i < lines.length && lines[i].type === "del") {
      dels.push(lines[i]);
      i += 1;
    }
    while (i < lines.length && lines[i].type === "add") {
      adds.push(lines[i]);
      i += 1;
    }

    const maxLen = Math.max(dels.length, adds.length);
    for (let k = 0; k < maxLen; k++) {
      rows.push({ left: dels[k], right: adds[k] });
    }
  }

  return rows;
}
