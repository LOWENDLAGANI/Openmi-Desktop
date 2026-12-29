export const OPENMI_WEBSITE_URL = 'https://www.openmi.space';
export const OPENMI_DOWNLOAD_URL = 'https://www.openmi.space/download';

const PRICE_PATTERN =
  /(?:\b(?:RM|MYR|USD|EUR|GBP|SGD|AUD|CAD|JPY|IDR|PHP|THB|VND|INR)\s*\d+(?:[.,]\d{1,2})?|\bUS\$\s*\d+(?:[.,]\d{1,2})?|(?<![A-Za-z0-9_])[$€£¥]\s*\d+(?:[.,]\d{1,2})?)(?:\s*(?:\/|\s+per\s+)(?:mo(?:nth)?|yr|year|week|day|token|1k|1m|m\b|k\b))?/gi;

const BILLING_OR_PLAN_HINT =
  /\b(credit|credits|quota|balance|top[\s-]?up|upgrade|plan|pro\b|ultra\b|paid\b|tier|subscrib|billing|payment|free pool|daily limit|usage limit|starter)\b/i;

const PLAN_ONLY_CODES = new Set([
  'plan_required',
  'paid_only',
  'ultra_only',
  'plan_limit',
  'tier_required',
  'upgrade_required',
  'subscription_required',
  'pro_required',
]);

const CREDIT_OR_QUOTA_CODES = new Set([
  'insufficient_credits',
  'out_of_credits',
  'credits_exhausted',
  'no_credits',
  'quota_exceeded',
  'payment_required',
  'billing_limit_reached',
]);

/**
 * Strips Electron's IPC wrapper prefix (`Error invoking remote method '...': Error: ...`).
 */
export function stripElectronIpcPrefix(raw: string): string {
  let msg = raw.trim();
  msg = msg.replace(/^Error invoking remote method '[^']+':\s*/i, '');
  msg = msg.replace(/^(?:Error|LlmApiError|TypeError):\s*/i, '');
  return msg.trim();
}

/**
 * Extracts a human-readable message from raw JSON error payloads when present.
 */
export function extractJsonErrorMessage(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (parsed.error && typeof parsed.error === 'object') {
      const errObj = parsed.error as Record<string, unknown>;
      if (typeof errObj.message === 'string' && errObj.message.trim()) {
        return errObj.message.trim();
      }
      if (typeof errObj.msg === 'string' && errObj.msg.trim()) {
        return errObj.msg.trim();
      }
    }
    if (typeof parsed.message === 'string' && parsed.message.trim()) {
      return parsed.message.trim();
    }
    if (typeof parsed.msg === 'string' && parsed.msg.trim()) {
      return parsed.msg.trim();
    }
    if (typeof parsed.error_description === 'string' && parsed.error_description.trim()) {
      return parsed.error_description.trim();
    }
    if (typeof parsed.detail === 'string' && parsed.detail.trim()) {
      return parsed.detail.trim();
    }
    if (typeof parsed.error === 'string' && parsed.error.trim()) {
      return parsed.error.trim();
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Detects whether a message reveals a price / currency amount.
 */
export function containsPriceMention(text: string): boolean {
  PRICE_PATTERN.lastIndex = 0;
  return PRICE_PATTERN.test(text);
}

/**
 * Removes price/currency disclosures from error messages and directs users to openmi.space instead.
 */
export function stripPriceMentions(text: string): string {
  if (!containsPriceMention(text)) return text;

  let cleaned = text
    // Remove parenthetical price clauses like "(RM19/mo)" or "(starting at $10/month)"
    .replace(
      /\(\s*(?:(?:from|starting at|only|just|for|at)\s+)?(?:(?:RM|MYR|USD|EUR|GBP|SGD|AUD|CAD|US\$)\s*\d+(?:[.,]\d{1,2})?|[$€£¥]\s*\d+(?:[.,]\d{1,2})?)(?:\s*(?:\/|\s+per\s+)(?:mo(?:nth)?|yr|year|week|day|token|1k|1m|m|k))?[^)]*\)/gi,
      ''
    )
    // Remove lead-in phrases + prices like "starting at RM10/mo", "for only $9.99/month", "from RM 20"
    .replace(
      /\b(?:starting\s+(?:at|from)|for\s+(?:only|just)|only|just|from|for|at)\s+(?:(?:RM|MYR|USD|EUR|GBP|SGD|AUD|CAD|US\$)\s*\d+(?:[.,]\d{1,2})?|[$€£¥]\s*\d+(?:[.,]\d{1,2})?)(?:\s*(?:\/|\s+per\s+)(?:mo(?:nth)?|yr|year|week|day|token|1k|1m|m|k))?/gi,
      ''
    )
    // Remove any remaining bare currency/price tokens
    .replace(PRICE_PATTERN, '')
    .replace(/\s+([.,;!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .replace(/:\s*\./g, '.')
    .trim();

  // Replace /pay URLs with the main website URL
  cleaned = cleaned.replace(/https?:\/\/(?:www\.)?openmi\.space\/pay\b[^\s)]*/gi, OPENMI_WEBSITE_URL);

  if (!cleaned || cleaned.length < 12) {
    return `Please visit ${OPENMI_WEBSITE_URL} to view plans and manage your account.`;
  }

  if (BILLING_OR_PLAN_HINT.test(cleaned) && !/openmi\.space/i.test(cleaned)) {
    const suffix = cleaned.endsWith('.') || cleaned.endsWith('!') ? '' : '.';
    cleaned = `${cleaned}${suffix} Visit ${OPENMI_WEBSITE_URL} for details.`;
  }

  return cleaned;
}

/**
 * Rewrites CLI-specific instructions and references so Openmi Desktop never shows
 * terminal/CLI commands like `openmi login`, `openmi upgrade`, `/compact`, or "Openmi CLI".
 */
export function rewriteCliReferencesForDesktop(text: string): string {
  let msg = text;

  // Replace CLI login instructions
  msg = msg.replace(
    /(?:Please\s+)?[Rr]un\s+[`'"]?openmi\s+(?:auth\s+)?login[`'"]?(?:\s+in\s+your\s+terminal)?(?:\s+to\s+sign\s+in(?:\s+again)?)?\.?/g,
    'Open Settings → Openmi Cloud to sign in.'
  );
  msg = msg.replace(
    /[`'"]?openmi\s+(?:auth\s+)?login[`'"]?/gi,
    'Settings → Openmi Cloud'
  );

  // Replace CLI upgrade/update instructions
  msg = msg.replace(
    /(?:Please\s+)?[Rr]un\s+[`'"]?openmi\s+(?:upgrade|update)[`'"]?(?:\s+or\s+download\s+the\s+latest\s+version(?:\s+at\s+\S+)?)?\.?/gi,
    `Use the in-app updater or download the latest version from ${OPENMI_DOWNLOAD_URL}.`
  );
  msg = msg.replace(
    /[`'"]?openmi\s+(?:upgrade|update)[`'"]?/gi,
    'the in-app updater'
  );

  // Replace other `openmi <cmd>` CLI invocations
  msg = msg.replace(
    /(?:Please\s+)?[Rr]un\s+[`'"]?openmi\s+(?:logout|whoami|config|models?|credits|pay|doctor|auth)[a-z0-9\s-]*[`'"]?\.?/gi,
    'Check Settings in Openmi Desktop.'
  );

  // Replace CLI slash commands that don't exist in Desktop
  msg = msg.replace(
    /(?:Please\s+)?[Rr]un\s+[`'"]?\/compact[`'"]?(?:\s+or\s+remove\s+large\s+attachments)?\.?/gi,
    'Start a new thread to reduce context size.'
  );
  msg = msg.replace(/[`'"]?\/compact[`'"]?/gi, 'starting a new thread');
  msg = msg.replace(
    /(?:Please\s+)?[Rr]un\s+[`'"]?\/login[`'"]?\.?/gi,
    'Open Settings → Openmi Cloud to sign in.'
  );
  msg = msg.replace(
    /(?:Please\s+)?[Rr]un\s+[`'"]?\/(?:upgrade|pay|billing)[`'"]?\.?/gi,
    `Visit ${OPENMI_WEBSITE_URL}.`
  );
  msg = msg.replace(
    /(?:Please\s+)?[Rr]un\s+[`'"]?\/model[`'"]?\.?/gi,
    'Switch models using the model selector.'
  );

  // Replace CLI config file path hints
  msg = msg.replace(/\s*\(~\/\.openmi\/config\.toml\)/gi, ' → Local BYOK');
  msg = msg.replace(/~\/\.openmi\/config\.toml/gi, 'Settings → Local BYOK');

  // Replace "Openmi CLI" / "Openmi-cli" / "Openmi CLI v..." with "Openmi Desktop"
  msg = msg.replace(/\bOpenmi[\s-]CLI\b/gi, 'Openmi Desktop');
  msg = msg.replace(/\bYour\s+CLI\s+version\b/gi, 'Your Openmi Desktop version');
  msg = msg.replace(/\bin\s+your\s+terminal\b/gi, 'in Openmi Desktop');

  // Replace /pay URLs in error prose with the main website URL
  msg = msg.replace(/https?:\/\/(?:www\.)?openmi\.space\/pay\b[^\s)]*/gi, OPENMI_WEBSITE_URL);

  // Normalize repeated spaces / punctuation
  msg = msg.replace(/\.\s*\./g, '.').replace(/\s{2,}/g, ' ').trim();
  return msg;
}

/**
 * Sanitizes any error string before it is shown in Openmi Desktop.
 * - Unwraps Electron IPC prefixes and raw JSON payloads
 * - Rewrites CLI-only instructions into Desktop instructions
 * - Removes any price / currency mentions and directs to openmi.space
 */
export function sanitizeDesktopErrorMessage(raw: string): string {
  let msg = stripElectronIpcPrefix(raw);
  const extracted = extractJsonErrorMessage(msg);
  if (extracted) {
    msg = extracted;
  }

  // Friendly network failure messages
  if (/^(?:fetch failed|failed to fetch|networkerror|load failed)$/i.test(msg)) {
    return 'Could not connect to the server. Check your internet connection and try again.';
  }
  if (/\b(?:ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET)\b/i.test(msg) && msg.length < 180) {
    return 'Network connection error. Check your internet connection or provider URL and try again.';
  }

  msg = rewriteCliReferencesForDesktop(msg);
  msg = stripPriceMentions(msg);
  return msg;
}

export interface CloudErrorInput {
  status?: number;
  code?: string;
  message?: string;
}

function isContextLengthText(code: string, message: string): boolean {
  const combined = `${code} ${message}`.toLowerCase();
  return (
    combined.includes('context_length') ||
    combined.includes('maximum context') ||
    combined.includes('too many tokens') ||
    combined.includes('prompt is too long') ||
    combined.includes('token limit exceeded')
  );
}

/**
 * Formats an Openmi Cloud HTTP or SSE error into a clean, Desktop-appropriate message
 * that never leaks CLI instructions or prices.
 */
export function formatCloudError(input: CloudErrorInput): string {
  const status = input.status;
  const normCode = (input.code ?? '').trim().toLowerCase();
  const rawMessage = (input.message ?? '').trim();
  const parsedMessage = extractJsonErrorMessage(rawMessage) ?? rawMessage;
  const lowerMsg = parsedMessage.toLowerCase();

  const isUpstream = normCode === 'upstream_error' || normCode === 'byok_upstream_error';

  // Preserve context-length phrasing so engine compaction still detects it,
  // while remaining clean and Desktop-appropriate if shown to the user.
  if (isContextLengthText(normCode, parsedMessage)) {
    return 'This conversation exceeds the model context length limit. Start a new thread or switch to a model with a larger context window.';
  }

  // Version gate (HTTP 426)
  if (
    status === 426 ||
    normCode === 'version_outdated' ||
    normCode === 'missing_version_header'
  ) {
    return `Your Openmi Desktop version is outdated and no longer supported. Use the in-app updater or download the latest version from ${OPENMI_DOWNLOAD_URL}.`;
  }

  // Daily limit exceeded
  if (normCode === 'daily_limit_exceeded' || lowerMsg.includes('daily limit')) {
    return `You have reached your daily usage limit on Openmi Cloud. Visit ${OPENMI_WEBSITE_URL} to view plans or manage your account.`;
  }

  // Free pool exhausted
  if (normCode === 'free_pool_exhausted' || lowerMsg.includes('free pool')) {
    return `The Openmi Cloud free pool is currently full. Try again later, switch to a Local BYOK provider in Settings, or visit ${OPENMI_WEBSITE_URL} to view available plans.`;
  }

  // Plan / tier required (Pro / Ultra / Paid)
  if (
    PLAN_ONLY_CODES.has(normCode) ||
    (!isUpstream &&
      (status === 403 || status === 402 || status === 429) &&
      (lowerMsg.includes('requires a paid') ||
        lowerMsg.includes('requires an upgraded') ||
        lowerMsg.includes('requires pro') ||
        lowerMsg.includes('requires ultra') ||
        lowerMsg.includes('paid plan') ||
        lowerMsg.includes('ultra plan') ||
        lowerMsg.includes('pro plan') ||
        lowerMsg.includes('upgrade your plan') ||
        lowerMsg.includes('upgrade to')))
  ) {
    return `This model or feature requires an upgraded Openmi plan. Visit ${OPENMI_WEBSITE_URL} to view available plans.`;
  }

  // Out of credits / quota / billing limit (HTTP 402 or quota codes)
  if (
    CREDIT_OR_QUOTA_CODES.has(normCode) ||
    status === 402 ||
    (!isUpstream &&
      (lowerMsg.includes('insufficient credit') ||
        lowerMsg.includes('out of credit') ||
        lowerMsg.includes('no credit') ||
        lowerMsg.includes('quota exceeded') ||
        lowerMsg.includes('top up') ||
        lowerMsg.includes('top-up') ||
        lowerMsg.includes('billing limit')))
  ) {
    if (isUpstream) {
      return 'The AI provider returned a billing or quota error. Check your provider account or switch models in Settings.';
    }
    return `You are out of Openmi Cloud credits or have reached your usage limit. Visit ${OPENMI_WEBSITE_URL} to manage your account or view plans.`;
  }

  // Authentication errors (HTTP 401)
  if (
    status === 401 ||
    normCode === 'unauthorized' ||
    normCode === 'auth_required' ||
    normCode === 'invalid_token' ||
    normCode === 'token_expired' ||
    normCode === 'session_expired'
  ) {
    if (isUpstream) {
      return 'The AI provider returned an authentication error. Check your API key in Settings and try again.';
    }
    return 'Your Openmi Cloud session has expired or you are not signed in. Open Settings → Openmi Cloud to sign in again.';
  }

  // Account & permission errors (HTTP 403)
  if (normCode === 'account_banned' || normCode === 'account_suspended') {
    return `Your Openmi account is currently suspended. Visit ${OPENMI_WEBSITE_URL} for support.`;
  }
  if (normCode === 'email_not_verified') {
    return `Please verify your email address before using Openmi Cloud. Check your inbox or visit ${OPENMI_WEBSITE_URL}.`;
  }
  if (normCode === 'data_consent_required') {
    return `Please review and accept the required terms at ${OPENMI_WEBSITE_URL} before continuing.`;
  }
  if (status === 403) {
    if (isUpstream) {
      return 'The AI provider rejected this request. Check your provider settings or try another model.';
    }
    const sanitized = sanitizeDesktopErrorMessage(parsedMessage);
    return sanitized || `Openmi Cloud denied this request. Visit ${OPENMI_WEBSITE_URL} to check your account status.`;
  }

  // Payload too large (HTTP 413)
  if (status === 413 || normCode === 'payload_too_large' || normCode === 'request_too_large') {
    return 'This request is too large for the selected model or plan. Start a new thread or reduce message size and try again.';
  }

  // Rate limit (HTTP 429)
  if (status === 429 || normCode.startsWith('rate_limit') || normCode === 'too_many_requests' || normCode === 'queue_full') {
    return 'Openmi Cloud is busy right now (rate limited). Wait a moment and try again.';
  }

  // Server / upstream 5xx errors
  if (status !== undefined && status >= 500) {
    return `Openmi Cloud is temporarily unavailable (HTTP ${status}). Please try again in a moment.`;
  }

  // Fallback: sanitize server message
  const sanitized = sanitizeDesktopErrorMessage(parsedMessage);
  if (sanitized) {
    return sanitized;
  }
  return status
    ? `Openmi Cloud request failed (HTTP ${status}). Please try again.`
    : 'Openmi Cloud request failed. Please try again.';
}

/**
 * Formats an HTTP error from a Local BYOK provider (OpenAI-compatible / Anthropic)
 * without dumping raw JSON blobs or leaking CLI/price text.
 */
export function formatProviderHttpError(
  providerName: string,
  status: number,
  rawBody: string
): string {
  const extracted = extractJsonErrorMessage(rawBody);
  const baseText = (extracted || rawBody.trim().slice(0, 300)).trim();

  if (isContextLengthText('', baseText)) {
    return `${providerName}: This conversation exceeds the model context length limit. Start a new thread or switch models.`;
  }
  if (status === 401) {
    return `${providerName} authentication failed (HTTP 401). Check your API key in Settings → Local BYOK.`;
  }
  if (status === 402) {
    return `${providerName} billing or quota error (HTTP 402). Check your ${providerName} account balance or switch providers in Settings.`;
  }
  if (status === 403) {
    const detail = extracted ? `: ${sanitizeDesktopErrorMessage(extracted)}` : '. Check your API key permissions or model access in Settings → Local BYOK.';
    return `${providerName} rejected the request (HTTP 403)${detail}`;
  }
  if (status === 404) {
    const detail = extracted ? `: ${sanitizeDesktopErrorMessage(extracted)}` : '. Verify the model name and Base URL in Settings → Local BYOK.';
    return `${providerName} model or endpoint not found (HTTP 404)${detail}`;
  }
  if (status === 429) {
    const detail = extracted ? `: ${sanitizeDesktopErrorMessage(extracted)}` : '. Wait a moment and try again.';
    return `${providerName} rate or quota limit reached (HTTP 429)${detail}`;
  }
  if (status >= 500) {
    return `${providerName} is temporarily unavailable (HTTP ${status}). Please try again in a moment.`;
  }

  const sanitized = sanitizeDesktopErrorMessage(baseText);
  return sanitized
    ? `${providerName} error (HTTP ${status}): ${sanitized}`
    : `${providerName} request failed (HTTP ${status}).`;
}
