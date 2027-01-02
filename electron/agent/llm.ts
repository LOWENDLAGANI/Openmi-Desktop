import {
  normalizeReasoningEffort,
  type ByokProviderConfig,
  type QueueWaitInfo,
  type ReasoningEffort,
} from './types';
import {
  OPENMI_APP_VERSION,
  OPENMI_PUBLISHABLE_KEY,
  OPENMI_SUPABASE_URL,
  OpenmiCloudClient,
} from '../cloud';
import {
  formatCloudError,
  formatProviderHttpError,
  sanitizeDesktopErrorMessage,
} from '../errorMessages';
import { AGENT_TOOLS, type ToolDefinition } from './tools';

export type LlmContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'low' | 'high' | 'auto' } };

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_call_id?: string;
  name?: string;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
}

export interface MultimodalLlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | LlmContentPart[];
  tool_call_id?: string;
  name?: string;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
}

export interface LlmToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  parseError?: string;
}

export class LlmApiError extends Error {
  constructor(
    message: string,
    public readonly statusCode?: number,
    public readonly errorCode?: string
  ) {
    super(message);
    this.name = 'LlmApiError';
  }
}

export interface StreamTurnResult {
  text: string;
  thinking: string;
  toolCalls: LlmToolCall[];
  finishReason: string;
  rawFinishReason?: string;
  sawDone?: boolean;
  stopDetail?: string;
  providerLabel?: string;
  hadThinking: boolean;
  promptTokens?: number;
  completionTokens?: number;
}

export interface StreamCallbacks {
  onThinkingDelta: (chunk: string) => void;
  onTextDelta: (chunk: string) => void;
  onStatus?: (message: string | null, queueWait?: QueueWaitInfo | null) => void;
  signal: AbortSignal;
}

const MAX_QUEUE_HANDOFFS = 40;
const MAX_RATE_LIMIT_RETRIES = 10;
const MAX_TRANSIENT_RETRIES = 10;
const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 120_000;
const DEFAULT_FETCH_HEADERS_TIMEOUT_MS = 90_000;
const DEFAULT_RETRY_DELAY_UNIT_MS = 1_000;

const TRANSIENT_429_CODES = new Set([
  '429',
  'http_429',
  'rate_limited_burst',
  'rate_limited_rpm',
  'rate_limited_tpm',
  'concurrency_limit',
  'rate_limited_ip',
  'global_rate_limited',
  'upstream_rate_limited',
  'provider_rate_limited',
  'queue_full',
  'queue_timeout',
  'rate_limited',
  'rate_limit',
  'rate_limit_exceeded',
  'too_many_requests',
  'overloaded',
  'cooldown',
]);

const NON_RETRYABLE_429_CODES = new Set([
  'insufficient_credits',
  'insufficient_quota',
  'out_of_credits',
  'daily_limit',
  'daily_limit_exceeded',
  'monthly_limit',
  'quota_exceeded',
  'quota_exhausted',
  'starter_quota_exhausted',
  'plan_limit',
  'plan_required',
  'paid_only',
  'ultra_only',
  'upgrade_required',
  'free_pool_exhausted',
  'payment_required',
  'unauthorized',
  'invalid_token',
  'session_expired',
  'forbidden',
  'account_banned',
  'account_suspended',
  'billing_limit_reached',
  'context_length_exceeded',
  'invalid_request',
  'invalid_request_error',
  'bad_request',
  'model_not_found',
]);

const TRANSIENT_SSE_CODES = new Set([
  '408',
  '425',
  '429',
  '500',
  '502',
  '503',
  '504',
  '520',
  '521',
  '522',
  '523',
  '524',
  '529',
  'upstream_error',
  'upstream_timeout',
  'upstream_unreachable',
  'provider_busy',
  'provider_timeout',
  'stream_truncated',
  'stream_error',
  'overloaded',
  'overloaded_error',
  'service_unavailable',
  'gateway_timeout',
  'bad_gateway',
  'capacity_exceeded',
  'high_traffic',
  'rate_limited',
  'rate_limit',
  'rate_limit_exceeded',
  'too_many_requests',
  'queue_full',
]);

const PERMANENT_QUOTA_OR_AUTH_REGEX =
  /\b(insufficient\s*(quota|credits?|balance|coins?|tokens?|funds?)|out\s+of\s+(quota|credits?)|not\s+enough\s*(credits?|coins?|quota|balance)|starter[_\s-]?quota|daily\s*(token\s*)?limit|monthly\s*limit|free\s*pool|top\s*up|billing|paid[_\s-]?only|ultra[_\s-]?only|upgrade\s+required|plan\s+required|payment\s+required|pass\s+expired|subscription\s+expired|unauthorized|forbidden|invalid\s+api\s+key|invalid\s+token|account\s+(banned|suspended)|context\s+length\s+exceeded|maximum\s+context\s+length)\b/i;

const RATE_LIMIT_MSG_REGEX =
  /\b(rate[_\s-]?limit(?:ed|ing)?|too\s+many\s+requests|requests?\s+per\s+(min|minute|sec|second|hour)|tokens?\s+per\s+(min|minute)|concurrency[_\s-]?limit|queue[_\s-]?(full|timeout|wait)|slow\s+down|try\s+again\s+in|please\s+wait|retry\s+after|cooldown|throttl(?:ed|ing)|http\s*429)\b/i;

const WAIT_MIN_SEC_REGEX =
  /(\d+)\s*(?:m|min|mins|minute|minutes)\s*(?:and\s+)?(\d+)\s*(?:s|sec|secs|second|seconds)\b/i;
const WAIT_SINGLE_UNIT_REGEX =
  /(?:in|after|wait|for)\s+(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|sec|secs|seconds?|m|min|mins|minutes?)\b/i;

class StreamIdleTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Stream stalled with no data for ${Math.round(timeoutMs / 1000)}s.`);
    this.name = 'StreamIdleTimeoutError';
  }
}

export function isPermanentQuotaOrAuthError(status: number, code: string, message: string): boolean {
  if (status === 400 || status === 401 || status === 402 || status === 403 || status === 404 || status === 413 || status === 422 || status === 426) {
    return true;
  }
  const normCode = code.trim().toLowerCase();
  if (NON_RETRYABLE_429_CODES.has(normCode)) return true;
  return PERMANENT_QUOTA_OR_AUTH_REGEX.test(message);
}

export function isRetryable429(code: string, message: string): boolean {
  if (isPermanentQuotaOrAuthError(0, code, message)) return false;
  const normCode = code.trim().toLowerCase();
  if (TRANSIENT_429_CODES.has(normCode)) return true;
  return true;
}

function isLikelyContextLengthMessage(message: string, code: string): boolean {
  const combined = `${code} ${message}`.toLowerCase();
  return (
    combined.includes('context_length') ||
    combined.includes('maximum context') ||
    combined.includes('too many tokens') ||
    combined.includes('prompt is too long')
  );
}

export function isRetryableHttpStatus(status: number, code = '', message = ''): boolean {
  if (status === 429) return isRetryable429(code, message);
  if (isPermanentQuotaOrAuthError(status, code, message)) return false;
  if (status === 408 || status === 425 || (status >= 502 && status <= 504) || (status >= 520 && status <= 529)) {
    return true;
  }
  if (status === 500) {
    return !isLikelyContextLengthMessage(message, code);
  }
  return false;
}

export function computeRetryWaitSecs(
  attempt: number,
  retryAfterSec: number | null,
  maxWaitSec = 15,
  isRateLimit = false,
  persistent = false
): number {
  const effectiveMaxExplicit = persistent ? 180 : maxWaitSec;
  if (retryAfterSec != null && Number.isFinite(retryAfterSec) && retryAfterSec > 0) {
    return Math.min(effectiveMaxExplicit, Math.max(1, Math.ceil(retryAfterSec)));
  }
  const safeAttempt = Math.max(1, attempt);
  if (persistent) {
    if (isRateLimit) {
      const table = [4, 8, 15, 25, 35, 45, 60];
      return table[Math.min(safeAttempt - 1, table.length - 1)];
    }
    const table = [3, 6, 10, 15, 20, 30];
    return table[Math.min(safeAttempt - 1, table.length - 1)];
  }
  const exp = Math.round(2 * Math.pow(1.35, Math.max(0, safeAttempt - 1)));
  return Math.min(maxWaitSec, Math.max(1, exp));
}

export function extractQueuePosition(bodyJson: Record<string, unknown> | null): number | null {
  if (!bodyJson) return null;
  const detail = bodyJson.error && typeof bodyJson.error === 'object'
    ? (bodyJson.error as Record<string, unknown>)
    : null;
  const candidates = [
    bodyJson.position,
    bodyJson.queue_position,
    detail?.position,
    detail?.queue_position,
  ];
  for (const val of candidates) {
    const n = typeof val === 'number' ? val : Number(val);
    if (Number.isFinite(n) && n >= 1) return Math.floor(n);
  }
  return null;
}

export function estimateQueuePosition(
  lastServerPosition: number | null,
  waitSecs: number,
  attempt: number
): number {
  const safeAttempt = Math.max(1, attempt);
  if (lastServerPosition != null && lastServerPosition > 0) {
    return Math.max(1, lastServerPosition - (safeAttempt - 1));
  }
  const base =
    waitSecs >= 60 ? 6
    : waitSecs >= 40 ? 5
    : waitSecs >= 25 ? 4
    : waitSecs >= 15 ? 3
    : waitSecs >= 8 ? 2
    : 1;
  return Math.max(1, base - Math.floor((safeAttempt - 1) / 2));
}

async function fetchWithHeadersTimeout(
  url: string,
  init: RequestInit,
  headersTimeoutMs: number,
  outerSignal: AbortSignal
): Promise<Response> {
  if (outerSignal.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  if (headersTimeoutMs <= 0) {
    return fetch(url, { ...init, signal: outerSignal });
  }

  const controller = new AbortController();
  let timedOut = false;

  const onOuterAbort = () => controller.abort();
  outerSignal.addEventListener('abort', onOuterAbort, { once: true });

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, headersTimeoutMs);

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (timedOut && !outerSignal.aborted) {
      throw new StreamIdleTimeoutError(headersTimeoutMs);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    outerSignal.removeEventListener('abort', onOuterAbort);
  }
}

export function isTransientSseError(code: string, message: string): boolean {
  if (isPermanentQuotaOrAuthError(0, code, message)) return false;
  const normCode = code.trim().toLowerCase();
  if (TRANSIENT_SSE_CODES.has(normCode) || TRANSIENT_429_CODES.has(normCode)) return true;
  const lower = message.toLowerCase();
  return (
    lower.includes('timed out') ||
    lower.includes('timeout') ||
    lower.includes('stalled') ||
    lower.includes('closed the stream') ||
    lower.includes('edge time limit') ||
    lower.includes('temporarily unavailable') ||
    lower.includes('temporarily overloaded') ||
    lower.includes('overloaded') ||
    lower.includes('bad gateway') ||
    lower.includes('service unavailable') ||
    lower.includes('gateway timeout') ||
    lower.includes('high traffic') ||
    lower.includes('high demand') ||
    lower.includes('at capacity') ||
    lower.includes('connection reset') ||
    lower.includes('socket hang up') ||
    lower.includes('try again') ||
    lower.includes('retry your request') ||
    RATE_LIMIT_MSG_REGEX.test(message)
  );
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function parseRetryAfterSec(
  res: Response | null,
  bodyJson: Record<string, unknown> | null,
  message = ''
): number | null {
  const hdr = res?.headers.get('retry-after')?.trim();
  if (hdr) {
    const asNum = Number(hdr);
    if (Number.isFinite(asNum) && asNum > 0) return Math.ceil(asNum);
  }
  if (bodyJson) {
    const detail = bodyJson.error && typeof bodyJson.error === 'object'
      ? (bodyJson.error as Record<string, unknown>)
      : null;
    for (const key of ['retry_after', 'retry_after_sec', 'estimated_wait_sec', 'wait_seconds']) {
      const raw = bodyJson[key] ?? detail?.[key];
      const asNum = typeof raw === 'number' ? raw : Number(raw);
      if (Number.isFinite(asNum) && asNum > 0) return Math.ceil(asNum);
    }
    const rawMs = bodyJson.retry_after_ms ?? detail?.retry_after_ms;
    const msNum = typeof rawMs === 'number' ? rawMs : Number(rawMs);
    if (Number.isFinite(msNum) && msNum > 0) return Math.max(1, Math.ceil(msNum / 1000));
  }
  if (message) {
    const minSec = WAIT_MIN_SEC_REGEX.exec(message);
    if (minSec) {
      const total = Number(minSec[1]) * 60 + Number(minSec[2]);
      if (Number.isFinite(total) && total > 0) return total;
    }
    const single = WAIT_SINGLE_UNIT_REGEX.exec(message);
    if (single) {
      const amount = Number(single[1]);
      const unit = single[2].toLowerCase();
      if (Number.isFinite(amount) && amount > 0) {
        if (unit.startsWith('ms') || unit.startsWith('milli')) return Math.max(1, Math.ceil(amount / 1000));
        if (unit.startsWith('m')) return Math.ceil(amount * 60);
        return Math.ceil(amount);
      }
    }
  }
  return null;
}

function buildQueueWait(params: {
  position: number;
  waitSecs: number;
  tier: string;
  pool: string;
  reason: string;
  attempt: number;
  startedAtMs: number;
  isEstimatedPosition: boolean;
}): QueueWaitInfo {
  const nowMs = Date.now();
  const safeWait = Math.max(1, Math.ceil(params.waitSecs));
  return {
    position: Math.max(1, Math.floor(params.position)),
    estimatedWaitSec: safeWait,
    tier: params.tier,
    pool: params.pool,
    reason: params.reason,
    attempt: params.attempt,
    startedAtMs: params.startedAtMs,
    nextRetryAtMs: nowMs + safeWait * 1000,
    isEstimatedPosition: params.isEstimatedPosition,
  };
}

function parseJsonSafe(raw: string): Record<string, unknown> | null {
  if (!raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function parseToolArguments(raw: unknown): {
  arguments: Record<string, unknown>;
  parseError?: string;
} {
  if (raw == null) return { arguments: {} };
  if (typeof raw === 'object') {
    if (Array.isArray(raw)) {
      return { arguments: {}, parseError: 'Expected a JSON object for tool arguments, received an array.' };
    }
    return { arguments: raw as Record<string, unknown> };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return { arguments: {} };
    try {
      let parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === 'string') {
        parsed = JSON.parse(parsed);
      }
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { arguments: parsed as Record<string, unknown> };
      }
      return { arguments: {}, parseError: 'Tool arguments JSON did not decode to an object.' };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { arguments: {}, parseError: msg };
    }
  }
  return { arguments: {}, parseError: `Unsupported tool arguments type: ${typeof raw}` };
}

function deduplicateToolCallId(rawId: string, seen: Set<string>, index: number): string {
  const base = rawId.trim() || `call_${Date.now()}_${index}`;
  let candidate = base;
  let suffix = 1;
  while (seen.has(candidate)) {
    candidate = `${base}_${suffix++}`;
  }
  seen.add(candidate);
  return candidate;
}

export async function streamLlmStep(options: {
  source: 'cloud' | 'byok';
  model: string;
  provider?: ByokProviderConfig;
  cloudClient: OpenmiCloudClient;
  messages: Array<LlmMessage | MultimodalLlmMessage>;
  reasoningEffort?: ReasoningEffort;
  extraTools?: ToolDefinition[];
  toolsOverride?: ToolDefinition[];
  allowedTools?: string[];
  parallelToolCalls?: boolean;
  includeTools?: boolean;
  callbacks: StreamCallbacks;
  cloudBaseUrl?: string;
  streamIdleTimeoutMs?: number;
  fetchHeadersTimeoutMs?: number;
  retryDelayUnitMs?: number;
  maxTransientRetries?: number;
  persistentRetry?: boolean;
  maxOutputTokens?: number;
}): Promise<StreamTurnResult> {
  const allTools: ToolDefinition[] =
    options.includeTools === false
      ? []
      : options.toolsOverride ?? [...AGENT_TOOLS, ...(options.extraTools ?? [])];
  const reasoningEffort = normalizeReasoningEffort(options.reasoningEffort);
  const idleTimeoutMs = options.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS;
  const headersTimeoutMs = options.fetchHeadersTimeoutMs ?? DEFAULT_FETCH_HEADERS_TIMEOUT_MS;
  const retryDelayUnitMs = options.retryDelayUnitMs ?? DEFAULT_RETRY_DELAY_UNIT_MS;
  const maxTransientRetries = options.maxTransientRetries ?? MAX_TRANSIENT_RETRIES;
  const persistentRetry = options.persistentRetry ?? false;

  if (options.source === 'cloud') {
    return streamOpenmiCloud(
      options.cloudClient,
      options.model,
      options.messages,
      allTools,
      options.callbacks,
      {
        baseUrl: options.cloudBaseUrl ?? OPENMI_SUPABASE_URL,
        reasoningEffort,
        allowedTools: options.allowedTools,
        parallelToolCalls: options.parallelToolCalls,
        idleTimeoutMs,
        headersTimeoutMs,
        retryDelayUnitMs,
        maxTransientRetries,
        persistentRetry,
      }
    );
  }

  const provider = options.provider;
  if (!provider) {
    throw new Error('No local BYOK provider selected. Configure one in Settings → Local BYOK.');
  }
  if (!provider.baseUrl) {
    throw new Error(`Provider "${provider.name}" is missing a Base URL. Add it in Settings → Local BYOK.`);
  }
  if (provider.id !== 'ollama' && !provider.apiKey.trim()) {
    throw new Error(`Provider "${provider.name}" is missing an API key. Add it in Settings → Local BYOK.`);
  }

  const isAnthropic =
    provider.apiFormat === 'anthropic' ||
    (provider.id === 'anthropic' && provider.baseUrl.includes('anthropic.com'));

  if (isAnthropic) {
    return streamAnthropic(provider, options.model, options.messages, allTools, options.callbacks, {
      reasoningEffort,
      idleTimeoutMs,
      headersTimeoutMs,
      retryDelayUnitMs,
      maxTransientRetries,
      persistentRetry,
      maxOutputTokens: options.maxOutputTokens,
    });
  }
  return streamOpenAiCompatible(provider, options.model, options.messages, allTools, options.callbacks, {
    reasoningEffort,
    parallelToolCalls: options.parallelToolCalls,
    idleTimeoutMs,
    headersTimeoutMs,
    retryDelayUnitMs,
    maxTransientRetries,
    persistentRetry,
  });
}

/**
 * Streams from Openmi Cloud (/functions/v1/chat) using the exact SSE event
 * protocol from Openmi-Android (thinking_delta, text_delta, tool_call, queue, queue_handoff, done, error),
 * including transient HTTP/SSE/network retries, queue handoff backoff, and premature-close recovery.
 */
async function streamOpenmiCloud(
  cloudClient: OpenmiCloudClient,
  model: string,
  messages: Array<LlmMessage | MultimodalLlmMessage>,
  tools: ToolDefinition[],
  callbacks: StreamCallbacks,
  opts: {
    baseUrl: string;
    reasoningEffort: ReasoningEffort;
    allowedTools?: string[];
    parallelToolCalls?: boolean;
    idleTimeoutMs: number;
    headersTimeoutMs: number;
    retryDelayUnitMs: number;
    maxTransientRetries: number;
    persistentRetry: boolean;
  }
): Promise<StreamTurnResult> {
  let queueTicket: string | undefined;
  let handoffCount = 0;
  let rateLimitAttempt = 0;
  let transientAttempt = 0;
  let lastServerPosition: number | null = null;
  let queueStartedAtMs: number | null = null;

  const ensureQueueStart = () => {
    if (queueStartedAtMs === null) queueStartedAtMs = Date.now();
    return queueStartedAtMs;
  };
  const clearQueueState = () => {
    queueStartedAtMs = null;
    callbacks.onStatus?.(null, null);
  };

  while (!callbacks.signal.aborted) {
    const session = await cloudClient.ensureValidSession();
    if (!session) {
      throw new Error(
        'Not signed in to Openmi Cloud. Open Settings → Openmi Cloud to sign in, or switch to a Local BYOK provider.'
      );
    }

    const headers: Record<string, string> = {
      apikey: OPENMI_PUBLISHABLE_KEY,
      Authorization: `Bearer ${session.accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      'X-Openmi-Client': 'desktop',
      'X-Openmi-Version': OPENMI_APP_VERSION,
    };
    if (queueTicket) {
      headers['X-Openmi-Queue-Ticket'] = queueTicket;
    }

    let text = '';
    let thinking = '';
    let finishReason = 'stop';
    let rawFinishReason: string | undefined;
    let stopDetail: string | undefined;
    let promptTokens: number | undefined;
    let completionTokens: number | undefined;
    const toolCalls: LlmToolCall[] = [];
    const seenCallIds = new Set<string>();
    let sawDone = false;
    let handoffRetrySec: number | null = null;
    const sseRetryState: {
      handoffMeta: { position: number; estimatedWaitSec: number; tier: string; pool: string } | null;
      transientSseRetry: { code: string; message: string; isRateLimit: boolean } | null;
    } = {
      handoffMeta: null,
      transientSseRetry: null,
    };

    const thinkParser = new ThinkTagStreamParser(
      (chunk) => {
        clearQueueState();
        thinking += chunk;
        callbacks.onThinkingDelta(chunk);
      },
      (chunk) => {
        clearQueueState();
        text += chunk;
        callbacks.onTextDelta(chunk);
      }
    );

    try {
      const res = await fetchWithHeadersTimeout(
        `${opts.baseUrl.replace(/\/+$/, '')}/functions/v1/chat`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model,
            ...(opts.reasoningEffort !== 'auto' ? { reasoning_effort: opts.reasoningEffort } : {}),
            ...(opts.allowedTools !== undefined ? { allowed_tools: opts.allowedTools } : {}),
            ...(opts.parallelToolCalls != null ? { parallel_tool_calls: opts.parallelToolCalls } : {}),
            messages,
            ...(tools.length > 0 ? { tools } : {}),
          }),
        },
        opts.headersTimeoutMs,
        callbacks.signal
      );

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        const errJson = parseJsonSafe(errText);
        const errDetail = (errJson?.error && typeof errJson.error === 'object'
          ? (errJson.error as Record<string, unknown>)
          : null);
        const code =
          (typeof errDetail?.code === 'string' && errDetail.code) ||
          (typeof errJson?.error === 'string' && errJson.error) ||
          extractErrorCode(errText) ||
          `http_${res.status}`;
        const msg =
          (typeof errDetail?.message === 'string' && errDetail.message) ||
          (typeof errJson?.message === 'string' && errJson.message) ||
          errText.slice(0, 300) ||
          `HTTP ${res.status}`;

        const serverPos = extractQueuePosition(errJson);
        if (serverPos != null) lastServerPosition = serverPos;

        if (
          res.status === 429 &&
          isRetryable429(code, msg) &&
          (opts.persistentRetry || rateLimitAttempt < MAX_RATE_LIMIT_RETRIES)
        ) {
          rateLimitAttempt++;
          const maxWait = code === 'rate_limited_tpm' ? 65 : 20;
          const waitSecs = computeRetryWaitSecs(
            rateLimitAttempt,
            parseRetryAfterSec(res, errJson, msg),
            maxWait,
            true,
            opts.persistentRetry
          );
          const pos = serverPos ?? estimateQueuePosition(lastServerPosition, waitSecs, rateLimitAttempt);
          const queueWait = buildQueueWait({
            position: pos,
            waitSecs,
            tier: 'cooldown',
            pool: code,
            reason: code === 'queue_full' ? 'Queue full' : 'Provider rate limit',
            attempt: rateLimitAttempt,
            startedAtMs: ensureQueueStart(),
            isEstimatedPosition: serverPos == null,
          });
          const prefix = queueWait.isEstimatedPosition ? `Est. Queue #${pos}` : `Queue #${pos}`;
          callbacks.onStatus?.(
            `${prefix} · ${queueWait.reason} · retrying in ${waitSecs}s…`,
            queueWait
          );
          await sleepAbortable(waitSecs * opts.retryDelayUnitMs, callbacks.signal);
          continue;
        }

        if (
          isRetryableHttpStatus(res.status, code, msg) &&
          (opts.persistentRetry || transientAttempt < opts.maxTransientRetries)
        ) {
          transientAttempt++;
          const waitSecs = computeRetryWaitSecs(
            transientAttempt,
            parseRetryAfterSec(res, errJson, msg),
            15,
            false,
            opts.persistentRetry
          );
          const pos = serverPos ?? estimateQueuePosition(lastServerPosition, waitSecs, transientAttempt);
          const reason = res.status === 408 || res.status === 504 || res.status === 524
            ? 'Provider timed out'
            : 'Provider busy';
          const queueWait = buildQueueWait({
            position: pos,
            waitSecs,
            tier: 'retrying',
            pool: code,
            reason,
            attempt: transientAttempt,
            startedAtMs: ensureQueueStart(),
            isEstimatedPosition: serverPos == null,
          });
          const prefix = queueWait.isEstimatedPosition ? `Est. Queue #${pos}` : `Queue #${pos}`;
          callbacks.onStatus?.(
            `${prefix} · ${reason} (HTTP ${res.status}) · retrying in ${waitSecs}s…`,
            queueWait
          );
          await sleepAbortable(waitSecs * opts.retryDelayUnitMs, callbacks.signal);
          continue;
        }

        throw new LlmApiError(
          formatCloudError({ status: res.status, code, message: msg }),
          res.status,
          code
        );
      }

      await consumeSseLines(res, callbacks.signal, opts.idleTimeoutMs, (dataLine) => {
        if (dataLine === '[DONE]') {
          sawDone = true;
          if (toolCalls.length > 0) finishReason = 'tool_calls';
          return 'stop';
        }
        let ev: Record<string, unknown>;
        try {
          ev = JSON.parse(dataLine) as Record<string, unknown>;
        } catch {
          return;
        }

        const type = String(ev.type ?? '');
        if (type === 'thinking_delta' && typeof ev.text === 'string') {
          clearQueueState();
          thinking += ev.text;
          callbacks.onThinkingDelta(ev.text);
        } else if (type === 'text_delta' && typeof ev.text === 'string') {
          thinkParser.push(ev.text);
        } else if (type === 'tool_call') {
          clearQueueState();
          const rawId = String(ev.call_id ?? ev.id ?? `call_${Date.now()}_${toolCalls.length}`);
          const id = deduplicateToolCallId(rawId, seenCallIds, toolCalls.length);
          const name = String(ev.tool_name ?? ev.name ?? '').trim();
          const parsedArgs = parseToolArguments(ev.arguments);
          if (name) {
            toolCalls.push({
              id,
              name,
              arguments: parsedArgs.arguments,
              ...(parsedArgs.parseError ? { parseError: parsedArgs.parseError } : {}),
            });
          }
        } else if (type === 'queue') {
          if (typeof ev.ticket_id === 'string' && ev.ticket_id.trim()) {
            queueTicket = ev.ticket_id.trim();
          }
          const status = typeof ev.status === 'string' ? ev.status : 'waiting';
          if (status === 'waiting') {
            const posRaw = typeof ev.position === 'number' ? ev.position : Number(ev.position);
            const pos = Number.isFinite(posRaw) && posRaw >= 1 ? Math.floor(posRaw) : (lastServerPosition ?? 1);
            lastServerPosition = pos;
            const estRaw = typeof ev.estimated_wait_sec === 'number' ? ev.estimated_wait_sec : Number(ev.estimated_wait_sec);
            const estSec = Number.isFinite(estRaw) && estRaw >= 1 ? Math.ceil(estRaw) : 5;
            const tier = typeof ev.tier === 'string' && ev.tier ? ev.tier : 'free';
            const pool = typeof ev.pool === 'string' ? ev.pool : '';
            const queueWait = buildQueueWait({
              position: pos,
              waitSecs: estSec,
              tier,
              pool,
              reason: 'In queue',
              attempt: handoffCount,
              startedAtMs: ensureQueueStart(),
              isEstimatedPosition: false,
            });
            callbacks.onStatus?.(`Queue #${pos} · Est. ~${estSec}s`, queueWait);
          } else {
            clearQueueState();
          }
        } else if (type === 'queue_handoff') {
          if (typeof ev.ticket_id === 'string' && ev.ticket_id.trim()) {
            queueTicket = ev.ticket_id.trim();
          }
          const posRaw = typeof ev.position === 'number' ? ev.position : Number(ev.position);
          const pos = Number.isFinite(posRaw) && posRaw >= 1 ? Math.floor(posRaw) : (lastServerPosition ?? 1);
          lastServerPosition = pos;
          const estRaw = typeof ev.estimated_wait_sec === 'number' ? ev.estimated_wait_sec : Number(ev.estimated_wait_sec);
          const estSec = Number.isFinite(estRaw) && estRaw >= 1 ? Math.ceil(estRaw) : 5;
          const rawRetry = typeof ev.retry_after === 'number' ? ev.retry_after : Number(ev.retry_after);
          handoffRetrySec = Number.isFinite(rawRetry)
            ? Math.min(opts.persistentRetry ? 30 : 5, Math.max(1, rawRetry))
            : 2;
          sseRetryState.handoffMeta = {
            position: pos,
            estimatedWaitSec: estSec,
            tier: typeof ev.tier === 'string' && ev.tier ? ev.tier : 'free',
            pool: typeof ev.pool === 'string' ? ev.pool : '',
          };
          return 'stop';
        } else if (type === 'done') {
          sawDone = true;
          if (typeof ev.finish_reason === 'string' && ev.finish_reason.trim()) {
            rawFinishReason = ev.finish_reason.trim();
            finishReason = rawFinishReason;
          } else if (toolCalls.length > 0) {
            finishReason = 'tool_calls';
          }
          if (typeof ev.prompt_tokens === 'number') promptTokens = ev.prompt_tokens;
          if (typeof ev.completion_tokens === 'number') completionTokens = ev.completion_tokens;
          const meta = ev.metadata as Record<string, unknown> | undefined;
          const resp = ev.response as Record<string, unknown> | undefined;
          const usage = (ev.usage ?? meta?.usage ?? resp?.usage) as Record<string, unknown> | undefined;
          if (usage) {
            if (typeof usage.prompt_tokens === 'number') promptTokens = usage.prompt_tokens;
            if (typeof usage.completion_tokens === 'number') completionTokens = usage.completion_tokens;
          }
          return 'stop';
        } else if (type === 'error') {
          const code = typeof ev.code === 'string' && ev.code ? ev.code : 'stream_error';
          const message = String(ev.message ?? ev.code ?? 'Openmi Cloud stream error');
          const evStatus = typeof ev.status === 'number' ? ev.status : undefined;
          const isRateLimitedSse = evStatus === 429 || (isRetryable429(code, message) && (TRANSIENT_429_CODES.has(code.toLowerCase()) || RATE_LIMIT_MSG_REGEX.test(message)));
          const isTransient = isRateLimitedSse || isTransientSseError(code, message);
          if (isTransient) {
            if (toolCalls.length > 0) {
              sawDone = true;
              finishReason = 'tool_calls';
              return 'stop';
            }
            if (text.length > 0 || thinking.length > 0) {
              sawDone = true;
              finishReason = 'interrupted';
              stopDetail = `Cloud SSE error (${code}): ${sanitizeDesktopErrorMessage(message)}`;
              return 'stop';
            }
            const canRetry = opts.persistentRetry || (isRateLimitedSse ? rateLimitAttempt < MAX_RATE_LIMIT_RETRIES : transientAttempt < opts.maxTransientRetries);
            if (canRetry) {
              sseRetryState.transientSseRetry = { code, message, isRateLimit: isRateLimitedSse };
              return 'stop';
            }
          }
          throw new LlmApiError(
            formatCloudError({ status: evStatus, code, message }),
            evStatus,
            code
          );
        }
      });
    } catch (err) {
      thinkParser.flush();
      if (callbacks.signal.aborted) throw err;
      if (err instanceof LlmApiError) throw err;

      const errMsg = err instanceof Error ? err.message : String(err);
      if (toolCalls.length > 0) {
        clearQueueState();
        return {
          text,
          thinking,
          toolCalls,
          finishReason: 'tool_calls',
          rawFinishReason,
          sawDone: false,
          stopDetail: `Stream ended after tool calls: ${errMsg}`,
          providerLabel: 'Openmi Cloud',
          hadThinking: thinking.length > 0,
          promptTokens,
          completionTokens,
        };
      }
      if (text.length > 0 || thinking.length > 0) {
        clearQueueState();
        return {
          text,
          thinking,
          toolCalls: [],
          finishReason: 'interrupted',
          rawFinishReason,
          sawDone: false,
          stopDetail: errMsg,
          providerLabel: 'Openmi Cloud',
          hadThinking: thinking.length > 0,
          promptTokens,
          completionTokens,
        };
      }
      if (opts.persistentRetry || transientAttempt < opts.maxTransientRetries) {
        transientAttempt++;
        const waitSecs = computeRetryWaitSecs(transientAttempt, null, 15, false, opts.persistentRetry);
        const pos = estimateQueuePosition(lastServerPosition, waitSecs, transientAttempt);
        const reason = err instanceof StreamIdleTimeoutError ? 'Provider timed out' : 'Reconnecting';
        const queueWait = buildQueueWait({
          position: pos,
          waitSecs,
          tier: 'retrying',
          pool: err instanceof StreamIdleTimeoutError ? 'idle_timeout' : 'network_retry',
          reason,
          attempt: transientAttempt,
          startedAtMs: ensureQueueStart(),
          isEstimatedPosition: true,
        });
        callbacks.onStatus?.(
          `Est. Queue #${pos} · ${reason} · retrying in ${waitSecs}s…`,
          queueWait
        );
        await sleepAbortable(waitSecs * opts.retryDelayUnitMs, callbacks.signal);
        continue;
      }
      throw err;
    }

    thinkParser.flush();

    if (handoffRetrySec !== null) {
      if (!opts.persistentRetry && handoffCount >= MAX_QUEUE_HANDOFFS) {
        throw new LlmApiError(
          'Queue wait timed out during high traffic. Please try again.',
          429,
          'queue_timeout'
        );
      }
      handoffCount++;
      const handoffMeta = sseRetryState.handoffMeta;
      const pos = handoffMeta?.position ?? lastServerPosition ?? 1;
      const queueWait = buildQueueWait({
        position: pos,
        waitSecs: handoffRetrySec,
        tier: handoffMeta?.tier ?? 'free',
        pool: handoffMeta?.pool ?? '',
        reason: 'In queue',
        attempt: handoffCount,
        startedAtMs: ensureQueueStart(),
        isEstimatedPosition: false,
      });
      callbacks.onStatus?.(
        `Queue #${pos} · retrying in ${handoffRetrySec}s…`,
        queueWait
      );
      await sleepAbortable(handoffRetrySec * opts.retryDelayUnitMs, callbacks.signal);
      continue;
    }

    const transientSseRetry = sseRetryState.transientSseRetry;
    if (transientSseRetry) {
      const attempt = transientSseRetry.isRateLimit ? ++rateLimitAttempt : ++transientAttempt;
      const waitSecs = computeRetryWaitSecs(
        attempt,
        parseRetryAfterSec(null, null, transientSseRetry.message),
        transientSseRetry.isRateLimit ? 60 : 15,
        transientSseRetry.isRateLimit,
        opts.persistentRetry
      );
      const pos = estimateQueuePosition(lastServerPosition, waitSecs, attempt);
      const reason = transientSseRetry.isRateLimit ? 'Provider rate limit' : 'Provider busy / timed out';
      const queueWait = buildQueueWait({
        position: pos,
        waitSecs,
        tier: transientSseRetry.isRateLimit ? 'cooldown' : 'retrying',
        pool: transientSseRetry.code,
        reason,
        attempt,
        startedAtMs: ensureQueueStart(),
        isEstimatedPosition: true,
      });
      callbacks.onStatus?.(
        `Est. Queue #${pos} · ${reason} · retrying in ${waitSecs}s…`,
        queueWait
      );
      await sleepAbortable(waitSecs * opts.retryDelayUnitMs, callbacks.signal);
      continue;
    }

    if (!sawDone && !callbacks.signal.aborted) {
      if (toolCalls.length > 0) {
        finishReason = 'tool_calls';
      } else if (text.length > 0 || thinking.length > 0) {
        finishReason = 'interrupted';
        stopDetail = stopDetail ?? 'Stream closed before done event';
      } else if (opts.persistentRetry || transientAttempt < opts.maxTransientRetries) {
        transientAttempt++;
        const waitSecs = computeRetryWaitSecs(transientAttempt, null, 15, false, opts.persistentRetry);
        const pos = estimateQueuePosition(lastServerPosition, waitSecs, transientAttempt);
        const queueWait = buildQueueWait({
          position: pos,
          waitSecs,
          tier: 'retrying',
          pool: 'stream_truncated',
          reason: 'Stream closed early',
          attempt: transientAttempt,
          startedAtMs: ensureQueueStart(),
          isEstimatedPosition: true,
        });
        callbacks.onStatus?.(
          `Est. Queue #${pos} · Stream closed early · retrying in ${waitSecs}s…`,
          queueWait
        );
        await sleepAbortable(waitSecs * opts.retryDelayUnitMs, callbacks.signal);
        continue;
      } else {
        throw new LlmApiError(
          'Openmi Cloud closed the stream before finishing its response. Please try again.',
          502,
          'stream_truncated'
        );
      }
    }

    clearQueueState();
    return {
      text,
      thinking,
      toolCalls,
      finishReason,
      rawFinishReason,
      sawDone,
      stopDetail,
      providerLabel: 'Openmi Cloud',
      hadThinking: thinking.length > 0,
      promptTokens,
      completionTokens,
    };
  }

  throw new DOMException('Aborted', 'AbortError');
}

async function streamOpenAiCompatible(
  provider: ByokProviderConfig,
  model: string,
  messages: Array<LlmMessage | MultimodalLlmMessage>,
  tools: ToolDefinition[],
  callbacks: StreamCallbacks,
  opts: {
    reasoningEffort: ReasoningEffort;
    parallelToolCalls?: boolean;
    idleTimeoutMs: number;
    headersTimeoutMs: number;
    retryDelayUnitMs: number;
    maxTransientRetries: number;
    persistentRetry: boolean;
  }
): Promise<StreamTurnResult> {
  const endpoint = `${provider.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  let queueStartedAtMs: number | null = null;
  const ensureQueueStart = () => {
    if (queueStartedAtMs === null) queueStartedAtMs = Date.now();
    return queueStartedAtMs;
  };
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (provider.apiKey.trim()) {
    headers.Authorization = `Bearer ${provider.apiKey.trim()}`;
  }
  if (provider.id === 'openrouter') {
    headers['HTTP-Referer'] = 'https://www.openmi.space';
    headers['X-Title'] = 'Openmi Desktop';
  }

  let transientAttempt = 0;

  while (!callbacks.signal.aborted) {
    let text = '';
    let thinking = '';
    let finishReason = 'stop';
    let rawFinishReason: string | undefined;
    let stopDetail: string | undefined;
    let sawDone = false;
    let transientSseRetry = false;
    let promptTokens: number | undefined;
    let completionTokens: number | undefined;
    const pendingCalls = new Map<
      number,
      { id: string; hasRealId: boolean; name: string; argsText: string }
    >();

    const thinkParser = new ThinkTagStreamParser(
      (chunk) => {
        callbacks.onStatus?.(null);
        thinking += chunk;
        callbacks.onThinkingDelta(chunk);
      },
      (chunk) => {
        callbacks.onStatus?.(null);
        text += chunk;
        callbacks.onTextDelta(chunk);
      }
    );

    const finalizeToolCalls = (requireValidJson: boolean): { calls: LlmToolCall[]; hadCorrupt: boolean } => {
      const seenCallIds = new Set<string>();
      const calls: LlmToolCall[] = [];
      let hadCorrupt = false;
      let idx = 0;
      for (const tc of pendingCalls.values()) {
        if (!tc.name.trim()) continue;
        const parsed = parseToolArguments(tc.argsText);
        if (parsed.parseError) {
          if (requireValidJson) {
            hadCorrupt = true;
            continue;
          }
        }
        calls.push({
          id: deduplicateToolCallId(tc.id, seenCallIds, idx++),
          name: tc.name.trim(),
          arguments: parsed.arguments,
          ...(parsed.parseError ? { parseError: parsed.parseError } : {}),
        });
      }
      return { calls, hadCorrupt };
    };

    try {
      const res = await fetchWithHeadersTimeout(
        endpoint,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model,
            ...(opts.reasoningEffort !== 'auto' ? { reasoning_effort: opts.reasoningEffort } : {}),
            ...(opts.parallelToolCalls != null ? { parallel_tool_calls: opts.parallelToolCalls } : {}),
            messages,
            ...(tools.length > 0 ? { tools } : {}),
            stream: true,
          }),
        },
        opts.headersTimeoutMs,
        callbacks.signal
      );

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        const errJson = parseJsonSafe(errText);
        const errCode = extractErrorCode(errText) ?? `http_${res.status}`;
        if (
          isRetryableHttpStatus(res.status, errCode, errText) &&
          (opts.persistentRetry || transientAttempt < opts.maxTransientRetries)
        ) {
          transientAttempt++;
          const isRateLimit = res.status === 429;
          const waitSecs = computeRetryWaitSecs(
            transientAttempt,
            parseRetryAfterSec(res, errJson, errText),
            20,
            isRateLimit,
            opts.persistentRetry
          );
          const pos = estimateQueuePosition(null, waitSecs, transientAttempt);
          const reason = isRateLimit
            ? `${provider.name} rate limit`
            : res.status === 408 || res.status === 504 || res.status === 524
              ? `${provider.name} timed out`
              : `${provider.name} busy`;
          const queueWait = buildQueueWait({
            position: pos,
            waitSecs,
            tier: isRateLimit ? 'cooldown' : 'retrying',
            pool: errCode,
            reason,
            attempt: transientAttempt,
            startedAtMs: ensureQueueStart(),
            isEstimatedPosition: true,
          });
          callbacks.onStatus?.(
            `Est. Queue #${pos} · ${reason} (HTTP ${res.status}) · retrying in ${waitSecs}s…`,
            queueWait
          );
          await sleepAbortable(waitSecs * opts.retryDelayUnitMs, callbacks.signal);
          continue;
        }
        throw new LlmApiError(
          formatProviderHttpError(provider.name, res.status, errText),
          res.status,
          extractErrorCode(errText)
        );
      }

      await consumeSseLines(res, callbacks.signal, opts.idleTimeoutMs, (dataLine) => {
        if (dataLine === '[DONE]') {
          sawDone = true;
          return 'stop';
        }
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(dataLine) as Record<string, unknown>;
        } catch {
          return;
        }

        if (parsed.error && typeof parsed.error === 'object') {
          const errObj = parsed.error as Record<string, unknown>;
          const code =
            (typeof errObj.code === 'string' && errObj.code) ||
            (typeof errObj.type === 'string' && errObj.type) ||
            'stream_error';
          const message = sanitizeDesktopErrorMessage(String(errObj.message ?? code));
          if (isTransientSseError(code, message)) {
            if (text.length > 0 || thinking.length > 0 || pendingCalls.size > 0) {
              sawDone = true;
              finishReason = 'interrupted';
              stopDetail = `${provider.name} SSE error (${code}): ${message}`;
              return 'stop';
            }
            if (opts.persistentRetry || transientAttempt < opts.maxTransientRetries) {
              transientSseRetry = true;
              return 'stop';
            }
          }
          throw new LlmApiError(
            `${provider.name} stream error: ${message}`,
            typeof errObj.status === 'number' ? errObj.status : undefined,
            code
          );
        }

        const usage = parsed.usage as Record<string, unknown> | undefined;
        if (usage) {
          if (typeof usage.prompt_tokens === 'number') promptTokens = usage.prompt_tokens;
          if (typeof usage.completion_tokens === 'number') completionTokens = usage.completion_tokens;
        }

        const choices = Array.isArray(parsed.choices) ? (parsed.choices as Array<Record<string, unknown>>) : [];
        const choice0 = choices[0];
        if (typeof choice0?.finish_reason === 'string' && choice0.finish_reason.trim()) {
          rawFinishReason = choice0.finish_reason.trim();
          finishReason = rawFinishReason;
          sawDone = true;
        }
        const delta = (choice0?.delta ?? {}) as Record<string, unknown>;

        const reasoningChunk =
          typeof delta.reasoning_content === 'string' && delta.reasoning_content
            ? delta.reasoning_content
            : typeof delta.reasoning === 'string' && delta.reasoning
              ? delta.reasoning
              : null;
        if (reasoningChunk) {
          callbacks.onStatus?.(null);
          thinking += reasoningChunk;
          callbacks.onThinkingDelta(reasoningChunk);
        }
        if (typeof delta.content === 'string' && delta.content) {
          thinkParser.push(delta.content);
        }

        if (Array.isArray(delta.tool_calls)) {
          callbacks.onStatus?.(null);
          for (const tc of delta.tool_calls as Array<Record<string, unknown>>) {
            const incomingId = typeof tc.id === 'string' && tc.id.trim() ? tc.id.trim() : '';
            let slot: number;
            if (typeof tc.index === 'number' && Number.isFinite(tc.index)) {
              const atIndex = pendingCalls.get(tc.index);
              if (atIndex && incomingId && atIndex.hasRealId && atIndex.id !== incomingId) {
                // Provider reused index 0 for a distinct tool call id -> allocate a fresh slot
                slot = pendingCalls.size;
                while (pendingCalls.has(slot)) slot++;
              } else {
                slot = tc.index;
              }
            } else if (incomingId) {
              const matched = Array.from(pendingCalls.entries()).find(
                ([, entry]) => entry.hasRealId && entry.id === incomingId
              );
              slot = matched ? matched[0] : pendingCalls.size;
              while (!matched && pendingCalls.has(slot)) slot++;
            } else {
              slot = pendingCalls.size > 0 ? pendingCalls.size - 1 : 0;
            }

            const existing = pendingCalls.get(slot) ?? {
              id: incomingId || `call_${Date.now()}_${slot}`,
              hasRealId: Boolean(incomingId),
              name: '',
              argsText: '',
            };
            if (incomingId) {
              existing.id = incomingId;
              existing.hasRealId = true;
            }
            const fn = (tc.function ?? {}) as Record<string, unknown>;
            if (typeof fn.name === 'string' && fn.name) existing.name += fn.name;
            if (typeof fn.arguments === 'string' && fn.arguments) existing.argsText += fn.arguments;
            pendingCalls.set(slot, existing);
          }
        }
      });
    } catch (err) {
      thinkParser.flush();
      if (callbacks.signal.aborted) throw err;
      if (err instanceof LlmApiError) throw err;

      const errMsg = err instanceof Error ? err.message : String(err);
      const { calls } = finalizeToolCalls(true);
      if (calls.length > 0) {
        callbacks.onStatus?.(null);
        return {
          text,
          thinking,
          toolCalls: calls,
          finishReason: 'tool_calls',
          rawFinishReason,
          sawDone: false,
          stopDetail: `Stream ended after tool calls: ${errMsg}`,
          providerLabel: provider.name,
          hadThinking: thinking.length > 0,
          promptTokens,
          completionTokens,
        };
      }
      if (text.length > 0 || thinking.length > 0 || pendingCalls.size > 0) {
        callbacks.onStatus?.(null);
        return {
          text,
          thinking,
          toolCalls: [],
          finishReason: 'interrupted',
          rawFinishReason,
          sawDone: false,
          stopDetail: errMsg,
          providerLabel: provider.name,
          hadThinking: thinking.length > 0,
          promptTokens,
          completionTokens,
        };
      }
      if (opts.persistentRetry || transientAttempt < opts.maxTransientRetries) {
        transientAttempt++;
        const waitSecs = computeRetryWaitSecs(transientAttempt, null, 15, false, opts.persistentRetry);
        const pos = estimateQueuePosition(null, waitSecs, transientAttempt);
        const reason = err instanceof StreamIdleTimeoutError ? `${provider.name} timed out` : `${provider.name} reconnecting`;
        const queueWait = buildQueueWait({
          position: pos,
          waitSecs,
          tier: 'retrying',
          pool: err instanceof StreamIdleTimeoutError ? 'idle_timeout' : 'network_retry',
          reason,
          attempt: transientAttempt,
          startedAtMs: ensureQueueStart(),
          isEstimatedPosition: true,
        });
        callbacks.onStatus?.(
          `Est. Queue #${pos} · ${reason} · retrying in ${waitSecs}s…`,
          queueWait
        );
        await sleepAbortable(waitSecs * opts.retryDelayUnitMs, callbacks.signal);
        continue;
      }
      throw err;
    }

    thinkParser.flush();

    if (transientSseRetry) {
      transientAttempt++;
      const waitSecs = computeRetryWaitSecs(transientAttempt, null, 15, false, opts.persistentRetry);
      const pos = estimateQueuePosition(null, waitSecs, transientAttempt);
      const queueWait = buildQueueWait({
        position: pos,
        waitSecs,
        tier: 'retrying',
        pool: 'sse_retry',
        reason: `${provider.name} stream interrupted`,
        attempt: transientAttempt,
        startedAtMs: ensureQueueStart(),
        isEstimatedPosition: true,
      });
      callbacks.onStatus?.(
        `Est. Queue #${pos} · ${provider.name} stream interrupted · retrying in ${waitSecs}s…`,
        queueWait
      );
      await sleepAbortable(waitSecs * opts.retryDelayUnitMs, callbacks.signal);
      continue;
    }

    const requireValidJson = !sawDone || finishReason === 'length';
    const { calls: toolCalls, hadCorrupt } = finalizeToolCalls(requireValidJson);

    if (!sawDone && !callbacks.signal.aborted) {
      if (toolCalls.length > 0) {
        finishReason = 'tool_calls';
      } else if (text.length > 0 || thinking.length > 0 || hadCorrupt) {
        finishReason = 'interrupted';
        stopDetail =
          stopDetail ??
          (hadCorrupt
            ? 'Stream closed with truncated tool call JSON'
            : 'Stream closed before [DONE] / finish_reason');
      } else if (opts.persistentRetry || transientAttempt < opts.maxTransientRetries) {
        transientAttempt++;
        const waitSecs = computeRetryWaitSecs(transientAttempt, null, 15, false, opts.persistentRetry);
        const pos = estimateQueuePosition(null, waitSecs, transientAttempt);
        const queueWait = buildQueueWait({
          position: pos,
          waitSecs,
          tier: 'retrying',
          pool: 'stream_truncated',
          reason: `${provider.name} closed stream early`,
          attempt: transientAttempt,
          startedAtMs: ensureQueueStart(),
          isEstimatedPosition: true,
        });
        callbacks.onStatus?.(
          `Est. Queue #${pos} · ${provider.name} closed stream early · retrying in ${waitSecs}s…`,
          queueWait
        );
        await sleepAbortable(waitSecs * opts.retryDelayUnitMs, callbacks.signal);
        continue;
      } else {
        throw new LlmApiError(
          `${provider.name} closed the stream before finishing its response. Please try again.`,
          502,
          'stream_truncated'
        );
      }
    } else if (hadCorrupt && toolCalls.length === 0 && finishReason !== 'length') {
      finishReason = 'interrupted';
      stopDetail = stopDetail ?? 'Tool call arguments JSON was truncated or malformed';
    }

    callbacks.onStatus?.(null);
    return {
      text,
      thinking,
      toolCalls,
      finishReason,
      rawFinishReason,
      sawDone,
      stopDetail,
      providerLabel: provider.name,
      hadThinking: thinking.length > 0,
      promptTokens,
      completionTokens,
    };
  }

  throw new DOMException('Aborted', 'AbortError');
}

function toAnthropicContentBlocks(content: string | LlmContentPart[]): Array<Record<string, unknown>> {
  if (typeof content === 'string') {
    return content ? [{ type: 'text', text: content }] : [];
  }
  const blocks: Array<Record<string, unknown>> = [];
  for (const part of content) {
    if (part.type === 'text') {
      if (part.text) blocks.push({ type: 'text', text: part.text });
    } else if (part.type === 'image_url') {
      const m = part.image_url.url.match(/^data:([^;]+);base64,(.+)$/);
      if (m) {
        blocks.push({
          type: 'image',
          source: { type: 'base64', media_type: m[1], data: m[2] },
        });
      } else {
        blocks.push({ type: 'text', text: `[Image URL: ${part.image_url.url}]` });
      }
    }
  }
  return blocks;
}

export function buildAnthropicMessages(
  messages: Array<LlmMessage | MultimodalLlmMessage>
): Array<Record<string, unknown>> {
  const anthropicMessages: Array<Record<string, unknown>> = [];

  const pushUserBlock = (block: Record<string, unknown>) => {
    const prev = anthropicMessages[anthropicMessages.length - 1];
    if (prev && prev.role === 'user') {
      const prevContent = prev.content;
      if (Array.isArray(prevContent)) {
        prevContent.push(block);
      } else if (typeof prevContent === 'string') {
        prev.content = prevContent ? [{ type: 'text', text: prevContent }, block] : [block];
      }
      return;
    }
    anthropicMessages.push({ role: 'user', content: [block] });
  };

  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'tool') {
      pushUserBlock({
        type: 'tool_result',
        tool_use_id: m.tool_call_id ?? 'tool_0',
        content: typeof m.content === 'string' ? m.content : toAnthropicContentBlocks(m.content),
      });
    } else if (m.role === 'assistant' && m.tool_calls?.length) {
      const blocks: Array<Record<string, unknown>> = toAnthropicContentBlocks(m.content);
      for (const tc of m.tool_calls) {
        blocks.push({
          type: 'tool_use',
          id: tc.id,
          name: tc.function.name,
          input: safeJsonObject(tc.function.arguments),
        });
      }
      anthropicMessages.push({ role: 'assistant', content: blocks });
    } else if (m.role === 'user') {
      const prev = anthropicMessages[anthropicMessages.length - 1];
      if (typeof m.content === 'string') {
        if (prev && prev.role === 'user') {
          pushUserBlock({ type: 'text', text: m.content });
        } else {
          anthropicMessages.push({ role: 'user', content: m.content });
        }
      } else {
        for (const blk of toAnthropicContentBlocks(m.content)) {
          pushUserBlock(blk);
        }
      }
    } else {
      anthropicMessages.push({
        role: m.role,
        content: typeof m.content === 'string' ? m.content : toAnthropicContentBlocks(m.content),
      });
    }
  }

  if (anthropicMessages.length > 0 && anthropicMessages[0].role !== 'user') {
    anthropicMessages.unshift({ role: 'user', content: 'Continue the task.' });
  }

  return anthropicMessages;
}

async function streamAnthropic(
  provider: ByokProviderConfig,
  model: string,
  messages: Array<LlmMessage | MultimodalLlmMessage>,
  tools: ToolDefinition[],
  callbacks: StreamCallbacks,
  opts: {
    reasoningEffort: ReasoningEffort;
    idleTimeoutMs: number;
    headersTimeoutMs: number;
    retryDelayUnitMs: number;
    maxTransientRetries: number;
    persistentRetry: boolean;
    maxOutputTokens?: number;
  }
): Promise<StreamTurnResult> {
  const endpoint = `${provider.baseUrl.replace(/\/+$/, '')}/messages`;
  let queueStartedAtMs: number | null = null;
  const ensureQueueStart = () => {
    if (queueStartedAtMs === null) queueStartedAtMs = Date.now();
    return queueStartedAtMs;
  };
  const systemMsg = messages
    .filter((m) => m.role === 'system')
    .map((m) =>
      typeof m.content === 'string'
        ? m.content
        : m.content
            .filter((p) => p.type === 'text')
            .map((p) => (p as { type: 'text'; text: string }).text)
            .join('\n')
    )
    .join('\n\n');

  const anthropicMessages = buildAnthropicMessages(messages);
  const anthropicTools = tools.map((t: ToolDefinition) => ({
    name: t.function.name,
    description: t.function.description,
    input_schema: t.function.parameters,
  }));
  const thinkingBudgetTokens =
    opts.reasoningEffort === 'low'
      ? 2048
      : opts.reasoningEffort === 'medium'
        ? 6144
        : opts.reasoningEffort === 'high'
          ? 16384
          : null;
  const baseMaxOut =
    opts.maxOutputTokens && opts.maxOutputTokens > 0
      ? Math.min(opts.maxOutputTokens, 64_000)
      : 16_384;
  const maxTokens = thinkingBudgetTokens ? Math.max(baseMaxOut, thinkingBudgetTokens + 8192) : baseMaxOut;

  let transientAttempt = 0;

  while (!callbacks.signal.aborted) {
    let text = '';
    let thinking = '';
    let finishReason = 'stop';
    let rawFinishReason: string | undefined;
    let stopDetail: string | undefined;
    let sawDone = false;
    let transientSseRetry = false;
    let promptTokens: number | undefined;
    let completionTokens: number | undefined;
    const blocks = new Map<number, { type: string; id: string; name: string; argsText: string }>();

    const finalizeToolCalls = (requireValidJson: boolean): { calls: LlmToolCall[]; hadCorrupt: boolean } => {
      const seenCallIds = new Set<string>();
      const calls: LlmToolCall[] = [];
      let hadCorrupt = false;
      let idx = 0;
      for (const b of blocks.values()) {
        if (b.type !== 'tool_use' || !b.name.trim()) continue;
        const parsed = parseToolArguments(b.argsText);
        if (parsed.parseError && requireValidJson) {
          hadCorrupt = true;
          continue;
        }
        calls.push({
          id: deduplicateToolCallId(b.id, seenCallIds, idx++),
          name: b.name.trim(),
          arguments: parsed.arguments,
          ...(parsed.parseError ? { parseError: parsed.parseError } : {}),
        });
      }
      return { calls, hadCorrupt };
    };

    try {
      const res = await fetchWithHeadersTimeout(
        endpoint,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': provider.apiKey.trim(),
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model,
            max_tokens: maxTokens,
            system: systemMsg || undefined,
            ...(thinkingBudgetTokens
              ? { thinking: { type: 'enabled', budget_tokens: thinkingBudgetTokens } }
              : {}),
            messages: anthropicMessages,
            ...(anthropicTools.length > 0 ? { tools: anthropicTools } : {}),
            stream: true,
          }),
        },
        opts.headersTimeoutMs,
        callbacks.signal
      );

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        const errJson = parseJsonSafe(errText);
        const errCode = extractErrorCode(errText) ?? `http_${res.status}`;
        if (
          isRetryableHttpStatus(res.status, errCode, errText) &&
          (opts.persistentRetry || transientAttempt < opts.maxTransientRetries)
        ) {
          transientAttempt++;
          const isRateLimit = res.status === 429;
          const waitSecs = computeRetryWaitSecs(
            transientAttempt,
            parseRetryAfterSec(res, errJson, errText),
            20,
            isRateLimit,
            opts.persistentRetry
          );
          const pos = estimateQueuePosition(null, waitSecs, transientAttempt);
          const reason = isRateLimit
            ? 'Anthropic rate limit'
            : res.status === 408 || res.status === 504 || res.status === 524
              ? 'Anthropic timed out'
              : 'Anthropic busy';
          const queueWait = buildQueueWait({
            position: pos,
            waitSecs,
            tier: isRateLimit ? 'cooldown' : 'retrying',
            pool: errCode,
            reason,
            attempt: transientAttempt,
            startedAtMs: ensureQueueStart(),
            isEstimatedPosition: true,
          });
          callbacks.onStatus?.(
            `Est. Queue #${pos} · ${reason} (HTTP ${res.status}) · retrying in ${waitSecs}s…`,
            queueWait
          );
          await sleepAbortable(waitSecs * opts.retryDelayUnitMs, callbacks.signal);
          continue;
        }
        throw new LlmApiError(
          formatProviderHttpError('Anthropic', res.status, errText),
          res.status,
          extractErrorCode(errText)
        );
      }

      await consumeSseLines(res, callbacks.signal, opts.idleTimeoutMs, (dataLine) => {
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(dataLine) as Record<string, unknown>;
        } catch {
          return;
        }

        const type = String(parsed.type ?? '');
        if (type === 'error') {
          const errObj = (parsed.error && typeof parsed.error === 'object'
            ? (parsed.error as Record<string, unknown>)
            : parsed) as Record<string, unknown>;
          const code =
            (typeof errObj.type === 'string' && errObj.type) ||
            (typeof errObj.code === 'string' && errObj.code) ||
            'stream_error';
          const message = sanitizeDesktopErrorMessage(String(errObj.message ?? code));
          if (isTransientSseError(code, message)) {
            if (text.length > 0 || thinking.length > 0 || blocks.size > 0) {
              sawDone = true;
              finishReason = 'interrupted';
              stopDetail = `Anthropic SSE error (${code}): ${message}`;
              return 'stop';
            }
            if (opts.persistentRetry || transientAttempt < opts.maxTransientRetries) {
              transientSseRetry = true;
              return 'stop';
            }
          }
          throw new LlmApiError(`Anthropic stream error: ${message}`, undefined, code);
        } else if (type === 'message_start') {
          const message = parsed.message as Record<string, unknown> | undefined;
          const usage = message?.usage as Record<string, unknown> | undefined;
          if (typeof usage?.input_tokens === 'number') promptTokens = usage.input_tokens;
        } else if (type === 'message_delta') {
          const delta = (parsed.delta ?? {}) as Record<string, unknown>;
          if (delta.stop_reason === 'max_tokens') {
            rawFinishReason = 'max_tokens';
            finishReason = 'length';
            sawDone = true;
          } else if (typeof delta.stop_reason === 'string' && delta.stop_reason.trim()) {
            rawFinishReason = delta.stop_reason.trim();
            finishReason = rawFinishReason;
            sawDone = true;
          }
          const usage = parsed.usage as Record<string, unknown> | undefined;
          if (typeof usage?.output_tokens === 'number') completionTokens = usage.output_tokens;
        } else if (type === 'message_stop') {
          sawDone = true;
          return 'stop';
        } else if (type === 'content_block_start') {
          callbacks.onStatus?.(null);
          const idx = Number(parsed.index ?? 0);
          const cb = (parsed.content_block ?? {}) as Record<string, unknown>;
          blocks.set(idx, {
            type: String(cb.type ?? ''),
            id: String(cb.id ?? `call_${Date.now()}_${idx}`),
            name: String(cb.name ?? ''),
            argsText: '',
          });
        } else if (type === 'content_block_delta') {
          const idx = Number(parsed.index ?? 0);
          const delta = (parsed.delta ?? {}) as Record<string, unknown>;
          const dt = String(delta.type ?? '');
          if (dt === 'thinking_delta' && typeof delta.thinking === 'string') {
            callbacks.onStatus?.(null);
            thinking += delta.thinking;
            callbacks.onThinkingDelta(delta.thinking);
          } else if (dt === 'text_delta' && typeof delta.text === 'string') {
            callbacks.onStatus?.(null);
            text += delta.text;
            callbacks.onTextDelta(delta.text);
          } else if (dt === 'input_json_delta' && typeof delta.partial_json === 'string') {
            const block = blocks.get(idx);
            if (block) block.argsText += delta.partial_json;
          }
        }
      });
    } catch (err) {
      if (callbacks.signal.aborted) throw err;
      if (err instanceof LlmApiError) throw err;

      const errMsg = err instanceof Error ? err.message : String(err);
      const { calls } = finalizeToolCalls(true);
      if (calls.length > 0) {
        callbacks.onStatus?.(null);
        return {
          text,
          thinking,
          toolCalls: calls,
          finishReason: 'tool_calls',
          rawFinishReason,
          sawDone: false,
          stopDetail: `Stream ended after tool calls: ${errMsg}`,
          providerLabel: 'Anthropic',
          hadThinking: thinking.length > 0,
          promptTokens,
          completionTokens,
        };
      }
      if (text.length > 0 || thinking.length > 0 || blocks.size > 0) {
        callbacks.onStatus?.(null);
        return {
          text,
          thinking,
          toolCalls: [],
          finishReason: 'interrupted',
          rawFinishReason,
          sawDone: false,
          stopDetail: errMsg,
          providerLabel: 'Anthropic',
          hadThinking: thinking.length > 0,
          promptTokens,
          completionTokens,
        };
      }
      if (opts.persistentRetry || transientAttempt < opts.maxTransientRetries) {
        transientAttempt++;
        const waitSecs = computeRetryWaitSecs(transientAttempt, null, 15, false, opts.persistentRetry);
        const pos = estimateQueuePosition(null, waitSecs, transientAttempt);
        const reason = err instanceof StreamIdleTimeoutError ? 'Anthropic timed out' : 'Anthropic reconnecting';
        const queueWait = buildQueueWait({
          position: pos,
          waitSecs,
          tier: 'retrying',
          pool: err instanceof StreamIdleTimeoutError ? 'idle_timeout' : 'network_retry',
          reason,
          attempt: transientAttempt,
          startedAtMs: ensureQueueStart(),
          isEstimatedPosition: true,
        });
        callbacks.onStatus?.(
          `Est. Queue #${pos} · ${reason} · retrying in ${waitSecs}s…`,
          queueWait
        );
        await sleepAbortable(waitSecs * opts.retryDelayUnitMs, callbacks.signal);
        continue;
      }
      throw err;
    }

    if (transientSseRetry) {
      transientAttempt++;
      const waitSecs = computeRetryWaitSecs(transientAttempt, null, 15, false, opts.persistentRetry);
      const pos = estimateQueuePosition(null, waitSecs, transientAttempt);
      const queueWait = buildQueueWait({
        position: pos,
        waitSecs,
        tier: 'retrying',
        pool: 'sse_retry',
        reason: 'Anthropic stream interrupted',
        attempt: transientAttempt,
        startedAtMs: ensureQueueStart(),
        isEstimatedPosition: true,
      });
      callbacks.onStatus?.(
        `Est. Queue #${pos} · Anthropic stream interrupted · retrying in ${waitSecs}s…`,
        queueWait
      );
      await sleepAbortable(waitSecs * opts.retryDelayUnitMs, callbacks.signal);
      continue;
    }

    const requireValidJson = !sawDone || finishReason === 'length';
    const { calls: toolCalls, hadCorrupt } = finalizeToolCalls(requireValidJson);

    if (!sawDone && !callbacks.signal.aborted) {
      if (toolCalls.length > 0) {
        finishReason = 'tool_calls';
      } else if (text.length > 0 || thinking.length > 0 || hadCorrupt) {
        finishReason = 'interrupted';
        stopDetail =
          stopDetail ??
          (hadCorrupt
            ? 'Stream closed with truncated tool input JSON'
            : 'Stream closed before message_stop / stop_reason');
      } else if (opts.persistentRetry || transientAttempt < opts.maxTransientRetries) {
        transientAttempt++;
        const waitSecs = computeRetryWaitSecs(transientAttempt, null, 15, false, opts.persistentRetry);
        const pos = estimateQueuePosition(null, waitSecs, transientAttempt);
        const queueWait = buildQueueWait({
          position: pos,
          waitSecs,
          tier: 'retrying',
          pool: 'stream_truncated',
          reason: 'Anthropic closed stream early',
          attempt: transientAttempt,
          startedAtMs: ensureQueueStart(),
          isEstimatedPosition: true,
        });
        callbacks.onStatus?.(
          `Est. Queue #${pos} · Anthropic closed stream early · retrying in ${waitSecs}s…`,
          queueWait
        );
        await sleepAbortable(waitSecs * opts.retryDelayUnitMs, callbacks.signal);
        continue;
      } else {
        throw new LlmApiError(
          'Anthropic closed the stream before finishing its response. Please try again.',
          502,
          'stream_truncated'
        );
      }
    } else if (hadCorrupt && toolCalls.length === 0 && finishReason !== 'length') {
      finishReason = 'interrupted';
      stopDetail = stopDetail ?? 'Tool input JSON was truncated or malformed';
    }

    callbacks.onStatus?.(null);
    return {
      text,
      thinking,
      toolCalls,
      finishReason,
      rawFinishReason,
      sawDone,
      stopDetail,
      providerLabel: 'Anthropic',
      hadThinking: thinking.length > 0,
      promptTokens,
      completionTokens,
    };
  }

  throw new DOMException('Aborted', 'AbortError');
}

type StreamReadResult = Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>['read']>>;

async function readWithIdleTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  idleTimeoutMs: number,
  signal: AbortSignal
): Promise<StreamReadResult> {
  if (idleTimeoutMs <= 0) return reader.read();

  let timer: ReturnType<typeof setTimeout> | null = null;
  let onAbort: (() => void) | null = null;

  try {
    return await new Promise<StreamReadResult>((resolve, reject) => {
      timer = setTimeout(() => {
        void reader.cancel().catch(() => {});
        reject(new StreamIdleTimeoutError(idleTimeoutMs));
      }, idleTimeoutMs);

      onAbort = () => {
        if (timer) clearTimeout(timer);
        void reader.cancel().catch(() => {});
        reject(new DOMException('Aborted', 'AbortError'));
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });

      reader.read().then(resolve, reject);
    });
  } finally {
    if (timer) clearTimeout(timer);
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

async function consumeSseLines(
  res: Response,
  signal: AbortSignal,
  idleTimeoutMs: number,
  onData: (data: string) => 'stop' | void
): Promise<void> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let stopped = false;

  const processLine = (line: string): boolean => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(':')) return false;
    if (trimmed.startsWith('data:')) {
      const payload = trimmed.slice(5).trim();
      if (payload) {
        if (onData(payload) === 'stop') {
          stopped = true;
          return true;
        }
      }
    }
    return false;
  };

  try {
    while (!stopped) {
      if (signal.aborted) break;
      const { value, done } = await readWithIdleTimeout(reader, idleTimeoutMs, signal);
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (processLine(line)) break;
      }
    }
    if (!stopped && !signal.aborted) {
      buffer += decoder.decode();
      if (buffer.trim()) {
        for (const line of buffer.split(/\r?\n/)) {
          if (processLine(line)) break;
        }
      }
    }
  } finally {
    if (stopped || signal.aborted) {
      await reader.cancel().catch(() => {});
    }
    reader.releaseLock();
  }
}

/**
 * Streaming parser that splits inline <think>...</think> or <thinking>...</thinking>
 * tags out of text deltas and routes them to the thinking callback, even when tags
 * span multiple SSE chunk boundaries.
 */
class ThinkTagStreamParser {
  private inThink = false;
  private closeTag = '</think>';
  private pending = '';
  private trimLeadingNewlines = false;

  constructor(
    private readonly onThink: (chunk: string) => void,
    private readonly onText: (chunk: string) => void
  ) {}

  push(chunk: string): void {
    if (!chunk) return;
    this.pending += chunk;
    this.drain(false);
  }

  flush(): void {
    this.drain(true);
  }

  private emitText(chunk: string): void {
    if (!chunk) return;
    if (this.trimLeadingNewlines) {
      const stripped = chunk.replace(/^\s*\n+/, '');
      if (!stripped) return;
      this.trimLeadingNewlines = false;
      this.onText(stripped);
      return;
    }
    this.onText(chunk);
  }

  private drain(isFinal: boolean): void {
    const openTags = ['<think>', '<thinking>'];
    const maxOpenLen = 10; // '<thinking>'.length

    while (this.pending.length > 0) {
      if (!this.inThink) {
        let bestIdx = -1;
        let matchedTag = '';
        for (const tag of openTags) {
          const idx = this.pending.indexOf(tag);
          if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) {
            bestIdx = idx;
            matchedTag = tag;
          }
        }

        if (bestIdx !== -1) {
          if (bestIdx > 0) {
            this.emitText(this.pending.slice(0, bestIdx));
          }
          this.pending = this.pending.slice(bestIdx + matchedTag.length);
          this.inThink = true;
          this.closeTag = matchedTag === '<thinking>' ? '</thinking>' : '</think>';
          continue;
        }

        if (isFinal) {
          this.emitText(this.pending);
          this.pending = '';
          return;
        }

        const safeLen = Math.max(0, this.pending.length - (maxOpenLen - 1));
        if (safeLen > 0) {
          const lastLt = this.pending.indexOf('<', safeLen);
          const emitLen = lastLt === -1 ? this.pending.length : lastLt;
          if (emitLen > 0) {
            this.emitText(this.pending.slice(0, emitLen));
            this.pending = this.pending.slice(emitLen);
          }
        }
        return;
      } else {
        const closeIdx = this.pending.indexOf(this.closeTag);
        if (closeIdx !== -1) {
          if (closeIdx > 0) {
            this.onThink(this.pending.slice(0, closeIdx));
          }
          this.pending = this.pending.slice(closeIdx + this.closeTag.length);
          this.inThink = false;
          this.trimLeadingNewlines = true;
          continue;
        }

        if (isFinal) {
          this.onThink(this.pending);
          this.pending = '';
          return;
        }

        const holdLen = this.closeTag.length - 1;
        if (this.pending.length > holdLen) {
          const emitLen = this.pending.length - holdLen;
          this.onThink(this.pending.slice(0, emitLen));
          this.pending = this.pending.slice(emitLen);
        }
        return;
      }
    }
  }
}

function safeJsonObject(text: string): Record<string, unknown> {
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function extractErrorCode(errText: string): string | undefined {
  if (!errText.trim()) return undefined;
  try {
    const parsed = JSON.parse(errText) as Record<string, unknown>;
    const errObj = parsed.error as Record<string, unknown> | undefined;
    if (typeof errObj?.code === 'string') return errObj.code;
    if (typeof errObj?.type === 'string') return errObj.type;
    if (typeof parsed.code === 'string') return parsed.code;
  } catch {
    // Not JSON
  }
  return undefined;
}

