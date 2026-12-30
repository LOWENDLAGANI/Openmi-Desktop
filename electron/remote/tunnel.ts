import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import type { TunnelState } from './types';

const execFileAsync = promisify(execFile);

const STARTUP_TIMEOUT_MS = 35_000;
const MIN_BINARY_BYTES = 500_000;
const RECONNECT_BACKOFFS_MS = [3_000, 6_000, 12_000, 25_000];

/**
 * Discovers reachable LAN & Tailscale IPv4 URLs for the given port.
 * Prioritizes Tailscale (100.64.0.0/10) and standard RFC1918 LAN addresses.
 */
export function discoverLanUrls(port: number, bindHost: string): string[] {
  if (bindHost === '127.0.0.1' || bindHost === 'localhost') {
    return [`http://127.0.0.1:${port}`];
  }

  const tailscale: string[] = [];
  const lan: string[] = [];
  const other: string[] = [];

  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family !== 'IPv4' || info.internal) continue;
      const ip = info.address;
      const url = `http://${ip}:${port}`;
      if (isTailscaleIp(ip)) {
        tailscale.push(url);
      } else if (isPrivateLanIp(ip)) {
        lan.push(url);
      } else {
        other.push(url);
      }
    }
  }

  return Array.from(new Set([...tailscale, ...lan, ...other]));
}

function isTailscaleIp(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  return parts.length === 4 && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}

function isPrivateLanIp(ip: string): boolean {
  if (ip.startsWith('192.168.') || ip.startsWith('10.')) return true;
  const parts = ip.split('.').map(Number);
  return parts.length === 4 && parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31;
}

interface DownloadSpec {
  url: string;
  archive?: 'tgz';
}

function getCloudflaredDownloadSpec(): DownloadSpec | null {
  const platform = process.platform;
  const arch = process.arch;

  if (platform === 'win32') {
    if (arch === 'ia32') {
      return {
        url: 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-386.exe',
      };
    }
    // Windows x64 (and arm64 via x64 emulation)
    return {
      url: 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe',
    };
  }

  if (platform === 'linux') {
    if (arch === 'arm64') {
      return {
        url: 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64',
      };
    }
    if (arch === 'arm') {
      return {
        url: 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm',
      };
    }
    return {
      url: 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64',
    };
  }

  if (platform === 'darwin') {
    const file = arch === 'arm64' ? 'cloudflared-darwin-arm64.tgz' : 'cloudflared-darwin-amd64.tgz';
    return {
      url: `https://github.com/cloudflare/cloudflared/releases/latest/download/${file}`,
      archive: 'tgz',
    };
  }

  return null;
}

async function isBinaryExecutable(binPath: string): Promise<boolean> {
  try {
    await execFileAsync(binPath, ['--version'], {
      timeout: 4_000,
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Auto-managed Cloudflare Quick Tunnel (`cloudflared`) so Openmi Android can
 * reach Openmi Desktop from any network (Wi-Fi, 5G/cellular, behind NAT) over
 * encrypted HTTPS without manual port forwarding or installing cloudflared.
 */
export class QuickTunnelManager {
  private proc: ChildProcess | null = null;
  private startupTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private downloadAbort: AbortController | null = null;
  private desiredPort: number | null = null;
  private reconnectAttempt = 0;
  private runToken = 0;

  public state: TunnelState = 'off';
  public url: string | null = null;
  public error: string | null = null;

  private readonly binDir: string;
  private readonly managedBinaryPath: string;

  constructor(
    userDataDir: string,
    private readonly onChange: () => void
  ) {
    this.binDir = path.join(userDataDir, 'bin');
    const exeName = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
    this.managedBinaryPath = path.join(this.binDir, exeName);
  }

  start(localPort: number): void {
    this.stopInternal(false);
    this.desiredPort = localPort;
    this.reconnectAttempt = 0;
    const token = ++this.runToken;
    void this.launch(localPort, token);
  }

  stop(): void {
    this.stopInternal(true);
  }

  private stopInternal(emit: boolean): void {
    this.runToken++;
    this.desiredPort = null;
    this.reconnectAttempt = 0;

    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.downloadAbort) {
      this.downloadAbort.abort();
      this.downloadAbort = null;
    }
    if (this.proc) {
      const p = this.proc;
      this.proc = null;
      try {
        p.kill();
      } catch {
        // Ignore
      }
    }

    this.state = 'off';
    this.url = null;
    this.error = null;
    if (emit) {
      this.onChange();
    }
  }

  private async launch(localPort: number, token: number): Promise<void> {
    this.url = null;
    this.error = null;

    let binaryPath: string;
    try {
      binaryPath = await this.ensureBinary(token);
    } catch (err) {
      if (token !== this.runToken) return;
      this.state = 'error';
      this.url = null;
      this.error =
        err instanceof Error
          ? err.message
          : 'Failed to prepare Cloudflare Tunnel binary (cloudflared).';
      this.onChange();
      return;
    }

    if (token !== this.runToken) return;

    this.state = 'starting';
    this.error = null;
    this.onChange();

    let lastErrorLine = '';

    try {
      // Use --protocol http2 (TCP/443) so the tunnel works reliably across strict
      // corporate/school/cellular NATs and Windows firewalls that block UDP QUIC.
      const proc = spawn(
        binaryPath,
        ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', `http://127.0.0.1:${localPort}`],
        {
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        }
      );
      this.proc = proc;

      this.startupTimer = setTimeout(() => {
        if (token !== this.runToken || this.state === 'connected') return;
        this.error = lastErrorLine
          ? `Cloudflare Tunnel timed out: ${lastErrorLine}`
          : 'Cloudflare Tunnel timed out while connecting. Check your internet connection and retry.';
        this.state = 'error';
        this.url = null;
        if (this.proc === proc) {
          this.proc = null;
          try {
            proc.kill();
          } catch {
            // Ignore
          }
        }
        this.onChange();
      }, STARTUP_TIMEOUT_MS);

      const handleOutput = (chunk: Buffer) => {
        if (token !== this.runToken) return;
        const text = chunk.toString('utf8');
        for (const rawLine of text.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line) continue;
          if (/\bERR\b|error|failed/i.test(line)) {
            lastErrorLine = line.slice(0, 180);
          }
        }

        const match = text.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/);
        if (match && this.url !== match[0]) {
          if (this.startupTimer) {
            clearTimeout(this.startupTimer);
            this.startupTimer = null;
          }
          this.url = match[0];
          this.state = 'connected';
          this.error = null;
          this.reconnectAttempt = 0;
          this.onChange();
        }
      };

      proc.stdout?.on('data', handleOutput);
      proc.stderr?.on('data', handleOutput);

      proc.on('error', (err: NodeJS.ErrnoException) => {
        if (token !== this.runToken) return;
        if (this.startupTimer) {
          clearTimeout(this.startupTimer);
          this.startupTimer = null;
        }
        this.error =
          err.code === 'ENOENT'
            ? 'Could not execute cloudflared. Click Retry to download it again.'
            : err.message;
        this.state = 'error';
        this.url = null;
        if (this.proc === proc) this.proc = null;
        this.onChange();
      });

      proc.on('exit', (code) => {
        if (token !== this.runToken) return;
        if (this.startupTimer) {
          clearTimeout(this.startupTimer);
          this.startupTimer = null;
        }
        if (this.proc === proc) {
          this.proc = null;
        }

        const wasConnected = this.state === 'connected';
        this.url = null;

        if (this.desiredPort !== null && wasConnected) {
          // Unexpected disconnect after being live — auto-reconnect with backoff
          const delayMs =
            RECONNECT_BACKOFFS_MS[Math.min(this.reconnectAttempt, RECONNECT_BACKOFFS_MS.length - 1)];
          this.reconnectAttempt++;
          this.state = 'starting';
          this.error = null;
          this.onChange();
          this.reconnectTimer = setTimeout(() => {
            if (token !== this.runToken || this.desiredPort === null) return;
            void this.launch(this.desiredPort, token);
          }, delayMs);
          return;
        }

        if (this.state !== 'error') {
          if (code && code !== 0) {
            this.error = lastErrorLine
              ? `Cloudflare Tunnel exited (${code}): ${lastErrorLine}`
              : `Cloudflare Tunnel exited with code ${code}`;
            this.state = 'error';
          } else {
            this.state = 'off';
          }
        }
        this.onChange();
      });
    } catch (err) {
      if (token !== this.runToken) return;
      this.state = 'error';
      this.error = err instanceof Error ? err.message : 'Failed to start Cloudflare Tunnel';
      this.onChange();
    }
  }

  private async ensureBinary(token: number): Promise<string> {
    // 1. Prefer cached managed binary if present and valid
    if (fs.existsSync(this.managedBinaryPath)) {
      const stat = fs.statSync(this.managedBinaryPath);
      if (stat.size >= MIN_BINARY_BYTES) {
        return this.managedBinaryPath;
      }
    }

    // 2. Fall back to system PATH `cloudflared` if already installed
    if (await isBinaryExecutable('cloudflared')) {
      return 'cloudflared';
    }

    if (token !== this.runToken) {
      throw new Error('Cancelled');
    }

    // 3. Auto-download official cloudflared binary from Cloudflare's GitHub Releases
    const spec = getCloudflaredDownloadSpec();
    if (!spec) {
      throw new Error(
        `Automatic cloudflared download is not supported on ${process.platform}/${process.arch}. Install cloudflared on PATH.`
      );
    }

    this.state = 'downloading';
    this.error = null;
    this.onChange();

    fs.mkdirSync(this.binDir, { recursive: true });
    const controller = new AbortController();
    this.downloadAbort = controller;

    const tmpPath = `${this.managedBinaryPath}.download-${Date.now()}`;
    try {
      const res = await fetch(spec.url, {
        redirect: 'follow',
        signal: controller.signal,
        headers: { 'User-Agent': 'Openmi-Desktop' },
      });
      if (!res.ok || !res.body) {
        throw new Error(`Failed to download Cloudflare Tunnel (HTTP ${res.status}). Check your internet connection.`);
      }

      const webStream = res.body as unknown as Parameters<typeof Readable.fromWeb>[0];
      await pipeline(Readable.fromWeb(webStream), fs.createWriteStream(tmpPath));

      if (token !== this.runToken) {
        fs.rmSync(tmpPath, { force: true });
        throw new Error('Cancelled');
      }

      if (spec.archive === 'tgz') {
        await execFileAsync('tar', ['-xzf', tmpPath, '-C', this.binDir], {
          timeout: 20_000,
          windowsHide: true,
        });
        fs.rmSync(tmpPath, { force: true });
      } else {
        const stat = fs.statSync(tmpPath);
        if (stat.size < MIN_BINARY_BYTES) {
          fs.rmSync(tmpPath, { force: true });
          throw new Error('Downloaded cloudflared binary was incomplete. Please try again.');
        }
        fs.renameSync(tmpPath, this.managedBinaryPath);
      }

      if (process.platform !== 'win32') {
        fs.chmodSync(this.managedBinaryPath, 0o755);
      }

      return this.managedBinaryPath;
    } catch (err) {
      fs.rmSync(tmpPath, { force: true });
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error('Download cancelled');
      }
      throw err;
    } finally {
      if (this.downloadAbort === controller) {
        this.downloadAbort = null;
      }
    }
  }
}
