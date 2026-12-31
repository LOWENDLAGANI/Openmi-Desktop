export interface KillSwitchRegistration {
  accelerator: string;
  registered: boolean;
}

const FALLBACK_ACCELERATORS = [
  'CommandOrControl+Shift+Escape',
  'CommandOrControl+Alt+Escape',
  'CommandOrControl+Shift+Backspace',
];

/**
 * Global Emergency Stop manager using Electron globalShortcut.
 * Automatically falls back if the OS reserves Ctrl+Shift+Esc (e.g. Windows Task Manager),
 * and reports the active registered shortcut back to the UI.
 */
export class GlobalKillSwitch {
  private registeredAccelerator: string | null = null;
  private onTrigger: (() => void) | null = null;

  register(preferredAccelerator: string, onTrigger: () => void): KillSwitchRegistration {
    this.unregister();
    this.onTrigger = onTrigger;

    let globalShortcut: typeof import('electron').globalShortcut | null = null;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const electronMod = require('electron') as typeof import('electron');
      globalShortcut = electronMod.globalShortcut;
    } catch {
      return { accelerator: preferredAccelerator, registered: false };
    }

    if (!globalShortcut) {
      return { accelerator: preferredAccelerator, registered: false };
    }

    const candidates = Array.from(
      new Set([preferredAccelerator.trim(), ...FALLBACK_ACCELERATORS].filter(Boolean))
    );

    for (const accel of candidates) {
      try {
        const ok = globalShortcut.register(accel, () => {
          this.onTrigger?.();
        });
        if (ok) {
          this.registeredAccelerator = accel;
          return { accelerator: accel, registered: true };
        }
      } catch {
        // Try next candidate
      }
    }

    return { accelerator: preferredAccelerator, registered: false };
  }

  getStatus(): KillSwitchRegistration {
    return {
      accelerator: this.registeredAccelerator ?? FALLBACK_ACCELERATORS[0],
      registered: this.registeredAccelerator !== null,
    };
  }

  unregister(): void {
    if (!this.registeredAccelerator) return;
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { globalShortcut } = require('electron') as typeof import('electron');
      globalShortcut?.unregister(this.registeredAccelerator);
    } catch {
      // ignore during shutdown or headless test
    }
    this.registeredAccelerator = null;
  }
}
