import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import {
  normalizeReasoningEffort,
  type ByokProviderConfig,
  type ByokProviderId,
  type CloudSession,
  type McpServerConfig,
  type OpenmiConfig,
  type PermissionMode,
} from './agent/types';
import { SecretBox, type SafeStorageLike } from './cryptoBox';
import { DEFAULT_COMPUTER_USE_CONFIG } from './computer-use/types';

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
    defaultModel: 'gemini-3.8-flash',
    models: ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-helium'],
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
    defaultModel: 'openai/gpt-oss-120b',
    models: ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-20b'],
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

export interface ConfigStoreOptions {
  configDir?: string;
  secretBox?: SecretBox;
  safeStorage?: SafeStorageLike | null;
}

export class ConfigStore {
  public readonly configDir: string;
  public readonly configPath: string;
  public readonly secretBox: SecretBox;
  private readonly cloudSessionPath: string;
  private readonly remoteSecretPath: string;
  private readonly providerKeysPath: string;

  constructor(userDataDir: string, options?: ConfigStoreOptions) {
    this.configDir = options?.configDir ?? path.join(os.homedir(), '.openmi');
    this.configPath = path.join(this.configDir, 'config.toml');
    this.cloudSessionPath = path.join(userDataDir, 'cloud-session.enc');
    this.remoteSecretPath = path.join(userDataDir, 'remote-secret.enc');
    this.providerKeysPath = path.join(userDataDir, 'provider-keys.enc');
    this.secretBox = options?.secretBox ?? new SecretBox(userDataDir, options?.safeStorage);
    fs.mkdirSync(this.configDir, { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });
  }

  load(): OpenmiConfig {
    const base = this.createDefaultConfig();
    const encryptedKeys = this.loadEncryptedProviderKeys();
    let foundLegacyPlaintextKey = false;

    if (fs.existsSync(this.configPath)) {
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
        if (
          typeof appSection.active_provider === 'string' &&
          PROVIDER_IDS.includes(appSection.active_provider as ByokProviderId)
        ) {
          base.activeProvider = appSection.active_provider as ByokProviderId;
        }
        if (typeof appSection.active_model === 'string' && appSection.active_model.trim()) {
          base.activeModel = appSection.active_model.trim();
        }
        if (typeof appSection.reasoning_effort === 'string') {
          base.reasoningEffort = normalizeReasoningEffort(appSection.reasoning_effort);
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
        if (typeof appSection.telemetry_enabled === 'boolean') {
          base.telemetryEnabled = appSection.telemetry_enabled;
        }

        const providersSection = (parsed.providers ?? {}) as Record<string, Record<string, unknown>>;
        for (const id of PROVIDER_IDS) {
          const entry = providersSection[id];
          const def = base.providers[id];
          const legacyKey =
            entry && typeof entry.api_key === 'string' ? entry.api_key.trim() : '';
          if (legacyKey && id !== 'ollama') {
            foundLegacyPlaintextKey = true;
          }
          const resolvedKey =
            encryptedKeys[id] !== undefined
              ? encryptedKeys[id]
              : legacyKey || def.apiKey;

          if (!entry || typeof entry !== 'object') {
            base.providers[id] = { ...def, apiKey: resolvedKey };
            continue;
          }
          base.providers[id] = {
            ...def,
            enabled: typeof entry.enabled === 'boolean' ? entry.enabled : def.enabled,
            apiKey: resolvedKey,
            baseUrl:
              typeof entry.base_url === 'string' && entry.base_url.trim()
                ? entry.base_url.trim()
                : def.baseUrl,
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
            args: Array.isArray(srv.args)
              ? srv.args.filter((a): a is string => typeof a === 'string')
              : [],
            url: typeof srv.url === 'string' ? srv.url : undefined,
            enabled: typeof srv.enabled === 'boolean' ? srv.enabled : true,
          });
        }
        base.mcpServers = loadedMcp;

        const remoteSection = (parsed.remote ?? {}) as Record<string, unknown>;
        if (typeof remoteSection.enabled === 'boolean') {
          base.remote.enabled = remoteSection.enabled;
        }
        if (
          typeof remoteSection.port === 'number' &&
          Number.isInteger(remoteSection.port) &&
          remoteSection.port >= 1024 &&
          remoteSection.port <= 65535
        ) {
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
        if (typeof remoteSection.allow_terminal === 'boolean') {
          base.remote.allowTerminal = remoteSection.allow_terminal;
        }
        if (typeof remoteSection.allow_file_write === 'boolean') {
          base.remote.allowFileWrite = remoteSection.allow_file_write;
        }
        if (typeof remoteSection.allow_permission_elevation === 'boolean') {
          base.remote.allowPermissionElevation = remoteSection.allow_permission_elevation;
        }
        if (typeof remoteSection.allow_mcp_control === 'boolean') {
          base.remote.allowMcpControl = remoteSection.allow_mcp_control;
        }

        const cuSection = (parsed.computer_use ?? {}) as Record<string, unknown>;
        const cu = base.computerUse ?? { ...DEFAULT_COMPUTER_USE_CONFIG };
        if (typeof cuSection.enabled === 'boolean') {
          cu.enabled = cuSection.enabled;
        }
        if (
          cuSection.approval_mode === 'suggest' ||
          cuSection.approval_mode === 'auto' ||
          cuSection.approval_mode === 'full-auto'
        ) {
          cu.approvalMode = cuSection.approval_mode;
        }
        if (typeof cuSection.kill_switch_accelerator === 'string' && cuSection.kill_switch_accelerator.trim()) {
          cu.killSwitchAccelerator = cuSection.kill_switch_accelerator.trim();
        }
        if (typeof cuSection.cdp_endpoint === 'string') {
          cu.cdpEndpoint = cuSection.cdp_endpoint.trim();
        }
        if (typeof cuSection.verify_delay_ms === 'number' && cuSection.verify_delay_ms >= 100 && cuSection.verify_delay_ms <= 5000) {
          cu.verifyDelayMs = Math.round(cuSection.verify_delay_ms);
        }
        if (typeof cuSection.max_steps === 'number' && cuSection.max_steps >= 1 && cuSection.max_steps <= 100) {
          cu.maxSteps = Math.round(cuSection.max_steps);
        }
        base.computerUse = cu;
      } catch {
        // Fall back to default config with any decrypted keys still applied
        for (const id of PROVIDER_IDS) {
          if (encryptedKeys[id] !== undefined) {
            base.providers[id].apiKey = encryptedKeys[id];
          }
        }
        return base;
      }
    } else {
      for (const id of PROVIDER_IDS) {
        if (encryptedKeys[id] !== undefined) {
          base.providers[id].apiKey = encryptedKeys[id];
        }
      }
    }

    // Automatically migrate any legacy plaintext API keys out of config.toml into encrypted storage
    if (foundLegacyPlaintextKey) {
      try {
        this.save(base);
      } catch {
        // Non-fatal if config.toml is read-only
      }
    }

    return base;
  }

  save(config: OpenmiConfig): OpenmiConfig {
    fs.mkdirSync(this.configDir, { recursive: true });

    const keysToEncrypt: Partial<Record<ByokProviderId, string>> = {};
    const providersDoc: Record<string, Record<string, unknown>> = {};
    for (const id of PROVIDER_IDS) {
      const p = config.providers[id] ?? DEFAULT_PROVIDERS[id];
      if (p.apiKey && id !== 'ollama') {
        keysToEncrypt[id] = p.apiKey;
      }
      providersDoc[id] = {
        enabled: Boolean(p.enabled),
        // Never write plaintext BYOK API keys into config.toml
        base_url: p.baseUrl ?? '',
        default_model: p.defaultModel ?? '',
        models: Array.isArray(p.models) ? p.models : [],
      };
    }

    this.saveEncryptedProviderKeys(keysToEncrypt);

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
    const cuCfg = { ...DEFAULT_COMPUTER_USE_CONFIG, ...(config.computerUse ?? {}) };
    const doc: Record<string, unknown> = {
      app: {
        setup_completed: Boolean(config.setupCompleted),
        active_source: config.activeSource,
        active_provider: config.activeProvider,
        active_model: config.activeModel,
        reasoning_effort: normalizeReasoningEffort(config.reasoningEffort),
        default_permission_mode: config.defaultPermissionMode,
        recent_workspaces: config.recentWorkspaces.slice(0, 12),
        telemetry_enabled: config.telemetryEnabled !== false,
      },
      providers: providersDoc,
      mcp: {
        servers: mcpServersDoc,
      },
      remote: {
        enabled: Boolean(remoteCfg.enabled),
        port: Number.isInteger(remoteCfg.port) ? remoteCfg.port : 4097,
        bind_host: remoteCfg.bindHost || '127.0.0.1',
        device_name: (remoteCfg.deviceName || os.hostname() || 'Openmi Desktop').slice(0, 80),
        custom_url: remoteCfg.customUrl ?? '',
        tunnel_enabled: Boolean(remoteCfg.tunnelEnabled),
        allow_terminal: Boolean(remoteCfg.allowTerminal),
        allow_file_write: Boolean(remoteCfg.allowFileWrite),
        allow_permission_elevation: Boolean(remoteCfg.allowPermissionElevation),
        allow_mcp_control: Boolean(remoteCfg.allowMcpControl),
      },
      computer_use: {
        enabled: Boolean(cuCfg.enabled),
        approval_mode: cuCfg.approvalMode,
        kill_switch_accelerator: cuCfg.killSwitchAccelerator,
        cdp_endpoint: cuCfg.cdpEndpoint,
        verify_delay_ms: cuCfg.verifyDelayMs,
        max_steps: cuCfg.maxSteps,
      },
    };

    const header =
      '# Openmi Desktop configuration (~/.openmi/config.toml)\n' +
      '# Local BYOK API keys are stored encrypted in app data, never in plaintext here.\n\n';
    fs.writeFileSync(this.configPath, header + stringifyToml(doc), { encoding: 'utf8', mode: 0o600 });
    return { ...config, telemetryEnabled: config.telemetryEnabled !== false, computerUse: cuCfg, configPath: this.configPath };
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
      activeModel: '',
      reasoningEffort: 'auto',
      defaultPermissionMode: 'ask',
      recentWorkspaces: [],
      providers,
      mcpServers: [],
      remote: {
        enabled: false,
        port: 4097,
        bindHost: '127.0.0.1',
        deviceName: os.hostname() || 'Openmi Desktop',
        customUrl: '',
        tunnelEnabled: true,
        allowTerminal: false,
        allowFileWrite: false,
        allowPermissionElevation: false,
        allowMcpControl: false,
      },
      computerUse: { ...DEFAULT_COMPUTER_USE_CONFIG },
      telemetryEnabled: true,
      configPath: this.configPath,
    };
  }

  // --- Encrypted BYOK Provider API Keys ---

  private loadEncryptedProviderKeys(): Partial<Record<ByokProviderId, string>> {
    if (!fs.existsSync(this.providerKeysPath)) return {};
    try {
      const raw = fs.readFileSync(this.providerKeysPath, 'utf8').trim();
      if (!raw) return {};
      const decrypted = this.secretBox.decryptSecret(raw);
      if (!decrypted) return {};
      const parsed = JSON.parse(decrypted) as Record<string, unknown>;
      const out: Partial<Record<ByokProviderId, string>> = {};
      for (const id of PROVIDER_IDS) {
        if (typeof parsed[id] === 'string') {
          out[id] = parsed[id];
        }
      }
      return out;
    } catch {
      return {};
    }
  }

  private saveEncryptedProviderKeys(keys: Partial<Record<ByokProviderId, string>>): void {
    const encrypted = this.secretBox.encryptSecret(JSON.stringify(keys));
    fs.writeFileSync(this.providerKeysPath, encrypted, { encoding: 'utf8', mode: 0o600 });
  }

  // --- Encrypted Openmi Cloud Session Persistence ---

  loadCloudSession(): CloudSession | null {
    if (!fs.existsSync(this.cloudSessionPath)) return null;
    try {
      const raw = fs.readFileSync(this.cloudSessionPath, 'utf8').trim();
      if (!raw) return null;
      const json = this.secretBox.decryptSecret(raw);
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
    const encrypted = this.secretBox.encryptSecret(JSON.stringify(session));
    fs.writeFileSync(this.cloudSessionPath, encrypted, { encoding: 'utf8', mode: 0o600 });
  }

  // --- Encrypted Remote Control Server Password ---

  getOrCreateRemotePassword(): string {
    if (fs.existsSync(this.remoteSecretPath)) {
      try {
        const raw = fs.readFileSync(this.remoteSecretPath, 'utf8').trim();
        if (raw) {
          const decrypted = this.secretBox.decryptSecret(raw);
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
    const encrypted = this.secretBox.encryptSecret(password);
    fs.writeFileSync(this.remoteSecretPath, encrypted, { encoding: 'utf8', mode: 0o600 });
    return password;
  }
}
