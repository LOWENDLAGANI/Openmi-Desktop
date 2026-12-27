import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import { safeStorage } from 'electron';
import type {
  ByokProviderConfig,
  ByokProviderId,
  CloudSession,
  McpServerConfig,
  OpenmiConfig,
  PermissionMode,
} from './agent/types';

export const DEFAULT_PROVIDERS: Record<ByokProviderId, ByokProviderConfig> = {
  openai: {
    id: 'openai',
    name: 'OpenAI',
    enabled: false,
    apiKey: '',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1',
    models: ['gpt-4.1', 'gpt-4.1-mini', 'gpt-4o', 'o4-mini'],
  },
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic',
    enabled: false,
    apiKey: '',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-4-20250514',
    models: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-20250219', 'claude-3-5-haiku-20241022'],
  },
  gemini: {
    id: 'gemini',
    name: 'Google Gemini',
    enabled: false,
    apiKey: '',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.5-flash',
    models: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.0-flash'],
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter',
    enabled: false,
    apiKey: '',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'anthropic/claude-sonnet-4',
    models: ['anthropic/claude-sonnet-4', 'openai/gpt-4.1', 'google/gemini-2.5-pro', 'deepseek/deepseek-r1'],
  },
  groq: {
    id: 'groq',
    name: 'Groq',
    enabled: false,
    apiKey: '',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
    models: ['llama-3.3-70b-versatile', 'qwen-qwq-32b', 'openai/gpt-oss-120b'],
  },
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    enabled: false,
    apiKey: '',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner'],
  },
  ollama: {
    id: 'ollama',
    name: 'Ollama (Local)',
    enabled: false,
    apiKey: 'ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5-coder:14b',
    models: ['qwen2.5-coder:14b', 'llama3.3:latest', 'deepseek-r1:14b'],
  },
  custom: {
    id: 'custom',
    name: 'Custom OpenAI-Compatible',
    enabled: false,
    apiKey: '',
    baseUrl: '',
    defaultModel: '',
    models: [],
  },
};

export const PROVIDER_IDS: ByokProviderId[] = [
  'openai',
  'anthropic',
  'gemini',
  'openrouter',
  'groq',
  'deepseek',
  'ollama',
  'custom',
];

export class ConfigStore {
  public readonly configDir: string;
  public readonly configPath: string;
  private readonly cloudSessionPath: string;
  private readonly remoteSecretPath: string;
  private readonly fallbackKeyPath: string;

  constructor(userDataDir: string) {
    this.configDir = path.join(os.homedir(), '.openmi');
    this.configPath = path.join(this.configDir, 'config.toml');
    this.cloudSessionPath = path.join(userDataDir, 'cloud-session.enc');
    this.remoteSecretPath = path.join(userDataDir, 'remote-secret.enc');
    this.fallbackKeyPath = path.join(userDataDir, '.session-key');
    fs.mkdirSync(this.configDir, { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });
  }

  load(): OpenmiConfig {
    const base = this.createDefaultConfig();
    if (!fs.existsSync(this.configPath)) {
      return base;
    }

    try {
      const raw = fs.readFileSync(this.configPath, 'utf8');
      const parsed = parseToml(raw) as Record<string, unknown>;

      const appSection = (parsed.app ?? {}) as Record<string, unknown>;
      if (typeof appSection.setup_completed === 'boolean') {
        base.setupCompleted = appSection.setup_completed;
      }
      if (appSection.active_source === 'cloud' || appSection.active_source === 'byok') {
        base.activeSource = appSection.active_source;
      }
      if (typeof appSection.active_provider === 'string' && PROVIDER_IDS.includes(appSection.active_provider as ByokProviderId)) {
        base.activeProvider = appSection.active_provider as ByokProviderId;
      }
      if (typeof appSection.active_model === 'string' && appSection.active_model.trim()) {
        base.activeModel = appSection.active_model.trim();
      }
      if (
        appSection.default_permission_mode === 'read-only' ||
        appSection.default_permission_mode === 'ask' ||
        appSection.default_permission_mode === 'trusted'
      ) {
        base.defaultPermissionMode = appSection.default_permission_mode as PermissionMode;
      }
      if (Array.isArray(appSection.recent_workspaces)) {
        base.recentWorkspaces = appSection.recent_workspaces
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .slice(0, 12);
      }

      const providersSection = (parsed.providers ?? {}) as Record<string, Record<string, unknown>>;
      for (const id of PROVIDER_IDS) {
        const entry = providersSection[id];
        if (!entry || typeof entry !== 'object') continue;
        const def = base.providers[id];
        base.providers[id] = {
          ...def,
          enabled: typeof entry.enabled === 'boolean' ? entry.enabled : def.enabled,
          apiKey: typeof entry.api_key === 'string' ? entry.api_key : def.apiKey,
          baseUrl: typeof entry.base_url === 'string' && entry.base_url.trim() ? entry.base_url.trim() : def.baseUrl,
          defaultModel:
            typeof entry.default_model === 'string' && entry.default_model.trim()
              ? entry.default_model.trim()
              : def.defaultModel,
          models: Array.isArray(entry.models)
            ? entry.models.filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
            : def.models,
        };
      }

      const mcpSection = (parsed.mcp ?? {}) as Record<string, unknown>;
      const mcpServers = (mcpSection.servers ?? {}) as Record<string, Record<string, unknown>>;
      const loadedMcp: McpServerConfig[] = [];
      for (const [id, srv] of Object.entries(mcpServers)) {
        if (!srv || typeof srv !== 'object') continue;
        loadedMcp.push({
          id,
          name: typeof srv.name === 'string' ? srv.name : id,
          command: typeof srv.command === 'string' ? srv.command : '',
          args: Array.isArray(srv.args) ? srv.args.filter((a): a is string => typeof a === 'string') : [],
          url: typeof srv.url === 'string' ? srv.url : undefined,
          enabled: typeof srv.enabled === 'boolean' ? srv.enabled : true,
        });
      }
      base.mcpServers = loadedMcp;

      const remoteSection = (parsed.remote ?? {}) as Record<string, unknown>;
      if (typeof remoteSection.enabled === 'boolean') {
        base.remote.enabled = remoteSection.enabled;
      }
      if (typeof remoteSection.port === 'number' && Number.isInteger(remoteSection.port) && remoteSection.port >= 1024 && remoteSection.port <= 65535) {
        base.remote.port = remoteSection.port;
      }
      if (typeof remoteSection.bind_host === 'string' && remoteSection.bind_host.trim()) {
        base.remote.bindHost = remoteSection.bind_host.trim();
      }
      if (typeof remoteSection.device_name === 'string' && remoteSection.device_name.trim()) {
        base.remote.deviceName = remoteSection.device_name.trim().slice(0, 80);
      }
      if (typeof remoteSection.custom_url === 'string') {
        base.remote.customUrl = remoteSection.custom_url.trim();
      }
      if (typeof remoteSection.tunnel_enabled === 'boolean') {
        base.remote.tunnelEnabled = remoteSection.tunnel_enabled;
      }

      return base;
    } catch {
      return base;
    }
  }

  save(config: OpenmiConfig): OpenmiConfig {
    fs.mkdirSync(this.configDir, { recursive: true });

    const providersDoc: Record<string, Record<string, unknown>> = {};
    for (const id of PROVIDER_IDS) {
      const p = config.providers[id] ?? DEFAULT_PROVIDERS[id];
      providersDoc[id] = {
        enabled: Boolean(p.enabled),
        api_key: p.apiKey ?? '',
        base_url: p.baseUrl ?? '',
        default_model: p.defaultModel ?? '',
        models: Array.isArray(p.models) ? p.models : [],
      };
    }

    const mcpServersDoc: Record<string, Record<string, unknown>> = {};
    for (const srv of config.mcpServers) {
      const key = (srv.id || srv.name || 'server').replace(/[^a-zA-Z0-9_-]/g, '_');
      mcpServersDoc[key] = {
        name: srv.name,
        command: srv.command,
        args: srv.args,
        ...(srv.url ? { url: srv.url } : {}),
        enabled: srv.enabled,
      };
    }

    const remoteCfg = config.remote ?? this.createDefaultConfig().remote;
    const doc: Record<string, unknown> = {
      app: {
        setup_completed: Boolean(config.setupCompleted),
        active_source: config.activeSource,
        active_provider: config.activeProvider,
        active_model: config.activeModel,
        default_permission_mode: config.defaultPermissionMode,
        recent_workspaces: config.recentWorkspaces.slice(0, 12),
      },
      providers: providersDoc,
      mcp: {
        servers: mcpServersDoc,
      },
      remote: {
        enabled: Boolean(remoteCfg.enabled),
        port: Number.isInteger(remoteCfg.port) ? remoteCfg.port : 4097,
        bind_host: remoteCfg.bindHost || '0.0.0.0',
        device_name: (remoteCfg.deviceName || os.hostname() || 'Openmi Desktop').slice(0, 80),
        custom_url: remoteCfg.customUrl ?? '',
        tunnel_enabled: Boolean(remoteCfg.tunnelEnabled),
      },
    };

    const header =
      '# Openmi Desktop configuration (~/.openmi/config.toml)\n' +
      '# Local BYOK API keys and MCP servers stay on your machine.\n\n';
    fs.writeFileSync(this.configPath, header + stringifyToml(doc), { encoding: 'utf8', mode: 0o600 });
    return { ...config, configPath: this.configPath };
  }

  addRecentWorkspace(workspacePath: string): OpenmiConfig {
    const cfg = this.load();
    const deduped = [
      workspacePath,
      ...cfg.recentWorkspaces.filter((p) => p.toLowerCase() !== workspacePath.toLowerCase()),
    ].slice(0, 12);
    cfg.recentWorkspaces = deduped;
    return this.save(cfg);
  }

  private createDefaultConfig(): OpenmiConfig {
    const providers = {} as Record<ByokProviderId, ByokProviderConfig>;
    for (const id of PROVIDER_IDS) {
      providers[id] = { ...DEFAULT_PROVIDERS[id], models: [...DEFAULT_PROVIDERS[id].models] };
    }
    return {
      setupCompleted: false,
      activeSource: 'cloud',
      activeProvider: 'openai',
      activeModel: 'openmi-default',
      defaultPermissionMode: 'ask',
      recentWorkspaces: [],
      providers,
      mcpServers: [],
      remote: {
        enabled: false,
        port: 4097,
        bindHost: '0.0.0.0',
        deviceName: os.hostname() || 'Openmi Desktop',
        customUrl: '',
        tunnelEnabled: false,
      },
      configPath: this.configPath,
    };
  }

  // --- Encrypted Openmi Cloud Session Persistence ---

  loadCloudSession(): CloudSession | null {
    if (!fs.existsSync(this.cloudSessionPath)) return null;
    try {
      const raw = fs.readFileSync(this.cloudSessionPath, 'utf8').trim();
      if (!raw) return null;
      const json = this.decryptSecret(raw);
      if (!json) return null;
      const parsed = JSON.parse(json) as CloudSession;
      if (!parsed.accessToken || !parsed.refreshToken) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  saveCloudSession(session: CloudSession | null): void {
    if (!session) {
      if (fs.existsSync(this.cloudSessionPath)) {
        fs.unlinkSync(this.cloudSessionPath);
      }
      return;
    }
    const encrypted = this.encryptSecret(JSON.stringify(session));
    fs.writeFileSync(this.cloudSessionPath, encrypted, { encoding: 'utf8', mode: 0o600 });
  }

  // --- Encrypted Remote Control Server Password ---

  getOrCreateRemotePassword(): string {
    if (fs.existsSync(this.remoteSecretPath)) {
      try {
        const raw = fs.readFileSync(this.remoteSecretPath, 'utf8').trim();
        if (raw) {
          const decrypted = this.decryptSecret(raw);
          if (decrypted && decrypted.length >= 16) return decrypted;
        }
      } catch {
        // Fall through to generate a fresh password
      }
    }
    return this.rotateRemotePassword();
  }

  rotateRemotePassword(): string {
    const password = crypto.randomBytes(24).toString('base64url');
    const encrypted = this.encryptSecret(password);
    fs.writeFileSync(this.remoteSecretPath, encrypted, { encoding: 'utf8', mode: 0o600 });
    return password;
  }

  private encryptSecret(plain: string): string {
    try {
      if (safeStorage.isEncryptionAvailable()) {
        return `dpapi_v1:${safeStorage.encryptString(plain).toString('base64')}`;
      }
    } catch {
      // Fallback to local AES-256-GCM below
    }
    const key = this.getOrCreateFallbackKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `enc_v1:${Buffer.concat([iv, encrypted, tag]).toString('base64')}`;
  }

  private decryptSecret(stored: string): string | null {
    if (stored.startsWith('dpapi_v1:')) {
      if (!safeStorage.isEncryptionAvailable()) return null;
      const buf = Buffer.from(stored.slice('dpapi_v1:'.length), 'base64');
      return safeStorage.decryptString(buf);
    }
    if (stored.startsWith('enc_v1:')) {
      const buf = Buffer.from(stored.slice('enc_v1:'.length), 'base64');
      if (buf.length < 28) return null;
      const key = this.getOrCreateFallbackKey();
      const iv = buf.subarray(0, 12);
      const tag = buf.subarray(buf.length - 16);
      const ciphertext = buf.subarray(12, buf.length - 16);
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    }
    return null;
  }

  private getOrCreateFallbackKey(): Buffer {
    if (fs.existsSync(this.fallbackKeyPath)) {
      const hex = fs.readFileSync(this.fallbackKeyPath, 'utf8').trim();
      if (hex.length === 64) return Buffer.from(hex, 'hex');
    }
    const key = crypto.randomBytes(32);
    fs.writeFileSync(this.fallbackKeyPath, key.toString('hex'), { encoding: 'utf8', mode: 0o600 });
    return key;
  }
}
