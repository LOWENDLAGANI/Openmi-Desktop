import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentEvent, SessionRecord, SessionSummary } from './agent/types';
import { SecretBox } from './cryptoBox';

import type { LlmMessage } from './agent/llm';

interface SessionMetaLine {
  type: 'session/meta';
  sessionId: string;
  title: string;
  workspacePath: string;
  createdAt: string;
}

interface SessionWireLine {
  type: 'session/wire';
  sessionId: string;
  messages: LlmMessage[];
  timestamp: string;
}

const DEFAULT_FLUSH_INTERVAL_MS = 250;

const IMMEDIATE_FLUSH_EVENTS = new Set<AgentEvent['type']>([
  'turn/started',
  'turn/completed',
  'item/completed',
  'checkpoint/saved',
  'checkpoint/restored',
]);

export interface SessionStoreOptions {
  secretBox?: SecretBox;
  flushIntervalMs?: number;
}

/**
 * Local encrypted JSONL session persistence in userData/sessions/*.jsonl.
 * - All newly written lines are encrypted at rest with AES-256-GCM (DEK wrapped by Electron safeStorage).
 * - Legacy plaintext JSONL files remain readable for seamless upgrades.
 * - Streaming `item/delta` events are coalesced in memory and flushed in batches to avoid
 *   word-by-word synchronous disk writes during long responses.
 * - Full LLM wire history (`session/wire`) is also persisted encrypted so reopening a chat
 *   after restart preserves real tool calls and tool outputs instead of lossy summaries.
 */
export class SessionStore {
  public readonly sessionsDir: string;
  private readonly secretBox: SecretBox;
  private readonly flushIntervalMs: number;
  private readonly pendingEvents = new Map<string, AgentEvent[]>();
  private readonly flushTimers = new Map<string, NodeJS.Timeout>();

  constructor(userDataDir: string, options?: SessionStoreOptions) {
    this.sessionsDir = path.join(userDataDir, 'sessions');
    this.secretBox = options?.secretBox ?? new SecretBox(userDataDir);
    this.flushIntervalMs = options?.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS;
    fs.mkdirSync(this.sessionsDir, { recursive: true });
  }

  private filePath(sessionId: string): string {
    const safe = sessionId.replace(/[^a-zA-Z0-9_-]/g, '_');
    return path.join(this.sessionsDir, `${safe}.jsonl`);
  }

  private wireFilePath(sessionId: string): string {
    const safe = sessionId.replace(/[^a-zA-Z0-9_-]/g, '_');
    return path.join(this.sessionsDir, `${safe}.wire.enc`);
  }

  private encodeLine(payload: SessionMetaLine | SessionWireLine | AgentEvent): string {
    return `${this.secretBox.encryptLine(JSON.stringify(payload))}\n`;
  }

  private decodeLine(rawLine: string): (SessionMetaLine | SessionWireLine | AgentEvent) | null {
    const plain = this.secretBox.decryptLine(rawLine);
    if (!plain) return null;
    try {
      return JSON.parse(plain) as SessionMetaLine | SessionWireLine | AgentEvent;
    } catch {
      return null;
    }
  }

  saveWireHistory(sessionId: string, messages: LlmMessage[]): void {
    try {
      const payload: SessionWireLine = {
        type: 'session/wire',
        sessionId,
        messages,
        timestamp: new Date().toISOString(),
      };
      const encrypted = this.secretBox.encryptLine(JSON.stringify(payload));
      fs.writeFileSync(this.wireFilePath(sessionId), encrypted, { encoding: 'utf8', mode: 0o600 });
    } catch {
      // Non-fatal persistence failure
    }
  }

  loadWireHistory(sessionId: string): LlmMessage[] | null {
    const fp = this.wireFilePath(sessionId);
    if (!fs.existsSync(fp)) return null;
    try {
      const raw = fs.readFileSync(fp, 'utf8').trim();
      if (!raw) return null;
      const plain = this.secretBox.decryptLine(raw);
      if (!plain) return null;
      const parsed = JSON.parse(plain) as SessionWireLine;
      if (parsed?.type === 'session/wire' && Array.isArray(parsed.messages)) {
        return parsed.messages;
      }
      return null;
    } catch {
      return null;
    }
  }

  createSession(workspacePath: string, title = 'New Session'): SessionSummary {
    const sessionId = `ses_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const now = new Date().toISOString();
    const meta: SessionMetaLine = {
      type: 'session/meta',
      sessionId,
      title,
      workspacePath,
      createdAt: now,
    };
    fs.writeFileSync(this.filePath(sessionId), this.encodeLine(meta), { encoding: 'utf8', mode: 0o600 });
    return {
      sessionId,
      title,
      workspacePath,
      createdAt: now,
      updatedAt: now,
      eventCount: 0,
      checkpointCount: 0,
    };
  }

  ensureSession(sessionId: string, workspacePath: string, title?: string): void {
    const fp = this.filePath(sessionId);
    if (fs.existsSync(fp)) return;
    const now = new Date().toISOString();
    const meta: SessionMetaLine = {
      type: 'session/meta',
      sessionId,
      title: title || 'New Session',
      workspacePath,
      createdAt: now,
    };
    fs.writeFileSync(fp, this.encodeLine(meta), { encoding: 'utf8', mode: 0o600 });
  }

  appendEvent(sessionId: string, event: AgentEvent): void {
    if (event.type === 'item/delta' && !event.chunk) return;

    let queue = this.pendingEvents.get(sessionId);
    if (!queue) {
      queue = [];
      this.pendingEvents.set(sessionId, queue);
    }

    // Coalesce consecutive item/delta events for the same (turnId, itemId)
    if (event.type === 'item/delta' && queue.length > 0) {
      const last = queue[queue.length - 1];
      if (
        last.type === 'item/delta' &&
        last.turnId === event.turnId &&
        last.itemId === event.itemId
      ) {
        queue[queue.length - 1] = {
          ...last,
          chunk: last.chunk + event.chunk,
        };
      } else {
        queue.push(event);
      }
    } else {
      queue.push(event);
    }

    if (IMMEDIATE_FLUSH_EVENTS.has(event.type)) {
      this.flush(sessionId);
      return;
    }

    if (!this.flushTimers.has(sessionId)) {
      const timer = setTimeout(() => {
        this.flushTimers.delete(sessionId);
        this.flush(sessionId);
      }, this.flushIntervalMs);
      timer.unref?.();
      this.flushTimers.set(sessionId, timer);
    }
  }

  flush(sessionId: string): void {
    const timer = this.flushTimers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      this.flushTimers.delete(sessionId);
    }
    const queue = this.pendingEvents.get(sessionId);
    if (!queue || queue.length === 0) return;
    this.pendingEvents.delete(sessionId);

    const fp = this.filePath(sessionId);
    if (!fs.existsSync(fp)) {
      this.ensureSession(sessionId, '');
    }
    const batch = queue.map((ev) => this.encodeLine(ev)).join('');
    fs.appendFileSync(fp, batch, { encoding: 'utf8', mode: 0o600 });
  }

  flushAll(): void {
    for (const sessionId of Array.from(this.pendingEvents.keys())) {
      this.flush(sessionId);
    }
    for (const timer of this.flushTimers.values()) {
      clearTimeout(timer);
    }
    this.flushTimers.clear();
  }

  listSessions(): SessionSummary[] {
    this.flushAll();
    if (!fs.existsSync(this.sessionsDir)) return [];
    const files = fs.readdirSync(this.sessionsDir).filter((f) => f.endsWith('.jsonl'));
    const summaries: SessionSummary[] = [];

    for (const file of files) {
      const fp = path.join(this.sessionsDir, file);
      const summary = this.readSummary(fp);
      if (summary) summaries.push(summary);
    }

    return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  loadSession(sessionId: string): SessionRecord | null {
    this.flush(sessionId);
    const fp = this.filePath(sessionId);
    if (!fs.existsSync(fp)) return null;

    const lines = fs.readFileSync(fp, 'utf8').split('\n').filter(Boolean);
    let title = 'Untitled Session';
    let workspacePath = '';
    let createdAt = new Date().toISOString();
    let updatedAt = createdAt;
    let checkpointCount = 0;
    const events: AgentEvent[] = [];

    for (const line of lines) {
      const parsed = this.decodeLine(line);
      if (!parsed) continue;
      if (parsed.type === 'session/meta') {
        title = parsed.title || title;
        workspacePath = parsed.workspacePath || workspacePath;
        createdAt = parsed.createdAt || createdAt;
        updatedAt = createdAt;
        continue;
      }
      if (parsed.type === 'session/wire') {
        continue;
      }
      events.push(parsed);
      if (parsed.type === 'turn/started') {
        if (title === 'New Session' || title === 'Untitled Session') {
          title = parsed.prompt.trim().slice(0, 64) || title;
        }
        updatedAt = parsed.timestamp || updatedAt;
      } else if (parsed.type === 'checkpoint/saved') {
        checkpointCount++;
        updatedAt = parsed.timestamp || updatedAt;
      } else if ('timestamp' in parsed && typeof parsed.timestamp === 'string') {
        updatedAt = parsed.timestamp;
      }
    }

    return {
      sessionId,
      summary: {
        sessionId,
        title,
        workspacePath,
        createdAt,
        updatedAt,
        eventCount: events.length,
        checkpointCount,
      },
      events,
    };
  }

  deleteSession(sessionId: string): void {
    const timer = this.flushTimers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      this.flushTimers.delete(sessionId);
    }
    this.pendingEvents.delete(sessionId);
    const fp = this.filePath(sessionId);
    if (fs.existsSync(fp)) {
      fs.unlinkSync(fp);
    }
    const wfp = this.wireFilePath(sessionId);
    if (fs.existsSync(wfp)) {
      fs.unlinkSync(wfp);
    }
  }

  private readSummary(fp: string): SessionSummary | null {
    try {
      const stat = fs.statSync(fp);
      const raw = fs.readFileSync(fp, 'utf8');
      const lines = raw.split('\n').filter(Boolean);
      if (lines.length === 0) return null;

      let sessionId = path.basename(fp, '.jsonl');
      let title = 'New Session';
      let workspacePath = '';
      let createdAt = stat.birthtime.toISOString();
      let updatedAt = stat.mtime.toISOString();
      let eventCount = 0;
      let checkpointCount = 0;

      for (const line of lines) {
        const parsed = this.decodeLine(line);
        if (!parsed) continue;
        if (parsed.type === 'session/meta') {
          sessionId = parsed.sessionId || sessionId;
          title = parsed.title || title;
          workspacePath = parsed.workspacePath || workspacePath;
          createdAt = parsed.createdAt || createdAt;
          continue;
        }
        if (parsed.type === 'session/wire') {
          continue;
        }
        eventCount++;
        if (parsed.type === 'turn/started' && (title === 'New Session' || title === 'Untitled Session')) {
          title = parsed.prompt.trim().slice(0, 64) || title;
        }
        if (parsed.type === 'checkpoint/saved') {
          checkpointCount++;
        }
        if ('timestamp' in parsed && typeof parsed.timestamp === 'string') {
          updatedAt = parsed.timestamp;
        }
      }

      return {
        sessionId,
        title,
        workspacePath,
        createdAt,
        updatedAt,
        eventCount,
        checkpointCount,
      };
    } catch {
      return null;
    }
  }
}
