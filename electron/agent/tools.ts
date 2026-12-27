import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { ActionItemType } from './types';
import { CheckpointManager } from './checkpoints';
import { createUnifiedDiff } from './diff';
import { PathGuard } from './pathGuard';

export interface ToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export const AGENT_TOOLS: ToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'list_dir',
      description: 'List files and folders inside the workspace directory.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative directory path (default: ".")' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a text file inside the workspace with optional line range.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path to the file' },
          start_line: { type: 'number', description: '1-based start line (optional)' },
          end_line: { type: 'number', description: '1-based end line (optional)' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create or overwrite a file inside the workspace with exact content.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path to the file' },
          content: { type: 'string', description: 'Full file content to write' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description: 'Replace an exact substring in an existing file inside the workspace.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path to the file' },
          old_text: { type: 'string', description: 'Exact existing text to replace' },
          new_text: { type: 'string', description: 'Replacement text' },
        },
        required: ['path', 'old_text', 'new_text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_file',
      description: 'Delete a file inside the workspace.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path to the file to delete' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_files',
      description: 'Search for a text substring across workspace files (case-insensitive).',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Text to search for' },
          path: { type: 'string', description: 'Optional relative directory to search inside' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_command',
      description: 'Execute a shell command in the workspace root directory.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Command string to run' },
          timeout_sec: { type: 'number', description: 'Optional timeout in seconds (default 60)' },
        },
        required: ['command'],
      },
    },
  },
];

export interface ToolExecutionContext {
  sessionId: string;
  turnId: string;
  itemId: string;
  guard: PathGuard;
  checkpoints: CheckpointManager;
  signal: AbortSignal;
  onDelta: (chunk: string) => void;
  onDiffProposed: (payload: {
    filePath: string;
    changeType: 'created' | 'modified' | 'deleted';
    diff: string;
    addedLines: number;
    removedLines: number;
  }) => void;
  onCheckpointSaved: (checkpointId: string, timestamp: string, summary: string, files: string[]) => void;
  requestApproval: (req: {
    action: 'file_edit' | 'file_delete' | 'command';
    target: string;
    reason: string;
    diff?: string;
  }) => Promise<'approve' | 'reject'>;
}

export function mapToolToActionType(toolName: string): ActionItemType {
  switch (toolName) {
    case 'read_file':
    case 'list_dir':
    case 'search_files':
      return 'file_read';
    case 'write_file':
    case 'edit_file':
      return 'file_edit';
    case 'delete_file':
      return 'file_delete';
    case 'run_command':
      return 'command';
    default:
      return 'mcp_tool';
  }
}

export async function executeTool(
  toolName: string,
  args: Record<string, unknown>,
  ctx: ToolExecutionContext
): Promise<{ ok: boolean; rejected?: boolean; output: string; summary: string }> {
  switch (toolName) {
    case 'list_dir':
      return execListDir(args, ctx);
    case 'read_file':
      return execReadFile(args, ctx);
    case 'search_files':
      return execSearchFiles(args, ctx);
    case 'write_file':
      return execWriteFile(args, ctx);
    case 'edit_file':
      return execEditFile(args, ctx);
    case 'delete_file':
      return execDeleteFile(args, ctx);
    case 'run_command':
      return execRunCommand(args, ctx);
    default:
      return {
        ok: false,
        output: `Unknown tool: ${toolName}`,
        summary: `Unknown tool ${toolName}`,
      };
  }
}

function execListDir(args: Record<string, unknown>, ctx: ToolExecutionContext) {
  const target = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : '.';
  const { absolutePath, relativePath } = ctx.guard.resolveInside(target);
  if (!fs.existsSync(absolutePath)) {
    return { ok: false, output: `Directory not found: ${relativePath}`, summary: `Missing ${relativePath}` };
  }
  const entries = fs
    .readdirSync(absolutePath, { withFileTypes: true })
    .filter((e) => e.name !== '.git' && e.name !== 'node_modules')
    .slice(0, 200)
    .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
  const out = entries.join('\n') || '(empty directory)';
  ctx.onDelta(out);
  return {
    ok: true,
    output: out,
    summary: `Listed ${entries.length} entries in ${relativePath}`,
  };
}

function execReadFile(args: Record<string, unknown>, ctx: ToolExecutionContext) {
  const target = String(args.path ?? '');
  const { absolutePath, relativePath } = ctx.guard.resolveInside(target);
  if (!fs.existsSync(absolutePath) || !fs.statSync(absolutePath).isFile()) {
    return { ok: false, output: `File not found: ${relativePath}`, summary: `Not found: ${relativePath}` };
  }
  const raw = fs.readFileSync(absolutePath, 'utf8');
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const start = Math.max(1, Number(args.start_line ?? 1));
  const end = Math.min(lines.length, Number(args.end_line ?? Math.min(lines.length, start + 299)));
  const slice = lines
    .slice(start - 1, end)
    .map((line, i) => `${start + i}: ${line}`)
    .join('\n');
  const truncated = end < lines.length ? `\n... (${lines.length - end} more lines)` : '';
  const output = slice + truncated;
  ctx.onDelta(`Read ${relativePath} (lines ${start}-${end} of ${lines.length})`);
  return {
    ok: true,
    output,
    summary: `Read ${relativePath} (${lines.length} lines)`,
  };
}

function execSearchFiles(args: Record<string, unknown>, ctx: ToolExecutionContext) {
  const query = String(args.query ?? '').trim();
  if (!query) return { ok: false, output: 'Search query cannot be empty', summary: 'Empty query' };
  const target = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : '.';
  const { absolutePath, relativePath } = ctx.guard.resolveInside(target);
  const needle = query.toLowerCase();
  const matches: string[] = [];

  const walk = (dir: string, depth: number) => {
    if (depth > 6 || matches.length >= 80) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (matches.length >= 80) break;
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist' || entry.name === 'release') {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile()) {
        try {
          const stat = fs.statSync(full);
          if (stat.size > 512_000) continue;
          const text = fs.readFileSync(full, 'utf8');
          if (!text.toLowerCase().includes(needle)) continue;
          const rel = path.relative(ctx.guard.root, full).replace(/\\/g, '/');
          const lines = text.replace(/\r\n/g, '\n').split('\n');
          for (let i = 0; i < lines.length; i++) {
            if (lines[i].toLowerCase().includes(needle)) {
              matches.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 140)}`);
              if (matches.length >= 80) break;
            }
          }
        } catch {
          // Ignore binary/unreadable file
        }
      }
    }
  };

  walk(absolutePath, 0);
  const output = matches.length ? matches.join('\n') : `No matches for "${query}" in ${relativePath}`;
  ctx.onDelta(output);
  return {
    ok: true,
    output,
    summary: `Found ${matches.length} match${matches.length === 1 ? '' : 'es'} for "${query}"`,
  };
}

async function execWriteFile(args: Record<string, unknown>, ctx: ToolExecutionContext) {
  const target = String(args.path ?? '');
  const content = String(args.content ?? '');
  const { absolutePath, relativePath } = ctx.guard.resolveInside(target);

  if (ctx.guard.permissionMode === 'read-only') {
    return {
      ok: false,
      rejected: true,
      output: `Blocked by PathGuard (read-only mode): cannot write ${relativePath}`,
      summary: `Blocked write to ${relativePath} (read-only)`,
    };
  }

  const existed = fs.existsSync(absolutePath) && fs.statSync(absolutePath).isFile();
  const beforeText = existed ? fs.readFileSync(absolutePath, 'utf8') : null;
  const changeType = existed ? 'modified' : 'created';
  const diffRes = createUnifiedDiff(relativePath, beforeText, content);

  ctx.onDiffProposed({
    filePath: relativePath,
    changeType,
    diff: diffRes.diff,
    addedLines: diffRes.addedLines,
    removedLines: diffRes.removedLines,
  });

  if (ctx.guard.permissionMode === 'ask') {
    const decision = await ctx.requestApproval({
      action: 'file_edit',
      target: relativePath,
      reason: existed ? `Overwrite ${relativePath}` : `Create ${relativePath}`,
      diff: diffRes.diff,
    });
    if (decision !== 'approve') {
      return {
        ok: false,
        rejected: true,
        output: `User rejected file write to ${relativePath}`,
        summary: `Rejected ${relativePath}`,
      };
    }
  }

  const cp = ctx.checkpoints.captureBeforeMutation(
    ctx.sessionId,
    ctx.guard,
    [{ targetPath: relativePath, changeType }],
    `${existed ? 'Edit' : 'Create'} ${relativePath}`
  );
  ctx.onCheckpointSaved(cp.checkpointId, cp.timestamp, cp.summary, cp.files);

  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  fs.writeFileSync(absolutePath, content, 'utf8');

  return {
    ok: true,
    output: `Successfully ${existed ? 'updated' : 'created'} ${relativePath} (+${diffRes.addedLines} / -${diffRes.removedLines})`,
    summary: `${existed ? 'Updated' : 'Created'} ${relativePath} (+${diffRes.addedLines}/-${diffRes.removedLines})`,
  };
}

async function execEditFile(args: Record<string, unknown>, ctx: ToolExecutionContext) {
  const target = String(args.path ?? '');
  const oldText = String(args.old_text ?? '');
  const newText = String(args.new_text ?? '');
  const { absolutePath, relativePath } = ctx.guard.resolveInside(target);

  if (ctx.guard.permissionMode === 'read-only') {
    return {
      ok: false,
      rejected: true,
      output: `Blocked by PathGuard (read-only mode): cannot edit ${relativePath}`,
      summary: `Blocked edit to ${relativePath} (read-only)`,
    };
  }

  if (!fs.existsSync(absolutePath) || !fs.statSync(absolutePath).isFile()) {
    return { ok: false, output: `File not found: ${relativePath}`, summary: `Missing ${relativePath}` };
  }

  const beforeText = fs.readFileSync(absolutePath, 'utf8');
  if (!oldText || !beforeText.includes(oldText)) {
    return {
      ok: false,
      output: `old_text was not found verbatim in ${relativePath}`,
      summary: `Edit mismatch in ${relativePath}`,
    };
  }

  const afterText = beforeText.replace(oldText, newText);
  const diffRes = createUnifiedDiff(relativePath, beforeText, afterText);

  ctx.onDiffProposed({
    filePath: relativePath,
    changeType: 'modified',
    diff: diffRes.diff,
    addedLines: diffRes.addedLines,
    removedLines: diffRes.removedLines,
  });

  if (ctx.guard.permissionMode === 'ask') {
    const decision = await ctx.requestApproval({
      action: 'file_edit',
      target: relativePath,
      reason: `Apply edit to ${relativePath}`,
      diff: diffRes.diff,
    });
    if (decision !== 'approve') {
      return {
        ok: false,
        rejected: true,
        output: `User rejected edit to ${relativePath}`,
        summary: `Rejected edit to ${relativePath}`,
      };
    }
  }

  const cp = ctx.checkpoints.captureBeforeMutation(
    ctx.sessionId,
    ctx.guard,
    [{ targetPath: relativePath, changeType: 'modified' }],
    `Edit ${relativePath}`
  );
  ctx.onCheckpointSaved(cp.checkpointId, cp.timestamp, cp.summary, cp.files);

  fs.writeFileSync(absolutePath, afterText, 'utf8');
  return {
    ok: true,
    output: `Edited ${relativePath} (+${diffRes.addedLines} / -${diffRes.removedLines})`,
    summary: `Edited ${relativePath} (+${diffRes.addedLines}/-${diffRes.removedLines})`,
  };
}

async function execDeleteFile(args: Record<string, unknown>, ctx: ToolExecutionContext) {
  const target = String(args.path ?? '');
  const { absolutePath, relativePath } = ctx.guard.resolveInside(target);

  if (ctx.guard.permissionMode === 'read-only') {
    return {
      ok: false,
      rejected: true,
      output: `Blocked by PathGuard (read-only mode): cannot delete ${relativePath}`,
      summary: `Blocked delete of ${relativePath} (read-only)`,
    };
  }

  if (!fs.existsSync(absolutePath) || !fs.statSync(absolutePath).isFile()) {
    return { ok: false, output: `File not found: ${relativePath}`, summary: `Missing ${relativePath}` };
  }

  const beforeText = fs.readFileSync(absolutePath, 'utf8');
  const diffRes = createUnifiedDiff(relativePath, beforeText, null);
  ctx.onDiffProposed({
    filePath: relativePath,
    changeType: 'deleted',
    diff: diffRes.diff,
    addedLines: diffRes.addedLines,
    removedLines: diffRes.removedLines,
  });

  if (ctx.guard.permissionMode === 'ask') {
    const decision = await ctx.requestApproval({
      action: 'file_delete',
      target: relativePath,
      reason: `Delete ${relativePath}`,
      diff: diffRes.diff,
    });
    if (decision !== 'approve') {
      return {
        ok: false,
        rejected: true,
        output: `User rejected deletion of ${relativePath}`,
        summary: `Rejected delete ${relativePath}`,
      };
    }
  }

  const cp = ctx.checkpoints.captureBeforeMutation(
    ctx.sessionId,
    ctx.guard,
    [{ targetPath: relativePath, changeType: 'deleted' }],
    `Delete ${relativePath}`
  );
  ctx.onCheckpointSaved(cp.checkpointId, cp.timestamp, cp.summary, cp.files);

  fs.unlinkSync(absolutePath);
  return {
    ok: true,
    output: `Deleted ${relativePath}`,
    summary: `Deleted ${relativePath}`,
  };
}

async function execRunCommand(args: Record<string, unknown>, ctx: ToolExecutionContext) {
  const command = String(args.command ?? '').trim();
  if (!command) {
    return { ok: false, output: 'Empty command', summary: 'Empty command' };
  }

  if (ctx.guard.permissionMode === 'read-only') {
    return {
      ok: false,
      rejected: true,
      output: `Blocked by PathGuard (read-only mode): cannot run "${command}"`,
      summary: `Blocked command (read-only)`,
    };
  }

  if (ctx.guard.permissionMode === 'ask') {
    const decision = await ctx.requestApproval({
      action: 'command',
      target: command,
      reason: `Run shell command in ${ctx.guard.root}`,
    });
    if (decision !== 'approve') {
      return {
        ok: false,
        rejected: true,
        output: `User rejected command: ${command}`,
        summary: `Rejected command`,
      };
    }
  }

  const timeoutMs = Math.min(300_000, Math.max(5_000, Number(args.timeout_sec ?? 60) * 1000));
  const shell = process.platform === 'win32' ? 'powershell.exe' : '/bin/bash';
  const shellArgs = process.platform === 'win32' ? ['-NoProfile', '-Command', command] : ['-lc', command];

  return new Promise<{ ok: boolean; output: string; summary: string }>((resolve) => {
    const child = spawn(shell, shellArgs, {
      cwd: ctx.guard.root,
      env: process.env,
      windowsHide: true,
    });

    let combined = '';
    let finished = false;

    const timer = setTimeout(() => {
      if (!finished) {
        child.kill('SIGTERM');
        ctx.onDelta('\n[Timed out]');
      }
    }, timeoutMs);

    const onAbort = () => {
      if (!finished) {
        child.kill('SIGTERM');
      }
    };
    ctx.signal.addEventListener('abort', onAbort, { once: true });

    const append = (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      combined += text;
      if (combined.length > 64_000) {
        combined = combined.slice(-64_000);
      }
      ctx.onDelta(text);
    };

    child.stdout.on('data', append);
    child.stderr.on('data', append);

    child.on('error', (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      ctx.signal.removeEventListener('abort', onAbort);
      resolve({
        ok: false,
        output: `Command failed to spawn: ${err.message}`,
        summary: `Spawn error`,
      });
    });

    child.on('close', (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      ctx.signal.removeEventListener('abort', onAbort);
      const ok = code === 0;
      resolve({
        ok,
        output: combined.trim() || `(exited with code ${code ?? -1})`,
        summary: `Exit code ${code ?? -1}`,
      });
    });
  });
}
