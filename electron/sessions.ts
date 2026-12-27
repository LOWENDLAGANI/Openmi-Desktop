import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentEvent, SessionRecord, SessionSummary } from './agent/types';

interface SessionMetaLine {
  type: 'session/meta';
  sessionId: string;
  title: string;
  workspacePath: string;
  createdAt: string;
}

/**
 * Local JSONL session persistence in %APPDATA%/Openmi/sessions/*.jsonl
 */
export class SessionStore {
  public readonly sessionsDir: string;

  constructor(userDataDir: string) {
    this.sessionsDir = path.join(userDataDir, 'sessions');
    fs.mkdirSync(this.sessionsDir, { recursive: true });
  }

  private filePath(sessionId: string): string {
    const safe = sessionId.replace(/[^a-zA-Z0-9_-]/g, '_');
    return path.join(this.sessionsDir, `${safe}.jsonl`);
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
    fs.writeFileSync(this.filePath(sessionId), `${JSON.stringify(meta)}\n`, 'utf8');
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
    fs.writeFileSync(fp, `${JSON.stringify(meta)}\n`, 'utf8');
  }

  appendEvent(sessionId: string, event: AgentEvent): void {
    // Coalesce/skip tiny token deltas in JSONL? No — keep full fidelity except skip empty chunks
    if (event.type === 'item/delta' && !event.chunk) return;
    const fp = this.filePath(sessionId);
    if (!fs.existsSync(fp)) {
      this.ensureSession(sessionId, '');
    }
    fs.appendFileSync(fp, `${JSON.stringify(event)}\n`, 'utf8');
  }

  listSessions(): SessionSummary[] {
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
      try {
        const parsed = JSON.parse(line) as SessionMetaLine | AgentEvent;
        if (parsed.type === 'session/meta') {
          title = parsed.title || title;
          workspacePath = parsed.workspacePath || workspacePath;
          createdAt = parsed.createdAt || createdAt;
          updatedAt = createdAt;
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
      } catch {
        // Skip malformed JSONL line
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
    const fp = this.filePath(sessionId);
    if (fs.existsSync(fp)) {
      fs.unlinkSync(fp);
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
        try {
          const parsed = JSON.parse(line) as SessionMetaLine | AgentEvent;
          if (parsed.type === 'session/meta') {
            sessionId = parsed.sessionId || sessionId;
            title = parsed.title || title;
            workspacePath = parsed.workspacePath || workspacePath;
            createdAt = parsed.createdAt || createdAt;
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
        } catch {
          // Skip corrupt line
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
