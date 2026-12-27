import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app, shell } from 'electron';
import { OPENMI_APP_VERSION, type OpenmiCloudClient, type VersionGateResult } from './cloud';

export const OPENMI_DESKTOP_GITHUB_REPO = 'LOWENDLAGANI/Openmi-Desktop';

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

/**
 * In-app GitHub Releases updater for Openmi Desktop.
 * - Optional updates: exposes release info for a medium-sized banner with an Install button.
 * - Mandatory updates (Admin Panel `min_desktop_version` + `desktop_force_update`):
 *   automatically downloads and silently installs the latest GitHub Release on launch without user approval.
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

  constructor(
    private readonly cloudClient: OpenmiCloudClient,
    private readonly onStateChange: (state: UpdaterState) => void
  ) {}

  getState(): UpdaterState {
    return { ...this.state };
  }

  private setState(patch: Partial<UpdaterState>): void {
    this.state = { ...this.state, ...patch };
    this.onStateChange(this.getState());
  }

  private getUpdatesDir(): string {
    const dir = path.join(app.getPath('temp'), 'openmi-desktop-updates');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  /**
   * Runs at app startup: checks Admin Panel version gate AND GitHub Releases.
   * If Admin Panel enforces a minimum version above the current build, immediately
   * downloads and installs the update silently without waiting for user approval.
   */
  async checkOnLaunch(): Promise<UpdaterState> {
    return this.checkForUpdates({ silent: true, allowAutoForceInstall: true });
  }

  async checkForUpdates(opts?: { silent?: boolean; allowAutoForceInstall?: boolean }): Promise<UpdaterState> {
    if (this.state.status === 'downloading' || this.state.status === 'installing') {
      return this.getState();
    }

    const silent = opts?.silent ?? false;
    const allowAutoForceInstall = opts?.allowAutoForceInstall ?? true;

    if (!silent) {
      this.setState({ status: 'checking', error: null });
    }

    // 1. Check Admin Panel version gate (min_desktop_version + desktop_force_update)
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
          gate.message ||
          `Openmi Desktop v${OPENMI_APP_VERSION} is outdated. Minimum required version is v${gate.minVersion}. Updating automatically…`,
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

    // 2. Fetch latest GitHub Release from LOWENDLAGANI/Openmi-Desktop
    let release: GitHubReleaseInfo | null = null;
    try {
      release = await this.fetchLatestGitHubRelease();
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
      this.setState({ release, status: 'available', error: null });
      if (allowAutoForceInstall) {
        // Trigger automatic download + silent install immediately without user approval
        void this.downloadAndInstall({ silentInstall: true });
      }
      return this.getState();
    }

    if (!hasNewerRelease || !release) {
      if (!silent) {
        this.setState({ status: 'up-to-date', release: null, error: null });
      }
      return this.getState();
    }

    // Check if already downloaded and verified in temp cache
    const cachedPath = this.installerPathFor(release);
    if (
      fs.existsSync(cachedPath) &&
      fs.statSync(cachedPath).size > 1_000_000 &&
      (await this.verifySha256(cachedPath, release.sha256))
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

  async downloadAndInstall(opts?: { silentInstall?: boolean }): Promise<UpdaterState> {
    const release = this.state.release;
    if (!release) {
      await this.checkForUpdates({ silent: false, allowAutoForceInstall: false });
    }
    const target = this.state.release;
    if (!target) {
      this.setState({ status: 'error', error: 'No update release available to install.' });
      return this.getState();
    }

    const silentInstall = opts?.silentInstall ?? this.state.mandatory;

    // If already downloaded & valid, launch immediately
    if (this.state.installerPath && fs.existsSync(this.state.installerPath)) {
      const ok = await this.verifySha256(this.state.installerPath, target.sha256);
      if (ok) {
        this.launchInstallerAndQuit(this.state.installerPath, silentInstall);
        return this.getState();
      }
    }

    const filePath = await this.downloadRelease(target);
    if (filePath) {
      this.launchInstallerAndQuit(filePath, silentInstall);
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

        const totalBytes = Number(res.headers.get('content-length') || release.assetSize || 0);
        const writer = fs.createWriteStream(partPath);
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

        const verified = await this.verifySha256(partPath, release.sha256);
        if (!verified) {
          try {
            fs.unlinkSync(partPath);
          } catch {
            // Ignore
          }
          throw new Error('Downloaded installer failed SHA-256 integrity check.');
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
        try {
          if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
        } catch {
          // Ignore
        }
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

  private launchInstallerAndQuit(installerPath: string, silentInstall: boolean): void {
    this.setState({ status: 'installing', error: null });

    if (process.platform === 'win32') {
      if (silentInstall) {
        // Run NSIS silently (/S) without user approval and relaunch Openmi Desktop when done
        const relaunchExe = app.isPackaged ? process.execPath : '';
        const escapedInstaller = installerPath.replace(/"/g, '""');
        const cmdScript = relaunchExe
          ? `start "" /wait "${escapedInstaller}" /S && start "" "${relaunchExe.replace(/"/g, '""')}"`
          : `start "" /wait "${escapedInstaller}" /S`;
        const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', cmdScript], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        });
        child.unref();
      } else {
        const child = spawn(installerPath, ['/S'], {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        });
        child.unref();
      }

      if (app.isPackaged) {
        setTimeout(() => {
          app.quit();
        }, 450);
      }
      return;
    }

    // Non-Windows fallback: open installer / release page
    void shell.openPath(installerPath);
  }

  private installerPathFor(release: GitHubReleaseInfo): string {
    const safeName = release.assetName.replace(/[^a-zA-Z0-9._-]/g, '_');
    return path.join(this.getUpdatesDir(), safeName);
  }

  private async verifySha256(filePath: string, expectedSha256: string | null): Promise<boolean> {
    if (!expectedSha256) return true;
    const expected = expectedSha256.trim().toLowerCase().replace(/^sha256:/, '');
    if (!/^[a-f0-9]{64}$/.test(expected)) return true;

    return new Promise<boolean>((resolve) => {
      const hash = crypto.createHash('sha256');
      const stream = fs.createReadStream(filePath);
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('end', () => resolve(hash.digest('hex').toLowerCase() === expected));
      stream.on('error', () => resolve(false));
    });
  }

  private async fetchLatestGitHubRelease(): Promise<GitHubReleaseInfo | null> {
    try {
      return await this.fetchLatestViaApi();
    } catch (apiErr) {
      // Fallback to public GitHub releases web redirect when unauthenticated API is rate-limited
      try {
        return await this.fetchLatestViaWeb();
      } catch {
        throw apiErr;
      }
    }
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

    const version = dto.tag_name.trim().replace(/^[vV]/, '');
    return {
      version,
      tagName: dto.tag_name.trim(),
      title: (dto.name || dto.tag_name).trim(),
      notes: (dto.body || '').trim(),
      htmlUrl: dto.html_url || `https://github.com/${OPENMI_DESKTOP_GITHUB_REPO}/releases/tag/${dto.tag_name}`,
      assetName: exeAsset.name,
      downloadUrl: exeAsset.browser_download_url,
      assetSize: Number(exeAsset.size || 0),
      sha256: typeof exeAsset.digest === 'string' ? exeAsset.digest : null,
      publishedAt: dto.published_at || '',
    };
  }

  private async fetchLatestViaWeb(): Promise<GitHubReleaseInfo | null> {
    const res = await fetch(`https://github.com/${OPENMI_DESKTOP_GITHUB_REPO}/releases/latest`, {
      headers: { 'User-Agent': `Openmi-Desktop/${OPENMI_APP_VERSION}` },
      redirect: 'follow',
    });
    if (!res.ok) throw new Error(`GitHub web release check failed (HTTP ${res.status})`);
    const finalUrl = res.url;
    const tagMatch = finalUrl.match(/\/releases\/tag\/([^/?#]+)/);
    if (!tagMatch) return null;
    const tagName = decodeURIComponent(tagMatch[1]);
    const version = tagName.replace(/^[vV]/, '');

    const assetsRes = await fetch(
      `https://github.com/${OPENMI_DESKTOP_GITHUB_REPO}/releases/expanded_assets/${encodeURIComponent(tagName)}`,
      { headers: { 'User-Agent': `Openmi-Desktop/${OPENMI_APP_VERSION}` } }
    );
    const html = assetsRes.ok ? await assetsRes.text() : '';
    const hrefMatch = html.match(/href="([^"]*\/releases\/download\/[^"]+\.exe)"/i);
    if (!hrefMatch) return null;
    const downloadUrl = hrefMatch[1].startsWith('http')
      ? hrefMatch[1]
      : `https://github.com${hrefMatch[1]}`;
    const assetName = decodeURIComponent(downloadUrl.split('/').pop() || `Openmi-Desktop-Setup-${version}-x64.exe`);

    return {
      version,
      tagName,
      title: `Openmi Desktop ${tagName}`,
      notes: '',
      htmlUrl: finalUrl,
      assetName,
      downloadUrl,
      assetSize: 0,
      sha256: null,
      publishedAt: '',
    };
  }
}
