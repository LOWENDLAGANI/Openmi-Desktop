import crypto from 'node:crypto';
import type http from 'node:http';

// Session tokens expire after 7 days; pairing codes expire after 5 minutes.
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const SESSION_KEY_LABEL = 'openmi-session-v1';
const PAIRING_TTL_MS = 5 * 60 * 1000;
const USERNAME = 'openmi';

function equalSecret(actual: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(actual).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function signSession(password: string, stamp: string): string {
  const derivedKey = crypto.createHmac('sha256', password).update(SESSION_KEY_LABEL).digest();
  return crypto.createHmac('sha256', derivedKey).update(stamp).digest('base64url');
}

export function issueSessionToken(password: string, now = Date.now()): string {
  const stamp = String(Math.floor(now / 1000) + SESSION_TTL_SECONDS);
  return `${stamp}.${signSession(password, stamp)}`;
}

export function verifySessionToken(token: string, password: string, now = Date.now()): boolean {
  const parts = token.split('.');
  if (parts.length !== 2 || !/^\d+$/.test(parts[0])) return false;
  const expiresAtSeconds = Number(parts[0]);
  if (!Number.isSafeInteger(expiresAtSeconds)) return false;
  const nowSeconds = Math.floor(now / 1000);
  if (expiresAtSeconds <= nowSeconds) return false;
  const expected = Buffer.from(signSession(password, parts[0]));
  const actual = Buffer.from(parts[1]);
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

export function isRequestAuthorized(
  req: http.IncomingMessage,
  password: string,
  now = Date.now()
): boolean {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') return false;
  if (!header.toLowerCase().startsWith('basic ')) return false;
  try {
    const decoded = Buffer.from(header.slice(6).trim(), 'base64').toString('utf8');
    const colon = decoded.indexOf(':');
    if (colon < 0) return false;
    const user = decoded.slice(0, colon);
    const pass = decoded.slice(colon + 1);
    if (user !== USERNAME || !pass) return false;
    return equalSecret(pass, password) || verifySessionToken(pass, password, now);
  } catch {
    return false;
  }
}

/**
 * One-time 5-minute pairing codes (mirrors Openmi-cli ServerPairing).
 */
export class PairingCodeStore {
  private readonly codes = new Map<string, number>();

  issue(): { code: string; expiresAt: number; expiresInSeconds: number } {
    this.prune();
    const code = crypto.randomBytes(16).toString('base64url');
    const expiresAt = Date.now() + PAIRING_TTL_MS;
    this.codes.set(code, expiresAt);
    return {
      code,
      expiresAt,
      expiresInSeconds: Math.round(PAIRING_TTL_MS / 1000),
    };
  }

  consume(code: string): boolean {
    this.prune();
    const clean = code.trim();
    const expiresAt = this.codes.get(clean);
    if (!expiresAt) return false;
    this.codes.delete(clean);
    return expiresAt > Date.now();
  }

  clear(): void {
    this.codes.clear();
  }

  private prune(): void {
    const now = Date.now();
    for (const [code, exp] of this.codes.entries()) {
      if (exp <= now) this.codes.delete(code);
    }
  }
}
