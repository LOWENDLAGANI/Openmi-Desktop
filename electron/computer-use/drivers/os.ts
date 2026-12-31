import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { clampNormalized, denormalizeCoords } from '../tools';
import type {
  ClickElementOptions,
  ClickOptions,
  ComputerUseState,
  ComputerUseStateMode,
  DriverActionResult,
  ExecutionDriver,
  NormalizedCoords,
  ScreenCoords,
  ScrollOptions,
  UiElementBounds,
  UiElementInfo,
} from '../types';

export interface DisplayBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  scaleFactor: number;
}

export interface ResolvedWinKey {
  key: string;
  vk: number;
  extended: boolean;
}

export type WinKeyComboResolution =
  | { ok: true; keys: ResolvedWinKey[] }
  | { ok: false; error: string };

export interface LiveUiElementCheck {
  exists: boolean;
  enabled?: boolean;
  offscreen?: boolean;
  name?: string;
  windowHandle?: string;
  bounds?: UiElementBounds;
}

export type StaleElementCheckResult =
  | { ok: true; center: NormalizedCoords }
  | { ok: false; reason: string };

const MAX_CAPTURE_WIDTH = 1280;
const MAX_CAPTURE_HEIGHT = 720;
export const MAX_UI_ELEMENTS = 150;
export const DEFAULT_UIA_TIMEOUT_MS = 2500;
const BRIDGE_UIA_RPC_TIMEOUT_MS = 4500;

export const VK_LWIN = 0x5b;
export const VK_RWIN = 0x5c;
const VK_CONTROL = 0x11;
const VK_ALT = 0x12;
const VK_DELETE = 0x2e;
const VK_KEY_L = 0x4c;

const WIN_VK_MAP: Record<string, number> = {
  backspace: 0x08,
  tab: 0x09,
  enter: 0x0d,
  return: 0x0d,
  shift: 0x10,
  ctrl: VK_CONTROL,
  control: VK_CONTROL,
  alt: VK_ALT,
  option: VK_ALT,
  capslock: 0x14,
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
  printscreen: 0x2c,
  prtsc: 0x2c,
  insert: 0x2d,
  ins: 0x2d,
  delete: VK_DELETE,
  del: VK_DELETE,
  meta: VK_LWIN,
  win: VK_LWIN,
  lwin: VK_LWIN,
  cmd: VK_LWIN,
  command: VK_LWIN,
  super: VK_LWIN,
  rwin: VK_RWIN,
  apps: 0x5d,
  menu: 0x5d,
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

const EXTENDED_VK_SET = new Set<number>([
  0x21, // PageUp
  0x22, // PageDown
  0x23, // End
  0x24, // Home
  0x25, // Left
  0x26, // Up
  0x27, // Right
  0x28, // Down
  0x2c, // PrintScreen
  0x2d, // Insert
  VK_DELETE,
  VK_LWIN,
  VK_RWIN,
  0x5d, // Apps/Menu
  0xa3, // VK_RCONTROL
  0xa5, // VK_RMENU
]);

export function resolveWinVirtualKey(key: string): ResolvedWinKey | null {
  const trimmed = key.trim();
  const lower = trimmed.toLowerCase();
  if (!lower) return null;

  const mapped = WIN_VK_MAP[lower];
  if (mapped != null) {
    return {
      key: trimmed,
      vk: mapped,
      extended: EXTENDED_VK_SET.has(mapped),
    };
  }

  if (lower.length === 1) {
    const code = lower.toUpperCase().charCodeAt(0);
    if ((code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a)) {
      return {
        key: trimmed,
        vk: code,
        extended: false,
      };
    }
  }

  return null;
}

/**
 * Resolve a key sequence for Windows SendInput.
 * - Maps win/meta/super to VK_LWIN (0x5B) with KEYEVENTF_EXTENDEDKEY.
 * - Rejects unknown keys with a clear error instead of silently dropping them.
 * - Blocks Win+L (locks workstation) and Ctrl+Alt+Del (Secure Attention Sequence).
 */
export function resolveWinKeyCombo(keys: string[]): WinKeyComboResolution {
  if (!Array.isArray(keys) || keys.length === 0) {
    return { ok: false, error: 'No keys specified.' };
  }

  const resolved: ResolvedWinKey[] = [];
  const unknown: string[] = [];

  for (const rawKey of keys) {
    const entry = resolveWinVirtualKey(String(rawKey ?? ''));
    if (!entry) {
      unknown.push(String(rawKey ?? ''));
    } else {
      resolved.push(entry);
    }
  }

  if (unknown.length > 0) {
    return {
      ok: false,
      error: `Unknown key${unknown.length === 1 ? '' : 's'}: ${unknown.map((k) => `"${k}"`).join(', ')}.`,
    };
  }

  const vkSet = new Set<number>(resolved.map((r) => r.vk));
  if ((vkSet.has(VK_LWIN) || vkSet.has(VK_RWIN)) && vkSet.has(VK_KEY_L)) {
    return {
      ok: false,
      error: 'Blocked key combination: Win+L is not allowed because it locks the workstation.',
    };
  }

  if (vkSet.has(VK_CONTROL) && vkSet.has(VK_ALT) && vkSet.has(VK_DELETE)) {
    return {
      ok: false,
      error: 'Blocked key combination: Ctrl+Alt+Del is not allowed.',
    };
  }

  return { ok: true, keys: resolved };
}

/**
 * Convert normalized 0-1000 coordinates into logical DIP coordinates (for Electron overlays)
 * and physical screen pixels (for Per-Monitor-V2 DPI-aware Win32 SetCursorPos).
 * Scaling is applied exactly once.
 */
export function toPhysicalCoords(
  coords: NormalizedCoords,
  bounds: DisplayBounds
): { logical: ScreenCoords; physical: ScreenCoords } {
  const logical = denormalizeCoords(coords, bounds);
  const scale = Number.isFinite(bounds.scaleFactor) && bounds.scaleFactor > 0 ? bounds.scaleFactor : 1;
  const physical: ScreenCoords = {
    x: Math.round(logical.x * scale),
    y: Math.round(logical.y * scale),
  };
  return { logical, physical };
}

/**
 * Convert physical screen coordinates (from Per-Monitor-V2 DPI-aware UI Automation)
 * into logical DIP coordinates for Electron overlays.
 */
export function physicalToLogicalCoords(
  physical: ScreenCoords,
  bounds: DisplayBounds
): ScreenCoords {
  const scale = Number.isFinite(bounds.scaleFactor) && bounds.scaleFactor > 0 ? bounds.scaleFactor : 1;
  return {
    x: Math.round(physical.x / scale),
    y: Math.round(physical.y / scale),
  };
}

/**
 * Convert a physical bounding rectangle (from Per-Monitor-V2 DPI-aware UI Automation)
 * into normalized 0-1000 display coordinates.
 */
export function physicalBoundsToNormalized(
  rect: { x: number; y: number; width: number; height: number },
  bounds: DisplayBounds
): UiElementBounds {
  const scale = Number.isFinite(bounds.scaleFactor) && bounds.scaleFactor > 0 ? bounds.scaleFactor : 1;
  const physOriginX = bounds.x * scale;
  const physOriginY = bounds.y * scale;
  const physW = Math.max(1, bounds.width * scale);
  const physH = Math.max(1, bounds.height * scale);

  const x = clampNormalized(((rect.x - physOriginX) / physW) * 1000);
  const y = clampNormalized(((rect.y - physOriginY) / physH) * 1000);
  const right = clampNormalized(((rect.x + rect.width - physOriginX) / physW) * 1000);
  const bottom = clampNormalized(((rect.y + rect.height - physOriginY) / physH) * 1000);

  return {
    x,
    y,
    width: Math.max(0, right - x),
    height: Math.max(0, bottom - y),
  };
}

/**
 * Verify that a previously captured UI Automation element still exists with the same
 * name and foreground window, is enabled/visible, and resolve its current center.
 */
export function verifyElementBeforeClick(
  expected: UiElementInfo | null | undefined,
  live: LiveUiElementCheck
): StaleElementCheckResult {
  if (!expected) {
    return {
      ok: false,
      reason: 'Stale element: ID not found in latest get_state snapshot. Call get_state to refresh.',
    };
  }
  if (!live.exists) {
    return {
      ok: false,
      reason: `Stale element #${expected.id} ("${expected.name}"): element no longer exists. Call get_state to refresh.`,
    };
  }
  if (expected.windowHandle && live.windowHandle && live.windowHandle !== expected.windowHandle) {
    return {
      ok: false,
      reason: `Stale element #${expected.id} ("${expected.name}"): foreground window changed since last get_state. Call get_state to refresh.`,
    };
  }
  if (live.enabled === false) {
    return {
      ok: false,
      reason: `Stale element #${expected.id} ("${expected.name}"): element is now disabled. Call get_state to refresh.`,
    };
  }
  if (live.offscreen === true) {
    return {
      ok: false,
      reason: `Stale element #${expected.id} ("${expected.name}"): element is now offscreen/hidden. Call get_state to refresh.`,
    };
  }
  if (live.name !== undefined && live.name.trim() !== expected.name.trim()) {
    return {
      ok: false,
      reason: `Stale element #${expected.id}: element name changed from "${expected.name}" to "${live.name}". Call get_state to refresh.`,
    };
  }
  const b = live.bounds;
  if (!b || b.width <= 0 || b.height <= 0) {
    return {
      ok: false,
      reason: `Stale element #${expected.id} ("${expected.name}"): element has empty bounds. Call get_state to refresh.`,
    };
  }

  return {
    ok: true,
    center: {
      x: clampNormalized(b.x + b.width / 2),
      y: clampNormalized(b.y + b.height / 2),
    },
  };
}

interface RawUiaElement {
  id: number;
  role: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  isPassword?: boolean;
}

interface RawUiaSnapshotResponse {
  hwnd: string;
  windowTitle: string;
  timedOut: boolean;
  elements: RawUiaElement[];
}

interface RawElementAtPointResponse {
  found: boolean;
  role?: string;
  name?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  isPassword?: boolean;
  hwnd?: string;
  windowTitle?: string;
}

interface RawVerifyClickResponse {
  ok: boolean;
  stale?: boolean;
  reason?: string;
  cx?: number;
  cy?: number;
}

interface RawForegroundWindowResponse {
  hwnd: string;
  windowTitle: string;
}

/**
 * Persistent background PowerShell/.NET Win32 SendInput + UI Automation bridge for Windows.
 * Zero native Node-API addons required (keeps electron-builder builds completely clean),
 * while avoiding per-action process spawn latency.
 *
 * Calls SetProcessDpiAwarenessContext(-4) (Per-Monitor V2) before any screen, UIA, or input API.
 */
class WindowsInputBridge {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private ready = false;
  private buffer = '';
  private pending: Array<{
    resolve: (line: string) => void;
    reject: (err: Error) => void;
    timer?: NodeJS.Timeout;
  }> = [];

  private ensureProcess(): void {
    if (this.proc && !this.proc.killed) return;

    const script = [
      'Add-Type -AssemblyName UIAutomationClient',
      'Add-Type -AssemblyName UIAutomationTypes',
      'Add-Type -AssemblyName WindowsBase',
      'Add-Type -ReferencedAssemblies UIAutomationClient,UIAutomationTypes,WindowsBase -TypeDefinition @"',
      'using System;',
      'using System.Collections.Generic;',
      'using System.Diagnostics;',
      'using System.Globalization;',
      'using System.Runtime.InteropServices;',
      'using System.Text;',
      'using System.Windows;',
      'using System.Windows.Automation;',
      'public static class OpenmiWinInput {',
      '  private const uint KEYEVENTF_EXTENDEDKEY = 0x0001u;',
      '  private const uint KEYEVENTF_KEYUP = 0x0002u;',
      '  private const uint KEYEVENTF_UNICODE = 0x0004u;',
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
      '  [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr SetProcessDpiAwarenessContext(IntPtr dpiContext);',
      '  [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();',
      '  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);',
      '  [DllImport("user32.dll")] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);',
      '  [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();',
      '  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);',
      '  private class SnapshotEntry {',
      '    public AutomationElement Element;',
      '    public string Name;',
      '    public string Role;',
      '    public IntPtr Hwnd;',
      '    public bool IsPassword;',
      '  }',
      '  private static readonly Dictionary<int, SnapshotEntry> _snapshot = new Dictionary<int, SnapshotEntry>();',
      '  public static void EnableDpiAwareness() {',
      '    try {',
      '      IntPtr res = SetProcessDpiAwarenessContext(new IntPtr(-4));',
      '      if (res == IntPtr.Zero) { SetProcessDPIAware(); }',
      '    } catch {',
      '      try { SetProcessDPIAware(); } catch {}',
      '    }',
      '  }',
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
      '  private static void SendKeyEvent(ushort vk, bool extended, bool keyUp) {',
      '    INPUT[] arr = new INPUT[1];',
      '    arr[0].type = 1;',
      '    arr[0].U.ki.wVk = vk;',
      '    uint flags = 0u;',
      '    if (extended) flags |= KEYEVENTF_EXTENDEDKEY;',
      '    if (keyUp) flags |= KEYEVENTF_KEYUP;',
      '    arr[0].U.ki.dwFlags = flags;',
      '    uint sent = SendInput(1, arr, Marshal.SizeOf(typeof(INPUT)));',
      '    if (sent == 0) {',
      '      throw new InvalidOperationException("SendInput failed for VK 0x" + vk.ToString("X2"));',
      '    }',
      '  }',
      '  public static void KeyCombo(ushort[] vks, bool[] ext) {',
      '    if (vks == null || vks.Length == 0) return;',
      '    int pressed = 0;',
      '    try {',
      '      for (int i = 0; i < vks.Length; i++) {',
      '        bool isExt = (ext != null && i < ext.Length) && ext[i];',
      '        SendKeyEvent(vks[i], isExt, false);',
      '        pressed++;',
      '        if (vks.Length > 1 && i < vks.Length - 1) {',
      '          System.Threading.Thread.Sleep(15);',
      '        }',
      '      }',
      '      System.Threading.Thread.Sleep(vks.Length == 1 ? 20 : 25);',
      '    } finally {',
      '      for (int i = pressed - 1; i >= 0; i--) {',
      '        bool isExt = (ext != null && i < ext.Length) && ext[i];',
      '        try {',
      '          INPUT[] arr = new INPUT[1];',
      '          arr[0].type = 1;',
      '          arr[0].U.ki.wVk = vks[i];',
      '          uint flags = KEYEVENTF_KEYUP;',
      '          if (isExt) flags |= KEYEVENTF_EXTENDEDKEY;',
      '          arr[0].U.ki.dwFlags = flags;',
      '          SendInput(1, arr, Marshal.SizeOf(typeof(INPUT)));',
      '        } catch {}',
      '      }',
      '    }',
      '  }',
      '  public static void TypeUnicode(string text) {',
      '    if (string.IsNullOrEmpty(text)) return;',
      '    INPUT[] arr = new INPUT[text.Length * 2];',
      '    for (int i = 0; i < text.Length; i++) {',
      '      ushort ch = (ushort)text[i];',
      '      arr[i * 2].type = 1; arr[i * 2].U.ki.wScan = ch; arr[i * 2].U.ki.dwFlags = KEYEVENTF_UNICODE;',
      '      arr[i * 2 + 1].type = 1; arr[i * 2 + 1].U.ki.wScan = ch; arr[i * 2 + 1].U.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;',
      '    }',
      '    SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT)));',
      '  }',
      '  public static void ReleaseAll() {',
      '    ushort[] mods = new ushort[] { 0x10, 0x11, 0x12, 0x5B, 0x5C };',
      '    INPUT[] arr = new INPUT[mods.Length + 2];',
      '    for (int i = 0; i < mods.Length; i++) {',
      '      arr[i].type = 1; arr[i].U.ki.wVk = mods[i];',
      '      uint flags = KEYEVENTF_KEYUP;',
      '      if (mods[i] == 0x5B || mods[i] == 0x5C) flags |= KEYEVENTF_EXTENDEDKEY;',
      '      arr[i].U.ki.dwFlags = flags;',
      '    }',
      '    arr[mods.Length].type = 0; arr[mods.Length].U.mi.dwFlags = 0x0004u;',
      '    arr[mods.Length + 1].type = 0; arr[mods.Length + 1].U.mi.dwFlags = 0x0010u;',
      '    SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT)));',
      '  }',
      '  private static string EscapeJson(string s) {',
      '    if (string.IsNullOrEmpty(s)) return "";',
      '    StringBuilder sb = new StringBuilder(s.Length + 16);',
      '    foreach (char c in s) {',
      '      switch (c) {',
      '        case \'\\\\\': sb.Append("\\\\\\\\"); break;',
      '        case \'"\': sb.Append("\\\\\\""); break;',
      '        case \'\\b\': sb.Append("\\\\b"); break;',
      '        case \'\\f\': sb.Append("\\\\f"); break;',
      '        case \'\\n\': sb.Append("\\\\n"); break;',
      '        case \'\\r\': sb.Append("\\\\r"); break;',
      '        case \'\\t\': sb.Append("\\\\t"); break;',
      '        default:',
      '          if (c < 0x20) { sb.AppendFormat("\\\\u{0:x4}", (int)c); }',
      '          else { sb.Append(c); }',
      '          break;',
      '      }',
      '    }',
      '    return sb.ToString();',
      '  }',
      '  private static string GetWindowTitleSafe(IntPtr hwnd) {',
      '    if (hwnd == IntPtr.Zero) return "";',
      '    StringBuilder sb = new StringBuilder(512);',
      '    int len = GetWindowText(hwnd, sb, sb.Capacity);',
      '    return len > 0 ? sb.ToString().Trim() : "";',
      '  }',
      '  private static string GetRoleName(ControlType ct) {',
      '    if (ct == null) return "Control";',
      '    string pn = ct.ProgrammaticName ?? "Control";',
      '    if (pn.StartsWith("ControlType.")) return pn.Substring(12);',
      '    return pn;',
      '  }',
      '  private static bool IsInteractiveControl(ControlType ct, bool focusable) {',
      '    if (ct == null) return false;',
      '    if (ct == ControlType.Button || ct == ControlType.Edit || ct == ControlType.CheckBox ||',
      '        ct == ControlType.RadioButton || ct == ControlType.ComboBox || ct == ControlType.ListItem ||',
      '        ct == ControlType.MenuItem || ct == ControlType.TabItem || ct == ControlType.Hyperlink ||',
      '        ct == ControlType.Slider || ct == ControlType.Spinner || ct == ControlType.TreeItem ||',
      '        ct == ControlType.SplitButton || ct == ControlType.DataItem) {',
      '      return true;',
      '    }',
      '    if (ct == ControlType.Document && focusable) return true;',
      '    return false;',
      '  }',
      '  private static bool IsValidRect(Rect r) {',
      '    return !r.IsEmpty && !double.IsNaN(r.X) && !double.IsNaN(r.Y) &&',
      '           !double.IsInfinity(r.X) && !double.IsInfinity(r.Y) &&',
      '           !double.IsNaN(r.Width) && !double.IsNaN(r.Height) &&',
      '           !double.IsInfinity(r.Width) && !double.IsInfinity(r.Height) &&',
      '           r.Width >= 2.0 && r.Height >= 2.0;',
      '  }',
      '  private static string GetSafeElementName(AutomationElement el, bool isPassword) {',
      '    // Never read ValuePattern; only read accessible Name (and never expose password values).',
      '    string rawName = "";',
      '    try { rawName = (el.Current.Name ?? "").Trim(); } catch {}',
      '    if (isPassword) {',
      '      if (string.IsNullOrEmpty(rawName)) return "Password";',
      '      // Strip bullet/asterisk masked characters if a custom control echoed them into Name',
      '      bool allMasked = true;',
      '      for (int i = 0; i < rawName.Length; i++) {',
      '        char c = rawName[i];',
      '        if (c != \'*\' && c != \'\\u2022\' && c != \'\\u25CF\' && c != \' \') { allMasked = false; break; }',
      '      }',
      '      if (allMasked) return "Password";',
      '    }',
      '    if (rawName.Length > 120) rawName = rawName.Substring(0, 120);',
      '    return rawName;',
      '  }',
      '  public static string GetForegroundWindowJson() {',
      '    IntPtr hwnd = GetForegroundWindow();',
      '    string title = GetWindowTitleSafe(hwnd);',
      '    return "{\\"hwnd\\":\\"" + hwnd.ToInt64().ToString(CultureInfo.InvariantCulture) + "\\",\\"windowTitle\\":\\"" + EscapeJson(title) + "\\"}";',
      '  }',
      '  public static string CaptureUiaSnapshot(int maxElements, int timeoutMs) {',
      '    _snapshot.Clear();',
      '    IntPtr hwnd = GetForegroundWindow();',
      '    string title = GetWindowTitleSafe(hwnd);',
      '    bool timedOut = false;',
      '    StringBuilder items = new StringBuilder();',
      '    items.Append("[");',
      '    int count = 0;',
      '    if (hwnd != IntPtr.Zero) {',
      '      Stopwatch sw = Stopwatch.StartNew();',
      '      try {',
      '        AutomationElement root = AutomationElement.FromHandle(hwnd);',
      '        if (root != null) {',
      '          TreeWalker walker = TreeWalker.ControlViewWalker;',
      '          Queue<AutomationElement> q = new Queue<AutomationElement>();',
      '          q.Enqueue(root);',
      '          int visited = 0;',
      '          const int maxVisited = 2500;',
      '          while (q.Count > 0 && count < maxElements && visited < maxVisited) {',
      '            if (sw.ElapsedMilliseconds >= timeoutMs) { timedOut = true; break; }',
      '            AutomationElement cur = q.Dequeue();',
      '            visited++;',
      '            bool enabled = false;',
      '            bool offscreen = true;',
      '            ControlType ct = null;',
      '            Rect rect = Rect.Empty;',
      '            bool focusable = false;',
      '            bool isPassword = false;',
      '            try {',
      '              enabled = cur.Current.IsEnabled;',
      '              offscreen = cur.Current.IsOffscreen;',
      '              ct = cur.Current.ControlType;',
      '              rect = cur.Current.BoundingRectangle;',
      '              focusable = cur.Current.IsKeyboardFocusable;',
      '              isPassword = cur.Current.IsPassword;',
      '            } catch { continue; }',
      '            if (cur != root && enabled && !offscreen && IsValidRect(rect) && IsInteractiveControl(ct, focusable)) {',
      '              string role = GetRoleName(ct);',
      '              string name = GetSafeElementName(cur, isPassword);',
      '              count++;',
      '              _snapshot[count] = new SnapshotEntry { Element = cur, Name = name, Role = role, Hwnd = hwnd, IsPassword = isPassword };',
      '              if (count > 1) items.Append(",");',
      '              items.Append("{\\"id\\":"); items.Append(count.ToString(CultureInfo.InvariantCulture));',
      '              items.Append(",\\"role\\":\\""); items.Append(EscapeJson(role)); items.Append("\\"");',
      '              items.Append(",\\"name\\":\\""); items.Append(EscapeJson(name)); items.Append("\\"");',
      '              items.Append(",\\"x\\":"); items.Append(((int)Math.Round(rect.X)).ToString(CultureInfo.InvariantCulture));',
      '              items.Append(",\\"y\\":"); items.Append(((int)Math.Round(rect.Y)).ToString(CultureInfo.InvariantCulture));',
      '              items.Append(",\\"w\\":"); items.Append(((int)Math.Round(rect.Width)).ToString(CultureInfo.InvariantCulture));',
      '              items.Append(",\\"h\\":"); items.Append(((int)Math.Round(rect.Height)).ToString(CultureInfo.InvariantCulture));',
      '              items.Append(",\\"isPassword\\":"); items.Append(isPassword ? "true" : "false");',
      '              items.Append("}");',
      '            }',
      '            try {',
      '              AutomationElement child = walker.GetFirstChild(cur);',
      '              while (child != null && q.Count < maxVisited) {',
      '                if (sw.ElapsedMilliseconds >= timeoutMs) { timedOut = true; break; }',
      '                q.Enqueue(child);',
      '                child = walker.GetNextSibling(child);',
      '              }',
      '            } catch {}',
      '          }',
      '        }',
      '      } catch {}',
      '    }',
      '    items.Append("]");',
      '    return "{\\"hwnd\\":\\"" + hwnd.ToInt64().ToString(CultureInfo.InvariantCulture) + "\\",\\"windowTitle\\":\\"" + EscapeJson(title) + "\\",\\"timedOut\\":" + (timedOut ? "true" : "false") + ",\\"elements\\":" + items.ToString() + "}";',
      '  }',
      '  public static string VerifyAndClickElement(int id, string expectedName, string expectedHwnd, bool rightBtn, bool dbl) {',
      '    IntPtr curHwnd = GetForegroundWindow();',
      '    string curHwndStr = curHwnd.ToInt64().ToString(CultureInfo.InvariantCulture);',
      '    if (!string.IsNullOrEmpty(expectedHwnd) && curHwndStr != expectedHwnd) {',
      '      return "{\\"ok\\":false,\\"stale\\":true,\\"reason\\":\\"Foreground window changed since last get_state\\"}";',
      '    }',
      '    SnapshotEntry entry;',
      '    if (!_snapshot.TryGetValue(id, out entry) || entry.Element == null) {',
      '      return "{\\"ok\\":false,\\"stale\\":true,\\"reason\\":\\"Element not found in latest snapshot\\"}";',
      '    }',
      '    try {',
      '      bool enabled = entry.Element.Current.IsEnabled;',
      '      bool offscreen = entry.Element.Current.IsOffscreen;',
      '      bool isPassword = entry.Element.Current.IsPassword;',
      '      string curName = GetSafeElementName(entry.Element, isPassword);',
      '      Rect rect = entry.Element.Current.BoundingRectangle;',
      '      if (!enabled) return "{\\"ok\\":false,\\"stale\\":true,\\"reason\\":\\"Element is disabled\\"}";',
      '      if (offscreen) return "{\\"ok\\":false,\\"stale\\":true,\\"reason\\":\\"Element is offscreen\\"}";',
      '      if (!IsValidRect(rect)) return "{\\"ok\\":false,\\"stale\\":true,\\"reason\\":\\"Element has empty bounds\\"}";',
      '      if ((curName ?? "").Trim() != (expectedName ?? "").Trim()) {',
      '        return "{\\"ok\\":false,\\"stale\\":true,\\"reason\\":\\"Element name changed from \\\\\\"" + EscapeJson(expectedName) + "\\\\\\" to \\\\\\"" + EscapeJson(curName) + "\\\\\\"\\"}";',
      '      }',
      '      int cx = (int)Math.Round(rect.X + rect.Width / 2.0);',
      '      int cy = (int)Math.Round(rect.Y + rect.Height / 2.0);',
      '      Click(cx, cy, rightBtn, dbl);',
      '      return "{\\"ok\\":true,\\"cx\\":" + cx.ToString(CultureInfo.InvariantCulture) + ",\\"cy\\":" + cy.ToString(CultureInfo.InvariantCulture) + "}";',
      '    } catch (ElementNotAvailableException) {',
      '      return "{\\"ok\\":false,\\"stale\\":true,\\"reason\\":\\"Element no longer exists\\"}";',
      '    } catch (Exception ex) {',
      '      return "{\\"ok\\":false,\\"stale\\":true,\\"reason\\":\\"" + EscapeJson(ex.Message) + "\\"}";',
      '    }',
      '  }',
      '  public static string GetElementAtPoint(int x, int y) {',
      '    try {',
      '      AutomationElement el = AutomationElement.FromPoint(new System.Windows.Point(x, y));',
      '      if (el == null) return "{\\"found\\":false}";',
      '      ControlType ct = el.Current.ControlType;',
      '      bool isPassword = el.Current.IsPassword;',
      '      string role = GetRoleName(ct);',
      '      string name = GetSafeElementName(el, isPassword);',
      '      Rect rect = el.Current.BoundingRectangle;',
      '      IntPtr hwnd = GetForegroundWindow();',
      '      string title = GetWindowTitleSafe(hwnd);',
      '      int rx = IsValidRect(rect) ? (int)Math.Round(rect.X) : x;',
      '      int ry = IsValidRect(rect) ? (int)Math.Round(rect.Y) : y;',
      '      int rw = IsValidRect(rect) ? (int)Math.Round(rect.Width) : 0;',
      '      int rh = IsValidRect(rect) ? (int)Math.Round(rect.Height) : 0;',
      '      return "{\\"found\\":true,\\"role\\":\\"" + EscapeJson(role) + "\\",\\"name\\":\\"" + EscapeJson(name) + "\\",\\"x\\":" + rx.ToString(CultureInfo.InvariantCulture) + ",\\"y\\":" + ry.ToString(CultureInfo.InvariantCulture) + ",\\"w\\":" + rw.ToString(CultureInfo.InvariantCulture) + ",\\"h\\":" + rh.ToString(CultureInfo.InvariantCulture) + ",\\"isPassword\\":" + (isPassword ? "true" : "false") + ",\\"hwnd\\":\\"" + hwnd.ToInt64().ToString(CultureInfo.InvariantCulture) + "\\",\\"windowTitle\\":\\"" + EscapeJson(title) + "\\"}";',
      '    } catch {',
      '      return "{\\"found\\":false}";',
      '    }',
      '  }',
      '}',
      '"@',
      '[OpenmiWinInput]::EnableDpiAwareness()',
      '[Console]::Out.WriteLine("READY")',
      'while (($line = [Console]::In.ReadLine()) -ne $null) {',
      '  try {',
      '    $cmd = $line | ConvertFrom-Json',
      '    switch ($cmd.op) {',
      '      "click" { [OpenmiWinInput]::Click([int]$cmd.x, [int]$cmd.y, [bool]$cmd.right, [bool]$cmd.dbl); [Console]::Out.WriteLine("OK") }',
      '      "wheel" { [OpenmiWinInput]::Wheel([int]$cmd.x, [int]$cmd.y, [int]$cmd.delta, [bool]$cmd.horiz); [Console]::Out.WriteLine("OK") }',
      '      "keys" { [ushort[]]$vks = @($cmd.vks); [bool[]]$ext = @($cmd.ext); [OpenmiWinInput]::KeyCombo($vks, $ext); [Console]::Out.WriteLine("OK") }',
      '      "type" { [OpenmiWinInput]::TypeUnicode([string]$cmd.text); [Console]::Out.WriteLine("OK") }',
      '      "release" { [OpenmiWinInput]::ReleaseAll(); [Console]::Out.WriteLine("OK") }',
      '      "uia_snapshot" { $j = [OpenmiWinInput]::CaptureUiaSnapshot([int]$cmd.maxElements, [int]$cmd.timeoutMs); [Console]::Out.WriteLine("JSON:" + $j) }',
      '      "verify_and_click" { $j = [OpenmiWinInput]::VerifyAndClickElement([int]$cmd.id, [string]$cmd.expectedName, [string]$cmd.expectedHwnd, [bool]$cmd.right, [bool]$cmd.dbl); [Console]::Out.WriteLine("JSON:" + $j) }',
      '      "element_at_point" { $j = [OpenmiWinInput]::GetElementAtPoint([int]$cmd.x, [int]$cmd.y); [Console]::Out.WriteLine("JSON:" + $j) }',
      '      "foreground_window" { $j = [OpenmiWinInput]::GetForegroundWindowJson(); [Console]::Out.WriteLine("JSON:" + $j) }',
      '      default { [Console]::Out.WriteLine("ERR:Unknown op " + $cmd.op) }',
      '    }',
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
        if (waiter) {
          if (waiter.timer) clearTimeout(waiter.timer);
          waiter.resolve(trimmed);
        }
      }
    });

    this.proc.on('exit', () => {
      this.ready = false;
      this.proc = null;
      while (this.pending.length > 0) {
        const waiter = this.pending.shift();
        if (waiter?.timer) clearTimeout(waiter.timer);
        waiter?.reject(new Error('Windows input bridge exited unexpectedly'));
      }
    });
  }

  async sendRaw(payload: Record<string, unknown>, timeoutMs?: number): Promise<string> {
    this.ensureProcess();
    if (!this.proc) throw new Error('Failed to start Windows input bridge');
    const line = await new Promise<string>((resolve, reject) => {
      const entry: {
        resolve: (line: string) => void;
        reject: (err: Error) => void;
        timer?: NodeJS.Timeout;
      } = { resolve, reject };
      if (timeoutMs && timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          const idx = this.pending.indexOf(entry);
          if (idx >= 0) this.pending.splice(idx, 1);
          // Recycle hung bridge process so future commands stay aligned on stdout lines
          this.dispose();
          reject(new Error(`Windows bridge command "${String(payload.op ?? '')}" timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }
      this.pending.push(entry);
      this.proc!.stdin.write(`${JSON.stringify(payload)}\n`);
    });
    if (line.startsWith('ERR:')) {
      throw new Error(line.slice(4));
    }
    return line;
  }

  async send(payload: Record<string, unknown>, timeoutMs?: number): Promise<void> {
    await this.sendRaw(payload, timeoutMs);
  }

  async sendJson<T>(payload: Record<string, unknown>, timeoutMs?: number): Promise<T> {
    const line = await this.sendRaw(payload, timeoutMs);
    if (!line.startsWith('JSON:')) {
      throw new Error(`Unexpected Windows bridge response: ${line.slice(0, 120)}`);
    }
    return JSON.parse(line.slice(5)) as T;
  }

  dispose(): void {
    if (this.proc && !this.proc.killed) {
      this.proc.kill();
    }
    this.proc = null;
    this.ready = false;
    while (this.pending.length > 0) {
      const waiter = this.pending.shift();
      if (waiter?.timer) clearTimeout(waiter.timer);
      waiter?.reject(new Error('Windows input bridge disposed'));
    }
  }
}

/**
 * Layer 4b: NativeOSDriver using Electron desktopCapturer + zero-native-addon OS input & UI Automation.
 * Translates normalized 0-1000 coordinates to logical screen pixels (overlay) and physical pixels (Win32)
 * with Per-Monitor-V2 DPI awareness so scaling is applied exactly once.
 */
export class NativeOSDriver implements ExecutionDriver {
  readonly name = 'NativeOSDriver (desktopCapturer + OS Input + UIA)';
  readonly kind = 'os' as const;

  private readonly winBridge = new WindowsInputBridge();
  private lastUiElements = new Map<number, UiElementInfo>();
  private lastWindowHandle: string | undefined;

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

  getUiElementById(id: number): UiElementInfo | null {
    return this.lastUiElements.get(id) ?? null;
  }

  /**
   * Convert normalized 0-1000 coordinates into logical and physical screen coordinates.
   * Scaling is applied once; the PowerShell bridge enables Per-Monitor-V2 DPI awareness.
   */
  private toPhysicalCoords(coords: NormalizedCoords): { logical: ScreenCoords; physical: ScreenCoords } {
    return toPhysicalCoords(coords, this.getDisplayBoundsSync());
  }

  async getState(_mode: ComputerUseStateMode): Promise<ComputerUseState> {
    const { desktopCapturer, screen } = await this.getElectronModules();
    const primary = screen.getPrimaryDisplay();
    const bounds: DisplayBounds = {
      x: primary.bounds.x,
      y: primary.bounds.y,
      width: primary.bounds.width,
      height: primary.bounds.height,
      scaleFactor: primary.scaleFactor || 1,
    };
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

    let title = primarySource.name;
    let windowHandle: string | undefined;
    let uiElements: UiElementInfo[] | undefined;

    this.lastUiElements.clear();
    this.lastWindowHandle = undefined;

    if (process.platform === 'win32') {
      try {
        const snapshot = await this.winBridge.sendJson<RawUiaSnapshotResponse>(
          {
            op: 'uia_snapshot',
            maxElements: MAX_UI_ELEMENTS,
            timeoutMs: DEFAULT_UIA_TIMEOUT_MS,
          },
          BRIDGE_UIA_RPC_TIMEOUT_MS
        );
        if (snapshot.windowTitle) {
          title = snapshot.windowTitle;
        }
        if (snapshot.hwnd && snapshot.hwnd !== '0') {
          windowHandle = snapshot.hwnd;
          this.lastWindowHandle = snapshot.hwnd;
        }
        const capped = (snapshot.elements ?? []).slice(0, MAX_UI_ELEMENTS);
        uiElements = capped.map((el) => {
          const info: UiElementInfo = {
            id: el.id,
            role: el.role || 'Control',
            name: el.isPassword ? (el.name || 'Password') : (el.name || ''),
            bounds: physicalBoundsToNormalized(
              { x: el.x, y: el.y, width: el.w, height: el.h },
              bounds
            ),
            windowTitle: snapshot.windowTitle || undefined,
            windowHandle: windowHandle,
            ...(el.isPassword ? { isPassword: true } : {}),
          };
          this.lastUiElements.set(info.id, info);
          return info;
        });
      } catch {
        // UIA failed or timed out — still return the screenshot cleanly
        uiElements = [];
      }
    }

    return {
      mode: 'screen',
      driver: 'os',
      timestamp: new Date().toISOString(),
      title,
      windowHandle,
      width: thumbW,
      height: thumbH,
      mimeType: 'image/jpeg',
      screenshotBase64: jpegBuf.toString('base64'),
      ...(uiElements !== undefined ? { uiElements } : {}),
    };
  }

  async clickElement(options: ClickElementOptions): Promise<DriverActionResult> {
    const id = Math.floor(Number(options.id));
    if (!Number.isFinite(id) || id < 1) {
      return {
        ok: false,
        summary: `Invalid element id "${String(options.id)}". Call get_state to inspect valid element IDs.`,
      };
    }

    const cached = this.lastUiElements.get(id);
    if (!cached) {
      return {
        ok: false,
        summary: `Stale element #${id}: not found in latest get_state snapshot. Call get_state to refresh.`,
      };
    }

    const right = options.button === 'right';
    const dbl = Boolean(options.double);

    if (process.platform === 'win32') {
      const res = await this.winBridge.sendJson<RawVerifyClickResponse>(
        {
          op: 'verify_and_click',
          id,
          expectedName: cached.name,
          expectedHwnd: cached.windowHandle ?? this.lastWindowHandle ?? '',
          right,
          dbl,
        },
        BRIDGE_UIA_RPC_TIMEOUT_MS
      );

      if (!res.ok) {
        return {
          ok: false,
          summary: `Stale element #${id} (${cached.role} "${cached.name}"): ${res.reason ?? 'element changed or disappeared'}. Call get_state to refresh.`,
        };
      }

      const bounds = this.getDisplayBoundsSync();
      const logical =
        typeof res.cx === 'number' && typeof res.cy === 'number'
          ? physicalToLogicalCoords({ x: res.cx, y: res.cy }, bounds)
          : this.resolveScreenCoords({
              x: clampNormalized(cached.bounds.x + cached.bounds.width / 2),
              y: clampNormalized(cached.bounds.y + cached.bounds.height / 2),
            });

      return {
        ok: true,
        summary: `${dbl ? 'Double-clicked' : right ? 'Right-clicked' : 'Clicked'} element #${id} (${cached.role} "${cached.name}")`,
        screenCoords: logical,
      };
    }

    // Non-Windows fallback: click cached center
    const center: NormalizedCoords = {
      x: clampNormalized(cached.bounds.x + cached.bounds.width / 2),
      y: clampNormalized(cached.bounds.y + cached.bounds.height / 2),
    };
    return this.click({ x: center.x, y: center.y, button: options.button, double: options.double });
  }

  async getElementAtPoint(coords: NormalizedCoords): Promise<UiElementInfo | null> {
    if (process.platform !== 'win32') return null;

    const bounds = this.getDisplayBoundsSync();
    const { physical } = toPhysicalCoords(coords, bounds);

    try {
      const res = await this.winBridge.sendJson<RawElementAtPointResponse>(
        {
          op: 'element_at_point',
          x: physical.x,
          y: physical.y,
        },
        BRIDGE_UIA_RPC_TIMEOUT_MS
      );
      if (!res.found) return null;
      return {
        id: 0,
        role: res.role || 'Control',
        name: res.isPassword ? (res.name || 'Password') : (res.name || ''),
        bounds: physicalBoundsToNormalized(
          { x: res.x ?? physical.x, y: res.y ?? physical.y, width: res.w ?? 0, height: res.h ?? 0 },
          bounds
        ),
        windowTitle: res.windowTitle || undefined,
        windowHandle: res.hwnd && res.hwnd !== '0' ? res.hwnd : undefined,
        ...(res.isPassword ? { isPassword: true } : {}),
      };
    } catch {
      return null;
    }
  }

  async getForegroundWindowHandle(): Promise<string | null> {
    if (process.platform !== 'win32') return null;
    try {
      const res = await this.winBridge.sendJson<RawForegroundWindowResponse>(
        { op: 'foreground_window' },
        2000
      );
      return res.hwnd && res.hwnd !== '0' ? res.hwnd : null;
    } catch {
      return null;
    }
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
    const combo = resolveWinKeyCombo(keys);
    if (!combo.ok) {
      return { ok: false, summary: combo.error };
    }

    if (process.platform === 'win32') {
      try {
        await this.winBridge.send({
          op: 'keys',
          vks: combo.keys.map((k) => k.vk),
          ext: combo.keys.map((k) => k.extended),
        });
      } catch (err) {
        await this.releaseAllInputs().catch(() => {});
        throw err;
      }
    } else if (process.platform === 'linux') {
      const xdoCombo = keys.map((k) => this.mapXdotoolKey(k)).join('+');
      this.execLinuxTool('xdotool', ['key', xdoCombo]);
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
      win: 'Super_L',
      super: 'Super_L',
      cmd: 'Super_L',
      enter: 'Return',
      return: 'Return',
      esc: 'Escape',
      escape: 'Escape',
      tab: 'Tab',
      space: 'space',
      backspace: 'BackSpace',
      delete: 'Delete',
      del: 'Delete',
      up: 'Up',
      down: 'Down',
      left: 'Left',
      right: 'Right',
    };
    return map[key.toLowerCase()] ?? key;
  }
}
