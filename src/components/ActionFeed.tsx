import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Brain,
  CheckCircle2,
  ChevronRight,
  FileCode2,
  FilePenLine,
  FileX2,
  FolderOpen,
  History,
  Loader2,
  PauseCircle,
  Sparkles,
  Terminal,
  Wrench,
  XCircle,
} from 'lucide-react';
import type { FeedItem, FeedTurn, WorkspaceInfo } from '../types/openmi';
import {
  SPRING_GENTLE,
  SPRING_SMOOTH,
  SPRING_SNAPPY,
  TWEEN_COLLAPSE,
  staggerContainer,
  staggerItem,
} from '../lib/motion';
import { DiffCard } from './DiffCard';
import { OpenmiLogo } from './OpenmiLogo';

interface ActionFeedProps {
  workspace: WorkspaceInfo | null;
  turns: FeedTurn[];
  onPickWorkspace: () => void;
  onUndoCheckpoint: (checkpointId: string) => void;
  onQuickPrompt: (prompt: string) => void;
}

const ItemCard: React.FC<{ item: FeedItem }> = ({ item }) => {
  const [expanded, setExpanded] = useState(
    item.itemType === 'command' || item.itemType === 'file_edit' || item.itemType === 'file_delete'
  );

  if (item.itemType === 'assistant') {
    return (
      <motion.div
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={SPRING_SMOOTH}
        className="py-1.5 text-[13.5px] leading-6 text-zinc-100 whitespace-pre-wrap break-words"
      >
        {item.content}
        {item.status === 'running' && (
          <motion.span
            animate={{ opacity: [1, 0.25, 1] }}
            transition={{ duration: 0.9, repeat: Infinity, ease: 'easeInOut' }}
            className="inline-block w-1.5 h-4 ml-1 align-middle bg-pink-500 rounded-sm"
          />
        )}
      </motion.div>
    );
  }

  if (item.itemType === 'thought') {
    return (
      <motion.div
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={SPRING_SMOOTH}
        className="my-1.5 rounded-lg border border-white/[0.06] bg-[#111114]/70 overflow-hidden"
      >
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-zinc-400 hover:text-zinc-200 transition-colors"
        >
          <motion.span
            animate={{ rotate: expanded ? 90 : 0 }}
            transition={SPRING_SNAPPY}
            className="inline-flex shrink-0"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </motion.span>
          <Brain className="w-3.5 h-3.5 text-purple-400" />
          <span>Reasoning</span>
          {item.status === 'running' && <Loader2 className="w-3 h-3 animate-spin text-purple-400 ml-auto" />}
        </button>
        <AnimatePresence initial={false}>
          {expanded && item.content && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={TWEEN_COLLAPSE}
              className="overflow-hidden"
            >
              <div className="px-3 pb-2.5 pt-1 text-xs text-zinc-400 whitespace-pre-wrap leading-relaxed border-t border-white/[0.05]">
                {item.content}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    );
  }

  const iconMap = {
    file_read: <FileCode2 className="w-3.5 h-3.5 text-zinc-400" />,
    file_edit: <FilePenLine className="w-3.5 h-3.5 text-pink-400" />,
    file_delete: <FileX2 className="w-3.5 h-3.5 text-rose-400" />,
    command: <Terminal className="w-3.5 h-3.5 text-purple-400" />,
    mcp_tool: <Wrench className="w-3.5 h-3.5 text-purple-300" />,
  };

  const statusBadge =
    item.status === 'running' ? (
      <Loader2 className="w-3.5 h-3.5 animate-spin text-pink-400 shrink-0" />
    ) : item.status === 'done' ? (
      <motion.span initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={SPRING_SNAPPY}>
        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
      </motion.span>
    ) : (
      <motion.span initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={SPRING_SNAPPY}>
        <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
      </motion.span>
    );

  return (
    <motion.div
      initial={{ opacity: 0, y: 8, scale: 0.99 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={SPRING_SMOOTH}
      className="my-1.5"
    >
      <div className="rounded-lg border border-white/[0.07] bg-[#111114] overflow-hidden">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="w-full flex items-center justify-between gap-2 px-3 py-2 hover:bg-white/[0.02] transition-colors text-left"
        >
          <div className="flex items-center gap-2 min-w-0">
            <motion.span
              animate={{ rotate: expanded ? 90 : 0 }}
              transition={SPRING_SNAPPY}
              className="inline-flex shrink-0 text-zinc-500"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </motion.span>
            {iconMap[item.itemType]}
            <span className="text-xs font-medium text-zinc-300 shrink-0">
              {item.label || item.itemType}
            </span>
            {item.target && (
              <span className="font-mono-code text-xs text-zinc-400 truncate">{item.target}</span>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {item.summary && <span className="text-[11px] text-zinc-500 hidden sm:inline">{item.summary}</span>}
            {statusBadge}
          </div>
        </button>

        <AnimatePresence initial={false}>
          {expanded && item.content && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={TWEEN_COLLAPSE}
              className="overflow-hidden"
            >
              <pre className="m-0 px-3 py-2 border-t border-white/[0.06] bg-[#09090B] font-mono-code text-[11.5px] leading-5 text-zinc-300 max-h-60 overflow-auto whitespace-pre-wrap break-words">
                {item.content}
              </pre>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {item.diff && <DiffCard diff={item.diff} />}
    </motion.div>
  );
};

export const ActionFeed: React.FC<ActionFeedProps> = ({
  workspace,
  turns,
  onPickWorkspace,
  onUndoCheckpoint,
  onQuickPrompt,
}) => {
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [turns]);

  if (!workspace) {
    return (
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={SPRING_SMOOTH}
        className="flex-1 flex flex-col items-center justify-center p-8 text-center"
      >
        <div className="relative mb-5">
          <motion.div
            aria-hidden="true"
            animate={{ scale: [1, 1.12, 1], opacity: [0.25, 0.45, 0.25] }}
            transition={{ duration: 4, repeat: Infinity, ease: 'easeInOut' }}
            className="absolute -inset-3 rounded-3xl bg-gradient-to-tr from-pink-500/25 to-purple-500/25 blur-xl"
          />
          <motion.div
            initial={{ scale: 0.85, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={SPRING_GENTLE}
            whileHover={{ scale: 1.06, rotate: 2 }}
            className="relative"
          >
            <OpenmiLogo size={54} />
          </motion.div>
        </div>
        <h1 className="text-xl font-semibold tracking-tight text-zinc-100">
          Open a project workspace
        </h1>
        <p className="mt-2 max-w-md text-sm text-zinc-400 leading-relaxed">
          Lock <span className="text-pink-400 font-medium">PathGuard</span> to a local folder on
          your machine. Openmi reads <span className="font-mono-code text-zinc-300">OPENMI.md</span>,
          streams live diffs, and saves exact-byte <span className="font-mono-code text-purple-400">/undo</span> checkpoints.
        </p>
        <motion.button
          type="button"
          whileHover={{ scale: 1.03 }}
          whileTap={{ scale: 0.96 }}
          transition={SPRING_SNAPPY}
          onClick={onPickWorkspace}
          className="mt-6 inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-medium text-white bg-gradient-to-r from-pink-500 to-purple-500 hover:from-pink-400 hover:to-purple-400 shadow-[0_0_24px_rgba(236,72,153,0.22)]"
        >
          <FolderOpen className="w-4 h-4" />
          Choose Folder
        </motion.button>
      </motion.div>
    );
  }

  if (turns.length === 0) {
    const suggestions = [
      'Explore this repository and summarize the architecture',
      'Find potential bugs or edge cases in the core logic',
      'Add a clean README explaining how to build and run this project',
    ];

    return (
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={SPRING_SMOOTH}
        className="flex-1 flex flex-col items-center justify-center p-8 text-center"
      >
        <motion.div
          initial={{ scale: 0.88, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={SPRING_GENTLE}
          whileHover={{ scale: 1.06 }}
          className="mb-4"
        >
          <OpenmiLogo size={46} />
        </motion.div>
        <h2 className="text-lg font-medium text-zinc-100">{workspace.name}</h2>
        <p className="text-xs font-mono-code text-zinc-500 mt-1 max-w-lg truncate">
          {workspace.path}
        </p>
        {workspace.instructionFiles.length > 0 && (
          <motion.div
            initial={{ opacity: 0, scale: 0.92 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ ...SPRING_SNAPPY, delay: 0.08 }}
            className="mt-3 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] bg-purple-500/10 border border-purple-500/25 text-purple-300"
          >
            <Sparkles className="w-3 h-3" />
            Loaded {workspace.instructionFiles.join(' & ')}
          </motion.div>
        )}

        <motion.div
          variants={staggerContainer}
          initial="hidden"
          animate="visible"
          className="mt-7 grid grid-cols-1 sm:grid-cols-3 gap-2.5 max-w-2xl w-full"
        >
          {suggestions.map((s) => (
            <motion.button
              key={s}
              type="button"
              variants={staggerItem}
              whileHover={{ y: -3, scale: 1.015, borderColor: 'rgba(236, 72, 153, 0.45)' }}
              whileTap={{ scale: 0.98 }}
              transition={SPRING_SNAPPY}
              onClick={() => onQuickPrompt(s)}
              className="p-3.5 rounded-xl border border-white/[0.07] bg-[#111114] hover:bg-[#15151A] text-left text-xs text-zinc-300 leading-relaxed transition-colors"
            >
              {s}
            </motion.button>
          ))}
        </motion.div>
      </motion.div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-6">
      {turns.map((turn) => (
        <motion.div
          key={turn.turnId}
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={SPRING_SMOOTH}
          className="max-w-4xl mx-auto space-y-3"
        >
          {/* User Prompt Bubble */}
          <div className="flex items-start justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#111114] px-4 py-3">
            <div className="text-[13.5px] text-zinc-100 whitespace-pre-wrap leading-relaxed">
              {turn.prompt}
            </div>
            <span className="text-[10px] font-mono-code text-zinc-500 shrink-0 pt-0.5">
              {turn.model}
            </span>
          </div>

          {/* Streaming Action Items */}
          <div className="pl-1 space-y-1.5">
            {turn.items.map((item) => (
              <ItemCard key={item.itemId} item={item} />
            ))}
          </div>

          {/* Turn Status & Inline Checkpoints */}
          <AnimatePresence>
            {turn.status === 'paused' && (
              <motion.div
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={SPRING_SMOOTH}
                className="flex items-center gap-2 px-3 py-2 rounded-lg border border-purple-500/35 bg-purple-500/10 text-xs text-purple-200"
              >
                <PauseCircle className="w-4 h-4 text-purple-400 shrink-0" />
                <span>
                  Run paused for takeover. Type an instruction below to redirect, or click{' '}
                  <strong>Resume</strong>.
                </span>
              </motion.div>
            )}
          </AnimatePresence>

          {turn.status === 'error' && turn.error && (
            <motion.div
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={SPRING_SMOOTH}
              className="px-3.5 py-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 text-xs text-rose-200"
            >
              {turn.error}
            </motion.div>
          )}

          {turn.checkpoints.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {turn.checkpoints.map((cp) => (
                <motion.button
                  key={cp.checkpointId}
                  type="button"
                  initial={{ opacity: 0, scale: 0.9 }}
                  animate={{ opacity: 1, scale: 1 }}
                  whileHover={{ scale: 1.04 }}
                  whileTap={{ scale: 0.95 }}
                  transition={SPRING_SNAPPY}
                  onClick={() => onUndoCheckpoint(cp.checkpointId)}
                  title={`Restore exact bytes before: ${cp.summary}`}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] bg-[#111114] hover:bg-pink-500/15 border border-white/[0.08] hover:border-pink-500/40 text-zinc-300 hover:text-pink-200 transition-colors"
                >
                  <History className="w-3 h-3 text-pink-400" />
                  <span>/undo {cp.files[0]}</span>
                </motion.button>
              ))}
            </div>
          )}
        </motion.div>
      ))}
      <div ref={bottomRef} />
    </div>
  );
};
