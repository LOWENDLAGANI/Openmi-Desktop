import React from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import type { UpdaterState } from '../types/openmi';
import { EASE_OUT_EXPO, SPRING_SMOOTH, SPRING_SNAPPY } from '../lib/motion';
import { OpenmiLogo } from './OpenmiLogo';

interface UpdateBannerProps {
  updater: UpdaterState | null;
  dismissed: boolean;
  onDismiss: () => void;
  onInstall: () => void;
  onRetry: () => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function summarizeReleaseNotes(notes: string): string {
  const cleaned = notes
    .replace(/^#+\s*/gm, '')
    .replace(/\*\*|__/g, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('<!--'))
    .slice(0, 2)
    .join(' · ');
  return cleaned.length > 160 ? `${cleaned.slice(0, 157)}…` : cleaned;
}

/**
 * Medium-sized in-app GitHub Releases update banner shown below the TopBar
 * when a newer version is available (optional update).
 */
export const UpdateBanner: React.FC<UpdateBannerProps> = ({
  updater,
  dismissed,
  onDismiss,
  onInstall,
  onRetry,
}) => {
  const shouldShow =
    updater !== null &&
    !updater.mandatory &&
    !dismissed &&
    (updater.status === 'available' ||
      updater.status === 'downloading' ||
      updater.status === 'ready' ||
      updater.status === 'installing' ||
      (updater.status === 'error' && updater.release !== null));

  const release = updater?.release;
  const pct = Math.round((updater?.progress ?? 0) * 100);
  const isBusy = updater?.status === 'downloading' || updater?.status === 'installing';

  return (
    <AnimatePresence>
      {shouldShow && release && updater && (
        <motion.div
          key="optional-update-banner"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={SPRING_SMOOTH}
          className="overflow-hidden shrink-0"
        >
          <div className="mx-3 mt-2.5 mb-1 rounded-xl border border-pink-500/35 bg-gradient-to-r from-[#191220] via-[#15121B] to-[#121218] px-4 py-3 shadow-[0_8px_24px_rgba(0,0,0,0.35)]">
            <div className="flex items-center justify-between gap-4">
              {/* Left: Icon + Version & Release Summary */}
              <div className="flex items-start gap-3 min-w-0">
                <div className="w-9 h-9 rounded-lg bg-gradient-to-br from-pink-500/25 to-purple-500/25 border border-pink-500/35 flex items-center justify-center shrink-0 mt-0.5">
                  {updater.status === 'error' ? (
                    <AlertTriangle className="w-4 h-4 text-rose-300" />
                  ) : isBusy ? (
                    <Loader2 className="w-4 h-4 text-pink-300 animate-spin" />
                  ) : (
                    <Sparkles className="w-4 h-4 text-pink-300" />
                  )}
                </div>

                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[13px] font-semibold text-zinc-100">
                      Openmi Desktop v{release.version} is available
                    </span>
                    <span className="px-1.5 py-0.5 rounded-md bg-pink-500/15 border border-pink-500/30 text-[10px] font-mono-code text-pink-200">
                      v{updater.currentVersion} → v{release.version}
                    </span>
                    {release.assetSize > 0 && (
                      <span className="text-[11px] text-zinc-500">
                        {formatBytes(release.assetSize)}
                      </span>
                    )}
                  </div>

                  {updater.status === 'error' ? (
                    <p className="text-xs text-rose-300 mt-1 truncate">
                      {updater.error || 'Update download failed. Please retry.'}
                    </p>
                  ) : updater.status === 'downloading' ? (
                    <p className="text-xs text-zinc-400 mt-1">
                      Downloading installer… {pct}%
                      {updater.totalBytes > 0
                        ? ` (${formatBytes(updater.downloadedBytes)} / ${formatBytes(updater.totalBytes)})`
                        : ''}
                    </p>
                  ) : updater.status === 'installing' ? (
                    <p className="text-xs text-pink-200 mt-1">
                      Installing update… Openmi Desktop will restart automatically.
                    </p>
                  ) : (
                    <p className="text-xs text-zinc-400 mt-1 truncate">
                      {summarizeReleaseNotes(release.notes) ||
                        'Includes the latest improvements, fixes, and security updates from GitHub Releases.'}
                    </p>
                  )}
                </div>
              </div>

              {/* Right: Action Buttons */}
              <div className="flex items-center gap-2 shrink-0">
                {release.htmlUrl && (
                  <button
                    type="button"
                    onClick={() => void window.openmi.openExternal(release.htmlUrl)}
                    className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs text-zinc-300 hover:text-white bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] transition-colors"
                  >
                    <span>Notes</span>
                    <ExternalLink className="w-3 h-3" />
                  </button>
                )}

                {updater.status === 'error' ? (
                  <motion.button
                    type="button"
                    whileHover={{ scale: 1.03 }}
                    whileTap={{ scale: 0.97 }}
                    transition={SPRING_SNAPPY}
                    onClick={onRetry}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-gradient-to-r from-pink-500 to-purple-500 text-white text-xs font-semibold shadow-[0_0_16px_rgba(236,72,153,0.3)]"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Retry Install</span>
                  </motion.button>
                ) : (
                  <motion.button
                    type="button"
                    disabled={isBusy}
                    whileHover={isBusy ? undefined : { scale: 1.03 }}
                    whileTap={isBusy ? undefined : { scale: 0.97 }}
                    transition={SPRING_SNAPPY}
                    onClick={onInstall}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-gradient-to-r from-pink-500 to-purple-500 disabled:opacity-60 text-white text-xs font-semibold shadow-[0_0_18px_rgba(236,72,153,0.32)]"
                  >
                    {isBusy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Download className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {updater.status === 'downloading'
                        ? `Downloading ${pct}%`
                        : updater.status === 'installing'
                          ? 'Installing…'
                          : updater.status === 'ready'
                            ? 'Restart & Install'
                            : 'Install Update'}
                    </span>
                  </motion.button>
                )}

                {!isBusy && (
                  <button
                    type="button"
                    onClick={onDismiss}
                    aria-label="Dismiss update banner"
                    className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-200 hover:bg-white/[0.06] transition-colors"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {/* Live Download Progress Bar */}
            {updater.status === 'downloading' && (
              <div className="mt-2.5 h-1.5 w-full rounded-full bg-white/[0.07] overflow-hidden">
                <motion.div
                  className="h-full bg-gradient-to-r from-pink-500 to-purple-500 rounded-full"
                  initial={{ width: 0 }}
                  animate={{ width: `${Math.max(3, pct)}%` }}
                  transition={{ duration: 0.2 }}
                />
              </div>
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

interface MandatoryUpdateOverlayProps {
  updater: UpdaterState | null;
  onInstall: () => void;
  onRetry: () => void;
}

/**
 * Full-screen overlay shown when the Admin Panel enforces a minimum Desktop version
 * (`min_desktop_version` + `desktop_force_update`). Always requires explicit user action
 * before downloading or launching the verified installer.
 */
export const MandatoryUpdateOverlay: React.FC<MandatoryUpdateOverlayProps> = ({
  updater,
  onInstall,
  onRetry,
}) => {
  const active = updater !== null && updater.mandatory;
  const pct = Math.round((updater?.progress ?? 0) * 100);
  const targetVer = updater?.release?.version || updater?.minVersion || 'latest';
  const isBusy =
    updater?.status === 'checking' ||
    updater?.status === 'downloading' ||
    updater?.status === 'installing';

  return (
    <AnimatePresence>
      {active && updater && (
        <motion.div
          key="mandatory-update-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Required Openmi Desktop update"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2, ease: EASE_OUT_EXPO }}
          className="fixed inset-0 z-[100] flex items-center justify-center bg-[#09090B]/95 backdrop-blur-md p-6 select-none"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.94, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={SPRING_SMOOTH}
            className="w-full max-w-md rounded-2xl border border-pink-500/35 bg-[#111115] p-6 shadow-2xl text-center"
          >
            <div className="flex justify-center mb-4">
              <OpenmiLogo size={52} />
            </div>

            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-pink-500/15 border border-pink-500/35 text-[11px] font-medium text-pink-200 mb-3">
              <span>Required Update</span>
              <span className="font-mono-code">
                v{updater.currentVersion} → v{targetVer}
              </span>
            </div>

            <h2 className="text-base font-semibold text-zinc-100">
              {updater.status === 'error'
                ? 'Update Verification Failed'
                : updater.status === 'installing'
                  ? 'Launching Verified Installer…'
                  : updater.status === 'downloading'
                    ? 'Downloading & Verifying Update…'
                    : 'Update Required to Continue'}
            </h2>

            <p className="mt-2 text-xs text-zinc-300 leading-relaxed">
              {updater.blockMessage ||
                `Openmi Desktop v${updater.minVersion} or newer is required. Updates are verified with SHA-256 and digital signature checks and only install when you approve.`}
            </p>

            {updater.status === 'error' ? (
              <div className="mt-5 space-y-3">
                <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                  {updater.error || 'Could not download or verify the latest GitHub Release.'}
                </div>
                <div className="flex items-center justify-center gap-2">
                  <motion.button
                    type="button"
                    whileHover={{ scale: 1.03 }}
                    whileTap={{ scale: 0.97 }}
                    onClick={onRetry}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-gradient-to-r from-pink-500 to-purple-500 text-white text-xs font-semibold"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Check Again</span>
                  </motion.button>
                  <button
                    type="button"
                    onClick={() =>
                      void window.openmi.openExternal(
                        updater.release?.htmlUrl || updater.downloadUrlFallback
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] border border-white/[0.1] text-xs text-zinc-200"
                  >
                    <span>Manual Download</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ) : isBusy ? (
              <div className="mt-5 space-y-2.5">
                <div className="h-2 w-full rounded-full bg-white/[0.08] overflow-hidden">
                  <motion.div
                    className="h-full bg-gradient-to-r from-pink-500 to-purple-500 rounded-full"
                    initial={{ width: '8%' }}
                    animate={{
                      width:
                        updater.status === 'installing'
                          ? '100%'
                          : updater.status === 'downloading'
                            ? `${Math.max(5, pct)}%`
                            : '20%',
                    }}
                    transition={{ duration: 0.25 }}
                  />
                </div>
                <div className="flex items-center justify-center gap-2 text-xs text-zinc-300">
                  <Loader2 className="w-3.5 h-3.5 text-pink-400 animate-spin" />
                  <span>
                    {updater.status === 'checking'
                      ? 'Checking GitHub Releases…'
                      : updater.status === 'downloading'
                        ? `Downloading & verifying installer… ${pct}%${
                            updater.totalBytes > 0
                              ? ` (${formatBytes(updater.downloadedBytes)} / ${formatBytes(updater.totalBytes)})`
                              : ''
                          }`
                        : 'Opening verified installer… Follow the installer prompts to finish.'}
                  </span>
                </div>
              </div>
            ) : (
              <div className="mt-5 space-y-3">
                <div className="flex items-center justify-center gap-2">
                  <motion.button
                    type="button"
                    whileHover={{ scale: 1.03 }}
                    whileTap={{ scale: 0.97 }}
                    onClick={onInstall}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-gradient-to-r from-pink-500 to-purple-500 text-white text-xs font-semibold shadow-[0_0_18px_rgba(236,72,153,0.3)]"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{updater.status === 'ready' ? 'Launch Verified Installer' : 'Download & Install'}</span>
                  </motion.button>
                  <button
                    type="button"
                    onClick={() =>
                      void window.openmi.openExternal(
                        updater.release?.htmlUrl || updater.downloadUrlFallback
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white/[0.06] hover:bg-white/[0.1] border border-white/[0.1] text-xs text-zinc-200"
                  >
                    <span>Manual Download</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
