import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import type {
  CloudCredits,
  CloudModel,
  CloudModelsResponse,
  CloudProviderInfo,
  CloudSession,
} from './agent/types';
import { ConfigStore } from './config';
import { formatCloudError, sanitizeDesktopErrorMessage } from './errorMessages';

export const OPENMI_SUPABASE_URL = 'https://umjlmqeghfrfpduhkits.supabase.co';
export const OPENMI_PUBLISHABLE_KEY = 'sb_publishable_5VfWWlMRio4X-dCfq8IZnw_oYPbh6db';
export const OPENMI_APP_VERSION = '1.7.4';
export const OPENMI_PAY_URL = 'https://www.openmi.space/pay';
export const OPENMI_OAUTH_REDIRECT = 'openmi://auth-callback';

export interface VersionGateResult {
  allowed: boolean;
  minVersion: string;
  forceUpdate: boolean;
  downloadUrl: string;
  message: string;
}

interface PendingPkceState {
  codeVerifier: string;
  state: string;
  expiresAt: number;
}

function toBase64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function computeDesktopDeviceId(): string {
  let machineId = '';
  for (const p of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
    try {
      const content = fs.readFileSync(p, 'utf8').trim();
      if (content.length >= 8) {
        machineId = content;
        break;
      }
    } catch {
      // ignore on non-Linux
    }
  }
  const macs: string[] = [];
  try {
    const ifaces = os.networkInterfaces();
    for (const entries of Object.values(ifaces)) {
      for (const entry of entries ?? []) {
        if (!entry.internal && entry.mac && entry.mac !== '00:00:00:00:00:00') {
          macs.push(entry.mac.toLowerCase());
        }
      }
    }
  } catch {
    // ignore
  }
  macs.sort();
  const seed = [
    'openmi-desktop-v1',
    machineId,
    os.platform(),
    os.arch(),
    os.hostname(),
    os.cpus()[0]?.model ?? '',
    macs[0] ?? '',
  ].join('|');
  const hex = crypto.createHash('sha256').update(seed).digest('hex');
  return `desktop:${hex}`;
}

/**
 * Direct Openmi Cloud client running in the Electron Node main process
 * (avoids browser Origin headers blocked by Supabase Edge Function CORS).
 * Matches Openmi-Android and openmi-website contracts.
 */
export class OpenmiCloudClient {
  private readonly configStore: ConfigStore;
  private readonly starterClaimAttempted = new Set<string>();
  private refreshPromise: Promise<CloudSession | null> | null = null;
  private pendingPkce: PendingPkceState | null = null;

  constructor(configStore: ConfigStore) {
    this.configStore = configStore;
  }

  beginOAuth(provider: 'google' | 'github'): string {
    const codeVerifier = toBase64Url(crypto.randomBytes(64));
    const codeChallenge = toBase64Url(crypto.createHash('sha256').update(codeVerifier).digest());
    const state = toBase64Url(crypto.randomBytes(32));
    this.pendingPkce = {
      codeVerifier,
      state,
      expiresAt: Date.now() + 15 * 60 * 1000,
    };

    const params = new URLSearchParams({
      provider,
      redirect_to: OPENMI_OAUTH_REDIRECT,
      code_challenge: codeChallenge,
      code_challenge_method: 's256',
      state,
    });
    return `${OPENMI_SUPABASE_URL}/auth/v1/authorize?${params.toString()}`;
  }

  async handleOAuthCallback(callbackUrl: string): Promise<CloudSession> {
    const parsed = new URL(callbackUrl);
    if (parsed.hash && parsed.hash.includes('access_token=')) {
      throw new Error('Implicit OAuth grant rejected; PKCE authorization code required.');
    }

    const errorParam = parsed.searchParams.get('error_description') || parsed.searchParams.get('error');
    if (errorParam) {
      throw new Error(`OAuth sign-in failed: ${sanitizeDesktopErrorMessage(errorParam)}`);
    }

    const authCode = parsed.searchParams.get('code')?.trim();
    if (!authCode) {
      throw new Error('OAuth callback missing authorization code.');
    }

    const pending = this.pendingPkce;
    this.pendingPkce = null;
    if (!pending || Date.now() > pending.expiresAt) {
      throw new Error('OAuth session expired. Please try signing in again.');
    }

    // Supabase Auth (/auth/v1/authorize) generates its own internal OAuth state
    // for the upstream provider and redirects to redirect_to with only `?code=...`
    // (no `state` param). CSRF/session binding is enforced by the one-time
    // `pendingPkce` + PKCE `code_verifier` exchange below; if a `state` param IS
    // present, it must still match `pending.state`.
    const returnedState = parsed.searchParams.get('state')?.trim();
    if (returnedState && returnedState !== pending.state) {
      throw new Error('OAuth state mismatch. Please retry sign-in.');
    }

    const res = await fetch(`${OPENMI_SUPABASE_URL}/auth/v1/token?grant_type=pkce`, {
      method: 'POST',
      headers: this.baseHeaders(),
      body: JSON.stringify({
        auth_code: authCode,
        code_verifier: pending.codeVerifier,
      }),
    });
    const data = (await res.json()) as Record<string, unknown>;
    if (!res.ok) {
      throw new Error(
        sanitizeDesktopErrorMessage(
          String(data.error_description ?? data.msg ?? data.error ?? 'OAuth sign-in failed. Please try again.')
        )
      );
    }
    return this.persistAuthResponse(data);
  }

  private baseHeaders(accessToken?: string): Record<string, string> {
    const headers: Record<string, string> = {
      apikey: OPENMI_PUBLISHABLE_KEY,
      'Content-Type': 'application/json',
      'X-Openmi-Client': 'desktop',
      'X-Openmi-Version': OPENMI_APP_VERSION,
    };
    if (accessToken) {
      headers.Authorization = `Bearer ${accessToken}`;
    }
    return headers;
  }

  getSession(): CloudSession | null {
    return this.configStore.loadCloudSession();
  }

  async ensureValidSession(): Promise<CloudSession | null> {
    const session = this.configStore.loadCloudSession();
    if (!session) return null;

    const nowSec = Math.floor(Date.now() / 1000);
    if (session.expiresAt > nowSec + 90) {
      return session;
    }

    if (!this.refreshPromise) {
      this.refreshPromise = this.refreshToken(session.refreshToken).finally(() => {
        this.refreshPromise = null;
      });
    }
    return this.refreshPromise;
  }

  async checkClientVersion(): Promise<VersionGateResult> {
    try {
      const res = await fetch(
        `${OPENMI_SUPABASE_URL}/functions/v1/client-version?platform=desktop&version=${encodeURIComponent(OPENMI_APP_VERSION)}`,
        { headers: this.baseHeaders() }
      );
      const data = (await res.json()) as Record<string, unknown>;
      return {
        allowed: data.allowed !== false,
        minVersion: String(data.min_version ?? data.min_desktop_version ?? OPENMI_APP_VERSION),
        forceUpdate: Boolean(data.force_update ?? data.desktop_force_update ?? false),
        downloadUrl: String(data.download_url ?? 'https://www.openmi.space/download'),
        message: data.message ? sanitizeDesktopErrorMessage(String(data.message)) : '',
      };
    } catch {
      return {
        allowed: true,
        minVersion: OPENMI_APP_VERSION,
        forceUpdate: false,
        downloadUrl: 'https://www.openmi.space/download',
        message: '',
      };
    }
  }

  async signInWithEmail(email: string, password: string): Promise<CloudSession> {
    const res = await fetch(`${OPENMI_SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: this.baseHeaders(),
      body: JSON.stringify({ email: email.trim(), password }),
    });
    const data = (await res.json()) as Record<string, unknown>;
    if (!res.ok) {
      throw new Error(
        sanitizeDesktopErrorMessage(String(data.error_description ?? data.msg ?? data.error ?? 'Sign-in failed'))
      );
    }
    return this.persistAuthResponse(data);
  }

  async signUpWithEmail(email: string, password: string): Promise<{ session: CloudSession | null; needsVerification: boolean }> {
    const res = await fetch(`${OPENMI_SUPABASE_URL}/auth/v1/signup`, {
      method: 'POST',
      headers: this.baseHeaders(),
      body: JSON.stringify({
        email: email.trim(),
        password,
        data: { signup_platform: 'desktop' },
      }),
    });
    const data = (await res.json()) as Record<string, unknown>;
    if (!res.ok) {
      throw new Error(
        sanitizeDesktopErrorMessage(String(data.error_description ?? data.msg ?? data.error ?? 'Sign-up failed'))
      );
    }
    if (typeof data.access_token === 'string' && typeof data.refresh_token === 'string') {
      return { session: this.persistAuthResponse(data), needsVerification: false };
    }
    return { session: null, needsVerification: true };
  }

  /**
   * Exchanges an 8-character Quick Login code issued from openmi.space/dashboard
   * via /functions/v1/quick-login/exchange + Supabase verifyOtp.
   */
  async signInWithQuickCode(code: string): Promise<CloudSession> {
    const cleanCode = code.trim().toUpperCase();
    const exchangeRes = await fetch(`${OPENMI_SUPABASE_URL}/functions/v1/quick-login/exchange`, {
      method: 'POST',
      headers: this.baseHeaders(),
      body: JSON.stringify({ code: cleanCode }),
    });
    const exchangeData = (await exchangeRes.json()) as Record<string, unknown>;
    if (!exchangeRes.ok || !exchangeData.token_hash) {
      throw new Error(
        sanitizeDesktopErrorMessage(
          String(exchangeData.error ?? exchangeData.message ?? 'Invalid or expired Quick Login code')
        )
      );
    }

    const verifyRes = await fetch(`${OPENMI_SUPABASE_URL}/auth/v1/verify`, {
      method: 'POST',
      headers: this.baseHeaders(),
      body: JSON.stringify({
        type: String(exchangeData.verification_type ?? 'magiclink'),
        token_hash: String(exchangeData.token_hash),
      }),
    });
    const verifyData = (await verifyRes.json()) as Record<string, unknown>;
    if (!verifyRes.ok) {
      throw new Error(
        sanitizeDesktopErrorMessage(
          String(verifyData.error_description ?? verifyData.msg ?? 'Quick Login verification failed')
        )
      );
    }
    return this.persistAuthResponse(verifyData);
  }

  private async refreshToken(refreshToken: string): Promise<CloudSession | null> {
    try {
      const res = await fetch(`${OPENMI_SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: this.baseHeaders(),
        body: JSON.stringify({ refresh_token: refreshToken }),
      });
      if (!res.ok) {
        this.configStore.saveCloudSession(null);
        return null;
      }
      const data = (await res.json()) as Record<string, unknown>;
      return this.persistAuthResponse(data);
    } catch {
      return null;
    }
  }

  private persistAuthResponse(data: Record<string, unknown>): CloudSession {
    const user = (data.user ?? {}) as Record<string, unknown>;
    const expiresIn = Number(data.expires_in ?? 3600);
    const expiresAt = Number(data.expires_at ?? Math.floor(Date.now() / 1000) + expiresIn);
    const session: CloudSession = {
      accessToken: String(data.access_token ?? ''),
      refreshToken: String(data.refresh_token ?? ''),
      expiresAt,
      userId: typeof user.id === 'string' ? user.id : undefined,
      email: typeof user.email === 'string' ? user.email : undefined,
    };
    if (!session.accessToken) {
      throw new Error('Authentication response did not include an access token');
    }
    this.configStore.saveCloudSession(session);
    return session;
  }

  async signOut(): Promise<void> {
    const session = this.configStore.loadCloudSession();
    this.configStore.saveCloudSession(null);
    if (!session?.accessToken) return;
    try {
      await fetch(`${OPENMI_SUPABASE_URL}/auth/v1/logout?scope=local`, {
        method: 'POST',
        headers: this.baseHeaders(session.accessToken),
      });
    } catch {
      // Ignore network errors during logout
    }
  }

  async claimStarterQuota(accessToken?: string): Promise<{
    status: string;
    grantedUnits: number;
    quotaWallet?: number;
    reason?: string;
  } | null> {
    const token = accessToken || (await this.ensureValidSession())?.accessToken;
    if (!token) return null;
    try {
      const res = await fetch(`${OPENMI_SUPABASE_URL}/functions/v1/claim-starter`, {
        method: 'POST',
        headers: this.baseHeaders(token),
        body: JSON.stringify({
          platform: 'desktop',
          device_id: computeDesktopDeviceId(),
        }),
      });
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (res.ok || res.status === 403) {
        return {
          status: String(json.status ?? (res.ok ? 'granted' : 'denied')),
          grantedUnits: Number(json.granted_units ?? 0),
          quotaWallet: typeof json.quota_wallet === 'number' ? json.quota_wallet : undefined,
          reason: typeof json.reason === 'string' ? json.reason : undefined,
        };
      }
      return null;
    } catch {
      return null;
    }
  }

  async getCredits(): Promise<CloudCredits | null> {
    const session = await this.ensureValidSession();
    if (!session) return null;

    const res = await fetch(`${OPENMI_SUPABASE_URL}/functions/v1/credits`, {
      headers: this.baseHeaders(session.accessToken),
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch Openmi Cloud credits (HTTP ${res.status})`);
    }
    const d = (await res.json()) as Record<string, unknown>;
    const passRemaining = Number(d.pass_quota_remaining ?? 0);
    let quotaWallet = Number(d.quota_wallet ?? 0);
    const debtUnits = Number(d.debt_units ?? 0);

    const starterGranted = Boolean(d.starter_quota_granted);
    const starterStatus = String(d.starter_quota_status ?? (starterGranted ? 'granted' : 'unclaimed'));
    const userKey = session.userId || session.email || 'default';
    if (!starterGranted && starterStatus === 'unclaimed' && !this.starterClaimAttempted.has(userKey)) {
      this.starterClaimAttempted.add(userKey);
      const claim = await this.claimStarterQuota(session.accessToken);
      if (claim && (claim.status === 'granted' || claim.status === 'already_granted')) {
        if (typeof claim.quotaWallet === 'number') {
          quotaWallet = claim.quotaWallet;
        } else if (claim.grantedUnits > 0) {
          quotaWallet += claim.grantedUnits;
        }
      }
    }

    const spendable = Math.max(0, passRemaining + quotaWallet - debtUnits);

    return {
      plan: String(d.plan ?? (d.is_ultra ? 'ultra' : d.is_paid ? 'paid' : 'free')),
      isPaid: Boolean(d.is_paid ?? d.has_paid),
      isUltra: Boolean(d.is_ultra),
      walletCredit: Number(d.wallet_credit ?? d.balance ?? 0),
      passQuotaRemaining: passRemaining,
      passQuotaTotal: Number(d.pass_quota_total ?? 0),
      quotaWallet,
      debtUnits,
      dailyTokensUsed: Number(d.daily_tokens_used ?? d.daily_quota_used ?? 0),
      dailyTokenLimit: Number(d.daily_token_limit ?? d.daily_quota_limit ?? 0),
      freeStarterQuota: Number(d.free_starter_quota ?? 2_000_000),
      spendableUnits: spendable,
      aiEnabled: d.ai_enabled !== false,
      payUrl: String(d.pay_url ?? OPENMI_PAY_URL),
    };
  }

  private async fetchMainAgentOnlyModelIds(accessToken?: string): Promise<Set<string>> {
    try {
      const res = await fetch(`${OPENMI_SUPABASE_URL}/rest/v1/rpc/get_model_agent_policies`, {
        method: 'POST',
        headers: this.baseHeaders(accessToken),
        body: '{}',
      });
      if (!res.ok) return new Set();
      const data = (await res.json()) as Record<string, unknown>;
      const list = Array.isArray(data.main_agent_only_models) ? data.main_agent_only_models : [];
      return new Set(
        list.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      );
    } catch {
      return new Set();
    }
  }

  async getModels(): Promise<CloudModelsResponse> {
    const session = await this.ensureValidSession();
    const [res, mainAgentOnlyIds] = await Promise.all([
      fetch(`${OPENMI_SUPABASE_URL}/functions/v1/models`, {
        headers: this.baseHeaders(session?.accessToken),
      }),
      this.fetchMainAgentOnlyModelIds(session?.accessToken),
    ]);
    if (!res.ok) {
      throw new Error(`Failed to fetch model catalog (HTTP ${res.status})`);
    }
    const raw = (await res.json()) as unknown;
    let rawModels: Array<Record<string, unknown>> = [];
    let freePoolPct: number | null = null;

    if (Array.isArray(raw)) {
      rawModels = raw as Array<Record<string, unknown>>;
    } else if (raw && typeof raw === 'object') {
      const obj = raw as Record<string, unknown>;
      if (Array.isArray(obj.models)) rawModels = obj.models as Array<Record<string, unknown>>;
      else if (Array.isArray(obj.data)) rawModels = obj.data as Array<Record<string, unknown>>;
      if (typeof obj.free_pool_availability_pct === 'number') {
        freePoolPct = obj.free_pool_availability_pct;
      }
    }

    const models: CloudModel[] = rawModels
      .filter((m) => typeof m.id === 'string')
      .map((m) => {
        if (freePoolPct === null && typeof m.free_pool_availability_pct === 'number') {
          freePoolPct = m.free_pool_availability_pct;
        }
        const id = String(m.id);
        return {
          id,
          label: String(m.label ?? m.display_name ?? id),
          displayName: String(m.display_name ?? m.label ?? id),
          contextWindow: Number(m.context_window ?? 128_000),
          paidOnly: Boolean(m.paid_only),
          ultraOnly: Boolean(m.ultra_only),
          isByok: Boolean(m.is_byok),
          providerName: typeof m.provider_name === 'string' ? m.provider_name : undefined,
          freeUnlimited: Boolean(m.free_unlimited),
          tokenMultiplier: typeof m.token_multiplier === 'number' ? m.token_multiplier : undefined,
          mainAgentOnly: Boolean(m.main_agent_only) || mainAgentOnlyIds.has(id),
        };
      });

    return { models, freePoolAvailabilityPct: freePoolPct };
  }

  async getCloudProviders(): Promise<CloudProviderInfo[]> {
    const session = await this.ensureValidSession();
    if (!session) return [];
    const res = await fetch(`${OPENMI_SUPABASE_URL}/functions/v1/providers`, {
      headers: this.baseHeaders(session.accessToken),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as Record<string, unknown>;
    const list = Array.isArray(data.providers) ? (data.providers as Array<Record<string, unknown>>) : [];
    return list.map((p) => ({
      id: String(p.id ?? ''),
      preset: String(p.preset ?? 'custom'),
      name: String(p.name ?? p.preset ?? 'Provider'),
      baseUrl: String(p.base_url ?? ''),
      apiKeyHint: typeof p.api_key_hint === 'string' ? p.api_key_hint : undefined,
      models: Array.isArray(p.models)
        ? p.models.map((m) => (typeof m === 'string' ? m : String((m as Record<string, unknown>).id ?? '')))
        : [],
      isFreeApi: Boolean(p.is_free_api),
      freeApiEnabled: Boolean(p.free_api_enabled),
    }));
  }

  async addCloudProvider(input: {
    preset: string;
    name: string;
    baseUrl: string;
    apiKey: string;
    models: string[];
  }): Promise<void> {
    const session = await this.ensureValidSession();
    if (!session) throw new Error('Sign in to Openmi Cloud first');
    const res = await fetch(`${OPENMI_SUPABASE_URL}/functions/v1/providers`, {
      method: 'POST',
      headers: this.baseHeaders(session.accessToken),
      body: JSON.stringify({
        preset: input.preset,
        name: input.name,
        base_url: input.baseUrl,
        api_key: input.apiKey,
        models: input.models.map((id) => ({ id, context_window: 128000 })),
      }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      const code = typeof err.code === 'string' ? err.code : typeof err.error === 'string' ? err.error : undefined;
      const msg = typeof err.message === 'string' ? err.message : typeof err.error === 'string' ? err.error : undefined;
      throw new Error(formatCloudError({ status: res.status, code, message: msg }));
    }
  }

  async deleteCloudProvider(providerId: string): Promise<void> {
    const session = await this.ensureValidSession();
    if (!session) throw new Error('Sign in to Openmi Cloud first');
    const res = await fetch(
      `${OPENMI_SUPABASE_URL}/functions/v1/providers?id=${encodeURIComponent(providerId)}`,
      {
        method: 'DELETE',
        headers: this.baseHeaders(session.accessToken),
      }
    );
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      const code = typeof err.code === 'string' ? err.code : typeof err.error === 'string' ? err.error : undefined;
      const msg = typeof err.message === 'string' ? err.message : typeof err.error === 'string' ? err.error : undefined;
      throw new Error(formatCloudError({ status: res.status, code, message: msg }));
    }
  }

  private cachedDeviceId: string | null = null;

  getDeviceId(): string {
    if (!this.cachedDeviceId) {
      this.cachedDeviceId = computeDesktopDeviceId();
    }
    return this.cachedDeviceId;
  }

  /**
   * Syncs this Desktop's active Cloudflare Tunnel URL to Openmi Cloud (`user_remote_devices`)
   * so Openmi Android can auto-reconnect after Desktop restarts without re-scanning QR.
   * Never uploads secrets or session tokens; returns false silently if not signed in or offline.
   */
  async syncRemoteDevice(input: {
    deviceName: string;
    tunnelUrl: string;
    urls: string[];
    online: boolean;
  }): Promise<boolean> {
    try {
      const session = await this.ensureValidSession();
      if (!session || !session.userId) return false;
      const nonLoopbackUrls = input.urls
        .map((u) => u.trim().replace(/\/+$/, ''))
        .filter((u) => u && !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::|\/|$)/i.test(u));
      const res = await fetch(
        `${OPENMI_SUPABASE_URL}/rest/v1/user_remote_devices?on_conflict=user_id,device_id`,
        {
          method: 'POST',
          headers: {
            ...this.baseHeaders(session.accessToken),
            Prefer: 'resolution=merge-duplicates,return=minimal',
          },
          body: JSON.stringify({
            user_id: session.userId,
            device_id: this.getDeviceId(),
            device_name: (input.deviceName || os.hostname() || 'Openmi Desktop').slice(0, 80),
            tunnel_url: (input.tunnelUrl || '').trim().slice(0, 300),
            urls: nonLoopbackUrls.slice(0, 10),
            app_version: OPENMI_APP_VERSION,
            online: Boolean(input.online),
            updated_at_ms: Date.now(),
          }),
        }
      );
      return res.ok;
    } catch {
      return false;
    }
  }
}
