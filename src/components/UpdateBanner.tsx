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
import { EASE_OUT_EXPO, SPRING_SMOOTH } from '../lib/motion';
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
          <div className="mx-3 mt-2.5 mb-1 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-4 py-3">
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-start gap-3 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-[var(--bg-app)] border border-[var(--border-subtle)] flex items-center justify-center shrink-0 mt-0.5">
                  {updater.status === 'error' ? (
                    <AlertTriangle className="w-4 h-4 text-[var(--status-danger-text)]" />
                  ) : isBusy ? (
                    <Loader2 className="w-4 h-4 text-[var(--text-primary)] animate-spin" />
                  ) : (
                    <Sparkles className="w-4 h-4 text-[var(--text-primary)]" />
                  )}
                </div>

                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                      Openmi Desktop v{release.version} is available
                    </span>
                    <span className="px-1.5 py-0.5 rounded-md bg-[var(--bg-app)] border border-[var(--border-subtle)] text-[10px] font-mono-code text-[var(--text-secondary)]">
                      v{updater.currentVersion} → v{release.version}
                    </span>
                    {release.assetSize > 0 && (
                      <span className="text-[11px] text-[var(--text-muted)]">
                        {formatBytes(release.assetSize)}
                      </span>
                    )}
                  </div>

                  {updater.status === 'error' ? (
                    <p className="text-xs text-[var(--status-danger-text)] mt-1 truncate">
                      {updater.error || 'Update download failed. Please retry.'}
                    </p>
                  ) : updater.status === 'downloading' ? (
                    <p className="text-xs text-[var(--text-muted)] mt-1">
                      Downloading installer… {pct}%
                      {updater.totalBytes > 0
                        ? ` (${formatBytes(updater.downloadedBytes)} / ${formatBytes(updater.totalBytes)})`
                        : ''}
                    </p>
                  ) : updater.status === 'installing' ? (
                    <p className="text-xs text-[var(--text-secondary)] mt-1">
                      Installing update… Openmi Desktop will restart automatically.
                    </p>
                  ) : (
                    <p className="text-xs text-[var(--text-muted)] mt-1 truncate">
                      {summarizeReleaseNotes(release.notes) ||
                        'Includes the latest improvements, fixes, and security updates from GitHub Releases.'}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {release.htmlUrl && (
                  <button
                    type="button"
                    onClick={() => void window.openmi.openExternal(release.htmlUrl)}
                    className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] bg-[var(--bg-app)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-subtle)] transition-colors"
                  >
                    <span>Notes</span>
                    <ExternalLink className="w-3 h-3" />
                  </button>
                )}

                {updater.status === 'error' ? (
                  <button
                    type="button"
                    onClick={onRetry}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[var(--accent-primary)] hover:bg-[var(--accent-primary-hover)] text-[var(--accent-primary-text)] text-xs font-medium transition-colors"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Retry Install</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={onInstall}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[var(--accent-primary)] hover:bg-[var(--accent-primary-hover)] disabled:opacity-50 text-[var(--accent-primary-text)] text-xs font-medium transition-colors"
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
                  </button>
                )}

                {!isBusy && (
                  <button
                    type="button"
                    onClick={onDismiss}
                    aria-label="Dismiss update banner"
                    className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            {updater.status === 'downloading' && (
              <div className="mt-2.5 h-1.5 w-full rounded-full bg-[var(--bg-app)] overflow-hidden">
                <motion.div
                  className="h-full bg-[var(--accent-primary)] rounded-full"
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
          transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
          className="fixed inset-0 z-[100] flex items-center justify-center bg-[var(--bg-app)]/95 backdrop-blur-md p-6 select-none"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={SPRING_SMOOTH}
            style={{ boxShadow: 'var(--shadow-popover)' }}
            className="w-full max-w-md rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-6 text-center"
          >
            <div className="flex justify-center mb-4">
              <OpenmiLogo size={48} />
            </div>

            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-secondary)] mb-3">
              <span>Required Update</span>
              <span className="font-mono-code text-[var(--text-primary)]">
                v{updater.currentVersion} → v{targetVer}
              </span>
            </div>

            <h2 className="text-base font-semibold text-[var(--text-primary)]">
              {updater.status === 'error'
                ? 'Update Verification Failed'
                : updater.status === 'installing'
                  ? 'Launching Verified Installer…'
                  : updater.status === 'downloading'
                    ? 'Downloading & Verifying Update…'
                    : 'Update Required to Continue'}
            </h2>

            <p className="mt-2 text-xs text-[var(--text-secondary)] leading-relaxed">
              {updater.blockMessage ||
                `Openmi Desktop v${updater.minVersion} or newer is required. Updates are verified with SHA-256 and digital signature checks and only install when you approve.`}
            </p>

            {updater.status === 'error' ? (
              <div className="mt-5 space-y-3">
                <div className="rounded-xl border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-3 py-2 text-xs text-[var(--status-danger-text)]">
                  {updater.error || 'Could not download or verify the latest GitHub Release.'}
                </div>
                <div className="flex items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={onRetry}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[var(--accent-primary)] hover:bg-[var(--accent-primary-hover)] text-[var(--accent-primary-text)] text-xs font-medium"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Check Again</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void window.openmi.openExternal(
                        updater.release?.htmlUrl || updater.downloadUrlFallback
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                  >
                    <span>Manual Download</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ) : isBusy ? (
              <div className="mt-5 space-y-2.5">
                <div className="h-1.5 w-full rounded-full bg-[var(--bg-surface)] overflow-hidden">
                  <motion.div
                    className="h-full bg-[var(--accent-primary)] rounded-full"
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
                <div className="flex items-center justify-center gap-2 text-xs text-[var(--text-secondary)]">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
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
              <div className="mt-5 flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={onInstall}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[var(--accent-primary)] hover:bg-[var(--accent-primary-hover)] text-[var(--accent-primary-text)] text-xs font-medium"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>
                    {updater.status === 'ready' ? 'Launch Verified Installer' : 'Download & Install'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void window.openmi.openExternal(
                      updater.release?.htmlUrl || updater.downloadUrlFallback
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                >
                  <span>Manual Download</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
