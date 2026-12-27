import os from 'node:os';
import { spawn, type ChildProcess } from 'node:child_process';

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

/**
 * Optional internet tunnel using `cloudflared` quick tunnel so Openmi Android
 * can reach Openmi Desktop from outside the local Wi-Fi network without port forwarding.
 */
export class QuickTunnelManager {
  private proc: ChildProcess | null = null;
  public state: 'off' | 'starting' | 'connected' | 'error' = 'off';
  public url: string | null = null;
  public error: string | null = null;

  constructor(private readonly onChange: () => void) {}

  start(localPort: number): void {
    this.stop();
    this.state = 'starting';
    this.url = null;
    this.error = null;
    this.onChange();

    try {
      const proc = spawn(
        'cloudflared',
        ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${localPort}`],
        {
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        }
      );
      this.proc = proc;

      const handleOutput = (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        const match = text.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/);
        if (match && this.url !== match[0]) {
          this.url = match[0];
          this.state = 'connected';
          this.error = null;
          this.onChange();
        }
      };

      proc.stdout?.on('data', handleOutput);
      proc.stderr?.on('data', handleOutput);

      proc.on('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') {
          this.error =
            'cloudflared is not installed on PATH. Install Cloudflare Tunnel or use LAN / Tailscale / Custom URL.';
        } else {
          this.error = err.message;
        }
        this.state = 'error';
        this.url = null;
        this.proc = null;
        this.onChange();
      });

      proc.on('exit', (code) => {
        if (this.proc !== proc) return;
        this.proc = null;
        if (this.state !== 'error') {
          this.state = 'off';
          this.url = null;
          if (code && code !== 0) {
            this.error = `Tunnel exited with code ${code}`;
            this.state = 'error';
          }
        }
        this.onChange();
      });
    } catch (err) {
      this.state = 'error';
      this.error = err instanceof Error ? err.message : 'Failed to start internet tunnel';
      this.onChange();
    }
  }

  stop(): void {
    if (this.proc) {
      try {
        this.proc.kill();
      } catch {
        // Ignore
      }
      this.proc = null;
    }
    this.state = 'off';
    this.url = null;
    this.error = null;
    this.onChange();
  }
}
