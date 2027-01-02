import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentEvent,
  ByokProviderId,
  CloudModel,
  OpenmiConfig,
  ReasoningEffort,
} from './agent/types';
import { OPENMI_APP_VERSION, OPENMI_SUPABASE_URL, OpenmiCloudClient } from './cloud';
import { ConfigStore, PROVIDER_IDS } from './config';

const TRACK_ENDPOINT = `${OPENMI_SUPABASE_URL}/functions/v1/track`;
const HEARTBEAT_INTERVAL_MS = 75_000;
const TRACK_TIMEOUT_MS = 8_000;

export interface DesktopTrackPayload {
  modelId?: string;
  modelTier?: string;
  modelSource?: string;
  byokProvider?: string;
  feature?: string;
  outcome?: string;
  durationMs?: number;
  tokensTotal?: number;
  stepsCount?: number;
  isStreaming?: boolean;
  currentView?: string;
  props?: Record<string, string | number | boolean>;
}

interface PersistedTelemetryState {
  visitorId: string;
  hasSentFirstMessage: boolean;
}

interface ActiveTurnTrackState {
  turnId: string;
  startedAtMs: number;
  modelId: string;
  modelTier: string;
  modelSource: string;
  byokProvider?: string;
  queueStartedAtMs: number | null;
}

function mapNodePlatform(): string {
  if (process.platform === 'win32') return 'windows';
  if (process.platform === 'darwin') return 'macos';
  if (process.platform === 'linux') return 'linux';
  return 'unknown';
}

function getTimeZoneRegion(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    return '';
  }
}

function classifyDesktopTurnError(error?: string): { outcome: string; quotaReason?: string } {
  const msg = (error || '').toLowerCase();
  if (!msg) return { outcome: 'error' };
  if (msg.includes('starter') && (msg.includes('exhaust') || msg.includes('quota') || msg.includes('limit'))) {
    return { outcome: 'quota_hit', quotaReason: 'starter_exhausted' };
  }
  if (msg.includes('ultra_only') || msg.includes('ultra only')) {
    return { outcome: 'quota_hit', quotaReason: 'ultra_only' };
  }
  if (msg.includes('paid_only') || msg.includes('paid only') || msg.includes('upgrade required')) {
    return { outcome: 'quota_hit', quotaReason: 'paid_only' };
  }
  if (
    msg.includes('quota') ||
    msg.includes('insufficient') ||
    msg.includes('out of credits') ||
    msg.includes('402')
  ) {
    return { outcome: 'quota_hit', quotaReason: 'quota_exhausted' };
  }
  if (
    msg.includes('rate limit') ||
    msg.includes('rate_limit') ||
    msg.includes('429') ||
    msg.includes('too many requests') ||
    msg.includes('queue')
  ) {
    return { outcome: 'rate_limited' };
  }
  return { outcome: 'error' };
}

export class DesktopTelemetry {
  private readonly statePath: string;
  private readonly configStore: ConfigStore;
  private readonly cloudClient: OpenmiCloudClient;
  private readonly sessionId: string;
  private readonly sessionStartedAtMs: number;
  private readonly osName: string;
  private readonly region: string;
  private readonly sessionFeatures = new Set<string>();

  private state: PersistedTelemetryState;
  private cloudModels = new Map<string, CloudModel>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private activeTurn: ActiveTurnTrackState | null = null;
  private turnsStarted = 0;
  private isWindowActive = true;
  private shuttingDown = false;

  constructor(userDataDir: string, configStore: ConfigStore, cloudClient: OpenmiCloudClient) {
    this.statePath = path.join(userDataDir, 'telemetry-state.json');
    this.configStore = configStore;
    this.cloudClient = cloudClient;
    this.sessionId = crypto.randomBytes(8).toString('hex');
    this.sessionStartedAtMs = Date.now();
    this.osName = mapNodePlatform();
    this.region = getTimeZoneRegion();
    this.state = this.loadState();
  }

  private loadState(): PersistedTelemetryState {
    try {
      if (fs.existsSync(this.statePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.statePath, 'utf8')) as Partial<PersistedTelemetryState>;
        if (typeof parsed.visitorId === 'string' && parsed.visitorId.length >= 12) {
          return {
            visitorId: parsed.visitorId.slice(0, 64),
            hasSentFirstMessage: Boolean(parsed.hasSentFirstMessage),
          };
        }
      }
    } catch {
      // Regenerate below
    }
    const fresh: PersistedTelemetryState = {
      visitorId: crypto.randomBytes(12).toString('hex'),
      hasSentFirstMessage: false,
    };
    this.saveState(fresh);
    return fresh;
  }

  private saveState(next: PersistedTelemetryState): void {
    try {
      fs.writeFileSync(this.statePath, JSON.stringify(next), { encoding: 'utf8', mode: 0o600 });
    } catch {
      // Non-fatal
    }
  }

  isEnabled(): boolean {
    try {
      return this.configStore.load().telemetryEnabled !== false;
    } catch {
      return true;
    }
  }

  setWindowActive(active: boolean): void {
    const wasActive = this.isWindowActive;
    this.isWindowActive = active;
    if (active && !wasActive && this.isEnabled()) {
      this.sendHeartbeat();
    }
  }

  updateCloudModels(models: CloudModel[]): void {
    this.cloudModels.clear();
    for (const m of models) {
      if (m?.id) this.cloudModels.set(m.id, m);
    }
  }

  start(): void {
    if (!this.isEnabled()) return;
    this.track('app_open', { currentView: 'workspace' });
    this.track('session_start', { currentView: 'workspace' });
    this.startHeartbeatLoop();
  }

  private startHeartbeatLoop(): void {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      if (!this.isEnabled()) {
        this.stopHeartbeatLoop();
        return;
      }
      if (!this.isWindowActive && !this.activeTurn) return;
      this.sendHeartbeat();
    }, HEARTBEAT_INTERVAL_MS);
    this.heartbeatTimer.unref();
  }

  private stopHeartbeatLoop(): void {
    if (!this.heartbeatTimer) return;
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  sendHeartbeat(): void {
    if (!this.isEnabled()) return;
    const cfg = this.configStore.load();
    const turn = this.activeTurn;
    const meta = turn
      ? {
          modelId: turn.modelId,
          modelTier: turn.modelTier,
          modelSource: turn.modelSource,
          byokProvider: turn.byokProvider,
        }
      : this.resolveModelMeta(cfg.activeSource, cfg.activeProvider, cfg.activeModel);

    this.track('heartbeat', {
      modelId: meta.modelId || undefined,
      modelTier: meta.modelTier || undefined,
      modelSource: turn || meta.modelId ? meta.modelSource : 'idle',
      byokProvider: meta.byokProvider,
      isStreaming: Boolean(turn),
      currentView: turn ? 'chat_running' : 'workspace',
    });
  }

  resolveModelMeta(
    source: 'cloud' | 'byok',
    providerId: ByokProviderId,
    modelId: string
  ): {
    modelId: string;
    modelTier: string;
    modelSource: string;
    byokProvider?: string;
  } {
    const cleanModel = (modelId || '').trim();
    if (source === 'byok') {
      const isLocal = providerId === 'ollama';
      return {
        modelId: cleanModel || providerId,
        modelTier: isLocal ? 'local' : 'byok',
        modelSource: isLocal ? 'local' : 'byok',
        byokProvider: providerId,
      };
    }

    const norm = cleanModel.toLowerCase();
    const cloudInfo = this.cloudModels.get(cleanModel);
    if (norm === 'free-api' || norm.startsWith('free-api:') || cloudInfo?.label?.toLowerCase().includes('free api')) {
      return {
        modelId: cleanModel || 'free-api',
        modelTier: 'free_api',
        modelSource: 'free_api',
        byokProvider: cloudInfo?.providerName?.toLowerCase() || 'custom',
      };
    }
    if (cloudInfo?.isByok || norm.startsWith('byok:')) {
      return {
        modelId: cleanModel,
        modelTier: 'byok',
        modelSource: 'byok',
        byokProvider: cloudInfo?.providerName?.toLowerCase() || 'custom',
      };
    }
    if (cloudInfo?.ultraOnly) {
      return { modelId: cleanModel, modelTier: 'ultra', modelSource: 'cloud' };
    }
    if (cloudInfo?.paidOnly) {
      return { modelId: cleanModel, modelTier: 'paid', modelSource: 'cloud' };
    }
    return {
      modelId: cleanModel || 'openmi-default',
      modelTier: 'free_pool',
      modelSource: 'cloud',
    };
  }

  syncConfigChange(prev: OpenmiConfig, next: OpenmiConfig): void {
    const wasEnabled = prev.telemetryEnabled !== false;
    const isNowEnabled = next.telemetryEnabled !== false;
    if (wasEnabled && !isNowEnabled) {
      this.stopHeartbeatLoop();
      return;
    }
    if (!wasEnabled && isNowEnabled) {
      this.startHeartbeatLoop();
      this.sendHeartbeat();
    }
    if (!isNowEnabled) return;

    if (!prev.setupCompleted && next.setupCompleted) {
      this.track('onboarding_step', {
        feature: 'setup_completed',
        outcome: next.activeSource,
        props: { active_source: next.activeSource },
      });
    }

    for (const id of PROVIDER_IDS) {
      const before = prev.providers[id];
      const after = next.providers[id];
      if (!before || !after) continue;
      const source = id === 'ollama' ? 'local' : 'byok';
      if (!before.enabled && after.enabled) {
        this.track('byok_configured', { modelSource: source, byokProvider: id, outcome: 'enabled' });
      } else if (before.enabled && !after.enabled) {
        this.track('byok_configured', { modelSource: source, byokProvider: id, outcome: 'disabled' });
      } else if (after.enabled && before.apiKey !== after.apiKey && after.apiKey) {
        this.track('byok_configured', { modelSource: source, byokProvider: id, outcome: 'updated' });
      }
    }

    if (!prev.computerUse?.enabled && next.computerUse?.enabled) {
      this.trackFeatureOnce('computer_use');
    }
  }

  trackTurnStarted(params: {
    turnId: string;
    source: 'cloud' | 'byok';
    providerId: ByokProviderId;
    model: string;
    reasoningEffort?: ReasoningEffort;
  }): void {
    if (!this.isEnabled()) return;
    const meta = this.resolveModelMeta(params.source, params.providerId, params.model);
    this.turnsStarted += 1;
    this.activeTurn = {
      turnId: params.turnId,
      startedAtMs: Date.now(),
      modelId: meta.modelId,
      modelTier: meta.modelTier,
      modelSource: meta.modelSource,
      byokProvider: meta.byokProvider,
      queueStartedAtMs: null,
    };

    if (!this.state.hasSentFirstMessage) {
      this.state.hasSentFirstMessage = true;
      this.saveState(this.state);
      this.track('first_message_sent', {
        modelId: meta.modelId,
        modelTier: meta.modelTier,
        modelSource: meta.modelSource,
        byokProvider: meta.byokProvider,
      });
    }

    this.track('model_used', {
      modelId: meta.modelId,
      modelTier: meta.modelTier,
      modelSource: meta.modelSource,
      byokProvider: meta.byokProvider,
      isStreaming: true,
    });

    if (params.reasoningEffort && params.reasoningEffort !== 'auto') {
      this.trackFeatureOnce(`reasoning_${params.reasoningEffort}`);
    }
  }

  handleAgentEvent(event: AgentEvent): void {
    if (!this.isEnabled()) return;

    if (event.type === 'item/started') {
      if (event.itemType === 'mcp_tool') this.trackFeatureOnce('mcp_tool');
      if (event.itemType === 'computer_use') this.trackFeatureOnce('computer_use');
      return;
    }

    if (event.type === 'checkpoint/restored') {
      this.track('feature_used', { feature: 'checkpoint_undo' });
      return;
    }

    if (event.type === 'turn/status' && this.activeTurn && this.activeTurn.turnId === event.turnId) {
      if (event.queueWait && this.activeTurn.queueStartedAtMs === null) {
        this.activeTurn.queueStartedAtMs = event.queueWait.startedAtMs || Date.now();
      } else if (!event.queueWait && this.activeTurn.queueStartedAtMs !== null) {
        const waitMs = Math.max(0, Date.now() - this.activeTurn.queueStartedAtMs);
        this.activeTurn.queueStartedAtMs = null;
        this.track('queue_wait', {
          modelId: this.activeTurn.modelId,
          modelTier: this.activeTurn.modelTier,
          modelSource: this.activeTurn.modelSource,
          durationMs: waitMs,
          outcome: 'completed',
        });
      }
      return;
    }

    if (event.type === 'turn/completed') {
      const turn = this.activeTurn && this.activeTurn.turnId === event.turnId ? this.activeTurn : null;
      this.activeTurn = null;
      if (!turn) return;

      if (turn.queueStartedAtMs !== null) {
        const waitMs = Math.max(0, Date.now() - turn.queueStartedAtMs);
        this.track('queue_wait', {
          modelId: turn.modelId,
          modelTier: turn.modelTier,
          modelSource: turn.modelSource,
          durationMs: waitMs,
          outcome: event.status === 'cancelled' ? 'cancelled' : 'timed_out',
        });
      }

      const durationMs = Math.max(0, Date.now() - turn.startedAtMs);
      let outcome = 'success';
      let quotaReason: string | undefined;
      if (event.status === 'cancelled') {
        outcome = 'cancelled';
      } else if (event.status === 'error') {
        const classified = classifyDesktopTurnError(event.error);
        outcome = classified.outcome;
        quotaReason = classified.quotaReason;
      }

      this.track('turn_completed', {
        modelId: turn.modelId,
        modelTier: turn.modelTier,
        modelSource: turn.modelSource,
        byokProvider: turn.byokProvider,
        outcome,
        durationMs,
        tokensTotal: event.stopInfo?.tokensTotal,
        stepsCount: event.stopInfo?.steps,
        isStreaming: false,
      });

      if (outcome === 'quota_hit' && quotaReason) {
        this.track('quota_hit', {
          modelId: turn.modelId,
          modelTier: turn.modelTier,
          modelSource: turn.modelSource,
          byokProvider: turn.byokProvider,
          outcome: quotaReason,
          isStreaming: false,
        });
      }
    }
  }

  trackFeatureOnce(feature: string, props?: Record<string, string | number | boolean>): void {
    const key = feature.trim().toLowerCase();
    if (!key || this.sessionFeatures.has(key)) return;
    this.sessionFeatures.add(key);
    this.track('feature_used', { feature: key, props });
  }

  reportError(message: string, context: string): void {
    if (!this.isEnabled()) return;
    const cleanMsg = String(message || '').trim().slice(0, 500);
    if (!cleanMsg) return;
    void this.postPayload({
      event: 'error_report',
      path: '',
      props: {
        platform: 'desktop',
        message: cleanMsg,
        context: String(context || 'desktop').slice(0, 96),
        app_version: OPENMI_APP_VERSION,
      },
    });
  }

  track(event: string, data: DesktopTrackPayload = {}): void {
    if (!this.isEnabled()) return;
    const cleanEvent = String(event || '').trim().toLowerCase();
    if (!cleanEvent) return;

    const payload: Record<string, unknown> = {
      event: cleanEvent,
      path: data.currentView ? `/desktop/${data.currentView.replace(/^\/+/, '')}` : '/desktop',
      session_id: this.sessionId,
      visitor_id: this.state.visitorId,
      platform: 'desktop',
      os: this.osName,
      device_type: 'desktop',
      browser: 'app',
      app_version: OPENMI_APP_VERSION,
      arch: process.arch,
      ...(this.region ? { region: this.region } : {}),
      ...(data.modelId ? { model_id: data.modelId.slice(0, 128) } : {}),
      ...(data.modelTier ? { model_tier: data.modelTier.slice(0, 32) } : {}),
      ...(data.modelSource ? { model_source: data.modelSource.slice(0, 32) } : {}),
      ...(data.byokProvider ? { byok_provider: data.byokProvider.slice(0, 64) } : {}),
      ...(data.feature ? { feature: data.feature.slice(0, 64) } : {}),
      ...(data.outcome ? { outcome: data.outcome.slice(0, 64) } : {}),
      ...(typeof data.durationMs === 'number' && Number.isFinite(data.durationMs)
        ? { duration_ms: Math.max(0, Math.round(data.durationMs)) }
        : {}),
      ...(typeof data.tokensTotal === 'number' && Number.isFinite(data.tokensTotal) && data.tokensTotal > 0
        ? { tokens_total: Math.round(data.tokensTotal) }
        : {}),
      ...(typeof data.stepsCount === 'number' && Number.isFinite(data.stepsCount) && data.stepsCount >= 0
        ? { steps_count: Math.round(data.stepsCount) }
        : {}),
      ...(typeof data.isStreaming === 'boolean' ? { is_streaming: data.isStreaming } : {}),
      ...(data.currentView ? { current_view: data.currentView.slice(0, 128) } : {}),
      props: {
        electron: process.versions.electron || '',
        ...(data.props ?? {}),
      },
    };

    void this.postPayload(payload);
  }

  shutdown(): void {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    this.stopHeartbeatLoop();
    if (!this.isEnabled()) return;
    const durationMs = Math.max(0, Date.now() - this.sessionStartedAtMs);
    if (durationMs < 1_000) return;
    void this.postPayload(
      {
        event: 'session_end',
        path: '/desktop',
        session_id: this.sessionId,
        visitor_id: this.state.visitorId,
        platform: 'desktop',
        os: this.osName,
        device_type: 'desktop',
        browser: 'app',
        app_version: OPENMI_APP_VERSION,
        arch: process.arch,
        duration_ms: durationMs,
        steps_count: this.turnsStarted,
        is_streaming: false,
        props: {},
      },
      1_500
    );
  }

  private async postPayload(payload: Record<string, unknown>, timeoutMs = TRACK_TIMEOUT_MS): Promise<void> {
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Openmi-Client': 'desktop',
        'X-Openmi-Version': OPENMI_APP_VERSION,
      };
      const session = this.cloudClient.getSession();
      const token = session?.accessToken?.trim();
      if (token && token.split('.').length === 3) {
        headers.Authorization = `Bearer ${token}`;
      }
      await fetch(TRACK_ENDPOINT, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      // Best-effort telemetry never impacts app behavior
    }
  }
}
