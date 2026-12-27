import React, { useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, X } from 'lucide-react';
import { EASE_OUT_EXPO, SPRING_SMOOTH, SPRING_SNAPPY } from '../lib/motion';

export interface ConfirmDialogState {
  title: string;
  description: string;
  detail?: string;
  confirmLabel: string;
  tone?: 'danger' | 'warning';
  onConfirm: () => void;
}

interface ConfirmModalProps {
  dialog: ConfirmDialogState | null;
  onClose: () => void;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({ dialog, onClose }) => {
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!dialog) return;
    cancelRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dialog, onClose]);

  const isDanger = (dialog?.tone ?? 'danger') === 'danger';

  return (
    <AnimatePresence>
      {dialog && (
        <motion.div
          key="confirm-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-modal-title"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
          onClick={onClose}
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
        >
          <motion.div
            key="confirm-card"
            initial={{ opacity: 0, scale: 0.94, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 8, transition: { duration: 0.14, ease: EASE_OUT_EXPO } }}
            transition={SPRING_SMOOTH}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-white/[0.12] bg-[#131318] p-5 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <div
                  className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border ${
                    isDanger
                      ? 'bg-rose-500/15 border-rose-500/35 text-rose-300'
                      : 'bg-amber-500/15 border-amber-500/35 text-amber-300'
                  }`}
                >
                  <AlertTriangle className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h2 id="confirm-modal-title" className="text-sm font-semibold text-zinc-100">
                    {dialog.title}
                  </h2>
                  <p className="mt-1 text-xs text-zinc-300 leading-relaxed">
                    {dialog.description}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close confirmation dialog"
                className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.08] transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {dialog.detail && (
              <div className="mt-3 rounded-lg border border-white/[0.08] bg-[#09090B] px-3 py-2 text-xs font-mono-code text-zinc-300 break-all">
                {dialog.detail}
              </div>
            )}

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                ref={cancelRef}
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 rounded-lg text-xs font-medium text-zinc-200 bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.1] transition-colors focus:outline-none focus:ring-2 focus:ring-pink-500/50"
              >
                Cancel
              </button>
              <motion.button
                type="button"
                whileHover={{ scale: 1.02 }}
                whileTap={{ scale: 0.97 }}
                transition={SPRING_SNAPPY}
                onClick={() => {
                  const action = dialog.onConfirm;
                  onClose();
                  action();
                }}
                className={`px-3.5 py-2 rounded-lg text-xs font-semibold text-white transition-colors focus:outline-none focus:ring-2 focus:ring-offset-1 focus:ring-offset-[#131318] ${
                  isDanger
                    ? 'bg-rose-600 hover:bg-rose-500 focus:ring-rose-400'
                    : 'bg-pink-600 hover:bg-pink-500 focus:ring-pink-400'
                }`}
              >
                {dialog.confirmLabel}
              </motion.button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
