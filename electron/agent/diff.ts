export interface UnifiedDiffResult {
  diff: string;
  addedLines: number;
  removedLines: number;
}

interface DiffOp {
  kind: 'equal' | 'add' | 'del';
  line: string;
}

/**
 * Generates a clean unified diff for inline review cards without external binaries.
 * Uses LCS DP for normal files and falls back to prefix/suffix diffing for very large files.
 */
export function createUnifiedDiff(
  relativePath: string,
  beforeText: string | null,
  afterText: string | null,
  contextLines = 3
): UnifiedDiffResult {
  const oldLines = beforeText === null ? [] : splitLines(beforeText);
  const newLines = afterText === null ? [] : splitLines(afterText);

  const ops = computeDiffOps(oldLines, newLines);

  let addedLines = 0;
  let removedLines = 0;
  for (const op of ops) {
    if (op.kind === 'add') addedLines++;
    if (op.kind === 'del') removedLines++;
  }

  const headerOld = beforeText === null ? '/dev/null' : `a/${relativePath}`;
  const headerNew = afterText === null ? '/dev/null' : `b/${relativePath}`;
  const output: string[] = [`--- ${headerOld}`, `+++ ${headerNew}`];

  if (addedLines === 0 && removedLines === 0) {
    return { diff: output.join('\n'), addedLines: 0, removedLines: 0 };
  }

  // Group into unified hunks with context
  const changeIndices: number[] = [];
  ops.forEach((op, idx) => {
    if (op.kind !== 'equal') changeIndices.push(idx);
  });

  const ranges: Array<{ start: number; end: number }> = [];
  for (const idx of changeIndices) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(ops.length - 1, idx + contextLines);
    const prev = ranges[ranges.length - 1];
    if (prev && start <= prev.end + 1) {
      prev.end = Math.max(prev.end, end);
    } else {
      ranges.push({ start, end });
    }
  }

  for (const range of ranges) {
    let oldStart = 1;
    let newStart = 1;
    for (let i = 0; i < range.start; i++) {
      if (ops[i].kind !== 'add') oldStart++;
      if (ops[i].kind !== 'del') newStart++;
    }

    let oldCount = 0;
    let newCount = 0;
    const hunkLines: string[] = [];
    for (let i = range.start; i <= range.end; i++) {
      const op = ops[i];
      if (op.kind === 'equal') {
        oldCount++;
        newCount++;
        hunkLines.push(` ${op.line}`);
      } else if (op.kind === 'del') {
        oldCount++;
        hunkLines.push(`-${op.line}`);
      } else {
        newCount++;
        hunkLines.push(`+${op.line}`);
      }
    }

    output.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    output.push(...hunkLines);
  }

  return {
    diff: output.join('\n'),
    addedLines,
    removedLines,
  };
}

function splitLines(text: string): string[] {
  if (text === '') return [];
  const normalized = text.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

function computeDiffOps(a: string[], b: string[]): DiffOp[] {
  // Trim common prefix & suffix first
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);

  const ops: DiffOp[] = [];
  for (let i = 0; i < prefix; i++) {
    ops.push({ kind: 'equal', line: a[i] });
  }

  if (aMid.length * bMid.length <= 160_000) {
    const m = aMid.length;
    const n = bMid.length;
    const dp: Int32Array[] = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));

    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (aMid[i] === bMid[j]) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (aMid[i] === bMid[j]) {
        ops.push({ kind: 'equal', line: aMid[i] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        ops.push({ kind: 'del', line: aMid[i] });
        i++;
      } else {
        ops.push({ kind: 'add', line: bMid[j] });
        j++;
      }
    }
    while (i < m) {
      ops.push({ kind: 'del', line: aMid[i++] });
    }
    while (j < n) {
      ops.push({ kind: 'add', line: bMid[j++] });
    }
  } else {
    for (const line of aMid) ops.push({ kind: 'del', line });
    for (const line of bMid) ops.push({ kind: 'add', line });
  }

  for (let i = a.length - suffix; i < a.length; i++) {
    ops.push({ kind: 'equal', line: a[i] });
  }

  return ops;
}
