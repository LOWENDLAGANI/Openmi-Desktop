import React, { useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, X } from 'lucide-react';
import { EASE_OUT_EXPO, SPRING_SMOOTH } from '../lib/motion';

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
          transition={{ duration: 0.14, ease: EASE_OUT_EXPO }}
          onClick={onClose}
          style={{ backgroundColor: 'var(--bg-overlay)' }}
          className="fixed inset-0 z-[70] flex items-center justify-center backdrop-blur-xs p-4"
        >
          <motion.div
            key="confirm-card"
            initial={{ opacity: 0, scale: 0.96, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 6, transition: { duration: 0.12, ease: EASE_OUT_EXPO } }}
            transition={SPRING_SMOOTH}
            onClick={(e) => e.stopPropagation()}
            style={{ boxShadow: 'var(--shadow-popover)' }}
            className="w-full max-w-md rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-5"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <div
                  className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border ${
                    isDanger
                      ? 'bg-[var(--status-danger-bg)] border-[var(--status-danger-border)] text-[var(--status-danger-text)]'
                      : 'bg-[var(--status-warning-bg)] border-[var(--status-warning-border)] text-[var(--status-warning-text)]'
                  }`}
                >
                  <AlertTriangle className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h2 id="confirm-modal-title" className="text-sm font-semibold text-[var(--text-primary)]">
                    {dialog.title}
                  </h2>
                  <p className="mt-1 text-xs text-[var(--text-secondary)] leading-relaxed">
                    {dialog.description}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close confirmation dialog"
                className="p-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {dialog.detail && (
              <div className="mt-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-code)] px-3 py-2 text-xs font-mono-code text-[var(--text-secondary)] break-all whitespace-pre-wrap">
                {dialog.detail}
              </div>
            )}

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                ref={cancelRef}
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 rounded-lg text-xs font-medium text-[var(--text-primary)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-subtle)] transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const action = dialog.onConfirm;
                  onClose();
                  action();
                }}
                className={`px-3.5 py-2 rounded-lg text-xs font-medium transition-colors ${
                  isDanger
                    ? 'bg-rose-600 hover:bg-rose-500 text-white'
                    : 'bg-[var(--accent-primary)] hover:bg-[var(--accent-primary-hover)] text-[var(--accent-primary-text)]'
                }`}
              >
                {dialog.confirmLabel}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
