import React, { useEffect } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ExternalLink, RefreshCw, X } from 'lucide-react';
import type { UpdaterState } from '../types/openmi';
import { EASE_OUT_EXPO, SPRING_SMOOTH } from '../lib/motion';
import { OpenmiLogo } from './OpenmiLogo';

interface AboutModalProps {
  open: boolean;
  version: string;
  updaterState: UpdaterState | null;
  onCheckUpdates: () => void;
  onClose: () => void;
}

export const AboutModal: React.FC<AboutModalProps> = ({
  open,
  version,
  updaterState,
  onCheckUpdates,
  onClose,
}) => {
  const checking = updaterState?.status === 'checking';

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="about-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="About Openmi Desktop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
          onClick={onClose}
          style={{ backgroundColor: 'var(--bg-overlay)' }}
          className="fixed inset-0 z-50 flex items-center justify-center backdrop-blur-xs p-4"
        >
          <motion.div
            key="about-card"
            initial={{ opacity: 0, scale: 0.96, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8, transition: { duration: 0.14, ease: EASE_OUT_EXPO } }}
            transition={SPRING_SMOOTH}
            onClick={(e) => e.stopPropagation()}
            style={{ boxShadow: 'var(--shadow-popover)' }}
            className="w-full max-w-sm rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-6 relative"
          >
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="absolute top-4 right-4 p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors"
            >
              <X className="w-4 h-4" />
            </button>

            <div className="flex flex-col items-center text-center">
              <div className="mb-3">
                <OpenmiLogo size={50} />
              </div>
              <h2 className="text-base font-semibold text-[var(--text-primary)]">Openmi Desktop</h2>
              <span className="text-xs font-mono-code text-[var(--text-muted)] mt-0.5">
                v{version}
              </span>
              <p className="mt-3 text-xs text-[var(--text-secondary)] leading-relaxed">
                Local-first Windows desktop AI coding agent with PathGuard sandboxing, live
                reviewable diffs, exact-byte{' '}
                <span className="font-mono-code text-[var(--text-primary)]">/undo</span>, Android
                Remote Control, and Openmi Cloud or local BYOK support.
              </p>

              <div className="mt-5 w-full space-y-2">
                <button
                  type="button"
                  disabled={checking}
                  onClick={onCheckUpdates}
                  className="w-full flex items-center justify-between px-3.5 py-2 rounded-xl bg-[var(--accent-primary)] hover:bg-[var(--accent-primary-hover)] text-[var(--accent-primary-text)] text-xs font-medium transition-colors disabled:opacity-60"
                >
                  <span>
                    {checking
                      ? 'Checking GitHub Releases…'
                      : updaterState?.status === 'up-to-date'
                        ? 'Up to date — Check again'
                        : updaterState?.release
                          ? `Update v${updaterState.release.version} available`
                          : 'Check for Updates'}
                  </span>
                  <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={() => void window.openmi.openExternal('https://www.openmi.space')}
                  className="w-full flex items-center justify-between px-3.5 py-2 rounded-xl bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] transition-colors"
                >
                  <span>openmi.space</span>
                  <ExternalLink className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void window.openmi.openExternal('https://github.com/LOWENDLAGANI/Openmi-Desktop')
                  }
                  className="w-full flex items-center justify-between px-3.5 py-2 rounded-xl bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] transition-colors"
                >
                  <span>GitHub · Openmi-Desktop</span>
                  <ExternalLink className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                </button>
              </div>

              <div className="mt-6 pt-4 w-full border-t border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
                Crafted by <span className="text-[var(--text-primary)] font-medium">Minetallest</span>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
