const OPENMI_WEBSITE_URL = 'https://www.openmi.space';
const OPENMI_DOWNLOAD_URL = 'https://www.openmi.space/download';

const PRICE_PATTERN =
  /(?:\b(?:RM|MYR|USD|EUR|GBP|SGD|AUD|CAD|JPY|IDR|PHP|THB|VND|INR)\s*\d+(?:[.,]\d{1,2})?|\bUS\$\s*\d+(?:[.,]\d{1,2})?|(?<![A-Za-z0-9_])[$€£¥]\s*\d+(?:[.,]\d{1,2})?)(?:\s*(?:\/|\s+per\s+)(?:mo(?:nth)?|yr|year|week|day|token|1k|1m|m\b|k\b))?/gi;

const BILLING_OR_PLAN_HINT =
  /\b(credit|credits|quota|balance|top[\s-]?up|upgrade|plan|pro\b|ultra\b|paid\b|tier|subscrib|billing|payment|free pool|daily limit|usage limit|starter)\b/i;

/**
 * Unwraps Electron IPC error wrappers and sanitizes CLI / price references
 * before displaying any error message in the Openmi Desktop renderer UI.
 */
export function formatDesktopUiError(err: unknown, fallback: string): string {
  const raw =
    typeof err === 'string'
      ? err
      : err instanceof Error
        ? err.message
        : err && typeof err === 'object' && 'message' in err && typeof (err as { message?: unknown }).message === 'string'
          ? (err as { message: string }).message
          : '';

  if (!raw.trim()) return fallback;

  let msg = raw
    .trim()
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^(?:Error|LlmApiError|TypeError):\s*/i, '')
    .trim();

  if (!msg) return fallback;

  // Rewrite any CLI-specific instructions if they ever slip through
  msg = msg
    .replace(
      /(?:Please\s+)?[Rr]un\s+[`'"]?openmi\s+(?:auth\s+)?login[`'"]?(?:\s+in\s+your\s+terminal)?(?:\s+to\s+sign\s+in(?:\s+again)?)?\.?/g,
      'Open Settings → Openmi Cloud to sign in.'
    )
    .replace(/[`'"]?openmi\s+(?:auth\s+)?login[`'"]?/gi, 'Settings → Openmi Cloud')
    .replace(
      /(?:Please\s+)?[Rr]un\s+[`'"]?openmi\s+(?:upgrade|update)[`'"]?(?:\s+or\s+download\s+the\s+latest\s+version(?:\s+at\s+\S+)?)?\.?/gi,
      `Use the in-app updater or download the latest version from ${OPENMI_DOWNLOAD_URL}.`
    )
    .replace(/[`'"]?openmi\s+(?:upgrade|update)[`'"]?/gi, 'the in-app updater')
    .replace(
      /(?:Please\s+)?[Rr]un\s+[`'"]?\/compact[`'"]?(?:\s+or\s+remove\s+large\s+attachments)?\.?/gi,
      'Start a new thread to reduce context size.'
    )
    .replace(/[`'"]?\/compact[`'"]?/gi, 'starting a new thread')
    .replace(/\s*\(~\/\.openmi\/config\.toml\)/gi, ' → Local BYOK')
    .replace(/~\/\.openmi\/config\.toml/gi, 'Settings → Local BYOK')
    .replace(/\bOpenmi[\s-]CLI\b/gi, 'Openmi Desktop')
    .replace(/\bin\s+your\s+terminal\b/gi, 'in Openmi Desktop')
    .replace(/https?:\/\/(?:www\.)?openmi\.space\/pay\b[^\s)]*/gi, OPENMI_WEBSITE_URL);

  // Strip any revealed prices and direct to openmi.space
  PRICE_PATTERN.lastIndex = 0;
  if (PRICE_PATTERN.test(msg)) {
    msg = msg
      .replace(
        /\(\s*(?:(?:from|starting at|only|just|for|at)\s+)?(?:(?:RM|MYR|USD|EUR|GBP|SGD|AUD|CAD|US\$)\s*\d+(?:[.,]\d{1,2})?|[$€£¥]\s*\d+(?:[.,]\d{1,2})?)(?:\s*(?:\/|\s+per\s+)(?:mo(?:nth)?|yr|year|week|day|token|1k|1m|m|k))?[^)]*\)/gi,
        ''
      )
      .replace(
        /\b(?:starting\s+(?:at|from)|for\s+(?:only|just)|only|just|from|for|at)\s+(?:(?:RM|MYR|USD|EUR|GBP|SGD|AUD|CAD|US\$)\s*\d+(?:[.,]\d{1,2})?|[$€£¥]\s*\d+(?:[.,]\d{1,2})?)(?:\s*(?:\/|\s+per\s+)(?:mo(?:nth)?|yr|year|week|day|token|1k|1m|m|k))?/gi,
        ''
      )
      .replace(PRICE_PATTERN, '')
      .replace(/\s+([.,;!?])/g, '$1')
      .replace(/\s{2,}/g, ' ')
      .trim();

    if (!msg || msg.length < 12) {
      return `Please visit ${OPENMI_WEBSITE_URL} to view plans and manage your account.`;
    }
    if (BILLING_OR_PLAN_HINT.test(msg) && !/openmi\.space/i.test(msg)) {
      const suffix = msg.endsWith('.') || msg.endsWith('!') ? '' : '.';
      msg = `${msg}${suffix} Visit ${OPENMI_WEBSITE_URL} for details.`;
    }
  }

  return msg.replace(/\.\s*\./g, '.').replace(/\s{2,}/g, ' ').trim() || fallback;
}
