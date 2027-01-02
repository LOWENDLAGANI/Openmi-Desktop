import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectDefaultShell } from './projectContext';

export const SHELL_HEAD_KEEP_CHARS = 16 * 1024;
export const SHELL_TAIL_KEEP_CHARS = 240 * 1024;
export const MAX_OUTPUT_BYTES = 64 * 1024;
export const MIN_TIMEOUT_MS = 2_000;
export const MAX_TIMEOUT_MS = 600_000;
export const DEFAULT_COMMAND_TIMEOUT_MS = 120_000;
export const DEFAULT_BG_TIMEOUT_MS = 1_800_000; // 30 minutes for explicit/auto background tasks
export const EXIT_CODE_TIMEOUT = 124;
export const MAX_FINISHED_TASKS = 128;
export const FINISHED_TASK_TTL_MS = 60 * 60_000; // 60 minutes

const EXIT_STDIO_DRAIN_GRACE_MS = 400;
const KILL_FORCE_RESOLVE_GRACE_MS = 1_200;
const ABORT_FORCE_RESOLVE_GRACE_MS = 400;

/**
 * Rolling head+tail output buffer that NEVER drops the real end of a long build/test log.
 * Keeps the first `headLimit` chars and continuously rolls the last `tailLimit` chars.
 */
export class RollingOutputBuffer {
  private head = '';
  private tail = '';
  private totalChars = 0;
  private droppedMiddleChars = 0;

  constructor(
    private readonly headLimit = SHELL_HEAD_KEEP_CHARS,
    private readonly tailLimit = SHELL_TAIL_KEEP_CHARS
  ) {}

  append(chunk: string): void {
    if (!chunk) return;
    this.totalChars += chunk.length;

    if (this.head.length < this.headLimit) {
      const need = this.headLimit - this.head.length;
      if (chunk.length <= need) {
        this.head += chunk;
        return;
      }
      this.head += chunk.slice(0, need);
      chunk = chunk.slice(need);
    }

    this.tail += chunk;
    if (this.tail.length > this.tailLimit) {
      const excess = this.tail.length - this.tailLimit;
      this.tail = this.tail.slice(excess);
      this.droppedMiddleChars += excess;
    }
  }

  get length(): number {
    return this.totalChars;
  }

  toString(): string {
    if (this.droppedMiddleChars <= 0) {
      return this.head + this.tail;
    }
    return `${this.head}\n\n... [${this.droppedMiddleChars} middle characters omitted; showing head and live tail] ...\n\n${this.tail}`;
  }

  sliceFrom(offset: number): { text: string; nextOffset: number; truncated: boolean } {
    const full = this.toString();
    const safeOffset = Math.max(0, Math.min(offset, full.length));
    return {
      text: full.slice(safeOffset),
      nextOffset: full.length,
      truncated: this.droppedMiddleChars > 0,
    };
  }
}

/** Keeps head + tail when output exceeds maxChars while preserving the true tail. */
export function capOutput(text: string, maxChars: number = MAX_OUTPUT_BYTES): string {
  if (text.length <= maxChars) return text;
  const headLen = Math.floor(maxChars * 0.35);
  const tailLen = Math.floor(maxChars * 0.60);
  const omitted = text.length - headLen - tailLen;
  return `${text.slice(0, headLen)}\n\n... [${omitted} characters truncated] ...\n\n${text.slice(-tailLen)}`;
}

export function resolveCommandTimeoutMs(
  requestedMs?: number | null,
  defaultMs: number = DEFAULT_COMMAND_TIMEOUT_MS
): number {
  const base = requestedMs != null && Number.isFinite(requestedMs) && requestedMs > 0 ? requestedMs : defaultMs;
  const maxAllowed = Math.max(MAX_TIMEOUT_MS, defaultMs);
  return Math.min(maxAllowed, Math.max(MIN_TIMEOUT_MS, Math.floor(base)));
}

/**
 * Resolves AI-requested command timeout from tool arguments.
 * Accepts `timeout_ms` (preferred), `timeout_sec`, or `timeout` (<= 600 treated as seconds, > 600 as ms).
 */
export function parseRequestedCommandTimeoutMs(
  args: Record<string, unknown>,
  runInBackground = false
): number {
  let requestedMs: number | null = null;
  if (args.timeout_ms != null) {
    requestedMs = Number(args.timeout_ms);
  } else if (args.timeout_sec != null) {
    requestedMs = Number(args.timeout_sec) * 1000;
  } else if (args.timeout != null) {
    const raw = Number(args.timeout);
    if (Number.isFinite(raw) && raw > 0) {
      requestedMs = raw <= 600 ? raw * 1000 : raw;
    }
  }
  return resolveCommandTimeoutMs(
    requestedMs,
    runInBackground ? DEFAULT_BG_TIMEOUT_MS : DEFAULT_COMMAND_TIMEOUT_MS
  );
}

/**
 * Per-session shell state tracking persisted working directory and exported environment
 * variables across `run_command` invocations.
 */
export interface PersistedShellState {
  cwd: string;
  env: Record<string, string>;
}

const sessionShellStates = new Map<string, PersistedShellState>();

export function getSessionShellState(sessionId: string, fallbackRoot: string): PersistedShellState {
  let state = sessionShellStates.get(sessionId);
  if (!state || !fs.existsSync(state.cwd)) {
    state = { cwd: fallbackRoot, env: {} };
    sessionShellStates.set(sessionId, state);
  }
  return state;
}

export function resetSessionShellState(sessionId: string, root: string): void {
  sessionShellStates.set(sessionId, { cwd: root, env: {} });
}

export interface BackgroundTaskCompletionNotice {
  taskId: string;
  command: string;
  exitCode: number;
  timedOut: boolean;
  outputTail: string;
  durationMs: number;
}

export interface BackgroundTask {
  id: string;
  sessionId: string;
  command: string;
  cwd: string;
  proc: ChildProcess;
  buffer: RollingOutputBuffer;
  running: boolean;
  timedOut: boolean;
  exitCode: number | null;
  maxDurationMs: number;
  startedAt: number;
  finishedAt: number | null;
  timer: ReturnType<typeof setTimeout>;
  autoBackgrounded?: boolean;
  onComplete?: (notice: BackgroundTaskCompletionNotice) => void;
}

const backgroundTasks = new Map<string, BackgroundTask>();

export function listBackgroundTasks(sessionId?: string): Array<{
  id: string;
  command: string;
  cwd: string;
  running: boolean;
  exitCode: number | null;
  timedOut: boolean;
  autoBackgrounded: boolean;
  elapsedMs: number;
  outputChars: number;
}> {
  pruneFinishedBackgroundTasks();
  const now = Date.now();
  const out = [];
  for (const task of backgroundTasks.values()) {
    if (sessionId && task.sessionId !== sessionId) continue;
    out.push({
      id: task.id,
      command: task.command,
      cwd: task.cwd,
      running: task.running,
      exitCode: task.exitCode,
      timedOut: task.timedOut,
      autoBackgrounded: Boolean(task.autoBackgrounded),
      elapsedMs: (task.finishedAt ?? now) - task.startedAt,
      outputChars: task.buffer.length,
    });
  }
  return out;
}

export function getBackgroundTask(taskId: string): BackgroundTask | undefined {
  pruneFinishedBackgroundTasks();
  return backgroundTasks.get(taskId);
}

export function pruneFinishedBackgroundTasks(): void {
  const now = Date.now();
  const finished: BackgroundTask[] = [];
  for (const [id, task] of backgroundTasks.entries()) {
    if (!task.running && task.finishedAt != null) {
      if (now - task.finishedAt > FINISHED_TASK_TTL_MS) {
        backgroundTasks.delete(id);
      } else {
        finished.push(task);
      }
    }
  }
  if (finished.length > MAX_FINISHED_TASKS) {
    finished.sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0));
    const excess = finished.length - MAX_FINISHED_TASKS;
    for (let i = 0; i < excess; i++) {
      backgroundTasks.delete(finished[i].id);
    }
  }
}

export function killProcessTree(child: ChildProcess): void {
  const pid = child.pid;
  if (!pid || child.exitCode !== null || child.signalCode !== null) {
    try {
      child.kill();
    } catch {
      // Already exited
    }
    return;
  }

  if (process.platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.on('error', () => {
        try {
          child.kill();
        } catch {
          // Ignore
        }
      });
    } catch {
      try {
        child.kill();
      } catch {
        // Ignore
      }
    }
    return;
  }

  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      child.kill('SIGTERM');
    } catch {
      // Ignore
    }
  }

  const sigkillTimer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore
        }
      }
    }
  }, 600);
  sigkillTimer.unref?.();
}

export function destroyChildStdio(child: ChildProcess): void {
  try {
    child.stdin?.end();
  } catch {
    // Ignore
  }
  try {
    child.stdout?.removeAllListeners('data');
    child.stdout?.destroy();
  } catch {
    // Ignore
  }
  try {
    child.stderr?.removeAllListeners('data');
    child.stderr?.destroy();
  } catch {
    // Ignore
  }
}

function buildWrappedCommand(
  command: string,
  stateFile: string,
  shellKind: 'pwsh' | 'powershell5' | 'bash' | 'zsh' | 'sh'
): { args: string[] } {
  if (shellKind === 'pwsh' || shellKind === 'powershell5') {
    const escapedState = stateFile.replace(/'/g, "''");
    const wrapped = [
      `$__openmi_ok = $true`,
      `try {`,
      command,
      `} catch { Write-Error $_; $__openmi_ok = $false }`,
      `$__openmi_ec = if ($LASTEXITCODE -ne $null) { $LASTEXITCODE } elseif (-not $? -or -not $__openmi_ok) { 1 } else { 0 }`,
      `try {`,
      `  $__envMap = @{}`,
      `  Get-ChildItem Env: | ForEach-Object { $__envMap[$_.Name] = $_.Value }`,
      `  @{ cwd = (Get-Location).Path; env = $__envMap } | ConvertTo-Json -Depth 3 -Compress | Set-Content -LiteralPath '${escapedState}' -Encoding UTF8`,
      `} catch {}`,
      `exit $__openmi_ec`,
    ].join('\n');
    return { args: ['-NoProfile', '-NonInteractive', '-Command', wrapped] };
  }

  // POSIX shell (bash/zsh/sh): run command in current shell so `cd` and `export` take effect,
  // capture exit code cleanly, and persist cwd + env to stateFile via EXIT trap so even `exit N` persists state.
  const quotedState = `'${stateFile.replace(/'/g, "'\\''")}'`;
  const wrapped = [
    `__openmi_save_state() {`,
    `  __openmi_ec=$?`,
    `  { printf 'CWD=%s\\n' "$PWD"; env -0 2>/dev/null | tr '\\0' '\\n' | sed 's/^/ENV=/'; } > ${quotedState} 2>/dev/null || true`,
    `  exit $__openmi_ec`,
    `}`,
    `trap __openmi_save_state EXIT`,
    command,
  ].join('\n');
  return { args: ['-c', wrapped] };
}

const SKIP_PERSIST_ENV_KEYS = new Set([
  '_',
  'PWD',
  'OLDPWD',
  'SHLVL',
  'RANDOM',
  'SECONDS',
  'LINENO',
  'BASH_EXECUTION_STRING',
  'PS1',
  'PS2',
  'PS4',
]);

function applyPersistedStateFromFile(
  stateFile: string,
  state: PersistedShellState,
  baseEnv: Record<string, string | undefined>,
  isPowerShell: boolean
): void {
  if (!fs.existsSync(stateFile)) return;
  try {
    const raw = fs.readFileSync(stateFile, 'utf8');
    if (isPowerShell) {
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, '')) as { cwd?: string; env?: Record<string, string> };
      if (parsed.cwd && fs.existsSync(parsed.cwd)) {
        state.cwd = parsed.cwd;
      }
      if (parsed.env && typeof parsed.env === 'object') {
        for (const [k, v] of Object.entries(parsed.env)) {
          if (SKIP_PERSIST_ENV_KEYS.has(k) || typeof v !== 'string') continue;
          if (baseEnv[k] !== v) {
            state.env[k] = v;
          }
        }
      }
    } else {
      const lines = raw.split('\n');
      for (const line of lines) {
        if (line.startsWith('CWD=')) {
          const nextCwd = line.slice(4).trim();
          if (nextCwd && fs.existsSync(nextCwd)) {
            state.cwd = nextCwd;
          }
        } else if (line.startsWith('ENV=')) {
          const kv = line.slice(4);
          const eq = kv.indexOf('=');
          if (eq <= 0) continue;
          const k = kv.slice(0, eq);
          const v = kv.slice(eq + 1);
          if (SKIP_PERSIST_ENV_KEYS.has(k)) continue;
          if (baseEnv[k] !== v) {
            state.env[k] = v;
          }
        }
      }
    }
  } catch {
    // Ignore malformed state file
  } finally {
    try {
      fs.unlinkSync(stateFile);
    } catch {
      // Ignore cleanup failure
    }
  }
}

export function runShellCommand(opts: {
  sessionId: string;
  workspaceRoot: string;
  command: string;
  timeoutMs: number;
  runInBackground: boolean;
  killOnTimeout?: boolean;
  signal: AbortSignal;
  onDelta: (chunk: string) => void;
  onBackgroundComplete?: (notice: BackgroundTaskCompletionNotice) => void;
}): Promise<{ ok: boolean; output: string; summary: string; taskId?: string; autoBackgrounded?: boolean }> {
  const shellInfo = detectDefaultShell();
  const isWin = process.platform === 'win32';
  const isPowerShell = shellInfo.kind === 'pwsh' || shellInfo.kind === 'powershell5';
  const shellState = getSessionShellState(opts.sessionId, opts.workspaceRoot);
  const effectiveCwd = fs.existsSync(shellState.cwd) ? shellState.cwd : opts.workspaceRoot;
  const mergedEnv: NodeJS.ProcessEnv = { ...process.env, ...shellState.env };

  if (opts.runInBackground) {
    pruneFinishedBackgroundTasks();
    const taskId = `task_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const bgArgs = isPowerShell
      ? ['-NoProfile', '-NonInteractive', '-Command', opts.command]
      : ['-c', opts.command];
    const child = spawn(shellInfo.executable, bgArgs, {
      cwd: effectiveCwd,
      env: mergedEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: !isWin,
      windowsHide: true,
    });

    const task = registerBackgroundTask({
      id: taskId,
      sessionId: opts.sessionId,
      command: opts.command,
      cwd: effectiveCwd,
      proc: child,
      buffer: new RollingOutputBuffer(),
      maxDurationMs: opts.timeoutMs,
      autoBackgrounded: false,
      onComplete: opts.onBackgroundComplete,
    });

    const msg = `Started background command (timeout ${Math.round(opts.timeoutMs / 1000)}s) in ${effectiveCwd}.\ntask_id: ${task.id}\nUse read_task_output, send_task_input, or stop_task with task_id="${task.id}".`;
    opts.onDelta(msg);
    return Promise.resolve({
      ok: true,
      output: msg,
      summary: `Started background task ${task.id}`,
      taskId: task.id,
    });
  }

  const stateFile = path.join(os.tmpdir(), `openmi_shell_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.state`);
  const { args: wrappedArgs } = buildWrappedCommand(opts.command, stateFile, shellInfo.kind);

  return new Promise((resolve) => {
    const child = spawn(shellInfo.executable, wrappedArgs, {
      cwd: effectiveCwd,
      env: mergedEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: !isWin,
      windowsHide: true,
    });

    const buffer = new RollingOutputBuffer();
    let finished = false;
    let movedToBackground = false;
    let timedOut = false;
    let aborted = false;
    let exitCodeObserved: number | null = null;
    let exitDrainTimer: ReturnType<typeof setTimeout> | null = null;
    let forceFinishTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanupStateFile = () => {
      try {
        if (fs.existsSync(stateFile)) fs.unlinkSync(stateFile);
      } catch {
        // Ignore
      }
    };

    const finalize = (code: number | null, spawnErr?: Error) => {
      if (finished || movedToBackground) return;
      finished = true;
      clearTimeout(timer);
      if (exitDrainTimer) clearTimeout(exitDrainTimer);
      if (forceFinishTimer) clearTimeout(forceFinishTimer);
      opts.signal.removeEventListener('abort', onAbort);

      if (!aborted && !timedOut && !spawnErr) {
        applyPersistedStateFromFile(stateFile, shellState, mergedEnv, isPowerShell);
      } else {
        cleanupStateFile();
      }

      if (spawnErr) {
        resolve({
          ok: false,
          output: `Command failed to spawn (${shellInfo.executable}): ${spawnErr.message}`,
          summary: 'Spawn error',
        });
        return;
      }

      const rawCode = code ?? exitCodeObserved ?? -1;
      const effectiveCode = timedOut ? EXIT_CODE_TIMEOUT : rawCode;
      const ok = !timedOut && !aborted && effectiveCode === 0;
      const capped = capOutput(buffer.toString().trim(), MAX_OUTPUT_BYTES);

      if (aborted) {
        resolve({
          ok: false,
          output: capped ? `${capped}\n\n[Stopped by user]` : '(stopped by user)',
          summary: 'Stopped',
        });
        return;
      }

      if (timedOut) {
        const timeoutNote = `(timed out after ${Math.round(opts.timeoutMs / 1000)}s, exit code ${EXIT_CODE_TIMEOUT})`;
        resolve({
          ok: false,
          output: capped ? `${capped}\n\n${timeoutNote}` : timeoutNote,
          summary: `Timed out (${Math.round(opts.timeoutMs / 1000)}s)`,
        });
        return;
      }

      resolve({
        ok,
        output: capped || `(exited with code ${effectiveCode})`,
        summary: `Exit code ${effectiveCode}`,
      });
    };

    const timer = setTimeout(() => {
      if (finished || movedToBackground) return;
      if (opts.killOnTimeout) {
        timedOut = true;
        opts.onDelta(`\n[Timed out after ${Math.round(opts.timeoutMs / 1000)}s]`);
        killProcessTree(child);
        forceFinishTimer = setTimeout(() => {
          destroyChildStdio(child);
          finalize(EXIT_CODE_TIMEOUT);
        }, KILL_FORCE_RESOLVE_GRACE_MS);
        return;
      }

      // Auto-background on timeout: keep process running and notify when finished!
      movedToBackground = true;
      opts.signal.removeEventListener('abort', onAbort);
      if (exitDrainTimer) clearTimeout(exitDrainTimer);
      cleanupStateFile();

      child.stdout?.removeListener('data', append);
      child.stderr?.removeListener('data', append);
      child.removeListener('exit', onExit);
      child.removeListener('close', onClose);
      child.removeListener('error', onError);

      pruneFinishedBackgroundTasks();
      const taskId = `task_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const remainingBgMs = Math.max(DEFAULT_BG_TIMEOUT_MS, opts.timeoutMs * 4);
      registerBackgroundTask({
        id: taskId,
        sessionId: opts.sessionId,
        command: opts.command,
        cwd: effectiveCwd,
        proc: child,
        buffer,
        maxDurationMs: remainingBgMs,
        autoBackgrounded: true,
        onComplete: opts.onBackgroundComplete,
      });

      const partial = capOutput(buffer.toString().trim(), Math.min(16 * 1024, MAX_OUTPUT_BYTES));
      const note = `[Command exceeded ${Math.round(opts.timeoutMs / 1000)}s foreground timeout and was automatically moved to background task "${taskId}". You will be notified when it finishes, or use read_task_output / send_task_input / stop_task.]`;
      opts.onDelta(`\n${note}`);
      resolve({
        ok: true,
        output: partial ? `${partial}\n\n${note}` : note,
        summary: `Moved to background (${taskId})`,
        taskId,
        autoBackgrounded: true,
      });
    }, opts.timeoutMs);

    const onAbort = () => {
      if (finished || movedToBackground) return;
      aborted = true;
      opts.onDelta('\n[Stopped by user]');
      killProcessTree(child);
      forceFinishTimer = setTimeout(() => {
        destroyChildStdio(child);
        finalize(-1);
      }, ABORT_FORCE_RESOLVE_GRACE_MS);
    };
    opts.signal.addEventListener('abort', onAbort, { once: true });

    const append = (chunk: Buffer) => {
      if (finished || movedToBackground) return;
      const text = chunk.toString('utf8');
      buffer.append(text);
      opts.onDelta(text);
    };

    const onError = (err: Error) => {
      finalize(-1, err);
    };

    const onExit = (code: number | null) => {
      if (finished || movedToBackground) return;
      exitCodeObserved = code ?? -1;
      if (!exitDrainTimer) {
        exitDrainTimer = setTimeout(() => {
          destroyChildStdio(child);
          finalize(exitCodeObserved);
        }, EXIT_STDIO_DRAIN_GRACE_MS);
      }
    };

    const onClose = (code: number | null) => {
      finalize(code);
    };

    child.stdout?.on('data', append);
    child.stderr?.on('data', append);
    child.on('error', onError);
    child.on('exit', onExit);
    child.on('close', onClose);
  });
}

function registerBackgroundTask(params: {
  id: string;
  sessionId: string;
  command: string;
  cwd: string;
  proc: ChildProcess;
  buffer: RollingOutputBuffer;
  maxDurationMs: number;
  autoBackgrounded: boolean;
  onComplete?: (notice: BackgroundTaskCompletionNotice) => void;
}): BackgroundTask {
  let bgExitGraceTimer: ReturnType<typeof setTimeout> | null = null;
  const markBgFinished = (code: number | null) => {
    if (!task.running) return;
    task.running = false;
    task.exitCode = task.timedOut ? EXIT_CODE_TIMEOUT : (code ?? -1);
    task.finishedAt = Date.now();
    clearTimeout(task.timer);
    if (bgExitGraceTimer) {
      clearTimeout(bgExitGraceTimer);
      bgExitGraceTimer = null;
    }
    pruneFinishedBackgroundTasks();
    if (task.onComplete) {
      try {
        task.onComplete({
          taskId: task.id,
          command: task.command,
          exitCode: task.exitCode,
          timedOut: task.timedOut,
          outputTail: capOutput(task.buffer.toString().trim(), 8 * 1024),
          durationMs: task.finishedAt - task.startedAt,
        });
      } catch {
        // Ignore callback error
      }
    }
  };

  const task: BackgroundTask = {
    id: params.id,
    sessionId: params.sessionId,
    command: params.command,
    cwd: params.cwd,
    proc: params.proc,
    buffer: params.buffer,
    running: true,
    timedOut: false,
    exitCode: null,
    maxDurationMs: params.maxDurationMs,
    startedAt: Date.now(),
    finishedAt: null,
    autoBackgrounded: params.autoBackgrounded,
    onComplete: params.onComplete,
    timer: setTimeout(() => {
      if (task.running) {
        task.timedOut = true;
        task.exitCode = EXIT_CODE_TIMEOUT;
        killProcessTree(params.proc);
        bgExitGraceTimer = setTimeout(() => {
          destroyChildStdio(params.proc);
          markBgFinished(EXIT_CODE_TIMEOUT);
        }, KILL_FORCE_RESOLVE_GRACE_MS);
      }
    }, params.maxDurationMs),
  };
  task.timer.unref?.();
  backgroundTasks.set(task.id, task);

  const appendBg = (chunk: Buffer) => {
    task.buffer.append(chunk.toString('utf8'));
  };
  params.proc.stdout?.on('data', appendBg);
  params.proc.stderr?.on('data', appendBg);
  params.proc.on('error', (err) => {
    task.buffer.append(`\n[Spawn error: ${err.message}]`);
    markBgFinished(-1);
  });
  params.proc.on('exit', (code) => {
    if (!task.running || bgExitGraceTimer) return;
    bgExitGraceTimer = setTimeout(() => {
      destroyChildStdio(params.proc);
      markBgFinished(code);
    }, EXIT_STDIO_DRAIN_GRACE_MS);
  });
  params.proc.on('close', (code) => {
    markBgFinished(code);
  });

  return task;
}

export function sendBackgroundTaskInput(
  taskId: string,
  input: string,
  appendNewline = true
): { ok: boolean; output: string; summary: string } {
  const task = getBackgroundTask(taskId);
  if (!task) {
    return { ok: false, output: `Error: background task "${taskId}" not found or expired.`, summary: 'Task not found' };
  }
  if (!task.running) {
    return {
      ok: false,
      output: `Error: background task "${taskId}" has already finished (exit code ${task.exitCode ?? -1}).`,
      summary: 'Task already finished',
    };
  }
  if (!task.proc.stdin || task.proc.stdin.destroyed || !task.proc.stdin.writable) {
    return { ok: false, output: `Error: stdin for task "${taskId}" is closed.`, summary: 'stdin closed' };
  }
  const payload = appendNewline && !input.endsWith('\n') ? `${input}\n` : input;
  task.proc.stdin.write(payload, 'utf8');
  return {
    ok: true,
    output: `Sent ${payload.length} bytes to stdin of task ${taskId}.`,
    summary: `Sent input to ${taskId}`,
  };
}

export function stopBackgroundTask(taskId: string): { ok: boolean; output: string; summary: string } {
  const task = getBackgroundTask(taskId);
  if (!task) {
    return { ok: false, output: `Error: background task "${taskId}" not found or expired.`, summary: 'Task not found' };
  }
  if (task.running) {
    clearTimeout(task.timer);
    killProcessTree(task.proc);
    destroyChildStdio(task.proc);
    task.running = false;
    task.finishedAt = Date.now();
  }
  return {
    ok: true,
    output: `Stopped background task ${taskId}.`,
    summary: `Stopped ${taskId}`,
  };
}
