import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { Check, HelpCircle, Send, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import type { ApprovalRequestEvent } from '../types/openmi';
import { EASE_OUT_EXPO, SPRING_SMOOTH } from '../lib/motion';

interface ApprovalBarProps {
  request: ApprovalRequestEvent;
  isOtherSession?: boolean;
  onJumpToSession?: () => void;
  onRespond: (decision: 'approve' | 'reject', answer?: string) => void;
  onApproveAndTrust?: () => void;
}

export const ApprovalBar: React.FC<ApprovalBarProps> = ({
  request,
  isOtherSession = false,
  onJumpToSession,
  onRespond,
  onApproveAndTrust,
}) => {
  const [answerText, setAnswerText] = useState('');
  const isQuestion = request.action === 'question';
  const isOutsideWorkspace = request.action === 'outside_workspace';

  const submitAnswer = (chosen?: string) => {
    const val = (chosen ?? answerText).trim();
    if (!val) return;
    onRespond('approve', val);
  };

  return (
    <motion.div
      role="alert"
      initial={{ opacity: 0, y: 12, scale: 0.99 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 8, scale: 0.99, transition: { duration: 0.14, ease: EASE_OUT_EXPO } }}
      transition={SPRING_SMOOTH}
      className="px-4 sm:px-6 mb-2"
    >
      <div className="max-w-3xl mx-auto rounded-2xl border border-[var(--status-warning-border)] bg-[var(--bg-surface)] overflow-hidden">
        <div className="flex items-center justify-between gap-3 px-4 py-3 flex-wrap sm:flex-nowrap">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[var(--status-warning-bg)] border border-[var(--status-warning-border)] flex items-center justify-center shrink-0">
              {isQuestion ? (
                <HelpCircle className="w-4 h-4 text-[var(--status-warning-text)]" />
              ) : (
                <ShieldAlert className="w-4 h-4 text-[var(--status-warning-text)]" />
              )}
            </div>
            <div className="min-w-0">
              <div className="text-xs font-medium text-[var(--text-primary)] flex items-center gap-2 flex-wrap">
                <span>
                  {isQuestion
                    ? 'Agent question'
                    : isOutsideWorkspace
                      ? 'External file access'
                      : 'Approval required'}
                </span>
                <span className="text-[10.5px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-[var(--bg-app)] text-[var(--text-secondary)] border border-[var(--border-subtle)]">
                  {request.action.replace(/_/g, ' ')}
                </span>
                {isOtherSession && onJumpToSession && (
                  <button
                    type="button"
                    onClick={onJumpToSession}
                    className="text-[11px] underline text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                  >
                    Background thread · Switch
                  </button>
                )}
              </div>
              <div
                className={`text-xs text-[var(--text-secondary)] mt-0.5 ${
                  isQuestion ? 'whitespace-pre-wrap' : 'font-mono-code truncate'
                }`}
              >
                {request.target}
              </div>
              {(request.action === 'computer_use' || isOutsideWorkspace) && request.reason && (
                <div className="text-[11px] text-[var(--status-warning-text)] truncate mt-0.5">
                  {request.reason}
                </div>
              )}
            </div>
          </div>

          {!isQuestion && (
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => onRespond('reject')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--bg-app)] hover:bg-[var(--status-danger-bg)] text-[var(--text-secondary)] hover:text-[var(--status-danger-text)] border border-[var(--border-subtle)] hover:border-[var(--status-danger-border)] transition-colors"
              >
                <X className="w-3.5 h-3.5" />
                Reject
              </button>
              {onApproveAndTrust && !isOutsideWorkspace && (
                <button
                  type="button"
                  onClick={onApproveAndTrust}
                  title="Approve this action and switch PathGuard to Trusted mode for future edits"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--bg-app)] hover:bg-[var(--bg-surface-hover)] text-[var(--text-primary)] border border-[var(--border-subtle)] transition-colors"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  Trust
                </button>
              )}
              <button
                type="button"
                onClick={() => onRespond('approve')}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--accent-primary)] hover:bg-[var(--accent-primary-hover)] text-[var(--accent-primary-text)] transition-colors"
              >
                <Check className="w-3.5 h-3.5" />
                Approve
              </button>
            </div>
          )}
        </div>

        {isQuestion && (
          <div className="border-t border-[var(--border-subtle)] px-4 py-3 space-y-2.5 bg-[var(--bg-app)]/50">
            {request.options && request.options.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {request.options.map((opt, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => submitAnswer(opt)}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] text-[var(--text-primary)] border border-[var(--border-subtle)] transition-colors"
                  >
                    {opt}
                  </button>
                ))}
              </div>
            )}
            <div className="flex items-center gap-2">
              {request.allowFreeform !== false && (
                <input
                  type="text"
                  value={answerText}
                  onChange={(e) => setAnswerText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && answerText.trim()) {
                      e.preventDefault();
                      submitAnswer();
                    }
                  }}
                  placeholder="Type your reply..."
                  className="flex-1 h-8 px-3 rounded-lg text-xs bg-[var(--bg-app)] border border-[var(--border-subtle)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--border-strong)]"
                />
              )}
              <button
                type="button"
                onClick={() => onRespond('reject')}
                className="inline-flex items-center gap-1 px-2.5 h-8 rounded-lg text-xs font-medium bg-[var(--bg-app)] hover:bg-[var(--status-danger-bg)] text-[var(--text-secondary)] hover:text-[var(--status-danger-text)] border border-[var(--border-subtle)] transition-colors"
              >
                <X className="w-3.5 h-3.5" />
                Skip
              </button>
              {request.allowFreeform !== false && (
                <button
                  type="button"
                  disabled={!answerText.trim()}
                  onClick={() => submitAnswer()}
                  className="inline-flex items-center gap-1.5 px-3 h-8 rounded-lg text-xs font-medium bg-[var(--accent-primary)] hover:bg-[var(--accent-primary-hover)] disabled:opacity-40 text-[var(--accent-primary-text)] transition-colors"
                >
                  <Send className="w-3.5 h-3.5" />
                  Send
                </button>
              )}
            </div>
          </div>
        )}

        {request.diff && (
          <div className="max-h-40 overflow-auto border-t border-[var(--border-subtle)] bg-[var(--bg-code)] px-3 py-2 font-mono-code text-[11px] leading-4 select-text">
            {request.diff.split('\n').slice(0, 60).map((line, i) => {
              let style: React.CSSProperties = { color: 'var(--text-muted)' };
              if (line.startsWith('+')) {
                style = { color: 'var(--diff-add-text)', backgroundColor: 'var(--diff-add-bg)' };
              } else if (line.startsWith('-')) {
                style = { color: 'var(--diff-del-text)', backgroundColor: 'var(--diff-del-bg)' };
              } else if (line.startsWith('@@')) {
                style = { color: 'var(--diff-hunk-text)' };
              }
              return (
                <div key={i} style={style} className="whitespace-pre px-1">
                  {line || ' '}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </motion.div>
  );
};
