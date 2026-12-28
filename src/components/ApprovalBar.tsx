import React from 'react';
import { motion } from 'framer-motion';
import { Check, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import type { ApprovalRequestEvent } from '../types/openmi';
import { EASE_OUT_EXPO, SPRING_SMOOTH, SPRING_SNAPPY } from '../lib/motion';

interface ApprovalBarProps {
  request: ApprovalRequestEvent;
  isOtherSession?: boolean;
  onJumpToSession?: () => void;
  onRespond: (decision: 'approve' | 'reject') => void;
  onApproveAndTrust?: () => void;
}

export const ApprovalBar: React.FC<ApprovalBarProps> = ({
  request,
  isOtherSession = false,
  onJumpToSession,
  onRespond,
  onApproveAndTrust,
}) => {
  return (
    <motion.div
      role="alert"
      initial={{ opacity: 0, y: 16, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 12, scale: 0.98, transition: { duration: 0.16, ease: EASE_OUT_EXPO } }}
      transition={SPRING_SMOOTH}
      className="mx-4 mb-3 rounded-xl border border-pink-500/40 bg-[#141118] shadow-[0_0_24px_rgba(236,72,153,0.14)] overflow-hidden"
    >
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <div className="flex items-center gap-3 min-w-0">
          <motion.div
            animate={{ scale: [1, 1.07, 1] }}
            transition={{ duration: 2.2, repeat: Infinity, ease: 'easeInOut' }}
            className="w-8 h-8 rounded-lg bg-pink-500/15 border border-pink-500/30 flex items-center justify-center shrink-0"
          >
            <ShieldAlert className="w-4 h-4 text-pink-400" />
          </motion.div>
          <div className="min-w-0">
            <div className="text-xs font-medium text-pink-200 flex items-center gap-2 flex-wrap">
              <span>Approval Required</span>
              <span className="text-[11px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-200 border border-purple-500/30">
                {request.action.replace('_', ' ')}
              </span>
              {isOtherSession && onJumpToSession && (
                <button
                  type="button"
                  onClick={onJumpToSession}
                  className="text-[11px] underline text-pink-300 hover:text-pink-100 transition-colors"
                >
                  From background chat · Switch
                </button>
              )}
            </div>
            <div className="text-xs text-zinc-200 font-mono-code truncate mt-0.5">
              {request.target}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <motion.button
            type="button"
            whileHover={{ scale: 1.03 }}
            whileTap={{ scale: 0.95 }}
            transition={SPRING_SNAPPY}
            onClick={() => onRespond('reject')}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white/[0.05] hover:bg-rose-500/20 text-zinc-200 hover:text-rose-200 border border-white/[0.1] transition-colors"
          >
            <X className="w-3.5 h-3.5" />
            Reject
          </motion.button>
          {onApproveAndTrust && (
            <motion.button
              type="button"
              whileHover={{ scale: 1.03 }}
              whileTap={{ scale: 0.95 }}
              transition={SPRING_SNAPPY}
              onClick={onApproveAndTrust}
              title="Approve this action and switch PathGuard to Trusted mode for future edits"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-purple-500/15 hover:bg-purple-500/25 text-purple-200 border border-purple-500/35 transition-colors"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              Trust
            </motion.button>
          )}
          <motion.button
            type="button"
            whileHover={{ scale: 1.03 }}
            whileTap={{ scale: 0.95 }}
            transition={SPRING_SNAPPY}
            onClick={() => onRespond('approve')}
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-gradient-to-r from-pink-500 to-purple-500 hover:from-pink-400 hover:to-purple-400 text-white shadow-sm"
          >
            <Check className="w-3.5 h-3.5" />
            Approve
          </motion.button>
        </div>
      </div>

      {request.diff && (
        <div className="max-h-40 overflow-auto border-t border-white/[0.07] bg-[#09090B] px-3 py-2 font-mono-code text-[11px] leading-4">
          {request.diff.split('\n').slice(0, 60).map((line, i) => (
            <div
              key={i}
              className={
                line.startsWith('+')
                  ? 'text-emerald-300'
                  : line.startsWith('-')
                    ? 'text-rose-300'
                    : line.startsWith('@@')
                      ? 'text-purple-300'
                      : 'text-zinc-500'
              }
            >
              {line || ' '}
            </div>
          ))}
        </div>
      )}
    </motion.div>
  );
};
