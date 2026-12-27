import React, { useEffect } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ExternalLink, RefreshCw, X } from 'lucide-react';
import type { UpdaterState } from '../types/openmi';
import { EASE_OUT_EXPO, SPRING_SMOOTH, SPRING_SNAPPY } from '../lib/motion';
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
          transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
        >
          <motion.div
            key="about-card"
            initial={{ opacity: 0, scale: 0.93, y: 14 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.94, y: 10, transition: { duration: 0.15, ease: EASE_OUT_EXPO } }}
            transition={SPRING_SMOOTH}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl border border-white/[0.1] bg-[#111114] p-6 relative shadow-2xl"
          >
            <motion.button
              type="button"
              whileHover={{ scale: 1.08 }}
              whileTap={{ scale: 0.92 }}
              onClick={onClose}
              aria-label="Close"
              className="absolute top-4 right-4 p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.08] transition-colors"
            >
              <X className="w-4 h-4" />
            </motion.button>

            <div className="flex flex-col items-center text-center">
              <motion.div
                initial={{ scale: 0.85, rotate: -4 }}
                animate={{ scale: 1, rotate: 0 }}
                transition={SPRING_SMOOTH}
                className="mb-3"
              >
                <OpenmiLogo size={54} />
              </motion.div>
              <h2 className="text-base font-semibold text-zinc-100">Openmi Desktop</h2>
              <span className="text-xs font-mono-code text-zinc-400 mt-0.5">v{version}</span>
              <p className="mt-3 text-xs text-zinc-300 leading-relaxed">
                Local-first Windows desktop AI coding agent with PathGuard sandboxing, live reviewable
                diffs, exact-byte <span className="font-mono-code text-pink-300">/undo</span>, Android
                Remote Control, and Openmi Cloud or local BYOK support.
              </p>

              <div className="mt-5 w-full space-y-2">
                <motion.button
                  type="button"
                  disabled={checking}
                  whileHover={{ scale: 1.015 }}
                  whileTap={{ scale: 0.985 }}
                  transition={SPRING_SNAPPY}
                  onClick={onCheckUpdates}
                  className="w-full flex items-center justify-between px-3.5 py-2 rounded-lg bg-pink-500/15 hover:bg-pink-500/25 border border-pink-500/35 text-xs text-pink-200 font-medium transition-colors"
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
                </motion.button>
                <motion.button
                  type="button"
                  whileHover={{ scale: 1.015 }}
                  whileTap={{ scale: 0.985 }}
                  transition={SPRING_SNAPPY}
                  onClick={() => void window.openmi.openExternal('https://www.openmi.space')}
                  className="w-full flex items-center justify-between px-3.5 py-2 rounded-lg bg-[#09090B] hover:bg-white/[0.04] border border-white/[0.08] text-xs text-zinc-300 transition-colors"
                >
                  <span>openmi.space</span>
                  <ExternalLink className="w-3.5 h-3.5 text-zinc-500" />
                </motion.button>
                <motion.button
                  type="button"
                  whileHover={{ scale: 1.015 }}
                  whileTap={{ scale: 0.985 }}
                  transition={SPRING_SNAPPY}
                  onClick={() =>
                    void window.openmi.openExternal('https://github.com/LOWENDLAGANI/Openmi-Desktop')
                  }
                  className="w-full flex items-center justify-between px-3.5 py-2 rounded-lg bg-[#09090B] hover:bg-white/[0.04] border border-white/[0.08] text-xs text-zinc-300 transition-colors"
                >
                  <span>GitHub · Openmi-Desktop</span>
                  <ExternalLink className="w-3.5 h-3.5 text-zinc-500" />
                </motion.button>
              </div>

              <div className="mt-6 pt-4 w-full border-t border-white/[0.06] text-[11px] text-zinc-500">
                Crafted by <span className="text-zinc-300 font-medium">Minetallest</span>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
