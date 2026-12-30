import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import QRCode from 'qrcode';
import { WebSocketServer } from 'ws';
import type { OpenmiAgentEngine } from '../agent/engine';
import type { McpManager } from '../agent/mcp';
import type {
  AgentEvent,
  ApprovalRequestEvent,
  ByokProviderId,
  PermissionMode,
  SessionRecord,
  SessionSummary,
} from '../agent/types';
import { OPENMI_APP_VERSION, type OpenmiCloudClient } from '../cloud';
import type { ConfigStore } from '../config';
import type { SessionStore } from '../sessions';
import { isRequestAuthorized, issueSessionToken, PairingCodeStore } from './auth';
import { RemotePtyManager } from './pty';
import { discoverLanUrls, QuickTunnelManager } from './tunnel';
import type { RemotePairingPayload, RemoteStatus } from './types';

const execFileAsync = promisify(execFile);

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'dist-electron',
  'release',
  'build',
  '.next',
  'target',
  '__pycache__',
  '.venv',
]);

interface RemoteServerDeps {
  userDataDir?: string;
  configStore: ConfigStore;
  cloudClient: OpenmiCloudClient;
  sessionStore: SessionStore;
  mcpManager: McpManager;
  agentEngine: OpenmiAgentEngine;
  onStatusChanged: (status: RemoteStatus) => void;
  onDesktopStateChanged: () => void;
}

/**
 * Openmi Desktop Remote Control Server.
 * Speaks the exact HTTP + SSE + WebSocket protocol implemented by Openmi-cli and Openmi-Android's
 * RemoteCliClient so paired Android devices can control Openmi Desktop with zero changes on Android.
 */
export class RemoteControlServer {
  private server: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private readonly pairingCodes = new PairingCodeStore();
  private readonly sseClients = new Set<http.ServerResponse>();
  private readonly ptyManager: RemotePtyManager;
  private readonly tunnel: QuickTunnelManager;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private password: string;
  private running = false;
  private activePort = 4097;
  private activeBindHost = '127.0.0.1';
  private lastError: string | null = null;
  private sseSeq = 1;
  private cloudSynced = false;
  private lastSyncedKey = '';

  // Track active item metadata per turn for translating Desktop AgentEvents -> Android SSE events
  private readonly activeTurnMeta = new Map<
    string,
    {
      assistantMessageId: string;
      textOrdinal: number;
      reasoningOrdinal: number;
      items: Map<string, { itemType: string; ordinal: number; name: string; text: string }>;
    }
  >();

  constructor(private readonly deps: RemoteServerDeps) {
    this.password = this.deps.configStore.getOrCreateRemotePassword();
    this.ptyManager = new RemotePtyManager((type, data) => {
      this.broadcastSse(type, data);
      this.emitStatus();
    });
    this.tunnel = new QuickTunnelManager(deps.userDataDir ?? deps.configStore.configDir, () => {
      this.emitStatus();
      if (this.running && this.tunnel.url) {
        void this.syncCloudState(true);
      }
    });
  }

  getStatus(): RemoteStatus {
    const cfg = this.deps.configStore.load();
    const port = this.running ? this.activePort : cfg.remote.port;
    const bindHost = this.running ? this.activeBindHost : cfg.remote.bindHost;
    const lanUrls = this.running ? discoverLanUrls(port, bindHost) : [];
    const urls = this.computeReachableUrls(lanUrls, cfg.remote.customUrl, bindHost);

    return {
      running: this.running,
      port,
      bindHost,
      deviceId: this.deps.cloudClient.getDeviceId?.() ?? '',
      deviceName: cfg.remote.deviceName || os.hostname() || 'Openmi Desktop',
      urls,
      lanUrls,
      tunnelUrl: this.tunnel.url,
      tunnelState: this.tunnel.state,
      tunnelError: this.tunnel.error,
      cloudSynced: this.cloudSynced,
      connectedClients: this.sseClients.size,
      activePtys: this.ptyManager.countActive(),
      error: this.lastError,
    };
  }

  private computeReachableUrls(lanUrls: string[], customUrl: string, bindHost: string): string[] {
    const out: string[] = [];
    const cleanCustom = customUrl.trim().replace(/\/+$/, '');
    if (cleanCustom && /^https?:\/\//i.test(cleanCustom)) {
      out.push(cleanCustom);
    }
    if (this.tunnel.url) {
      out.push(this.tunnel.url);
    }
    const isLoopbackBind = bindHost === '127.0.0.1' || bindHost === 'localhost';
    for (const u of lanUrls) {
      // Never advertise 127.0.0.1 once a public/tunnel URL is available (Android cannot reach PC loopback)
      if (isLoopbackBind && out.length > 0) continue;
      if (!out.includes(u)) out.push(u);
    }
    return out;
  }

  private async syncCloudState(online: boolean): Promise<void> {
    if (typeof this.deps.cloudClient.syncRemoteDevice !== 'function') return;
    const cfg = this.deps.configStore.load();
    const deviceName = cfg.remote.deviceName || os.hostname() || 'Openmi Desktop';
    const tunnelUrl = online ? this.tunnel.url || '' : '';
    const urls = online ? this.getStatus().urls : [];
    const key = `${online ? '1' : '0'}|${deviceName}|${tunnelUrl}|${urls.join(',')}`;
    if (key === this.lastSyncedKey) return;
    this.lastSyncedKey = key;

    const ok = await this.deps.cloudClient.syncRemoteDevice({
      deviceName,
      tunnelUrl,
      urls,
      online,
    });
    const nextSynced = online && ok && Boolean(tunnelUrl || urls.some((u) => !/^https?:\/\/(127\.0\.0\.1|localhost)/i.test(u)));
    if (this.cloudSynced !== nextSynced) {
      this.cloudSynced = nextSynced;
      this.emitStatus();
    }
  }

  async start(): Promise<RemoteStatus> {
    const cfg = this.deps.configStore.load();
    const port = cfg.remote.port || 4097;
    const bindHost = cfg.remote.bindHost || '127.0.0.1';

    if (this.running && this.activePort === port && this.activeBindHost === bindHost) {
      if (cfg.remote.tunnelEnabled && (this.tunnel.state === 'off' || this.tunnel.state === 'error')) {
        this.tunnel.start(port);
      } else if (!cfg.remote.tunnelEnabled && this.tunnel.state !== 'off') {
        this.tunnel.stop();
      }
      this.emitStatus();
      void this.syncCloudState(true);
      return this.getStatus();
    }

    await this.stop();
    this.lastError = null;

    const server = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });

    const wss = new WebSocketServer({ noServer: true });
    server.on('upgrade', (req, socket, head) => {
      const parsed = this.parseUrl(req);
      const match = parsed.pathname.match(/^\/api\/pty\/([^/]+)\/connect$/);
      if (!match) {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }
      if (!isRequestAuthorized(req, this.password)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nWWW-Authenticate: Basic realm="openmi"\r\n\r\n');
        socket.destroy();
        return;
      }
      if (!this.deps.configStore.load().remote.allowTerminal) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
      const ptyId = decodeURIComponent(match[1]);
      wss.handleUpgrade(req, socket, head, (ws) => {
        this.ptyManager.attachWebSocket(ptyId, ws);
      });
    });

    await new Promise<void>((resolve, reject) => {
      const onErr = (err: Error) => {
        this.lastError = err.message;
        reject(err);
      };
      server.once('error', onErr);
      server.listen(port, bindHost, () => {
        server.off('error', onErr);
        const addr = server.address();
        this.activePort = typeof addr === 'object' && addr ? addr.port : port;
        this.activeBindHost = bindHost;
        this.server = server;
        this.wss = wss;
        this.running = true;
        resolve();
      });
    });

    this.heartbeatTimer = setInterval(() => {
      for (const client of this.sseClients) {
        try {
          client.write(': ping\n\n');
        } catch {
          this.sseClients.delete(client);
        }
      }
    }, 20_000);

    if (cfg.remote.tunnelEnabled) {
      this.tunnel.start(this.activePort);
    }

    this.emitStatus();
    return this.getStatus();
  }

  async stop(): Promise<RemoteStatus> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.tunnel.stop();
    this.pairingCodes.clear();

    for (const res of this.sseClients) {
      try {
        res.end();
      } catch {
        // Ignore
      }
    }
    this.sseClients.clear();

    if (this.wss) {
      try {
        this.wss.close();
      } catch {
        // Ignore
      }
      this.wss = null;
    }

    if (this.server) {
      const srv = this.server;
      this.server = null;
      await new Promise<void>((resolve) => {
        srv.close(() => resolve());
        srv.closeAllConnections?.();
      });
    }

    this.running = false;
    this.cloudSynced = false;
    this.lastSyncedKey = '';
    void this.syncCloudState(false);
    this.emitStatus();
    return this.getStatus();
  }

  shutdown(): void {
    this.ptyManager.shutdown();
    void this.stop();
  }

  rotateSecret(): RemoteStatus {
    this.password = this.deps.configStore.rotateRemotePassword();
    this.pairingCodes.clear();
    // Disconnect active SSE clients so revoked tokens cannot stay subscribed
    for (const res of this.sseClients) {
      try {
        res.end();
      } catch {
        // Ignore
      }
    }
    this.sseClients.clear();
    this.emitStatus();
    return this.getStatus();
  }

  async createPairing(): Promise<RemotePairingPayload> {
    if (!this.running) {
      await this.start();
    }
    const status = this.getStatus();
    const { code, expiresAt, expiresInSeconds } = this.pairingCodes.issue();
    const urls = status.urls.length > 0 ? status.urls : [`http://127.0.0.1:${status.port}`];
    const connectLinks = urls.map((u) => `${u}/auth/connect/${encodeURIComponent(code)}`);
    const qrPayloadJson = JSON.stringify({
      code,
      urls,
      name: status.deviceName,
      deviceId: status.deviceId,
    });
    const qrDataUrl = await QRCode.toDataURL(qrPayloadJson, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 240,
      color: {
        dark: '#09090B',
        light: '#FFFFFF',
      },
    });

    return {
      code,
      expiresAt,
      expiresInSeconds,
      urls,
      connectLinks,
      qrPayloadJson,
      qrDataUrl,
    };
  }

  /**
   * Called from electron/main.ts whenever OpenmiAgentEngine emits an AgentEvent.
   * Translates Desktop events into Openmi-Android's SSE event contract.
   */
  handleAgentEvent(event: AgentEvent): void {
    if (!this.running || this.sseClients.size === 0) return;

    const dir = this.deps.agentEngine.getWorkspace()?.path;
    switch (event.type) {
      case 'turn/started': {
        const assistantMessageId = `msg_asst_${event.turnId}`;
        this.activeTurnMeta.set(event.turnId, {
          assistantMessageId,
          textOrdinal: 0,
          reasoningOrdinal: 0,
          items: new Map(),
        });
        this.broadcastSse('session.execution.started', { sessionID: event.sessionId }, dir);
        this.broadcastSse('session.inbox.delivered', { sessionID: event.sessionId }, dir);
        this.broadcastSse(
          'session.step.started',
          {
            sessionID: event.sessionId,
            assistantMessageID: assistantMessageId,
            agent: this.deps.agentEngine.getWorkspace()?.permissionMode ?? 'ask',
            model: this.parseModelRef(event.model),
          },
          dir
        );
        break;
      }

      case 'item/started': {
        const meta = this.ensureTurnMeta(event.turnId);
        if (event.itemType === 'assistant') {
          const ordinal = meta.textOrdinal++;
          meta.items.set(event.itemId, { itemType: 'assistant', ordinal, name: 'assistant', text: '' });
        } else if (event.itemType === 'thought') {
          const ordinal = meta.reasoningOrdinal++;
          meta.items.set(event.itemId, { itemType: 'thought', ordinal, name: 'thought', text: '' });
        } else {
          const name = event.label || event.itemType;
          meta.items.set(event.itemId, { itemType: event.itemType, ordinal: 0, name, text: '' });
          this.broadcastSse(
            'session.tool.input.started',
            {
              sessionID: event.sessionId,
              assistantMessageID: meta.assistantMessageId,
              id: event.itemId,
              name,
            },
            dir
          );
          this.broadcastSse(
            'session.tool.called',
            {
              sessionID: event.sessionId,
              assistantMessageID: meta.assistantMessageId,
              id: event.itemId,
              name,
              input: event.target ? { path: event.target } : {},
            },
            dir
          );
        }
        break;
      }

      case 'item/delta': {
        const meta = this.ensureTurnMeta(event.turnId);
        const item = meta.items.get(event.itemId);
        if (!item) break;
        item.text += event.chunk;
        if (item.itemType === 'assistant') {
          this.broadcastSse(
            'session.text.delta',
            {
              sessionID: event.sessionId,
              assistantMessageID: meta.assistantMessageId,
              ordinal: item.ordinal,
              delta: event.chunk,
            },
            dir
          );
        } else if (item.itemType === 'thought') {
          this.broadcastSse(
            'session.reasoning.delta',
            {
              sessionID: event.sessionId,
              assistantMessageID: meta.assistantMessageId,
              ordinal: item.ordinal,
              delta: event.chunk,
            },
            dir
          );
        }
        break;
      }

      case 'item/completed': {
        const meta = this.ensureTurnMeta(event.turnId);
        const item = meta.items.get(event.itemId);
        if (!item) break;
        if (item.itemType === 'assistant') {
          this.broadcastSse(
            'session.text.ended',
            {
              sessionID: event.sessionId,
              assistantMessageID: meta.assistantMessageId,
              ordinal: item.ordinal,
              text: item.text || event.output || '',
            },
            dir
          );
        } else if (item.itemType === 'thought') {
          this.broadcastSse(
            'session.reasoning.ended',
            {
              sessionID: event.sessionId,
              assistantMessageID: meta.assistantMessageId,
              ordinal: item.ordinal,
              text: item.text || event.output || '',
            },
            dir
          );
        } else if (event.status === 'done') {
          const text = event.output || event.summary || 'Completed';
          this.broadcastSse(
            'session.tool.success',
            {
              sessionID: event.sessionId,
              assistantMessageID: meta.assistantMessageId,
              id: event.itemId,
              content: [{ type: 'text', text }],
            },
            dir
          );
        } else {
          this.broadcastSse(
            'session.tool.failed',
            {
              sessionID: event.sessionId,
              assistantMessageID: meta.assistantMessageId,
              id: event.itemId,
              error: { message: event.summary || event.output || (event.status === 'rejected' ? 'Rejected' : 'Failed') },
            },
            dir
          );
        }
        break;
      }

      case 'approval/request': {
        this.broadcastSse('permission.asked', this.formatPermission(event), dir);
        break;
      }

      case 'turn/completed': {
        const meta = this.activeTurnMeta.get(event.turnId);
        if (meta) {
          if (event.status === 'error') {
            this.broadcastSse(
              'session.step.failed',
              {
                sessionID: event.sessionId,
                assistantMessageID: meta.assistantMessageId,
                error: { message: event.error || 'Turn failed' },
              },
              dir
            );
          } else {
            this.broadcastSse(
              'session.step.ended',
              {
                sessionID: event.sessionId,
                assistantMessageID: meta.assistantMessageId,
              },
              dir
            );
          }
          this.activeTurnMeta.delete(event.turnId);
        }
        const execType =
          event.status === 'error'
            ? 'session.execution.failed'
            : event.status === 'cancelled'
              ? 'session.execution.interrupted'
              : 'session.execution.succeeded';
        this.broadcastSse(execType, { sessionID: event.sessionId }, dir);
        break;
      }

      default:
        break;
    }
  }

  private ensureTurnMeta(turnId: string) {
    let meta = this.activeTurnMeta.get(turnId);
    if (!meta) {
      meta = {
        assistantMessageId: `msg_asst_${turnId}`,
        textOrdinal: 0,
        reasoningOrdinal: 0,
        items: new Map(),
      };
      this.activeTurnMeta.set(turnId, meta);
    }
    return meta;
  }

  private broadcastSse(type: string, data: Record<string, unknown>, directory?: string): void {
    if (this.sseClients.size === 0) return;
    const payload = JSON.stringify({
      id: `ev_${this.sseSeq++}`,
      type,
      ...(directory ? { location: { directory } } : {}),
      data,
    });
    const frame = `data: ${payload}\n\n`;
    for (const res of this.sseClients) {
      try {
        res.write(frame);
      } catch {
        this.sseClients.delete(res);
      }
    }
  }

  private emitStatus(): void {
    this.deps.onStatusChanged(this.getStatus());
  }

  private parseUrl(req: http.IncomingMessage): URL {
    return new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
  }

  private isAllowedOrigin(origin: string, customUrl: string): boolean {
    try {
      const parsed = new URL(origin);
      if (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]') {
        return true;
      }
      if (this.tunnel.url) {
        const tunnelParsed = new URL(this.tunnel.url);
        if (parsed.origin === tunnelParsed.origin) return true;
      }
      const cleanCustom = customUrl.trim();
      if (cleanCustom) {
        const customParsed = new URL(cleanCustom);
        if (parsed.origin === customParsed.origin) return true;
      }
    } catch {
      return false;
    }
    return false;
  }

  private async handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const cfg = this.deps.configStore.load();
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
    if (origin && this.isAllowedOrigin(origin, cfg.remote.customUrl)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Accept');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = this.parseUrl(req);
    const pathname = url.pathname;
    const method = (req.method || 'GET').toUpperCase();

    try {
      // Unauthenticated pairing redemption endpoint (matches Openmi-cli /auth/connect/:code)
      const connectMatch = pathname.match(/^\/auth\/connect\/([^/]+)$/);
      if (connectMatch && method === 'GET') {
        const code = decodeURIComponent(connectMatch[1]);
        if (!this.pairingCodes.consume(code)) {
          this.sendJson(res, 401, { message: 'Invalid or expired pairing code' });
          return;
        }
        const token = issueSessionToken(this.password);
        this.sendJson(res, 200, { token });
        return;
      }

      // Health ping
      if (pathname === '/health' && method === 'GET') {
        this.sendJson(res, 200, { ok: true, app: 'openmi-desktop', version: OPENMI_APP_VERSION });
        return;
      }

      // All /api/* routes require Basic Auth (openmi:<sessionToken|password>)
      if (!isRequestAuthorized(req, this.password)) {
        res.setHeader('WWW-Authenticate', 'Basic realm="openmi"');
        this.sendJson(res, 401, { message: 'Unauthorized' });
        return;
      }

      // --- Server Info ---
      if (pathname === '/api/info' && method === 'GET') {
        const status = this.getStatus();
        this.sendJson(res, 200, {
          version: OPENMI_APP_VERSION,
          pid: process.pid,
          deviceId: status.deviceId,
          hostname: status.deviceName,
          urls: status.urls,
          capabilities: {
            persistentPty: Boolean(cfg.remote.allowTerminal),
            fileWrite: Boolean(cfg.remote.allowFileWrite),
            permissionElevation: Boolean(cfg.remote.allowPermissionElevation),
            mcpControl: Boolean(cfg.remote.allowMcpControl),
          },
        });
        return;
      }

      // --- SSE Event Stream ---
      if (pathname === '/api/event' && method === 'GET') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.flushHeaders?.();
        res.write(': connected\n\n');
        this.sseClients.add(res);
        this.emitStatus();
        req.on('close', () => {
          this.sseClients.delete(res);
          this.emitStatus();
        });
        return;
      }

      // --- Location & Projects ---
      const requestedDir = url.searchParams.get('location[directory]')?.trim() || undefined;

      if (pathname === '/api/location' && method === 'GET') {
        const dir = this.resolveWorkspaceDir(requestedDir, true);
        this.sendJson(res, 200, {
          directory: dir,
          project: {
            id: this.projectIdFor(dir),
            canonical: dir,
          },
        });
        return;
      }

      if (pathname === '/api/project' && method === 'GET') {
        const cfg = this.deps.configStore.load();
        const current = this.deps.agentEngine.getWorkspace()?.path;
        const dirs = Array.from(
          new Set([current, ...cfg.recentWorkspaces].filter((d): d is string => Boolean(d && fs.existsSync(d))))
        );
        const projects = dirs.map((dir) => ({
          id: this.projectIdFor(dir),
          canonical: dir,
          name: path.basename(dir) || dir,
          vcs: fs.existsSync(path.join(dir, '.git')) ? 'git' : null,
        }));
        this.sendJson(res, 200, projects);
        return;
      }

      // --- Sessions ---
      if (pathname === '/api/session/active' && method === 'GET') {
        const active = this.deps.agentEngine.getActiveTurn();
        const data: Record<string, { type: string }> = {};
        if (active) {
          data[active.sessionId] = { type: active.paused ? 'retry' : 'busy' };
        }
        this.sendJson(res, 200, { data });
        return;
      }

      if (pathname === '/api/session' && method === 'GET') {
        const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit') || 40)));
        const filterDir = url.searchParams.get('directory')?.trim() || '';
        const all = this.deps.sessionStore.listSessions();
        const filtered = filterDir
          ? all.filter((s) => !s.workspacePath || this.samePath(s.workspacePath, filterDir))
          : all;
        this.sendJson(res, 200, {
          data: filtered.slice(0, limit).map((s) => this.formatSession(s)),
        });
        return;
      }

      if (pathname === '/api/session' && method === 'POST') {
        const body = await this.readJsonBody(req);
        const locDir =
          typeof (body.location as Record<string, unknown> | undefined)?.directory === 'string'
            ? String((body.location as Record<string, unknown>).directory)
            : requestedDir;
        const dir = this.resolveWorkspaceDir(locDir, true);
        const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : 'New Session';
        const created = this.deps.sessionStore.createSession(dir, title);
        const formatted = this.formatSession(created);
        this.broadcastSse('session.created', { session: formatted }, dir);
        this.deps.onDesktopStateChanged();
        this.sendJson(res, 200, { data: formatted });
        return;
      }

      const sessionMatch = pathname.match(/^\/api\/session\/([^/]+)(?:\/(.*))?$/);
      if (sessionMatch) {
        const sessionId = decodeURIComponent(sessionMatch[1]);
        const sub = sessionMatch[2] || '';

        if (!sub && method === 'DELETE') {
          this.deps.sessionStore.deleteSession(sessionId);
          this.broadcastSse('session.deleted', { sessionID: sessionId });
          this.deps.onDesktopStateChanged();
          res.writeHead(204);
          res.end();
          return;
        }

        if (sub === 'message' && method === 'GET') {
          const limit = Math.max(1, Math.min(300, Number(url.searchParams.get('limit') || 100)));
          const order = url.searchParams.get('order') || 'asc';
          const record = this.deps.sessionStore.loadSession(sessionId);
          const messages = record ? this.convertSessionToMessages(record) : [];
          const sliced = order === 'desc' ? messages.slice(-limit).reverse() : messages.slice(-limit);
          this.sendJson(res, 200, { data: sliced });
          return;
        }

        if (sub === 'prompt' && method === 'POST') {
          const body = await this.readJsonBody(req);
          const text = typeof body.text === 'string' ? body.text.trim() : '';
          if (!text) {
            this.sendJson(res, 400, { message: 'Prompt text is required' });
            return;
          }
          // Ensure workspace is open for this session
          const existing = this.deps.sessionStore.loadSession(sessionId);
          const targetDir = existing?.summary.workspacePath || this.resolveWorkspaceDir(requestedDir, false);
          if (targetDir && fs.existsSync(targetDir)) {
            const currentWs = this.deps.agentEngine.getWorkspace();
            if (!currentWs || !this.samePath(currentWs.path, targetDir)) {
              if (this.deps.agentEngine.getActiveTurn()) {
                this.sendJson(res, 409, { message: 'Cannot switch workspace while an agent turn is running.' });
                return;
              }
              this.deps.agentEngine.openWorkspace(targetDir);
            }
          }
          const result = await this.deps.agentEngine.startTurn({ sessionId, prompt: text });
          this.deps.onDesktopStateChanged();
          this.sendJson(res, 200, { ok: true, turnId: result.turnId });
          return;
        }

        if (sub === 'command' && method === 'POST') {
          const body = await this.readJsonBody(req);
          const name = typeof body.name === 'string' ? body.name.trim().toLowerCase() : '';
          const argsText = typeof body.text === 'string' ? body.text.trim() : '';
          if (name === 'pause') {
            this.deps.agentEngine.pauseTurn(sessionId);
          } else if (name === 'resume') {
            this.deps.agentEngine.resumeTurn(sessionId, argsText || undefined);
          } else if (name === 'undo') {
            const cps = this.deps.agentEngine.listCheckpoints(sessionId).filter((c) => !c.undone);
            const latest = cps[0];
            if (latest) {
              this.deps.agentEngine.undoCheckpoint(sessionId, latest.checkpointId);
            }
          } else if (name) {
            await this.deps.agentEngine.startTurn({
              sessionId,
              prompt: argsText ? `/${name} ${argsText}` : `/${name}`,
            });
          }
          res.writeHead(204);
          res.end();
          return;
        }

        if (sub === 'interrupt' && method === 'POST') {
          this.deps.agentEngine.cancelTurn(sessionId);
          res.writeHead(204);
          res.end();
          return;
        }

        if (sub === 'agent' && method === 'POST') {
          const body = await this.readJsonBody(req);
          const agent = typeof body.agent === 'string' ? body.agent.trim().toLowerCase() : '';
          const mode: PermissionMode =
            agent === 'trusted' || agent === 'auto'
              ? 'trusted'
              : agent === 'read-only' || agent === 'plan'
                ? 'read-only'
                : 'ask';
          if (mode === 'trusted' && !cfg.remote.allowPermissionElevation) {
            this.sendJson(res, 403, {
              message: 'Remote permission elevation to trusted mode is disabled on desktop.',
            });
            return;
          }
          this.deps.agentEngine.setPermissionMode(mode);
          this.deps.onDesktopStateChanged();
          res.writeHead(204);
          res.end();
          return;
        }

        if (sub === 'model' && method === 'POST') {
          const body = await this.readJsonBody(req);
          const modelObj = (body.model ?? {}) as Record<string, unknown>;
          const modelId = typeof modelObj.id === 'string' ? modelObj.id.trim() : '';
          const providerId = typeof modelObj.providerID === 'string' ? modelObj.providerID.trim() : '';
          if (modelId) {
            const nextCfg = this.deps.configStore.load();
            if (providerId === 'openmi' || providerId === 'cloud' || !providerId) {
              nextCfg.activeSource = 'cloud';
              nextCfg.activeModel = modelId;
            } else {
              nextCfg.activeSource = 'byok';
              nextCfg.activeProvider = providerId as ByokProviderId;
              nextCfg.activeModel = modelId;
            }
            this.deps.configStore.save(nextCfg);
            this.deps.onDesktopStateChanged();
          }
          res.writeHead(204);
          res.end();
          return;
        }

        const permReplyMatch = sub.match(/^permission\/([^/]+)\/reply$/);
        if (permReplyMatch && method === 'POST') {
          const requestId = decodeURIComponent(permReplyMatch[1]);
          const body = await this.readJsonBody(req);
          const rawDecision = typeof body.decision === 'string' ? body.decision : 'reject';
          const effectiveDecision =
            rawDecision === 'always' && !cfg.remote.allowPermissionElevation ? 'once' : rawDecision;
          if (effectiveDecision === 'always') {
            this.deps.agentEngine.setPermissionMode('trusted');
          }
          const approved =
            effectiveDecision === 'once' || effectiveDecision === 'always' ? 'approve' : 'reject';
          this.deps.agentEngine.respondApproval(requestId, approved);
          this.broadcastSse('permission.replied', {
            requestID: requestId,
            sessionID: sessionId,
            decision: effectiveDecision,
          });
          this.deps.onDesktopStateChanged();
          res.writeHead(204);
          res.end();
          return;
        }

        if (sub.startsWith('form/')) {
          res.writeHead(204);
          res.end();
          return;
        }
      }

      // --- Permissions & Forms ---
      if (pathname === '/api/permission/request' && method === 'GET') {
        const pending = this.deps.agentEngine.getPendingApprovals().map((p) => this.formatPermission(p));
        this.sendJson(res, 200, { data: pending });
        return;
      }

      if (pathname === '/api/form' && method === 'GET') {
        this.sendJson(res, 200, { data: [] });
        return;
      }

      // --- Models, Agents, Commands, MCP, Skills ---
      if (pathname === '/api/model' && method === 'GET') {
        const cfg = this.deps.configStore.load();
        const cloudRes = await this.deps.cloudClient.getModels().catch(() => ({ models: [] }));
        const data: Array<Record<string, unknown>> = [];

        for (const m of cloudRes.models) {
          data.push({
            id: m.id,
            modelID: m.id,
            providerID: 'openmi',
            name: m.displayName || m.label || m.id,
            status: 'active',
            enabled: true,
            limit: { context: m.contextWindow || 128_000 },
            variants: [],
          });
        }

        for (const prov of Object.values(cfg.providers)) {
          if (!prov.enabled && !(prov.apiKey && prov.id !== 'ollama')) continue;
          const modelList = prov.models.length > 0 ? prov.models : prov.defaultModel ? [prov.defaultModel] : [];
          for (const mid of modelList) {
            data.push({
              id: mid,
              modelID: mid,
              providerID: prov.id,
              name: `${prov.name} · ${mid}`,
              status: 'active',
              enabled: true,
              limit: { context: 128_000 },
              variants: [],
            });
          }
        }

        this.sendJson(res, 200, { data });
        return;
      }

      if (pathname === '/api/agent' && method === 'GET') {
        this.sendJson(res, 200, {
          data: [
            { id: 'ask', name: 'Ask (Default)', description: 'Confirm edits and commands before running', mode: 'primary', hidden: false },
            { id: 'trusted', name: 'Trusted (Auto)', description: 'Auto-approve workspace edits and commands', mode: 'primary', hidden: false },
            { id: 'read-only', name: 'Read-Only', description: 'Inspect files without modifying workspace', mode: 'primary', hidden: false },
          ],
        });
        return;
      }

      if (pathname === '/api/command' && method === 'GET') {
        this.sendJson(res, 200, {
          data: [
            { name: 'undo', description: 'Revert last file checkpoint' },
            { name: 'pause', description: 'Pause the active agent turn' },
            { name: 'resume', description: 'Resume a paused agent turn' },
          ],
        });
        return;
      }

      if (pathname === '/api/mcp' && method === 'GET') {
        const cfg = this.deps.configStore.load();
        const statuses = this.deps.mcpManager.getStatuses(cfg.mcpServers);
        this.sendJson(res, 200, {
          data: statuses.map((s) => ({
            name: s.name || s.id,
            title: s.name || s.id,
            status: { status: s.status, ...(s.error ? { error: s.error } : {}) },
          })),
        });
        return;
      }

      const mcpActionMatch = pathname.match(/^\/api\/experimental\/mcp\/([^/]+)\/(connect|disconnect)$/);
      if (mcpActionMatch && method === 'POST') {
        if (!cfg.remote.allowMcpControl) {
          this.sendJson(res, 403, { message: 'Remote MCP control is disabled on desktop.' });
          return;
        }
        const targetName = decodeURIComponent(mcpActionMatch[1]);
        const enable = mcpActionMatch[2] === 'connect';
        const nextCfg = this.deps.configStore.load();
        let changed = false;
        for (const srv of nextCfg.mcpServers) {
          if (srv.name === targetName || srv.id === targetName) {
            srv.enabled = enable;
            changed = true;
          }
        }
        if (changed) {
          this.deps.configStore.save(nextCfg);
          await this.deps.mcpManager.syncServers(nextCfg.mcpServers);
          this.broadcastSse('mcp.status.changed', { name: targetName, enabled: enable });
          this.deps.onDesktopStateChanged();
        }
        res.writeHead(204);
        res.end();
        return;
      }

      if (pathname === '/api/skill' && method === 'GET') {
        this.sendJson(res, 200, { data: [] });
        return;
      }

      // --- Filesystem (Path-Guarded inside Workspace) ---
      if (pathname === '/api/fs/list' && method === 'GET') {
        const root = this.resolveWorkspaceDir(requestedDir, false);
        const subPath = url.searchParams.get('path')?.trim() || '';
        const target = this.guardPath(root, subPath);
        if (!target || !fs.existsSync(target)) {
          this.sendJson(res, 200, { data: [] });
          return;
        }
        const entries = fs.readdirSync(target, { withFileTypes: true });
        const data = entries
          .filter((e) => e.name !== '.git')
          .map((e) => ({
            path: path.relative(root, path.join(target, e.name)).replace(/\\/g, '/'),
            type: e.isDirectory() ? 'directory' : 'file',
          }))
          .sort((a, b) => (a.type === b.type ? a.path.localeCompare(b.path) : a.type === 'directory' ? -1 : 1));
        this.sendJson(res, 200, { data });
        return;
      }

      if (pathname === '/api/fs/find' && method === 'GET') {
        const root = this.resolveWorkspaceDir(requestedDir, false);
        const query = (url.searchParams.get('query') || '').trim().toLowerCase();
        const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit') || 50)));
        const matches = this.findFilesRecursive(root, query, limit);
        this.sendJson(res, 200, { data: matches });
        return;
      }

      if (pathname.startsWith('/api/fs/read/') && method === 'GET') {
        const root = this.resolveWorkspaceDir(requestedDir, false);
        const rel = decodeURIComponent(pathname.slice('/api/fs/read/'.length));
        const target = this.guardPath(root, rel);
        if (!target || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
          this.sendJson(res, 404, { message: 'File not found' });
          return;
        }
        const stat = fs.statSync(target);
        if (stat.size > 2 * 1024 * 1024) {
          this.sendJson(res, 413, { message: 'File exceeds 2 MB remote read limit' });
          return;
        }
        const buf = fs.readFileSync(target);
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': buf.length });
        res.end(buf);
        return;
      }

      if (pathname === '/api/experimental/fs/write' && method === 'POST') {
        if (!cfg.remote.allowFileWrite) {
          this.sendJson(res, 403, { message: 'Remote direct file writes are disabled on desktop.' });
          return;
        }
        const root = this.resolveWorkspaceDir(requestedDir, false);
        const rel = url.searchParams.get('path')?.trim() || '';
        const target = this.guardPath(root, rel);
        if (!target) {
          this.sendJson(res, 403, { message: 'Path is outside the workspace' });
          return;
        }
        const raw = await this.readRawBody(req, 2 * 1024 * 1024);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, raw);
        this.sendJson(res, 200, { ok: true, path: rel });
        return;
      }

      // --- Git (VCS) ---
      if (pathname === '/api/vcs' && method === 'GET') {
        const root = this.resolveWorkspaceDir(requestedDir, false);
        const branch = await this.gitExec(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
        if (!branch) {
          this.sendJson(res, 200, { data: { provider: null, branch: null } });
          return;
        }
        const defaultBranch = (await this.gitExec(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']))
          ?.replace(/^origin\//, '') || 'main';
        this.sendJson(res, 200, {
          data: {
            provider: 'git',
            branch: { current: branch.trim(), default: defaultBranch.trim() },
          },
        });
        return;
      }

      if (pathname === '/api/vcs/status' && method === 'GET') {
        const root = this.resolveWorkspaceDir(requestedDir, false);
        const statusOut = await this.gitExec(root, ['status', '--porcelain=v1']);
        if (statusOut === null) {
          this.sendJson(res, 200, { data: [] });
          return;
        }
        const numstat = await this.gitNumstat(root);
        const data = statusOut
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => {
            const code = line.slice(0, 2);
            const file = line.slice(3).trim().replace(/^"|"$/g, '');
            const st = code.includes('?') || code.includes('A') ? 'added' : code.includes('D') ? 'deleted' : 'modified';
            const stats = numstat.get(file) || { additions: 0, deletions: 0 };
            return { file, additions: stats.additions, deletions: stats.deletions, status: st };
          });
        this.sendJson(res, 200, { data });
        return;
      }

      if (pathname === '/api/vcs/diff' && method === 'GET') {
        const root = this.resolveWorkspaceDir(requestedDir, false);
        const mode = url.searchParams.get('mode') || 'working';
        const args = mode === 'staged' ? ['diff', '--cached', '--no-color'] : ['diff', '--no-color'];
        const rawDiff = (await this.gitExec(root, args)) || '';
        const diffs = this.splitGitDiff(rawDiff);
        this.sendJson(res, 200, { data: diffs });
        return;
      }

      // --- PTY (Remote Terminal) ---
      if (pathname === '/api/pty' && method === 'GET') {
        if (!cfg.remote.allowTerminal) {
          this.sendJson(res, 200, { data: [] });
          return;
        }
        this.sendJson(res, 200, { data: this.ptyManager.list() });
        return;
      }

      if (pathname === '/api/pty' && method === 'POST') {
        if (!cfg.remote.allowTerminal) {
          this.sendJson(res, 403, { message: 'Remote terminal access is disabled on desktop.' });
          return;
        }
        const body = await this.readJsonBody(req);
        const workspaceRoot = this.resolveWorkspaceDir(requestedDir, false);
        const requestedCwd = typeof body.cwd === 'string' && body.cwd.trim() ? body.cwd.trim() : '';
        const cwd = requestedCwd ? this.guardPath(workspaceRoot, requestedCwd) : workspaceRoot;
        if (!cwd) {
          this.sendJson(res, 403, { message: 'Terminal working directory must be inside the workspace.' });
          return;
        }
        const title = typeof body.title === 'string' ? body.title : undefined;
        const created = this.ptyManager.create(cwd, title);
        this.sendJson(res, 200, { data: created });
        return;
      }

      const ptyMatch = pathname.match(/^\/api\/pty\/([^/]+)$/);
      if (ptyMatch) {
        if (!cfg.remote.allowTerminal) {
          this.sendJson(res, 403, { message: 'Remote terminal access is disabled on desktop.' });
          return;
        }
        const ptyId = decodeURIComponent(ptyMatch[1]);
        if (method === 'PUT') {
          const body = await this.readJsonBody(req);
          const size = (body.size ?? {}) as Record<string, unknown>;
          const cols = Number(size.cols || 100);
          const rows = Number(size.rows || 32);
          const updated = this.ptyManager.resize(ptyId, cols, rows);
          if (!updated) {
            this.sendJson(res, 404, { message: 'PTY not found' });
            return;
          }
          this.sendJson(res, 200, { data: updated });
          return;
        }
        if (method === 'DELETE') {
          this.ptyManager.remove(ptyId);
          res.writeHead(204);
          res.end();
          return;
        }
      }

      this.sendJson(res, 404, { message: `Unknown route: ${method} ${pathname}` });
    } catch (err) {
      const status =
        err && typeof err === 'object' && 'statusCode' in err && typeof err.statusCode === 'number'
          ? err.statusCode
          : 500;
      const msg = err instanceof Error ? err.message : 'Internal server error';
      this.sendJson(res, status, { message: msg });
    }
  }

  private resolveWorkspaceDir(requestedDir: string | undefined, openIfValid: boolean): string {
    const active = this.deps.agentEngine.getWorkspace()?.path;
    const recent = this.deps.configStore.load().recentWorkspaces.filter((d) => fs.existsSync(d));
    const allowedDirs = Array.from(
      new Set([active, ...recent].filter((d): d is string => Boolean(d && fs.existsSync(d))))
    );

    if (requestedDir) {
      const matched = allowedDirs.find((dir) => this.samePath(dir, requestedDir));
      if (!matched) {
        const err = new Error('Requested workspace is not an approved Openmi Desktop workspace.') as Error & {
          statusCode?: number;
        };
        err.statusCode = 403;
        throw err;
      }
      if (openIfValid && (!active || !this.samePath(active, matched))) {
        if (this.deps.agentEngine.getActiveTurn()) {
          const err = new Error('Cannot switch workspace while an agent turn is running.') as Error & {
            statusCode?: number;
          };
          err.statusCode = 409;
          throw err;
        }
        try {
          this.deps.agentEngine.openWorkspace(matched);
          this.deps.onDesktopStateChanged();
        } catch {
          // Ignore
        }
      }
      return matched;
    }

    if (active && fs.existsSync(active)) return active;
    if (recent.length > 0) return recent[0];

    const err = new Error('No workspace is open on Openmi Desktop. Open a project folder on desktop first.') as Error & {
      statusCode?: number;
    };
    err.statusCode = 400;
    throw err;
  }

  private isSubPath(parent: string, child: string): boolean {
    const normalize = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
    const rel = path.relative(normalize(parent), normalize(child));
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  }

  private guardPath(root: string, relPath: string): string | null {
    const resolvedRoot = path.resolve(root);
    let realRoot: string;
    try {
      realRoot = fs.realpathSync(resolvedRoot);
    } catch {
      return null;
    }

    const resolvedTarget = path.resolve(resolvedRoot, relPath || '.');
    if (!this.isSubPath(resolvedRoot, resolvedTarget)) return null;

    // Walk up using lstatSync (so dangling symlinks are caught instead of skipped)
    let probe = resolvedTarget;
    while (true) {
      try {
        fs.lstatSync(probe);
        break;
      } catch {
        const parent = path.dirname(probe);
        if (parent === probe) return null;
        probe = parent;
      }
    }

    try {
      const realProbe = fs.realpathSync(probe);
      if (!this.isSubPath(realRoot, realProbe)) return null;
    } catch {
      // Dangling or unreadable symlink — fail closed
      return null;
    }

    return resolvedTarget;
  }

  private findFilesRecursive(
    root: string,
    query: string,
    limit: number
  ): Array<{ path: string; type: 'file' | 'directory' }> {
    const out: Array<{ path: string; type: 'file' | 'directory' }> = [];
    const walk = (dir: string, depth: number) => {
      if (out.length >= limit || depth > 8) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (out.length >= limit) break;
        if (SKIP_DIRS.has(e.name)) continue;
        const full = path.join(dir, e.name);
        const rel = path.relative(root, full).replace(/\\/g, '/');
        if (!query || rel.toLowerCase().includes(query)) {
          out.push({ path: rel, type: e.isDirectory() ? 'directory' : 'file' });
        }
        if (e.isDirectory()) {
          walk(full, depth + 1);
        }
      }
    };
    if (fs.existsSync(root)) walk(root, 0);
    return out;
  }

  private async gitExec(cwd: string, args: string[]): Promise<string | null> {
    if (!fs.existsSync(cwd)) return null;
    try {
      const { stdout } = await execFileAsync('git', args, {
        cwd,
        timeout: 10_000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      });
      return stdout;
    } catch {
      return null;
    }
  }

  private async gitNumstat(cwd: string): Promise<Map<string, { additions: number; deletions: number }>> {
    const map = new Map<string, { additions: number; deletions: number }>();
    const out = await this.gitExec(cwd, ['diff', '--numstat']);
    if (!out) return map;
    for (const line of out.split(/\r?\n/)) {
      const parts = line.split('\t');
      if (parts.length < 3) continue;
      const additions = Number(parts[0]) || 0;
      const deletions = Number(parts[1]) || 0;
      map.set(parts[2].trim(), { additions, deletions });
    }
    return map;
  }

  private splitGitDiff(raw: string): Array<{ file: string; patch: string; additions: number; deletions: number; status: string }> {
    if (!raw.trim()) return [];
    const chunks = raw.split(/^diff --git /m).filter(Boolean);
    return chunks.map((chunk) => {
      const fullPatch = `diff --git ${chunk}`;
      const firstLine = chunk.split(/\r?\n/, 1)[0] || '';
      const match = firstLine.match(/a\/(.+?)\s+b\/(.+)$/);
      const file = match ? match[2] : firstLine;
      let additions = 0;
      let deletions = 0;
      for (const line of chunk.split(/\r?\n/)) {
        if (line.startsWith('+') && !line.startsWith('+++')) additions++;
        else if (line.startsWith('-') && !line.startsWith('---')) deletions++;
      }
      const status = chunk.includes('new file mode')
        ? 'added'
        : chunk.includes('deleted file mode')
          ? 'deleted'
          : 'modified';
      return { file, patch: fullPatch, additions, deletions, status };
    });
  }

  private formatSession(s: SessionSummary): Record<string, unknown> {
    const cfg = this.deps.configStore.load();
    const createdMs = Date.parse(s.createdAt) || Date.now();
    const updatedMs = Date.parse(s.updatedAt) || createdMs;
    return {
      id: s.sessionId,
      title: s.title,
      projectID: this.projectIdFor(s.workspacePath || ''),
      location: { directory: s.workspacePath || '' },
      agent: cfg.defaultPermissionMode,
      model: this.parseModelRef(cfg.activeModel),
      cost: 0,
      tokens: { input: 0, output: 0 },
      time: { created: createdMs, updated: updatedMs },
    };
  }

  private convertSessionToMessages(record: SessionRecord): Array<Record<string, unknown>> {
    const messages: Array<Record<string, unknown>> = [];
    let currentAsst: {
      id: string;
      createdMs: number;
      model: Record<string, unknown>;
      error?: string;
      parts: Array<Record<string, unknown>>;
      byItemId: Map<string, Record<string, unknown>>;
    } | null = null;

    const flushAsst = () => {
      if (!currentAsst) return;
      messages.push({
        id: currentAsst.id,
        type: 'assistant',
        content: currentAsst.parts,
        model: currentAsst.model,
        ...(currentAsst.error ? { error: { message: currentAsst.error } } : {}),
        time: { created: currentAsst.createdMs },
      });
      currentAsst = null;
    };

    for (const ev of record.events) {
      switch (ev.type) {
        case 'turn/started': {
          flushAsst();
          const ts = Date.parse(ev.timestamp) || Date.now();
          messages.push({
            id: `msg_usr_${ev.turnId}`,
            type: 'user',
            text: ev.prompt,
            time: { created: ts },
          });
          currentAsst = {
            id: `msg_asst_${ev.turnId}`,
            createdMs: ts + 1,
            model: this.parseModelRef(ev.model),
            parts: [],
            byItemId: new Map(),
          };
          break;
        }
        case 'item/started': {
          if (!currentAsst) break;
          if (ev.itemType === 'assistant') {
            const part = { type: 'text', text: '' };
            currentAsst.parts.push(part);
            currentAsst.byItemId.set(ev.itemId, part);
          } else if (ev.itemType === 'thought') {
            const part = { type: 'reasoning', text: '' };
            currentAsst.parts.push(part);
            currentAsst.byItemId.set(ev.itemId, part);
          } else {
            const part = {
              type: 'tool',
              id: ev.itemId,
              name: ev.label || ev.itemType,
              state: {
                status: 'running',
                input: ev.target ? { path: ev.target } : {},
                content: [],
              },
            };
            currentAsst.parts.push(part);
            currentAsst.byItemId.set(ev.itemId, part);
          }
          break;
        }
        case 'item/delta': {
          if (!currentAsst) break;
          const part = currentAsst.byItemId.get(ev.itemId);
          if (part && typeof part.text === 'string') {
            part.text += ev.chunk;
          }
          break;
        }
        case 'item/completed': {
          if (!currentAsst) break;
          const part = currentAsst.byItemId.get(ev.itemId);
          if (!part) break;
          if (part.type === 'tool') {
            const state = (part.state ?? {}) as Record<string, unknown>;
            state.status = ev.status === 'done' ? 'completed' : 'error';
            if (ev.status === 'done') {
              state.content = [{ type: 'text', text: ev.output || ev.summary || 'Done' }];
            } else {
              state.error = { message: ev.summary || ev.output || ev.status };
            }
            part.state = state;
          } else if (typeof part.text === 'string' && !part.text && ev.output) {
            part.text = ev.output;
          }
          break;
        }
        case 'turn/completed': {
          if (currentAsst && ev.error) {
            currentAsst.error = ev.error;
          }
          flushAsst();
          break;
        }
        default:
          break;
      }
    }
    flushAsst();
    return messages;
  }

  private formatPermission(req: ApprovalRequestEvent): Record<string, unknown> {
    return {
      id: req.requestId,
      sessionID: req.sessionId,
      action: req.action,
      resources: req.target ? [req.target] : [],
      message: req.reason,
      metadata: req.diff ? { diff: req.diff.slice(0, 800) } : {},
    };
  }

  private parseModelRef(modelId: string): Record<string, unknown> {
    const cfg = this.deps.configStore.load();
    return {
      id: modelId || cfg.activeModel || 'openmi-default',
      providerID: cfg.activeSource === 'cloud' ? 'openmi' : cfg.activeProvider,
    };
  }

  private projectIdFor(dir: string): string {
    return crypto.createHash('sha1').update(dir.toLowerCase()).digest('hex').slice(0, 12);
  }

  private samePath(a: string, b: string): boolean {
    return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  }

  private sendJson(res: http.ServerResponse, status: number, body: unknown): void {
    const text = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(text, 'utf8'),
    });
    res.end(text);
  }

  private readRawBody(req: http.IncomingMessage, maxBytes = 1024 * 1024): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;
      req.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > maxBytes) {
          reject(new Error('Request body too large'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }

  private async readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
    const raw = await this.readRawBody(req);
    if (raw.length === 0) return {};
    try {
      const parsed = JSON.parse(raw.toString('utf8'));
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
}
