import { useState } from "react";
import { Download, RefreshCw } from "lucide-react";

export interface PendingUpdateInfo {
  currentVersion: string;
  version: string;
  date?: string;
  body?: string;
  install: (onProgress: (percent: number | null) => void) => Promise<void>;
}

interface MandatoryUpdateGateProps {
  update: PendingUpdateInfo;
}

/**
 * Non-dismissible startup update gate.
 * Locks the workbench until the signed update is downloaded, verified, passively installed,
 * and relaunched automatically.
 */
export function MandatoryUpdateGate({ update }: MandatoryUpdateGateProps) {
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleInstall() {
    setInstalling(true);
    setError(null);
    setProgress(0);
    try {
      await update.install((pct) => setProgress(pct));
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Update download or signature verification failed.",
      );
      setInstalling(false);
    }
  }

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="mandatory-update-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#121212] p-6"
    >
      <div className="w-full max-w-[460px] rounded-md border border-[#27272A] bg-[#18181B] p-6">
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h1
              id="mandatory-update-title"
              className="text-sm font-semibold text-[#FAFAFA]"
            >
              Update Required
            </h1>
            <p className="mt-0.5 text-xs text-[#A1A1AA] tabular-nums">
              v{update.currentVersion} → v{update.version}
              {update.date ? ` · ${update.date}` : ""}
            </p>
          </div>
          <span className="rounded border border-zinc-700 bg-zinc-800 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-zinc-200">
            Signed Release
          </span>
        </div>

        <div className="max-h-56 overflow-y-auto rounded border border-[#27272A] bg-[#121212] p-3 text-xs leading-relaxed text-[#A1A1AA] whitespace-pre-wrap">
          {update.body?.trim() || "Security, stability, and protocol updates for Openmi Desktop."}
        </div>

        {installing && (
          <div className="mt-4">
            <div className="mb-1.5 flex items-center justify-between text-[11px] text-[#A1A1AA] tabular-nums">
              <span>Downloading &amp; verifying signature...</span>
              <span>{progress !== null ? `${Math.round(progress)}%` : "..."}</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded bg-[#27272A]">
              <div
                className="h-full bg-[#FAFAFA] transition-all duration-150"
                style={{ width: `${Math.min(100, Math.max(8, progress ?? 30))}%` }}
              />
            </div>
          </div>
        )}

        {error && (
          <div className="mt-4 rounded border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {error}
          </div>
        )}

        <button
          type="button"
          onClick={handleInstall}
          disabled={installing}
          className="mt-5 flex w-full items-center justify-center gap-2 rounded bg-[#FAFAFA] px-4 py-2 text-xs font-semibold text-[#121212] transition-colors hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {installing ? (
            <>
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              Installing &amp; Relaunching...
            </>
          ) : (
            <>
              <Download className="h-3.5 w-3.5" />
              Download &amp; Install
            </>
          )}
        </button>

        <p className="mt-3 text-center text-[11px] text-[#71717A]">
          Installs silently per-user under %LOCALAPPDATA% with no UAC prompt and
          relaunches automatically.
        </p>
      </div>
    </div>
  );
}
