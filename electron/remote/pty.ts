import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { WebSocket } from 'ws';
import type { RemotePtyInfo } from './types';

interface PtySession {
  info: RemotePtyInfo;
  proc: ChildProcessWithoutNullStreams;
  buffer: string;
  clients: Set<WebSocket>;
}

const MAX_BUFFER_CHARS = 120_000;

/**
 * Lightweight zero-native-dependency remote shell/PTY manager for Openmi Desktop.
 * Compatible with Openmi-Android's `/api/pty` REST + `/api/pty/:id/connect` WebSocket endpoints.
 */
export class RemotePtyManager {
  private readonly sessions = new Map<string, PtySession>();

  constructor(private readonly onEvent: (type: string, data: Record<string, unknown>) => void) {}

  list(): RemotePtyInfo[] {
    return Array.from(this.sessions.values()).map((s) => ({ ...s.info }));
  }

  get(id: string): RemotePtyInfo | null {
    const s = this.sessions.get(id);
    return s ? { ...s.info } : null;
  }

  countActive(): number {
    let count = 0;
    for (const s of this.sessions.values()) {
      if (s.info.status === 'running') count++;
    }
    return count;
  }

  create(cwd?: string, title?: string): RemotePtyInfo {
    const resolvedCwd = cwd && fs.existsSync(cwd) ? cwd : os.homedir();
    const isWin = process.platform === 'win32';
    const command = isWin
      ? process.env.ComSpec || 'powershell.exe'
      : process.env.SHELL || '/bin/bash';
    const args = isWin
      ? command.toLowerCase().includes('powershell')
        ? ['-NoLogo', '-NoExit']
        : []
      : ['-i'];

    const id = `pty_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const proc = spawn(command, args, {
      cwd: resolvedCwd,
      env: {
        ...process.env,
        TERM: 'xterm-256color',
        COLUMNS: '100',
        LINES: '32',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const info: RemotePtyInfo = {
      id,
      title: title?.trim() || (isWin ? 'Windows Shell' : 'Shell'),
      command,
      cwd: resolvedCwd,
      status: 'running',
      pid: proc.pid ?? 0,
      exitCode: null,
    };

    const session: PtySession = {
      info,
      proc,
      buffer: '',
      clients: new Set(),
    };
    this.sessions.set(id, session);

    const pushChunk = (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      session.buffer += text;
      if (session.buffer.length > MAX_BUFFER_CHARS) {
        session.buffer = session.buffer.slice(-MAX_BUFFER_CHARS);
      }
      for (const ws of session.clients) {
        if (ws.readyState === ws.OPEN) {
          ws.send(text);
        }
      }
    };

    proc.stdout.on('data', pushChunk);
    proc.stderr.on('data', pushChunk);

    proc.on('error', (err) => {
      pushChunk(Buffer.from(`\r\n[shell error: ${err.message}]\r\n`, 'utf8'));
    });

    proc.on('exit', (code) => {
      session.info.status = 'exited';
      session.info.exitCode = code ?? 0;
      const notice = `\r\n[process exited with code ${code ?? 0}]\r\n`;
      pushChunk(Buffer.from(notice, 'utf8'));
      this.onEvent('pty.exited', { id, exitCode: code ?? 0 });
    });

    this.onEvent('pty.created', { info: { ...info } });
    return { ...info };
  }

  resize(id: string, _cols: number, _rows: number): RemotePtyInfo | null {
    const session = this.sessions.get(id);
    if (!session) return null;
    this.onEvent('pty.updated', { info: { ...session.info } });
    return { ...session.info };
  }

  remove(id: string): boolean {
    const session = this.sessions.get(id);
    if (!session) return false;
    try {
      session.proc.kill();
    } catch {
      // Ignore already-dead process
    }
    for (const ws of session.clients) {
      try {
        ws.close(1000, 'Terminal closed');
      } catch {
        // Ignore
      }
    }
    session.clients.clear();
    this.sessions.delete(id);
    this.onEvent('pty.deleted', { id });
    return true;
  }

  attachWebSocket(id: string, ws: WebSocket): boolean {
    const session = this.sessions.get(id);
    if (!session) {
      ws.close(4404, 'PTY not found');
      return false;
    }

    session.clients.add(ws);
    if (session.buffer.length > 0 && ws.readyState === ws.OPEN) {
      ws.send(session.buffer);
    }

    ws.on('message', (data) => {
      if (session.info.status !== 'running') return;
      const text = typeof data === 'string' ? data : data.toString('utf8');
      if (text === '\u0003') {
        // Ctrl+C interrupt
        try {
          if (process.platform === 'win32') {
            session.proc.stdin.write('\u0003');
          } else {
            session.proc.kill('SIGINT');
          }
        } catch {
          // Ignore
        }
        return;
      }
      // Normalize bare CR from mobile keyboards to platform newline
      const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      try {
        session.proc.stdin.write(normalized);
      } catch {
        // Ignore closed stdin
      }
    });

    ws.on('close', () => {
      session.clients.delete(ws);
    });

    return true;
  }

  shutdown(): void {
    for (const id of Array.from(this.sessions.keys())) {
      this.remove(id);
    }
  }
}
