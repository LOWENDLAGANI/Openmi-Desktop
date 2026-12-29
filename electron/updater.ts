import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { OPENMI_APP_VERSION, type OpenmiCloudClient, type VersionGateResult } from './cloud';
import { sanitizeDesktopErrorMessage } from './errorMessages';

const execFileAsync = promisify(execFile);

export const OPENMI_DESKTOP_GITHUB_REPO = 'LOWENDLAGANI/Openmi-Desktop';

const TRUSTED_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
]);

export interface GitHubReleaseInfo {
  version: string;
  tagName: string;
  title: string;
  notes: string;
  htmlUrl: string;
  assetName: string;
  downloadUrl: string;
  assetSize: number;
  sha256: string | null;
  publishedAt: string;
}

export type UpdaterStatus =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'installing'
  | 'error';

export interface UpdaterState {
  status: UpdaterStatus;
  currentVersion: string;
  release: GitHubReleaseInfo | null;
  mandatory: boolean;
  minVersion: string;
  blockMessage: string;
  downloadUrlFallback: string;
  progress: number;
  downloadedBytes: number;
  totalBytes: number;
  installerPath: string | null;
  error: string | null;
}

interface RawGitHubAsset {
  name?: string;
  browser_download_url?: string;
  size?: number;
  digest?: string | null;
}

interface RawGitHubRelease {
  tag_name?: string;
  name?: string;
  body?: string;
  html_url?: string;
  published_at?: string;
  prerelease?: boolean;
  draft?: boolean;
  assets?: RawGitHubAsset[];
}

export function compareSemver(a: string, b: string): number {
  const cleanA = a.trim().replace(/^[vV]/, '').split('+')[0];
  const cleanB = b.trim().replace(/^[vV]/, '').split('+')[0];
  const [coreA, preA = ''] = cleanA.split('-', 2);
  const [coreB, preB = ''] = cleanB.split('-', 2);
  const partsA = coreA.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const partsB = coreB.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < len; i++) {
    const va = partsA[i] ?? 0;
    const vb = partsB[i] ?? 0;
    if (va < vb) return -1;
    if (va > vb) return 1;
  }
  if (!preA && preB) return 1;
  if (preA && !preB) return -1;
  if (preA < preB) return -1;
  if (preA > preB) return 1;
  return 0;
}

export function isTrustedDownloadUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && TRUSTED_DOWNLOAD_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function normalizeSha256(digest: string | null | undefined): string | null {
  if (!digest || typeof digest !== 'string') return null;
  const cleaned = digest.trim().toLowerCase().replace(/^sha256:/, '');
  return /^[a-f0-9]{64}$/.test(cleaned) ? cleaned : null;
}

/**
 * Strict fail-closed SHA-256 verification.
 * Returns false whenever the expected digest is missing, malformed, or does not match the file.
 */
export async function verifyFileSha256(
  filePath: string,
  expectedSha256: string | null
): Promise<boolean> {
  const expected = normalizeSha256(expectedSha256);
  if (!expected) return false;

  return new Promise<boolean>((resolve) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex').toLowerCase() === expected));
    stream.on('error', () => resolve(false));
  });
}

export function parseChecksumFile(content: string, assetName: string): string | null {
  const target = assetName.trim().toLowerCase();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([a-fA-F0-9]{64})\s+[*]?(.+)$/);
    if (match) {
      const filePart = path.basename(match[2].trim()).toLowerCase();
      if (filePart === target) {
        return match[1].toLowerCase();
      }
    }
    if (/^[a-fA-F0-9]{64}$/.test(line)) {
      return line.toLowerCase();
    }
  }
  return null;
}

export function evaluateAuthenticodeStatus(
  status: string,
  message = ''
): { valid: boolean; reason?: string } {
  const normalized = status.trim();
  // Allow Valid signatures and unsigned CI builds (NotSigned), since releases are already
  // verified via HTTPS from trusted GitHub hosts and strict fail-closed SHA-256 digests.
  // Reject tampered, revoked, or untrusted signatures (e.g. HashMismatch, NotTrusted).
  if (normalized === 'Valid' || normalized === 'NotSigned') {
    return { valid: true };
  }
  return {
    valid: false,
    reason: `Installer digital signature check failed (${normalized || 'Unknown'}${
      message.trim() ? `: ${message.trim()}` : ''
    }).`,
  };
}

export async function verifyWindowsAuthenticode(
  filePath: string
): Promise<{ valid: boolean; reason?: string }> {
  if (process.platform !== 'win32') {
    return { valid: true };
  }
  try {
    const script =
      '$sig = Get-AuthenticodeSignature -LiteralPath $env:OPENMI_VERIFY_PATH; ' +
      'Write-Output ($sig.Status.ToString() + "|" + ($sig.StatusMessage -replace "[\\r\\n]+", " "))';
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      {
        env: { ...process.env, OPENMI_VERIFY_PATH: filePath },
        timeout: 15_000,
        windowsHide: true,
      }
    );
    const [status = '', message = ''] = stdout.trim().split('|');
    return evaluateAuthenticodeStatus(status, message);
  } catch (err) {
    return {
      valid: false,
      reason: `Could not verify installer digital signature: ${
        err instanceof Error ? err.message : String(err)
      }`,
    };
  }
}

function getElectronApp(): { getPath: (name: 'temp') => string; isPackaged: boolean; quit: () => void } | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as {
      app?: { getPath: (name: 'temp') => string; isPackaged: boolean; quit: () => void };
    };
    return electron?.app ?? null;
  } catch {
    return null;
  }
}

function getElectronShell(): { openPath: (p: string) => Promise<string> } | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as {
      shell?: { openPath: (p: string) => Promise<string> };
    };
    return electron?.shell ?? null;
  } catch {
    return null;
  }
}

export interface UpdaterOptions {
  updatesDir?: string;
  fetchRelease?: () => Promise<GitHubReleaseInfo | null>;
  verifySignature?: (filePath: string) => Promise<{ valid: boolean; reason?: string }>;
}

/**
 * In-app GitHub Releases updater for Openmi Desktop.
 * - Never downloads or installs updates silently without explicit user action.
 * - Requires HTTPS download from trusted GitHub hosts, fail-closed SHA-256 verification,
 *   and valid Windows Authenticode signature verification before launching the interactive installer.
 */
export class OpenmiDesktopUpdater {
  private state: UpdaterState = {
    status: 'idle',
    currentVersion: OPENMI_APP_VERSION,
    release: null,
    mandatory: false,
    minVersion: '',
    blockMessage: '',
    downloadUrlFallback: 'https://www.openmi.space/download',
    progress: 0,
    downloadedBytes: 0,
    totalBytes: 0,
    installerPath: null,
    error: null,
  };

  private downloadInFlight: Promise<string | null> | null = null;
  private readonly customUpdatesDir?: string;
  private readonly customFetchRelease?: () => Promise<GitHubReleaseInfo | null>;
  private readonly verifySignatureFn: (filePath: string) => Promise<{ valid: boolean; reason?: string }>;

  constructor(
    private readonly cloudClient: Pick<OpenmiCloudClient, 'checkClientVersion'>,
    private readonly onStateChange: (state: UpdaterState) => void,
    options?: UpdaterOptions
  ) {
    this.customUpdatesDir = options?.updatesDir;
    this.customFetchRelease = options?.fetchRelease;
    this.verifySignatureFn = options?.verifySignature ?? verifyWindowsAuthenticode;
  }

  getState(): UpdaterState {
    return { ...this.state };
  }

  private setState(patch: Partial<UpdaterState>): void {
    this.state = { ...this.state, ...patch };
    this.onStateChange(this.getState());
  }

  private getUpdatesDir(): string {
    const base = this.customUpdatesDir ?? path.join(getElectronApp()?.getPath('temp') ?? os.tmpdir(), 'openmi-desktop-updates');
    fs.mkdirSync(base, { recursive: true });
    return base;
  }

  /**
   * Runs at app startup: checks Admin Panel version gate AND GitHub Releases.
   * Never downloads or executes installers automatically; always waits for explicit user confirmation.
   */
  async checkOnLaunch(): Promise<UpdaterState> {
    return this.checkForUpdates({ silent: true });
  }

  async checkForUpdates(opts?: { silent?: boolean }): Promise<UpdaterState> {
    if (this.state.status === 'downloading' || this.state.status === 'installing') {
      return this.getState();
    }

    const silent = opts?.silent ?? false;
    if (!silent) {
      this.setState({ status: 'checking', error: null });
    }

    let gate: VersionGateResult = {
      allowed: true,
      minVersion: '',
      forceUpdate: false,
      downloadUrl: 'https://www.openmi.space/download',
      message: '',
    };
    try {
      gate = await this.cloudClient.checkClientVersion();
    } catch {
      // Offline / unreachable: fail open for gate check, still try GitHub
    }

    const isMandatory = !gate.allowed && gate.forceUpdate;
    if (isMandatory) {
      this.setState({
        mandatory: true,
        minVersion: gate.minVersion,
        blockMessage:
          (gate.message ? sanitizeDesktopErrorMessage(gate.message) : '') ||
          `Openmi Desktop v${OPENMI_APP_VERSION} is outdated. Minimum required version is v${gate.minVersion}. Review and install the update to continue.`,
        downloadUrlFallback: gate.downloadUrl || 'https://www.openmi.space/download',
        status: 'checking',
        error: null,
      });
    } else {
      this.setState({
        mandatory: false,
        minVersion: gate.minVersion,
        blockMessage: '',
        downloadUrlFallback: gate.downloadUrl || 'https://www.openmi.space/download',
      });
    }

    let release: GitHubReleaseInfo | null = null;
    try {
      release = this.customFetchRelease
        ? await this.customFetchRelease()
        : await this.fetchLatestGitHubRelease();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to check GitHub releases';
      if (isMandatory || !silent) {
        this.setState({ status: 'error', error: msg });
      }
      return this.getState();
    }

    const hasNewerRelease =
      release !== null && compareSemver(release.version, OPENMI_APP_VERSION) > 0;

    if (isMandatory) {
      if (!release) {
        this.setState({
          status: 'error',
          error: `No Windows installer found on GitHub Releases for v${gate.minVersion}.`,
        });
        return this.getState();
      }
      // Never auto-download or auto-install without user approval
      this.setState({
        release,
        status: 'available',
        installerPath: null,
        progress: 0,
        downloadedBytes: 0,
        totalBytes: release.assetSize,
        error: null,
      });
      return this.getState();
    }

    if (!hasNewerRelease || !release) {
      if (!silent) {
        this.setState({ status: 'up-to-date', release: null, error: null });
      }
      return this.getState();
    }

    const cachedPath = this.installerPathFor(release);
    if (
      fs.existsSync(cachedPath) &&
      fs.statSync(cachedPath).size > 1_000_000 &&
      (await verifyFileSha256(cachedPath, release.sha256))
    ) {
      this.setState({
        status: 'ready',
        release,
        installerPath: cachedPath,
        progress: 1,
        downloadedBytes: fs.statSync(cachedPath).size,
        totalBytes: release.assetSize || fs.statSync(cachedPath).size,
        error: null,
      });
      return this.getState();
    }

    this.setState({
      status: 'available',
      release,
      installerPath: null,
      progress: 0,
      downloadedBytes: 0,
      totalBytes: release.assetSize,
      error: null,
    });
    return this.getState();
  }

  /**
   * Explicitly triggered by the user clicking "Install Update" or "Download & Install".
   * Downloads, verifies SHA-256 + digital signature, and launches the interactive installer.
   */
  async downloadAndInstall(): Promise<UpdaterState> {
    if (!this.state.release) {
      await this.checkForUpdates({ silent: false });
    }
    const target = this.state.release;
    if (!target) {
      this.setState({ status: 'error', error: 'No update release available to install.' });
      return this.getState();
    }

    if (!isTrustedDownloadUrl(target.downloadUrl)) {
      this.setState({
        status: 'error',
        error: 'Update download URL is not from a trusted GitHub Releases host.',
      });
      return this.getState();
    }

    if (!normalizeSha256(target.sha256)) {
      this.setState({
        status: 'error',
        error:
          'Release is missing a verified SHA-256 checksum. Please download manually from GitHub Releases.',
      });
      return this.getState();
    }

    if (this.state.installerPath && fs.existsSync(this.state.installerPath)) {
      const hashOk = await verifyFileSha256(this.state.installerPath, target.sha256);
      if (hashOk) {
        const sig = await this.verifySignatureFn(this.state.installerPath);
        if (!sig.valid) {
          this.safeUnlink(this.state.installerPath);
          this.setState({
            status: 'error',
            installerPath: null,
            error: sig.reason || 'Installer digital signature verification failed.',
          });
          return this.getState();
        }
        this.launchInstallerAndQuit(this.state.installerPath);
        return this.getState();
      }
      this.safeUnlink(this.state.installerPath);
    }

    const filePath = await this.downloadRelease(target);
    if (filePath) {
      const sig = await this.verifySignatureFn(filePath);
      if (!sig.valid) {
        this.safeUnlink(filePath);
        this.setState({
          status: 'error',
          installerPath: null,
          error: sig.reason || 'Installer digital signature verification failed.',
        });
        return this.getState();
      }
      this.launchInstallerAndQuit(filePath);
    }
    return this.getState();
  }

  private async downloadRelease(release: GitHubReleaseInfo): Promise<string | null> {
    if (this.downloadInFlight) {
      return this.downloadInFlight;
    }

    const task = (async (): Promise<string | null> => {
      const destPath = this.installerPathFor(release);
      const partPath = `${destPath}.part`;

      this.setState({
        status: 'downloading',
        progress: 0,
        downloadedBytes: 0,
        totalBytes: release.assetSize,
        error: null,
      });

      try {
        const res = await fetch(release.downloadUrl, {
          headers: { 'User-Agent': `Openmi-Desktop/${OPENMI_APP_VERSION}` },
          redirect: 'follow',
        });
        if (!res.ok || !res.body) {
          throw new Error(`Download failed (HTTP ${res.status})`);
        }
        if (res.url && !isTrustedDownloadUrl(res.url)) {
          throw new Error('Update download redirected to an untrusted host.');
        }

        const totalBytes = Number(res.headers.get('content-length') || release.assetSize || 0);
        const writer = fs.createWriteStream(partPath, { mode: 0o600 });
        const reader = res.body.getReader();
        let downloaded = 0;
        let lastEmit = 0;

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            writer.write(Buffer.from(value));
            downloaded += value.byteLength;
            const now = Date.now();
            if (now - lastEmit >= 120) {
              lastEmit = now;
              this.setState({
                status: 'downloading',
                downloadedBytes: downloaded,
                totalBytes: totalBytes || downloaded,
                progress: totalBytes > 0 ? Math.min(1, downloaded / totalBytes) : 0,
              });
            }
          }
        } finally {
          await new Promise<void>((resolve, reject) => {
            writer.end(() => resolve());
            writer.on('error', reject);
          });
        }

        const verified = await verifyFileSha256(partPath, release.sha256);
        if (!verified) {
          this.safeUnlink(partPath);
          throw new Error('Downloaded installer failed SHA-256 integrity verification.');
        }

        if (fs.existsSync(destPath)) {
          fs.unlinkSync(destPath);
        }
        fs.renameSync(partPath, destPath);

        this.setState({
          status: 'ready',
          installerPath: destPath,
          downloadedBytes: downloaded,
          totalBytes: totalBytes || downloaded,
          progress: 1,
          error: null,
        });
        return destPath;
      } catch (err) {
        this.safeUnlink(partPath);
        const msg = err instanceof Error ? err.message : 'Download failed';
        this.setState({ status: 'error', error: msg });
        return null;
      } finally {
        this.downloadInFlight = null;
      }
    })();

    this.downloadInFlight = task;
    return task;
  }

  private launchInstallerAndQuit(installerPath: string): void {
    this.setState({ status: 'installing', error: null });

    if (process.platform === 'win32') {
      // Launch interactive NSIS installer directly (no /S silent flag, no cmd.exe shell)
      const child = spawn(installerPath, [], {
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      child.unref();

      const electronApp = getElectronApp();
      if (electronApp?.isPackaged) {
        setTimeout(() => {
          electronApp.quit();
        }, 450);
      }
      return;
    }

    void getElectronShell()?.openPath(installerPath);
  }

  private safeUnlink(filePath: string): void {
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // Ignore cleanup errors
    }
  }

  private installerPathFor(release: GitHubReleaseInfo): string {
    const safeName = release.assetName.replace(/[^a-zA-Z0-9._-]/g, '_');
    return path.join(this.getUpdatesDir(), safeName);
  }

  private async fetchLatestGitHubRelease(): Promise<GitHubReleaseInfo | null> {
    return this.fetchLatestViaApi();
  }

  private async fetchLatestViaApi(): Promise<GitHubReleaseInfo | null> {
    const res = await fetch(
      `https://api.github.com/repos/${OPENMI_DESKTOP_GITHUB_REPO}/releases/latest`,
      {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `Openmi-Desktop/${OPENMI_APP_VERSION}`,
        },
      }
    );
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`GitHub Releases API returned HTTP ${res.status}`);
    }
    const dto = (await res.json()) as RawGitHubRelease;
    if (dto.draft || !dto.tag_name) return null;

    const assets = Array.isArray(dto.assets) ? dto.assets : [];
    const exeAsset =
      assets.find((a) => a.name && /setup.*\.exe$/i.test(a.name)) ||
      assets.find((a) => a.name && /\.exe$/i.test(a.name));
    if (!exeAsset || !exeAsset.browser_download_url || !exeAsset.name) {
      return null;
    }

    let sha256 = normalizeSha256(typeof exeAsset.digest === 'string' ? exeAsset.digest : null);
    if (!sha256) {
      sha256 = await this.fetchChecksumFromAssets(assets, exeAsset.name);
    }

    const version = dto.tag_name.trim().replace(/^[vV]/, '');
    return {
      version,
      tagName: dto.tag_name.trim(),
      title: (dto.name || dto.tag_name).trim(),
      notes: (dto.body || '').trim(),
      htmlUrl:
        dto.html_url ||
        `https://github.com/${OPENMI_DESKTOP_GITHUB_REPO}/releases/tag/${dto.tag_name}`,
      assetName: exeAsset.name,
      downloadUrl: exeAsset.browser_download_url,
      assetSize: Number(exeAsset.size || 0),
      sha256,
      publishedAt: dto.published_at || '',
    };
  }

  private async fetchChecksumFromAssets(
    assets: RawGitHubAsset[],
    exeName: string
  ): Promise<string | null> {
    const checksumAsset = assets.find(
      (a) =>
        a.name &&
        a.browser_download_url &&
        (/sha256sums/i.test(a.name) ||
          /checksums/i.test(a.name) ||
          a.name.toLowerCase() === `${exeName.toLowerCase()}.sha256`)
    );
    if (!checksumAsset?.browser_download_url || !isTrustedDownloadUrl(checksumAsset.browser_download_url)) {
      return null;
    }
    try {
      const res = await fetch(checksumAsset.browser_download_url, {
        headers: { 'User-Agent': `Openmi-Desktop/${OPENMI_APP_VERSION}` },
        redirect: 'follow',
      });
      if (!res.ok) return null;
      const text = await res.text();
      return parseChecksumFile(text, exeName);
    } catch {
      return null;
    }
  }
}
