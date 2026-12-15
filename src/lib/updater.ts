import { getVersion } from "@tauri-apps/api/app";
import { relaunch } from "@tauri-apps/plugin-process";
import { check as checkUpdater, type DownloadEvent, type Update } from "@tauri-apps/plugin-updater";
import { isTauriRuntime } from "./ipc";
import { useAppStore } from "../store/appStore";

export const FALLBACK_APP_VERSION = "1.3.3";

export type UpdaterStatus =
  | "idle"
  | "checking"
  | "available"
  | "up_to_date"
  | "downloading"
  | "installing"
  | "error";

export type UpdaterSource = "auto" | "manual" | "force" | null;

export interface UpdaterState {
  status: UpdaterStatus;
  currentVersion: string;
  availableVersion: string | null;
  releaseNotes: string | null;
  downloadedBytes: number;
  totalBytes: number | null;
  percent: number | null;
  error: string | null;
  dismissedVersion: string | null;
  lastCheckedAt: number | null;
  source: UpdaterSource;
}

export function createInitialUpdaterState(): UpdaterState {
  return {
    status: "idle",
    currentVersion: FALLBACK_APP_VERSION,
    availableVersion: null,
    releaseNotes: null,
    downloadedBytes: 0,
    totalBytes: null,
    percent: null,
    error: null,
    dismissedVersion: null,
    lastCheckedAt: null,
    source: null,
  };
}

export function isVersionBelow(current: string, minimum: string): boolean {
  const parse = (v: string) =>
    v
      .trim()
      .replace(/^v/i, "")
      .split("-")[0]
      .split(".")
      .map((n) => parseInt(n, 10) || 0);
  const a = parse(current);
  const b = parse(minimum);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) < (b[i] || 0)) return true;
    if ((a[i] || 0) > (b[i] || 0)) return false;
  }
  return false;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  const decimals = unitIdx === 0 ? 0 : value >= 100 ? 0 : 1;
  return `${value.toFixed(decimals)} ${units[unitIdx]}`;
}

export function computeDownloadPercent(downloaded: number, total: number | null): number | null {
  if (total === null || !Number.isFinite(total) || total <= 0) return null;
  const pct = Math.round((Math.max(0, downloaded) / total) * 100);
  return Math.max(0, Math.min(100, pct));
}

let pendingUpdate: Update | null = null;
let inFlightCheck: Promise<boolean> | null = null;
let inFlightInstall: Promise<void> | null = null;

async function releasePendingUpdate(): Promise<void> {
  if (!pendingUpdate) return;
  const prev = pendingUpdate;
  pendingUpdate = null;
  try {
    await prev.close();
  } catch {
    // ignore resource close failures
  }
}

export async function loadCurrentAppVersion(): Promise<string> {
  if (!isTauriRuntime()) {
    return useAppStore.getState().updater.currentVersion;
  }
  try {
    const version = await getVersion();
    if (version) {
      useAppStore.getState().setUpdater({ currentVersion: version });
      return version;
    }
  } catch {
    // fallback to bundled version constant
  }
  return useAppStore.getState().updater.currentVersion;
}

export interface CheckUpdateOptions {
  silent?: boolean;
  source?: Exclude<UpdaterSource, null>;
}

/**
 * Checks the configured Tauri updater endpoint (`latest.json`) for a newer signed release.
 * Returns `true` if an update is available, `false` otherwise.
 */
export async function checkForUpdates(options: CheckUpdateOptions = {}): Promise<boolean> {
  const { silent = false, source = silent ? "auto" : "manual" } = options;
  const store = useAppStore.getState();

  if (store.updater.status === "downloading" || store.updater.status === "installing") {
    return Boolean(pendingUpdate);
  }
  if (inFlightCheck) {
    return inFlightCheck;
  }

  if (!isTauriRuntime()) {
    if (!silent) {
      store.setUpdater({
        status: "error",
        source,
        error: "Auto-updater is only available in the installed desktop app.",
        lastCheckedAt: Date.now(),
      });
    }
    return false;
  }

  inFlightCheck = (async () => {
    useAppStore.getState().setUpdater({
      status: "checking",
      source,
      error: null,
    });

    try {
      const update = await checkUpdater();
      const now = Date.now();
      if (!update) {
        await releasePendingUpdate();
        useAppStore.getState().setUpdater({
          status: silent ? "idle" : "up_to_date",
          availableVersion: null,
          releaseNotes: null,
          downloadedBytes: 0,
          totalBytes: null,
          percent: null,
          error: null,
          lastCheckedAt: now,
          source,
        });
        return false;
      }

      await releasePendingUpdate();
      pendingUpdate = update;

      const prevDismissed = useAppStore.getState().updater.dismissedVersion;
      useAppStore.getState().setUpdater({
        status: "available",
        currentVersion: update.currentVersion || useAppStore.getState().updater.currentVersion,
        availableVersion: update.version,
        releaseNotes: update.body ?? null,
        downloadedBytes: 0,
        totalBytes: null,
        percent: null,
        error: null,
        dismissedVersion: source === "manual" || source === "force" ? null : prevDismissed,
        lastCheckedAt: now,
        source,
      });
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      useAppStore.getState().setUpdater(
        silent
          ? {
              status: "idle",
              error: null,
              lastCheckedAt: Date.now(),
              source,
            }
          : {
              status: "error",
              error: message,
              lastCheckedAt: Date.now(),
              source,
            },
      );
      return false;
    } finally {
      inFlightCheck = null;
    }
  })();

  return inFlightCheck;
}

/**
 * Downloads the available signed update with live progress events, installs it, and relaunches.
 * If no update handle is cached yet (e.g. triggered directly from the force-update screen),
 * it checks for an update first.
 */
export async function downloadAndInstallUpdate(): Promise<void> {
  if (inFlightInstall) {
    return inFlightInstall;
  }

  if (!isTauriRuntime()) {
    useAppStore.getState().setUpdater({
      status: "error",
      error: "In-app updates require the installed desktop app.",
    });
    return;
  }

  inFlightInstall = (async () => {
    try {
      if (!pendingUpdate) {
        const found = await checkForUpdates({ silent: false, source: "force" });
        if (!found || !pendingUpdate) {
          const currentStatus = useAppStore.getState().updater.status;
          if (currentStatus !== "error") {
            useAppStore.getState().setUpdater({
              status: "error",
              error:
                "No signed update package was found on the release feed yet. You can download the installer manually below.",
            });
          }
          return;
        }
      }

      const target = pendingUpdate;
      let downloaded = 0;
      let total: number | null = null;

      useAppStore.getState().setUpdater({
        status: "downloading",
        availableVersion: target.version,
        downloadedBytes: 0,
        totalBytes: null,
        percent: 0,
        error: null,
      });

      await target.downloadAndInstall((event: DownloadEvent) => {
        if (event.event === "Started") {
          total =
            typeof event.data.contentLength === "number" && event.data.contentLength > 0
              ? event.data.contentLength
              : null;
          downloaded = 0;
          useAppStore.getState().setUpdater({
            status: "downloading",
            downloadedBytes: 0,
            totalBytes: total,
            percent: total ? 0 : null,
          });
        } else if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
          useAppStore.getState().setUpdater({
            status: "downloading",
            downloadedBytes: downloaded,
            totalBytes: total,
            percent: computeDownloadPercent(downloaded, total),
          });
        } else if (event.event === "Finished") {
          useAppStore.getState().setUpdater({
            status: "installing",
            downloadedBytes: total ?? downloaded,
            totalBytes: total,
            percent: 100,
          });
        }
      });

      useAppStore.getState().setUpdater({
        status: "installing",
        percent: 100,
      });
      await relaunch();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      useAppStore.getState().setUpdater({
        status: "error",
        error: message,
      });
    } finally {
      inFlightInstall = null;
    }
  })();

  return inFlightInstall;
}
