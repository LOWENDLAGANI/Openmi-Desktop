import type { ScreenCoords } from './types';

export interface CursorOverlayCommand {
  type: 'move' | 'click' | 'awaiting_approval' | 'status' | 'hide';
  x?: number;
  y?: number;
  label?: string;
  sensitive?: boolean;
  double?: boolean;
}

const OVERLAY_HTML = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>
  html, body {
    margin: 0;
    padding: 0;
    width: 100vw;
    height: 100vh;
    overflow: hidden;
    background: transparent;
    pointer-events: none;
    user-select: none;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
  #cursor-wrap {
    position: fixed;
    left: 0;
    top: 0;
    transform: translate3d(-120px, -120px, 0);
    transition: transform 260ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease;
    opacity: 0;
    will-change: transform, opacity;
  }
  #cursor-wrap.visible {
    opacity: 1;
  }
  .pointer-svg {
    width: 28px;
    height: 28px;
    filter: drop-shadow(0 3px 10px rgba(0, 0, 0, 0.45));
  }
  .halo {
    position: absolute;
    left: -12px;
    top: -12px;
    width: 28px;
    height: 28px;
    border-radius: 9999px;
    border: 2px solid rgba(99, 102, 241, 0.9);
    background: rgba(99, 102, 241, 0.14);
    transform: scale(0.75);
    opacity: 0;
    transition: transform 180ms ease, opacity 180ms ease, border-color 180ms ease;
  }
  #cursor-wrap.clicking .halo {
    animation: ripple 420ms cubic-bezier(0.16, 1, 0.3, 1);
  }
  #cursor-wrap.approval .halo {
    border-color: rgba(245, 158, 11, 0.95);
    background: rgba(245, 158, 11, 0.18);
    opacity: 1;
    animation: pulse-approval 1.1s ease-in-out infinite;
  }
  .pill {
    position: absolute;
    left: 22px;
    top: 18px;
    white-space: nowrap;
    max-width: 260px;
    overflow: hidden;
    text-overflow: ellipsis;
    padding: 4px 10px;
    border-radius: 9999px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.01em;
    color: #f8fafc;
    background: rgba(15, 23, 42, 0.88);
    border: 1px solid rgba(148, 163, 184, 0.32);
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
    backdrop-filter: blur(8px);
  }
  #cursor-wrap.approval .pill {
    background: rgba(120, 53, 15, 0.92);
    border-color: rgba(251, 191, 36, 0.65);
    color: #fef3c7;
  }
  .edge-frame {
    position: fixed;
    inset: 0;
    border: 2px solid rgba(99, 102, 241, 0.35);
    box-shadow: inset 0 0 24px rgba(99, 102, 241, 0.12);
    opacity: 0;
    transition: opacity 200ms ease, border-color 200ms ease;
  }
  .edge-frame.active {
    opacity: 1;
  }
  .edge-frame.approval {
    border-color: rgba(245, 158, 11, 0.55);
    box-shadow: inset 0 0 28px rgba(245, 158, 11, 0.15);
  }
  @keyframes ripple {
    0% { transform: scale(0.5); opacity: 0.95; }
    100% { transform: scale(2.1); opacity: 0; }
  }
  @keyframes pulse-approval {
    0%, 100% { transform: scale(0.95); opacity: 0.95; }
    50% { transform: scale(1.45); opacity: 0.45; }
  }
</style>
</head>
<body>
  <div id="edge-frame" class="edge-frame"></div>
  <div id="cursor-wrap">
    <div class="halo"></div>
    <svg class="pointer-svg" viewBox="0 0 28 28" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M4 3L23 12.5L14.2 15.1L11.2 24L4 3Z" fill="#6366F1" stroke="#FFFFFF" stroke-width="2" stroke-linejoin="round"/>
    </svg>
    <div id="pill" class="pill">Openmi AI</div>
  </div>
  <script>
    const wrap = document.getElementById('cursor-wrap');
    const pill = document.getElementById('pill');
    const frame = document.getElementById('edge-frame');
    let clickTimer = null;

    window.__openmiCursorCmd = (cmd) => {
      if (!cmd || cmd.type === 'hide') {
        wrap.classList.remove('visible', 'clicking', 'approval');
        frame.classList.remove('active', 'approval');
        return;
      }
      frame.classList.add('active');
      if (typeof cmd.x === 'number' && typeof cmd.y === 'number') {
        wrap.style.transform = 'translate3d(' + Math.round(cmd.x) + 'px, ' + Math.round(cmd.y) + 'px, 0)';
      }
      if (cmd.label) {
        pill.textContent = cmd.label;
      }
      wrap.classList.add('visible');

      if (cmd.type === 'awaiting_approval') {
        wrap.classList.remove('clicking');
        wrap.classList.add('approval');
        frame.classList.add('approval');
      } else {
        wrap.classList.remove('approval');
        frame.classList.remove('approval');
      }

      if (cmd.type === 'click') {
        wrap.classList.remove('clicking');
        void wrap.offsetWidth;
        wrap.classList.add('clicking');
        if (clickTimer) clearTimeout(clickTimer);
        clickTimer = setTimeout(() => wrap.classList.remove('clicking'), 450);
      }
    };
  </script>
</body>
</html>`;

export interface CursorOverlayController {
  glideTo(coords: ScreenCoords, label: string): Promise<void>;
  pulseClick(coords: ScreenCoords, label: string, double?: boolean): Promise<void>;
  showApprovalTarget(coords: ScreenCoords | null, label: string): Promise<void>;
  hide(): Promise<void>;
  dispose(): void;
}

/**
 * Transparent click-through Electron overlay window that renders an animated AI cursor
 * gliding smoothly to the target spot on screen right before each real click/action.
 */
export class AiCursorOverlay implements CursorOverlayController {
  private win: import('electron').BrowserWindow | null = null;
  private readyPromise: Promise<void> | null = null;
  private displayOffset = { x: 0, y: 0 };

  private async ensureWindow(): Promise<import('electron').BrowserWindow | null> {
    if (this.win && !this.win.isDestroyed()) {
      return this.win;
    }

    let electronMod: typeof import('electron');
    try {
      electronMod = await import('electron');
    } catch {
      return null;
    }

    const { BrowserWindow, screen } = electronMod;
    if (!BrowserWindow || !screen) return null;

    const primary = screen.getPrimaryDisplay();
    const { x, y, width, height } = primary.bounds;
    this.displayOffset = { x, y };

    const win = new BrowserWindow({
      x,
      y,
      width,
      height,
      transparent: true,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      closable: false,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      alwaysOnTop: true,
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    win.setIgnoreMouseEvents(true, { forward: true });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

    this.win = win;
    this.readyPromise = win
      .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(OVERLAY_HTML)}`)
      .then(() => {
        if (!win.isDestroyed()) {
          win.showInactive();
        }
      })
      .catch(() => {});

    win.on('closed', () => {
      if (this.win === win) {
        this.win = null;
        this.readyPromise = null;
      }
    });

    await this.readyPromise;
    return this.win;
  }

  private async dispatch(cmd: CursorOverlayCommand): Promise<void> {
    const win = await this.ensureWindow();
    if (!win || win.isDestroyed()) return;
    if (this.readyPromise) await this.readyPromise;
    if (win.isDestroyed()) return;

    const localCmd: CursorOverlayCommand = {
      ...cmd,
      ...(typeof cmd.x === 'number' ? { x: cmd.x - this.displayOffset.x } : {}),
      ...(typeof cmd.y === 'number' ? { y: cmd.y - this.displayOffset.y } : {}),
    };

    if (!win.isVisible() && cmd.type !== 'hide') {
      win.showInactive();
    }

    await win.webContents
      .executeJavaScript(`window.__openmiCursorCmd && window.__openmiCursorCmd(${JSON.stringify(localCmd)});`)
      .catch(() => {});
  }

  async glideTo(coords: ScreenCoords, label: string): Promise<void> {
    await this.dispatch({ type: 'move', x: coords.x, y: coords.y, label });
    // Wait for the smooth CSS glide animation so the user visually tracks the AI cursor
    await new Promise((r) => setTimeout(r, 270));
  }

  async pulseClick(coords: ScreenCoords, label: string, double = false): Promise<void> {
    await this.dispatch({ type: 'click', x: coords.x, y: coords.y, label, double });
  }

  async showApprovalTarget(coords: ScreenCoords | null, label: string): Promise<void> {
    await this.dispatch({
      type: 'awaiting_approval',
      ...(coords ? { x: coords.x, y: coords.y } : {}),
      label: `Approve: ${label}`,
      sensitive: true,
    });
  }

  async hide(): Promise<void> {
    if (!this.win || this.win.isDestroyed()) return;
    await this.dispatch({ type: 'hide' });
    if (!this.win.isDestroyed()) {
      this.win.hide();
    }
  }

  dispose(): void {
    if (this.win && !this.win.isDestroyed()) {
      this.win.destroy();
    }
    this.win = null;
    this.readyPromise = null;
  }
}

export class NoopCursorOverlay implements CursorOverlayController {
  async glideTo(): Promise<void> {}
  async pulseClick(): Promise<void> {}
  async showApprovalTarget(): Promise<void> {}
  async hide(): Promise<void> {}
  dispose(): void {}
}
