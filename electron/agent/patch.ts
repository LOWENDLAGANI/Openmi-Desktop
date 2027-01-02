export interface PatchOperation {
  kind: 'add' | 'update' | 'delete';
  path: string;
  moveTo?: string;
  content?: string;
  hunks?: PatchHunk[];
}

export interface PatchHunk {
  lines: Array<{ type: 'context' | 'remove' | 'add'; text: string }>;
}

/**
 * Parses either OpenCode/Codex `*** Begin Patch` format or standard unified diff (`--- a/...` / `+++ b/...`).
 */
export function parsePatch(patchText: string): PatchOperation[] {
  const normalized = patchText.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  if (normalized.includes('*** Begin Patch') || /^\*\*\* (Add|Update|Delete) File:/m.test(normalized)) {
    return parseBeginPatchFormat(normalized);
  }
  return parseUnifiedDiffFormat(normalized);
}

function parseBeginPatchFormat(text: string): PatchOperation[] {
  const lines = text.split('\n');
  const ops: PatchOperation[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith('*** Begin Patch') || line.startsWith('*** End Patch') || !line.trim()) {
      i++;
      continue;
    }

    if (line.startsWith('*** Add File:')) {
      const filePath = line.slice('*** Add File:'.length).trim();
      i++;
      const contentLines: string[] = [];
      while (i < lines.length && !lines[i].startsWith('*** ')) {
        const l = lines[i];
        contentLines.push(l.startsWith('+') ? l.slice(1) : l);
        i++;
      }
      ops.push({ kind: 'add', path: filePath, content: contentLines.join('\n') });
      continue;
    }

    if (line.startsWith('*** Delete File:')) {
      const filePath = line.slice('*** Delete File:'.length).trim();
      ops.push({ kind: 'delete', path: filePath });
      i++;
      continue;
    }

    if (line.startsWith('*** Update File:')) {
      const filePath = line.slice('*** Update File:'.length).trim();
      i++;
      let moveTo: string | undefined;
      if (i < lines.length && lines[i].startsWith('*** Move to:')) {
        moveTo = lines[i].slice('*** Move to:'.length).trim();
        i++;
      }
      const hunks: PatchHunk[] = [];
      let current: PatchHunk | null = null;
      while (i < lines.length && !lines[i].startsWith('*** ')) {
        const l = lines[i];
        if (l.startsWith('@@')) {
          if (current && current.lines.length > 0) hunks.push(current);
          current = { lines: [] };
        } else if (l.startsWith('+')) {
          if (!current) current = { lines: [] };
          current.lines.push({ type: 'add', text: l.slice(1) });
        } else if (l.startsWith('-')) {
          if (!current) current = { lines: [] };
          current.lines.push({ type: 'remove', text: l.slice(1) });
        } else if (l.startsWith(' ')) {
          if (!current) current = { lines: [] };
          current.lines.push({ type: 'context', text: l.slice(1) });
        } else if (l === '\\ No newline at end of file') {
          // Ignore marker
        } else if (current) {
          current.lines.push({ type: 'context', text: l });
        }
        i++;
      }
      if (current && current.lines.length > 0) hunks.push(current);
      ops.push({ kind: 'update', path: filePath, moveTo, hunks });
      continue;
    }

    i++;
  }

  return ops;
}

function cleanDiffPath(raw: string): string {
  const trimmed = raw.trim().split('\t')[0].trim();
  if (trimmed === '/dev/null') return '/dev/null';
  return trimmed.replace(/^[ab]\//, '');
}

function parseUnifiedDiffFormat(text: string): PatchOperation[] {
  const lines = text.split('\n');
  const ops: PatchOperation[] = [];
  let i = 0;

  while (i < lines.length) {
    if (!lines[i].startsWith('--- ')) {
      i++;
      continue;
    }
    const oldPath = cleanDiffPath(lines[i].slice(4));
    i++;
    if (i >= lines.length || !lines[i].startsWith('+++ ')) continue;
    const newPath = cleanDiffPath(lines[i].slice(4));
    i++;

    const hunks: PatchHunk[] = [];
    let current: PatchHunk | null = null;
    while (i < lines.length && !lines[i].startsWith('--- ') && !lines[i].startsWith('diff --git ')) {
      const l = lines[i];
      if (l.startsWith('@@')) {
        if (current && current.lines.length > 0) hunks.push(current);
        current = { lines: [] };
      } else if (l.startsWith('+') && !l.startsWith('+++')) {
        if (!current) current = { lines: [] };
        current.lines.push({ type: 'add', text: l.slice(1) });
      } else if (l.startsWith('-') && !l.startsWith('---')) {
        if (!current) current = { lines: [] };
        current.lines.push({ type: 'remove', text: l.slice(1) });
      } else if (l.startsWith(' ')) {
        if (!current) current = { lines: [] };
        current.lines.push({ type: 'context', text: l.slice(1) });
      }
      i++;
    }
    if (current && current.lines.length > 0) hunks.push(current);

    if (oldPath === '/dev/null' && newPath !== '/dev/null') {
      const addedLines = hunks.flatMap((h) => h.lines.filter((l) => l.type !== 'remove').map((l) => l.text));
      ops.push({ kind: 'add', path: newPath, content: addedLines.join('\n') });
    } else if (newPath === '/dev/null' && oldPath !== '/dev/null') {
      ops.push({ kind: 'delete', path: oldPath });
    } else {
      ops.push({
        kind: 'update',
        path: oldPath,
        moveTo: newPath !== oldPath ? newPath : undefined,
        hunks,
      });
    }
  }

  return ops;
}

/**
 * Applies parsed hunks to a file's text, preserving original CRLF/LF line endings
 * and rejecting ambiguous hunk matches.
 */
export function applyHunksToText(
  beforeText: string,
  hunks: PatchHunk[]
): { ok: true; afterText: string } | { ok: false; error: string } {
  const fileEol = beforeText.includes('\r\n') ? '\r\n' : '\n';
  let fileLines = beforeText.replace(/\r\n/g, '\n').split('\n');

  for (let hIdx = 0; hIdx < hunks.length; hIdx++) {
    const hunk = hunks[hIdx];
    const expectedOld = hunk.lines.filter((l) => l.type !== 'add').map((l) => l.text);
    const replacement = hunk.lines.filter((l) => l.type !== 'remove').map((l) => l.text);

    if (expectedOld.length === 0) {
      fileLines = [...fileLines, ...replacement];
      continue;
    }

    const findMatches = (cmp: (a: string, b: string) => boolean): number[] => {
      const hits: number[] = [];
      for (let i = 0; i <= fileLines.length - expectedOld.length; i++) {
        let ok = true;
        for (let j = 0; j < expectedOld.length; j++) {
          if (!cmp(fileLines[i + j], expectedOld[j])) {
            ok = false;
            break;
          }
        }
        if (ok) {
          hits.push(i);
          i += expectedOld.length - 1;
        }
      }
      return hits;
    };

    let matches = findMatches((a, b) => a === b);
    if (matches.length === 0) {
      matches = findMatches((a, b) => a.trimEnd() === b.trimEnd());
    }
    if (matches.length === 0) {
      matches = findMatches((a, b) => a.trim() === b.trim());
    }

    if (matches.length === 0) {
      return {
        ok: false,
        error: `Hunk #${hIdx + 1} did not match file contents (first expected line: "${expectedOld[0].slice(0, 100)}").`,
      };
    }
    if (matches.length > 1) {
      return {
        ok: false,
        error: `Hunk #${hIdx + 1} matched ${matches.length} locations ambiguously; add more context lines.`,
      };
    }

    const start = matches[0];
    fileLines.splice(start, expectedOld.length, ...replacement);
  }

  return { ok: true, afterText: fileLines.join(fileEol) };
}
