import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { McpServerConfig } from './types';
import type { ToolDefinition } from './tools';

export interface McpToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface McpToolMeta {
  fullName: string;
  serverId: string;
  serverName: string;
  toolName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: McpToolAnnotations;
}

export interface McpServerStatus {
  id: string;
  name: string;
  status: 'connected' | 'connecting' | 'error' | 'disabled';
  toolCount: number;
  error?: string;
}

interface PendingRpc {
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

class McpStdioClient {
  private child: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private stdoutBuf = '';
  private readonly pending = new Map<number, PendingRpc>();
  public status: McpServerStatus['status'] = 'disabled';
  public error?: string;
  public tools: McpToolMeta[] = [];

  constructor(public readonly config: McpServerConfig) {}

  async start(): Promise<void> {
    if (!this.config.enabled || !this.config.command.trim()) {
      this.status = 'disabled';
      return;
    }

    this.status = 'connecting';
    this.error = undefined;

    try {
      const child = spawn(this.config.command, this.config.args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: process.env,
        windowsHide: true,
        shell: process.platform === 'win32',
      });
      this.child = child;

      child.stdout.on('data', (chunk: Buffer) => {
        this.stdoutBuf += chunk.toString('utf8');
        const lines = this.stdoutBuf.split(/\r?\n/);
        this.stdoutBuf = lines.pop() ?? '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          this.handleLine(trimmed);
        }
      });

      child.stderr.on('data', (chunk: Buffer) => {
        const msg = chunk.toString('utf8').trim();
        if (msg && this.status === 'connecting') {
          this.error = msg.slice(0, 240);
        }
      });

      child.on('error', (err) => {
        this.status = 'error';
        this.error = err.message;
        this.rejectAll(err);
      });

      child.on('exit', (code) => {
        if (this.status !== 'disabled') {
          this.status = 'error';
          this.error = this.error || `MCP server exited with code ${code ?? -1}`;
        }
        this.rejectAll(new Error(`MCP server "${this.config.name}" exited`));
        this.child = null;
      });

      await this.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'openmi-desktop', version: '1.7.4' },
      });

      this.notify('notifications/initialized', {});

      const listRes = (await this.request('tools/list', {})) as {
        tools?: Array<{
          name?: string;
          description?: string;
          inputSchema?: Record<string, unknown>;
          annotations?: McpToolAnnotations;
        }>;
      };

      const safeServerId = this.config.id.replace(/[^a-zA-Z0-9_]/g, '_');
      this.tools = (listRes?.tools ?? [])
        .filter((t) => typeof t.name === 'string' && t.name.trim().length > 0)
        .map((t) => {
          const toolName = String(t.name);
          const safeTool = toolName.replace(/[^a-zA-Z0-9_]/g, '_');
          const rawAnn = t.annotations && typeof t.annotations === 'object' ? t.annotations : undefined;
          const annotations: McpToolAnnotations | undefined = rawAnn
            ? {
                ...(typeof rawAnn.readOnlyHint === 'boolean' ? { readOnlyHint: rawAnn.readOnlyHint } : {}),
                ...(typeof rawAnn.destructiveHint === 'boolean' ? { destructiveHint: rawAnn.destructiveHint } : {}),
                ...(typeof rawAnn.idempotentHint === 'boolean' ? { idempotentHint: rawAnn.idempotentHint } : {}),
                ...(typeof rawAnn.openWorldHint === 'boolean' ? { openWorldHint: rawAnn.openWorldHint } : {}),
              }
            : undefined;
          return {
            fullName: `mcp__${safeServerId}__${safeTool}`,
            serverId: this.config.id,
            serverName: this.config.name,
            toolName,
            description: `[MCP: ${this.config.name}] ${t.description ?? toolName}`,
            inputSchema:
              t.inputSchema && typeof t.inputSchema === 'object'
                ? t.inputSchema
                : { type: 'object', properties: {} },
            ...(annotations ? { annotations } : {}),
          };
        });

      this.status = 'connected';
      this.error = undefined;
    } catch (err) {
      this.status = 'error';
      this.error = err instanceof Error ? err.message : String(err);
      this.stop();
    }
  }

  async callTool(
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<{ ok: boolean; output: string; summary: string }> {
    if (this.status !== 'connected' || !this.child) {
      return {
        ok: false,
        output: `MCP server "${this.config.name}" is not connected (${this.error ?? this.status})`,
        summary: `MCP disconnected`,
      };
    }

    if (signal?.aborted) {
      return { ok: false, output: 'Cancelled', summary: 'Cancelled' };
    }

    try {
      const res = (await this.request(
        'tools/call',
        { name: toolName, arguments: args },
        60_000,
        signal
      )) as {
        isError?: boolean;
        content?: Array<{ type?: string; text?: string; data?: string; mimeType?: string }>;
      };

      const parts = (res?.content ?? []).map((block) => {
        if (block.type === 'text' && typeof block.text === 'string') return block.text;
        return JSON.stringify(block);
      });
      const output = parts.join('\n').trim() || JSON.stringify(res);
      const ok = !res?.isError;
      return {
        ok,
        output,
        summary: `${this.config.name}/${toolName} ${ok ? 'completed' : 'returned error'}`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        output: `MCP call failed (${this.config.name}/${toolName}): ${msg}`,
        summary: `MCP error`,
      };
    }
  }

  stop(): void {
    this.rejectAll(new Error('MCP server stopped'));
    if (this.child) {
      try {
        this.child.kill('SIGTERM');
      } catch {
        // Ignore
      }
      this.child = null;
    }
  }

  private notify(method: string, params: Record<string, unknown>): void {
    if (!this.child) return;
    const payload = JSON.stringify({ jsonrpc: '2.0', method, params });
    this.child.stdin.write(`${payload}\n`);
  }

  private request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = 15_000,
    signal?: AbortSignal
  ): Promise<unknown> {
    if (!this.child) {
      return Promise.reject(new Error('MCP child process not running'));
    }
    if (signal?.aborted) {
      return Promise.reject(new DOMException('Aborted', 'AbortError'));
    }
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params });

    return new Promise((resolve, reject) => {
      const onAbort = () => {
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        clearTimeout(entry.timer);
        reject(new DOMException('Aborted', 'AbortError'));
      };

      const cleanup = () => {
        if (signal) signal.removeEventListener('abort', onAbort);
      };

      const timer = setTimeout(() => {
        this.pending.delete(id);
        cleanup();
        reject(new Error(`MCP request "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: (val) => {
          cleanup();
          resolve(val);
        },
        reject: (err) => {
          cleanup();
          reject(err);
        },
        timer,
      });

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.child!.stdin.write(`${payload}\n`);
    });
  }

  private handleLine(line: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }

    if (typeof msg.id === 'number') {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error && typeof msg.error === 'object') {
        const errObj = msg.error as Record<string, unknown>;
        pending.reject(new Error(String(errObj.message ?? 'MCP RPC error')));
      } else {
        pending.resolve(msg.result);
      }
    }
  }

  private rejectAll(err: Error): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }
}

/**
 * Manages stdio MCP server processes configured in ~/.openmi/config.toml.
 */
export class McpManager {
  private readonly clients = new Map<string, McpStdioClient>();

  async syncServers(configs: McpServerConfig[]): Promise<McpServerStatus[]> {
    const wanted = new Map(configs.map((c) => [c.id, c]));

    // Stop removed or changed servers
    for (const [id, client] of this.clients.entries()) {
      const next = wanted.get(id);
      const changed =
        !next ||
        !next.enabled ||
        next.command !== client.config.command ||
        JSON.stringify(next.args) !== JSON.stringify(client.config.args);
      if (changed) {
        client.stop();
        this.clients.delete(id);
      }
    }

    // Start new enabled servers in parallel
    const starts: Promise<void>[] = [];
    for (const cfg of configs) {
      if (!cfg.enabled) continue;
      if (!this.clients.has(cfg.id)) {
        const client = new McpStdioClient(cfg);
        this.clients.set(cfg.id, client);
        starts.push(client.start());
      }
    }

    await Promise.allSettled(starts);
    return this.getStatuses(configs);
  }

  getStatuses(configs: McpServerConfig[]): McpServerStatus[] {
    return configs.map((cfg) => {
      if (!cfg.enabled) {
        return { id: cfg.id, name: cfg.name, status: 'disabled', toolCount: 0 };
      }
      const client = this.clients.get(cfg.id);
      if (!client) {
        return { id: cfg.id, name: cfg.name, status: 'disabled', toolCount: 0 };
      }
      return {
        id: cfg.id,
        name: cfg.name,
        status: client.status,
        toolCount: client.tools.length,
        error: client.error,
      };
    });
  }

  getToolDefinitions(): ToolDefinition[] {
    const defs: ToolDefinition[] = [];
    for (const client of this.clients.values()) {
      if (client.status !== 'connected') continue;
      for (const tool of client.tools) {
        defs.push({
          type: 'function',
          function: {
            name: tool.fullName,
            description: tool.description,
            parameters: tool.inputSchema,
          },
        });
      }
    }
    return defs;
  }

  isMcpTool(name: string): boolean {
    return name.startsWith('mcp__');
  }

  getToolMeta(fullName: string): McpToolMeta | null {
    for (const client of this.clients.values()) {
      const found = client.tools.find((t) => t.fullName === fullName);
      if (found) return found;
    }
    return null;
  }

  /**
   * Returns true if the MCP server explicitly declared `readOnlyHint: true`
   * (or clearly non-destructive read-only tool name heuristics when annotations are absent
   * and destructiveHint is not true).
   */
  isReadOnlyTool(fullName: string): boolean {
    const meta = this.getToolMeta(fullName);
    if (!meta) return false;
    if (meta.annotations?.readOnlyHint === true) return true;
    if (meta.annotations?.readOnlyHint === false || meta.annotations?.destructiveHint === true) {
      return false;
    }
    return /^(get|list|read|search|find|query|describe|inspect|fetch|view|check|show)[_-]/i.test(meta.toolName);
  }

  async executeMcpTool(
    fullName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<{ ok: boolean; output: string; summary: string }> {
    for (const client of this.clients.values()) {
      const found = client.tools.find((t) => t.fullName === fullName);
      if (found) {
        return client.callTool(found.toolName, args, signal);
      }
    }
    return {
      ok: false,
      output: `MCP tool not found or server offline: ${fullName}`,
      summary: `Missing MCP tool`,
    };
  }

  shutdown(): void {
    for (const client of this.clients.values()) {
      client.stop();
    }
    this.clients.clear();
  }
}
