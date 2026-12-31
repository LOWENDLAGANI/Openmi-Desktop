import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { clampNormalized, denormalizeCoords } from '../tools';
import type {
  ClickOptions,
  ComputerUseState,
  ComputerUseStateMode,
  DriverActionResult,
  ExecutionDriver,
  NormalizedCoords,
  ScreenCoords,
  ScrollOptions,
} from '../types';

interface DisplayBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  scaleFactor: number;
}

const MAX_CAPTURE_WIDTH = 1280;
const MAX_CAPTURE_HEIGHT = 720;

const WIN_VK_MAP: Record<string, number> = {
  backspace: 0x08,
  tab: 0x09,
  enter: 0x0d,
  return: 0x0d,
  shift: 0x10,
  ctrl: 0x11,
  control: 0x11,
  alt: 0x12,
  option: 0x12,
  esc: 0x1b,
  escape: 0x1b,
  space: 0x20,
  pageup: 0x21,
  pagedown: 0x22,
  end: 0x23,
  home: 0x24,
  left: 0x25,
  up: 0x26,
  right: 0x27,
  down: 0x28,
  delete: 0x2e,
  del: 0x2e,
  meta: 0x5b,
  win: 0x5b,
  cmd: 0x5b,
  command: 0x5b,
  super: 0x5b,
  f1: 0x70,
  f2: 0x71,
  f3: 0x72,
  f4: 0x73,
  f5: 0x74,
  f6: 0x75,
  f7: 0x76,
  f8: 0x77,
  f9: 0x78,
  f10: 0x79,
  f11: 0x7a,
  f12: 0x7b,
};

function resolveWinVirtualKey(key: string): number | null {
  const lower = key.trim().toLowerCase();
  if (WIN_VK_MAP[lower] != null) return WIN_VK_MAP[lower];
  if (lower.length === 1) {
    const code = lower.toUpperCase().charCodeAt(0);
    if ((code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a)) {
      return code;
    }
  }
  return null;
}

/**
 * Persistent background PowerShell/.NET Win32 SendInput bridge for Windows.
 * Zero native Node-API addons required (keeps electron-builder builds completely clean),
 * while avoiding per-action process spawn latency.
 */
class WindowsInputBridge {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private ready = false;
  private buffer = '';
  private pending: Array<{ resolve: (line: string) => void; reject: (err: Error) => void }> = [];

  private ensureProcess(): void {
    if (this.proc && !this.proc.killed) return;

    const script = [
      'Add-Type -TypeDefinition @"',
      'using System;',
      'using System.Runtime.InteropServices;',
      'public static class OpenmiWinInput {',
      '  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public InputUnion U; }',
      '  [StructLayout(LayoutKind.Explicit)] public struct InputUnion {',
      '    [FieldOffset(0)] public MOUSEINPUT mi;',
      '    [FieldOffset(0)] public KEYBDINPUT ki;',
      '  }',
      '  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT {',
      '    public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;',
      '  }',
      '  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT {',
      '    public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;',
      '  }',
      '  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);',
      '  [DllImport("user32.dll")] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);',
      '  public static void Click(int x, int y, bool rightBtn, bool dbl) {',
      '    SetCursorPos(x, y);',
      '    uint down = rightBtn ? 0x0008u : 0x0002u;',
      '    uint up = rightBtn ? 0x0010u : 0x0004u;',
      '    int reps = dbl ? 2 : 1;',
      '    for (int i = 0; i < reps; i++) {',
      '      INPUT[] arr = new INPUT[2];',
      '      arr[0].type = 0; arr[0].U.mi.dwFlags = down;',
      '      arr[1].type = 0; arr[1].U.mi.dwFlags = up;',
      '      SendInput(2, arr, Marshal.SizeOf(typeof(INPUT)));',
      '      if (dbl && i == 0) System.Threading.Thread.Sleep(55);',
      '    }',
      '  }',
      '  public static void Wheel(int x, int y, int delta, bool horizontal) {',
      '    SetCursorPos(x, y);',
      '    INPUT[] arr = new INPUT[1];',
      '    arr[0].type = 0;',
      '    arr[0].U.mi.dwFlags = horizontal ? 0x1000u : 0x0800u;',
      '    arr[0].U.mi.mouseData = unchecked((uint)delta);',
      '    SendInput(1, arr, Marshal.SizeOf(typeof(INPUT)));',
      '  }',
      '  public static void KeyCombo(ushort[] vks) {',
      '    INPUT[] arr = new INPUT[vks.Length * 2];',
      '    for (int i = 0; i < vks.Length; i++) {',
      '      arr[i].type = 1; arr[i].U.ki.wVk = vks[i]; arr[i].U.ki.dwFlags = 0;',
      '    }',
      '    for (int i = 0; i < vks.Length; i++) {',
      '      int idx = vks.Length + i;',
      '      arr[idx].type = 1; arr[idx].U.ki.wVk = vks[vks.Length - 1 - i]; arr[idx].U.ki.dwFlags = 0x0002u;',
      '    }',
      '    SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT)));',
      '  }',
      '  public static void TypeUnicode(string text) {',
      '    if (string.IsNullOrEmpty(text)) return;',
      '    INPUT[] arr = new INPUT[text.Length * 2];',
      '    for (int i = 0; i < text.Length; i++) {',
      '      ushort ch = (ushort)text[i];',
      '      arr[i * 2].type = 1; arr[i * 2].U.ki.wScan = ch; arr[i * 2].U.ki.dwFlags = 0x0004u;',
      '      arr[i * 2 + 1].type = 1; arr[i * 2 + 1].U.ki.wScan = ch; arr[i * 2 + 1].U.ki.dwFlags = 0x0004u | 0x0002u;',
      '    }',
      '    SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT)));',
      '  }',
      '  public static void ReleaseAll() {',
      '    ushort[] mods = new ushort[] { 0x10, 0x11, 0x12, 0x5B, 0x5C };',
      '    INPUT[] arr = new INPUT[mods.Length + 2];',
      '    for (int i = 0; i < mods.Length; i++) {',
      '      arr[i].type = 1; arr[i].U.ki.wVk = mods[i]; arr[i].U.ki.dwFlags = 0x0002u;',
      '    }',
      '    arr[mods.Length].type = 0; arr[mods.Length].U.mi.dwFlags = 0x0004u;',
      '    arr[mods.Length + 1].type = 0; arr[mods.Length + 1].U.mi.dwFlags = 0x0010u;',
      '    SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT)));',
      '  }',
      '}',
      '"@',
      '[Console]::Out.WriteLine("READY")',
      'while (($line = [Console]::In.ReadLine()) -ne $null) {',
      '  try {',
      '    $cmd = $line | ConvertFrom-Json',
      '    switch ($cmd.op) {',
      '      "click" { [OpenmiWinInput]::Click([int]$cmd.x, [int]$cmd.y, [bool]$cmd.right, [bool]$cmd.dbl) }',
      '      "wheel" { [OpenmiWinInput]::Wheel([int]$cmd.x, [int]$cmd.y, [int]$cmd.delta, [bool]$cmd.horiz) }',
      '      "keys" { [ushort[]]$vks = $cmd.vks; [OpenmiWinInput]::KeyCombo($vks) }',
      '      "type" { [OpenmiWinInput]::TypeUnicode([string]$cmd.text) }',
      '      "release" { [OpenmiWinInput]::ReleaseAll() }',
      '    }',
      '    [Console]::Out.WriteLine("OK")',
      '  } catch {',
      '    [Console]::Out.WriteLine("ERR:" + $_.Exception.Message)',
      '  }',
      '}',
    ].join('\n');

    this.proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
    });

    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk: string) => {
      this.buffer += chunk;
      const lines = this.buffer.split(/\r?\n/);
      this.buffer = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        if (!this.ready && trimmed === 'READY') {
          this.ready = true;
          continue;
        }
        const waiter = this.pending.shift();
        if (waiter) waiter.resolve(trimmed);
      }
    });

    this.proc.on('exit', () => {
      this.ready = false;
      this.proc = null;
      while (this.pending.length > 0) {
        this.pending.shift()?.reject(new Error('Windows input bridge exited unexpectedly'));
      }
    });
  }

  async send(payload: Record<string, unknown>): Promise<void> {
    this.ensureProcess();
    if (!this.proc) throw new Error('Failed to start Windows input bridge');
    const line = await new Promise<string>((resolve, reject) => {
      this.pending.push({ resolve, reject });
      this.proc!.stdin.write(`${JSON.stringify(payload)}\n`);
    });
    if (line.startsWith('ERR:')) {
      throw new Error(line.slice(4));
    }
  }

  dispose(): void {
    if (this.proc && !this.proc.killed) {
      this.proc.kill();
    }
    this.proc = null;
    this.ready = false;
  }
}

/**
 * Layer 4b: NativeOSDriver using Electron desktopCapturer + zero-native-addon OS input.
 * Translates normalized 0-1000 coordinates to logical screen pixels while handling HiDPI scaling.
 */
export class NativeOSDriver implements ExecutionDriver {
  readonly name = 'NativeOSDriver (desktopCapturer + OS Input)';
  readonly kind = 'os' as const;

  private readonly winBridge = new WindowsInputBridge();

  private async getElectronModules(): Promise<typeof import('electron')> {
    return import('electron');
  }

  private getDisplayBoundsSync(): DisplayBounds {
    try {
      // Dynamic require works cleanly in Electron CJS bundle without breaking headless Node unit tests
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { screen } = require('electron') as typeof import('electron');
      const primary = screen.getPrimaryDisplay();
      return {
        x: primary.bounds.x,
        y: primary.bounds.y,
        width: primary.bounds.width,
        height: primary.bounds.height,
        scaleFactor: primary.scaleFactor || 1,
      };
    } catch {
      return { x: 0, y: 0, width: 1280, height: 720, scaleFactor: 1 };
    }
  }

  resolveScreenCoords(coords: NormalizedCoords): ScreenCoords {
    const bounds = this.getDisplayBoundsSync();
    return denormalizeCoords(coords, bounds);
  }

  /**
   * Convert normalized 0-1000 coordinates into physical screen coordinates for Win32 SetCursorPos
   * when DPI scaling is active.
   */
  private toPhysicalCoords(coords: NormalizedCoords): { logical: ScreenCoords; physical: ScreenCoords } {
    const bounds = this.getDisplayBoundsSync();
    const logical = denormalizeCoords(coords, bounds);
    const scale = bounds.scaleFactor || 1;
    const physical: ScreenCoords = {
      x: Math.round(logical.x * scale),
      y: Math.round(logical.y * scale),
    };
    return { logical, physical };
  }

  async getState(_mode: ComputerUseStateMode): Promise<ComputerUseState> {
    const { desktopCapturer, screen } = await this.getElectronModules();
    const primary = screen.getPrimaryDisplay();
    const { width: logicalW, height: logicalH } = primary.bounds;

    // Downscale proportionally to <= 1280x720 to save vision tokens
    const ratio = Math.min(1, MAX_CAPTURE_WIDTH / logicalW, MAX_CAPTURE_HEIGHT / logicalH);
    const thumbW = Math.max(320, Math.round(logicalW * ratio));
    const thumbH = Math.max(180, Math.round(logicalH * ratio));

    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: thumbW, height: thumbH },
      fetchWindowIcons: false,
    });

    const primarySource =
      sources.find((s) => s.display_id === String(primary.id)) ?? sources[0];

    if (!primarySource) {
      throw new Error('desktopCapturer returned no screen sources');
    }

    const jpegBuf = primarySource.thumbnail.toJPEG(74);

    return {
      mode: 'screen',
      driver: 'os',
      timestamp: new Date().toISOString(),
      title: primarySource.name,
      width: thumbW,
      height: thumbH,
      mimeType: 'image/jpeg',
      screenshotBase64: jpegBuf.toString('base64'),
    };
  }

  async click(options: ClickOptions): Promise<DriverActionResult> {
    const norm: NormalizedCoords = {
      x: clampNormalized(options.x),
      y: clampNormalized(options.y),
    };
    const { logical, physical } = this.toPhysicalCoords(norm);
    const right = options.button === 'right';
    const dbl = Boolean(options.double);

    if (process.platform === 'win32') {
      await this.winBridge.send({
        op: 'click',
        x: physical.x,
        y: physical.y,
        right,
        dbl,
      });
    } else if (process.platform === 'linux') {
      const btn = right ? '3' : '1';
      const args = ['mousemove', String(logical.x), String(logical.y), 'click'];
      if (dbl) args.push('--repeat', '2', '--delay', '50');
      args.push(btn);
      this.execLinuxTool('xdotool', args);
    } else if (process.platform === 'darwin') {
      // macOS fallback using cliclick if installed, otherwise AppleScript
      const cmd = dbl ? `dc:${logical.x},${logical.y}` : right ? `rc:${logical.x},${logical.y}` : `c:${logical.x},${logical.y}`;
      const res = spawnSync('cliclick', [cmd], { encoding: 'utf8' });
      if (res.status !== 0) {
        throw new Error('macOS native click requires cliclick or Accessibility permission.');
      }
    }

    return {
      ok: true,
      summary: `${dbl ? 'Double-clicked' : right ? 'Right-clicked' : 'Clicked'} screen (${norm.x}, ${norm.y})`,
      screenCoords: logical,
    };
  }

  async typeText(text: string): Promise<DriverActionResult> {
    if (!text) return { ok: true, summary: 'Typed 0 characters' };

    // Clipboard paste fallback for long strings or multiline text to avoid dropped characters
    if (text.length > 24 || /[\n\r\t]/.test(text)) {
      try {
        const { clipboard } = await this.getElectronModules();
        const prev = clipboard.readText();
        clipboard.writeText(text);
        await this.pressKey([process.platform === 'darwin' ? 'cmd' : 'ctrl', 'v']);
        // Restore clipboard after paste settles
        setTimeout(() => {
          try {
            clipboard.writeText(prev);
          } catch {
            // ignore clipboard restore failure
          }
        }, 250);
        return {
          ok: true,
          summary: `Pasted ${text.length} characters via clipboard fallback`,
        };
      } catch {
        // Fall through to direct unicode typing
      }
    }

    if (process.platform === 'win32') {
      await this.winBridge.send({ op: 'type', text });
    } else if (process.platform === 'linux') {
      this.execLinuxTool('xdotool', ['type', '--delay', '12', '--', text]);
    } else if (process.platform === 'darwin') {
      const escaped = text.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      spawnSync('osascript', ['-e', `tell application "System Events" to keystroke "${escaped}"`]);
    }

    return {
      ok: true,
      summary: `Typed ${text.length} character${text.length === 1 ? '' : 's'}`,
    };
  }

  async pressKey(keys: string[]): Promise<DriverActionResult> {
    if (keys.length === 0) return { ok: false, summary: 'No keys specified' };

    if (process.platform === 'win32') {
      const vks = keys.map(resolveWinVirtualKey).filter((v): v is number => v != null);
      if (vks.length === 0) {
        return { ok: false, summary: `Unsupported key combination: ${keys.join('+')}` };
      }
      await this.winBridge.send({ op: 'keys', vks });
    } else if (process.platform === 'linux') {
      const combo = keys.map((k) => this.mapXdotoolKey(k)).join('+');
      this.execLinuxTool('xdotool', ['key', combo]);
    } else if (process.platform === 'darwin') {
      const mainKey = keys[keys.length - 1];
      const mods = keys
        .slice(0, -1)
        .map((m) => {
          const l = m.toLowerCase();
          if (l === 'cmd' || l === 'command' || l === 'meta') return 'command down';
          if (l === 'ctrl' || l === 'control') return 'control down';
          if (l === 'alt' || l === 'option') return 'option down';
          if (l === 'shift') return 'shift down';
          return '';
        })
        .filter(Boolean);
      const using = mods.length > 0 ? ` using {${mods.join(', ')}}` : '';
      spawnSync('osascript', [
        '-e',
        `tell application "System Events" to keystroke "${mainKey.replace(/"/g, '\\"')}"${using}`,
      ]);
    }

    return {
      ok: true,
      summary: `Pressed ${keys.join('+')}`,
    };
  }

  async scroll(options: ScrollOptions): Promise<DriverActionResult> {
    const norm: NormalizedCoords = {
      x: clampNormalized(options.x),
      y: clampNormalized(options.y),
    };
    const { logical, physical } = this.toPhysicalCoords(norm);
    const amount = Math.max(1, Math.min(20, Number(options.amount) || 3));
    const horiz = options.direction === 'left' || options.direction === 'right';
    const sign = options.direction === 'up' || options.direction === 'right' ? 1 : -1;
    const delta = sign * amount * 120;

    if (process.platform === 'win32') {
      await this.winBridge.send({
        op: 'wheel',
        x: physical.x,
        y: physical.y,
        delta,
        horiz,
      });
    } else if (process.platform === 'linux') {
      const btn =
        options.direction === 'up'
          ? '4'
          : options.direction === 'down'
            ? '5'
            : options.direction === 'left'
              ? '6'
              : '7';
      this.execLinuxTool('xdotool', [
        'mousemove',
        String(logical.x),
        String(logical.y),
        'click',
        '--repeat',
        String(amount),
        btn,
      ]);
    }

    return {
      ok: true,
      summary: `Scrolled ${options.direction} (${amount}) at (${norm.x}, ${norm.y})`,
      screenCoords: logical,
    };
  }

  async releaseAllInputs(): Promise<void> {
    if (process.platform === 'win32') {
      await this.winBridge.send({ op: 'release' }).catch(() => {});
    } else if (process.platform === 'linux') {
      spawnSync('xdotool', ['keyup', 'Control_L', 'Shift_L', 'Alt_L', 'Super_L', 'mouseup', '1', '3']);
    }
  }

  async dispose(): Promise<void> {
    await this.releaseAllInputs().catch(() => {});
    this.winBridge.dispose();
  }

  private execLinuxTool(cmd: string, args: string[]): void {
    const res = spawnSync(cmd, args, { encoding: 'utf8' });
    if (res.error) {
      throw new Error(`Native OS input requires "${cmd}" on Linux: ${res.error.message}`);
    }
    if (res.status !== 0) {
      throw new Error(`${cmd} exited with code ${res.status}: ${res.stderr?.trim() || 'unknown error'}`);
    }
  }

  private mapXdotoolKey(key: string): string {
    const map: Record<string, string> = {
      ctrl: 'Control_L',
      control: 'Control_L',
      alt: 'Alt_L',
      shift: 'Shift_L',
      meta: 'Super_L',
      cmd: 'Super_L',
      enter: 'Return',
      return: 'Return',
      esc: 'Escape',
      escape: 'Escape',
      tab: 'Tab',
      space: 'space',
      backspace: 'BackSpace',
      delete: 'Delete',
      up: 'Up',
      down: 'Down',
      left: 'Left',
      right: 'Right',
    };
    return map[key.toLowerCase()] ?? key;
  }
}
