import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

function getElectronSafeStorage(): SafeStorageLike | null {
  try {
    // Dynamic require keeps this module testable in plain Node.js outside Electron.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as { safeStorage?: SafeStorageLike } | undefined;
    if (electron?.safeStorage && typeof electron.safeStorage.isEncryptionAvailable === 'function') {
      return electron.safeStorage;
    }
  } catch {
    // Not running inside Electron
  }
  return null;
}

/**
 * Local encryption helper backed by Electron's OS-level safeStorage (DPAPI / Keychain / Secret Service)
 * with an AES-256-GCM fallback key stored with 0600 permissions inside userDataDir.
 *
 * Also manages a fast AES-256-GCM data-encryption key (DEK) wrapped by safeStorage for
 * high-throughput line-level encryption of JSONL session logs.
 */
export class SecretBox {
  private readonly fallbackKeyPath: string;
  private readonly sessionDekPath: string;
  private readonly safeStorageOverride?: SafeStorageLike | null;
  private cachedFallbackKey: Buffer | null = null;
  private cachedSessionDek: Buffer | null = null;

  constructor(userDataDir: string, safeStorageOverride?: SafeStorageLike | null) {
    this.fallbackKeyPath = path.join(userDataDir, '.session-key');
    this.sessionDekPath = path.join(userDataDir, '.session-dek.enc');
    this.safeStorageOverride = safeStorageOverride;
    fs.mkdirSync(userDataDir, { recursive: true });
  }

  private getSafeStorage(): SafeStorageLike | null {
    if (this.safeStorageOverride !== undefined) {
      return this.safeStorageOverride;
    }
    return getElectronSafeStorage();
  }

  encryptSecret(plain: string): string {
    const ss = this.getSafeStorage();
    try {
      if (ss?.isEncryptionAvailable()) {
        return `dpapi_v1:${ss.encryptString(plain).toString('base64')}`;
      }
    } catch {
      // Fall through to AES-256-GCM fallback
    }
    const key = this.getOrCreateFallbackKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `enc_v1:${Buffer.concat([iv, encrypted, tag]).toString('base64')}`;
  }

  decryptSecret(stored: string): string | null {
    if (stored.startsWith('dpapi_v1:')) {
      const ss = this.getSafeStorage();
      if (!ss?.isEncryptionAvailable()) return null;
      try {
        const buf = Buffer.from(stored.slice('dpapi_v1:'.length), 'base64');
        return ss.decryptString(buf);
      } catch {
        return null;
      }
    }
    if (stored.startsWith('enc_v1:')) {
      try {
        const buf = Buffer.from(stored.slice('enc_v1:'.length), 'base64');
        if (buf.length < 28) return null;
        const key = this.getOrCreateFallbackKey();
        const iv = buf.subarray(0, 12);
        const tag = buf.subarray(buf.length - 16);
        const ciphertext = buf.subarray(12, buf.length - 16);
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
      } catch {
        return null;
      }
    }
    return null;
  }

  /**
   * Fast authenticated line encryption for session JSONL logs.
   * Uses a 32-byte AES-256-GCM DEK that is itself encrypted with encryptSecret().
   */
  encryptLine(plainLine: string): string {
    const key = this.getOrCreateSessionDek();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(plainLine, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `senc_v1:${Buffer.concat([iv, encrypted, tag]).toString('base64')}`;
  }

  /**
   * Decrypts a session JSONL line. Supports both encrypted `senc_v1:` lines and
   * legacy plaintext JSON lines for seamless backward compatibility.
   */
  decryptLine(line: string): string | null {
    const trimmed = line.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('senc_v1:')) {
      try {
        const buf = Buffer.from(trimmed.slice('senc_v1:'.length), 'base64');
        if (buf.length < 28) return null;
        const key = this.getOrCreateSessionDek();
        const iv = buf.subarray(0, 12);
        const tag = buf.subarray(buf.length - 16);
        const ciphertext = buf.subarray(12, buf.length - 16);
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
      } catch {
        return null;
      }
    }
    // Backward compatibility with legacy plaintext JSONL sessions
    if (trimmed.startsWith('{')) {
      return trimmed;
    }
    return null;
  }

  private getOrCreateSessionDek(): Buffer {
    if (this.cachedSessionDek) return this.cachedSessionDek;
    if (fs.existsSync(this.sessionDekPath)) {
      try {
        const raw = fs.readFileSync(this.sessionDekPath, 'utf8').trim();
        const decryptedHex = this.decryptSecret(raw);
        if (decryptedHex && /^[a-f0-9]{64}$/i.test(decryptedHex)) {
          this.cachedSessionDek = Buffer.from(decryptedHex, 'hex');
          return this.cachedSessionDek;
        }
      } catch {
        // Fall through to regenerate DEK
      }
    }
    const dek = crypto.randomBytes(32);
    const wrapped = this.encryptSecret(dek.toString('hex'));
    fs.writeFileSync(this.sessionDekPath, wrapped, { encoding: 'utf8', mode: 0o600 });
    this.cachedSessionDek = dek;
    return dek;
  }

  private getOrCreateFallbackKey(): Buffer {
    if (this.cachedFallbackKey) return this.cachedFallbackKey;
    if (fs.existsSync(this.fallbackKeyPath)) {
      const hex = fs.readFileSync(this.fallbackKeyPath, 'utf8').trim();
      if (hex.length === 64) {
        this.cachedFallbackKey = Buffer.from(hex, 'hex');
        return this.cachedFallbackKey;
      }
    }
    const key = crypto.randomBytes(32);
    fs.writeFileSync(this.fallbackKeyPath, key.toString('hex'), { encoding: 'utf8', mode: 0o600 });
    this.cachedFallbackKey = key;
    return key;
  }
}
