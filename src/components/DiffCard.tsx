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
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={SPRING_SMOOTH}
      className="mt-2 rounded-lg border border-white/[0.08] bg-[#0B0B0E] overflow-hidden"
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center justify-between px-3 py-2 bg-[#111114] hover:bg-[#17171C] transition-colors text-left"
      >
        <div className="flex items-center gap-2 min-w-0">
          <motion.span
            animate={{ rotate: expanded ? 90 : 0 }}
            transition={SPRING_SNAPPY}
            className="inline-flex shrink-0 text-zinc-400"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </motion.span>
          <Icon className="w-3.5 h-3.5 text-pink-400 shrink-0" />
          <span className="font-mono-code text-xs text-zinc-200 truncate">{diff.filePath}</span>
          <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-white/[0.05] text-zinc-400">
            {diff.changeType}
          </span>
        </div>
        <div className="flex items-center gap-2 text-xs font-mono-code shrink-0">
          {diff.addedLines > 0 && <span className="text-emerald-400">+{diff.addedLines}</span>}
          {diff.removedLines > 0 && <span className="text-rose-400">-{diff.removedLines}</span>}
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
            <div className="max-h-72 overflow-auto font-mono-code text-[11.5px] leading-5 border-t border-white/[0.06]">
              {lines.map((line, i) => {
                let rowClass = 'text-zinc-400 px-3';
                if (line.startsWith('+++') || line.startsWith('---')) {
                  rowClass = 'text-zinc-500 px-3 bg-white/[0.02]';
                } else if (line.startsWith('@@')) {
                  rowClass = 'text-purple-300/90 px-3 bg-purple-500/10';
                } else if (line.startsWith('+')) {
                  rowClass = 'text-emerald-300 px-3 bg-emerald-500/10';
                } else if (line.startsWith('-')) {
                  rowClass = 'text-rose-300 px-3 bg-rose-500/10';
                }
                return (
                  <div key={i} className={`whitespace-pre ${rowClass}`}>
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
