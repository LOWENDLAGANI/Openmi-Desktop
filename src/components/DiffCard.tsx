import React, { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ChevronRight, FileDiff, FilePlus2, FileX2 } from 'lucide-react';
import type { DiffProposal } from '../types/openmi';
import { SPRING_SMOOTH, SPRING_SNAPPY, TWEEN_COLLAPSE } from '../lib/motion';

interface DiffCardProps {
  diff: DiffProposal;
  defaultExpanded?: boolean;
}

export const DiffCard: React.FC<DiffCardProps> = ({ diff, defaultExpanded = false }) => {
  const [expanded, setExpanded] = useState(defaultExpanded);

  const lines = diff.diff.split('\n');
  const Icon =
    diff.changeType === 'created'
      ? FilePlus2
      : diff.changeType === 'deleted'
        ? FileX2
        : FileDiff;

  return (
    <motion.div
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={SPRING_SMOOTH}
      className="mt-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-code)] overflow-hidden"
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center justify-between px-3 py-2 bg-[var(--bg-code-header)] hover:bg-[var(--bg-surface-hover)] transition-colors text-left"
      >
        <div className="flex items-center gap-2 min-w-0">
          <motion.span
            animate={{ rotate: expanded ? 90 : 0 }}
            transition={SPRING_SNAPPY}
            className="inline-flex shrink-0 text-[var(--text-muted)]"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </motion.span>
          <Icon className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
          <span className="font-mono-code text-xs text-[var(--text-primary)] truncate">
            {diff.filePath}
          </span>
          <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-[var(--bg-surface)] text-[var(--text-muted)]">
            {diff.changeType}
          </span>
        </div>
        <div className="flex items-center gap-2 text-xs font-mono-code shrink-0">
          {diff.addedLines > 0 && (
            <span className="text-[var(--diff-add-text)]">+{diff.addedLines}</span>
          )}
          {diff.removedLines > 0 && (
            <span className="text-[var(--diff-del-text)]">-{diff.removedLines}</span>
          )}
        </div>
      </button>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={TWEEN_COLLAPSE}
            className="overflow-hidden"
          >
            <div className="max-h-72 overflow-auto font-mono-code text-[11.5px] leading-5 border-t border-[var(--border-subtle)] select-text">
              {lines.map((line, i) => {
                let style: React.CSSProperties = { color: 'var(--text-secondary)' };
                if (line.startsWith('+++') || line.startsWith('---')) {
                  style = { color: 'var(--text-muted)' };
                } else if (line.startsWith('@@')) {
                  style = {
                    color: 'var(--diff-hunk-text)',
                    backgroundColor: 'var(--diff-hunk-bg)',
                  };
                } else if (line.startsWith('+')) {
                  style = {
                    color: 'var(--diff-add-text)',
                    backgroundColor: 'var(--diff-add-bg)',
                  };
                } else if (line.startsWith('-')) {
                  style = {
                    color: 'var(--diff-del-text)',
                    backgroundColor: 'var(--diff-del-bg)',
                  };
                }
                return (
                  <div key={i} style={style} className="whitespace-pre px-3">
                    {line || ' '}
                  </div>
                );
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
};
