import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  ArrowDown,
  Brain,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  FileCode2,
  FilePenLine,
  FileX2,
  FolderOpen,
  History,
  Info,
  Loader2,
  PauseCircle,
  Sparkles,
  Terminal,
  Wrench,
  XCircle,
} from 'lucide-react';
import type { FeedItem, FeedTurn, TurnStopInfo, WorkspaceInfo } from '../types/openmi';
import {
  SPRING_GENTLE,
  SPRING_SMOOTH,
  SPRING_SNAPPY,
  TWEEN_COLLAPSE,
  staggerContainer,
  staggerItem,
} from '../lib/motion';
import { DiffCard } from './DiffCard';
import { MarkdownRenderer } from './MarkdownRenderer';
import { OpenmiLogo } from './OpenmiLogo';

interface ActionFeedProps {
  workspace: WorkspaceInfo | null;
  turns: FeedTurn[];
  undoDisabled?: boolean;
  onPickWorkspace: () => void;
  onUndoCheckpoint: (checkpointId: string) => void;
  onQuickPrompt: (prompt: string) => void;
}

const CopyButton: React.FC<{ text: string; label?: string; className?: string }> = ({
  text,
  label = 'Copy',
  className = '',
}) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <button
      type="button"
      onClick={(e) => void handleCopy(e)}
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] transition-colors ${className}`}
    >
      {copied ? (
        <>
          <Check className="w-3 h-3 text-emerald-400" />
          <span className="text-emerald-300">Copied</span>
        </>
      ) : (
        <>
          <Copy className="w-3 h-3" />
          <span>{label}</span>
        </>
      )}
    </button>
  );
};

const ItemCard: React.FC<{ item: FeedItem }> = ({ item }) => {
  const [expanded, setExpanded] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (item.status !== 'running' || item.itemType !== 'command') return;
    const startedMs = Date.parse(item.timestamp);
    const updateElapsed = () => {
      const base = Number.isFinite(startedMs) ? startedMs : Date.now();
      setElapsedSec(Math.max(0, Math.floor((Date.now() - base) / 1000)));
    };
    updateElapsed();
    const id = setInterval(updateElapsed, 1000);
    return () => clearInterval(id);
  }, [item.itemId, item.itemType, item.status, item.timestamp]);

  if (item.itemType === 'assistant') {
    if (item.status !== 'running' && !item.content.trim()) {
      return null;
    }

    return (
      <motion.div
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={SPRING_SMOOTH}
        className="group relative py-1.5 min-w-0"
      >
        <MarkdownRenderer content={item.content} streaming={item.status === 'running'} />
        {item.status !== 'running' && item.content.trim() && (
          <div className="mt-1.5 flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
            <CopyButton text={item.content} label="Copy response" />
          </div>
        )}
      </motion.div>
    );
  }

  if (item.itemType === 'thought') {
    if (item.status !== 'running' && !item.content.trim()) {
      return null;
    }

    return (
      <motion.div
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={SPRING_SMOOTH}
        className="my-1.5 rounded-lg border border-white/[0.06] bg-[#111114]/75 overflow-hidden"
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
          <Brain className="w-3.5 h-3.5 text-purple-400 shrink-0" />
          <span className="font-medium text-zinc-300">
            {item.status === 'running' ? 'Thinking…' : 'Reasoning'}
          </span>
          {item.status === 'running' && (
            <Loader2 className="w-3 h-3 animate-spin text-purple-400 ml-auto shrink-0" />
          )}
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
              <div className="px-3.5 pb-3 pt-2 max-h-72 overflow-y-auto border-t border-white/[0.05] bg-[#0D0D10]/60">
                <MarkdownRenderer
                  content={item.content}
                  compact
                  streaming={item.status === 'running'}
                />
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    );
  }

  const iconMap = {
    file_read: <FileCode2 className="w-3.5 h-3.5 text-zinc-400 shrink-0" />,
    file_edit: <FilePenLine className="w-3.5 h-3.5 text-pink-400 shrink-0" />,
    file_delete: <FileX2 className="w-3.5 h-3.5 text-rose-400 shrink-0" />,
    command: <Terminal className="w-3.5 h-3.5 text-purple-400 shrink-0" />,
    mcp_tool: <Wrench className="w-3.5 h-3.5 text-purple-300 shrink-0" />,
  };

  const timeoutSec = item.timeoutMs && item.timeoutMs > 0 ? Math.round(item.timeoutMs / 1000) : null;
  const nearTimeout = Boolean(timeoutSec && elapsedSec >= Math.floor((timeoutSec * 3) / 4));

  const statusBadge =
    item.status === 'running' ? (
      <Loader2
        className={`w-3.5 h-3.5 animate-spin shrink-0 ${
          nearTimeout ? 'text-amber-400' : 'text-pink-400'
        }`}
      />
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
      className="my-1.5 min-w-0"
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
            {item.status === 'running' && item.itemType === 'command' && (
              <span
                className={`font-mono-code text-[11px] ${
                  nearTimeout ? 'text-amber-300' : 'text-zinc-400'
                }`}
                title={timeoutSec ? `AI timeout: ${timeoutSec}s` : undefined}
              >
                {timeoutSec ? `${elapsedSec}s/${timeoutSec}s` : `${elapsedSec}s`}
              </span>
            )}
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
              <div className="relative group/output border-t border-white/[0.06] bg-[#09090B]">
                <div className="absolute top-1.5 right-2 z-10 opacity-0 group-hover/output:opacity-100 transition-opacity">
                  <CopyButton text={item.content} className="bg-[#121216]/90 border border-white/[0.08]" />
                </div>
                <pre className="m-0 px-3 py-2 font-mono-code text-[11.5px] leading-5 text-zinc-300 max-h-60 overflow-auto whitespace-pre-wrap break-words select-text">
                  {item.content}
                </pre>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {item.diff && <DiffCard diff={item.diff} />}
    </motion.div>
  );
};

const formatStopSummary = (info: TurnStopInfo): string => {
  const finishLabel = info.rawFinishReason ?? info.finishReason ?? 'none';
  const parts: string[] = [];
  if (info.reason === 'content_filter') {
    parts.push(`Stopped by provider filter (finish_reason: ${finishLabel})`);
  } else if (info.reason === 'unknown') {
    parts.push(`Stopped with finish_reason: ${finishLabel}`);
  } else if (info.reason === 'no_tool_calls') {
    parts.push(`Stopped · finish_reason: ${finishLabel} (no tool calls)`);
  } else {
    parts.push(`finish_reason: ${finishLabel}`);
  }
  if (info.steps > 0) parts.push(`${info.steps} ${info.steps === 1 ? 'step' : 'steps'}`);
  if (info.toolCalls > 0) parts.push(`${info.toolCalls} ${info.toolCalls === 1 ? 'tool' : 'tools'}`);
  if (info.continuations > 0) parts.push(`${info.continuations} cont.`);
  if (info.emptyRetries > 0) parts.push(`${info.emptyRetries} empty retries`);
  if (info.sawDone === false) parts.push('no done event');
  if (info.provider) parts.push(info.provider);
  return parts.join(' · ');
};

const TurnStopFooter: React.FC<{ stopInfo: TurnStopInfo }> = ({ stopInfo }) => {
  const [expanded, setExpanded] = useState(false);
  const isWarning = stopInfo.reason === 'content_filter' || stopInfo.reason === 'unknown';
  const summary = formatStopSummary(stopInfo);

  if (isWarning) {
    return (
      <motion.div
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        transition={SPRING_SMOOTH}
        className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200 select-text"
      >
        <div className="flex items-start gap-2">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
          <div className="min-w-0 space-y-0.5">
            <div className="font-medium">{summary}</div>
            {stopInfo.detail && <div className="text-[11px] text-amber-200/80">{stopInfo.detail}</div>}
          </div>
        </div>
      </motion.div>
    );
  }

  return (
    <div className="pt-0.5">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-mono-code text-zinc-500 hover:text-zinc-300 hover:bg-white/[0.04] transition-colors text-left"
        title={stopInfo.detail || 'Click to inspect turn stop diagnostics'}
      >
        <Info className="w-3 h-3 shrink-0 text-zinc-500" />
        <span className="truncate">{summary}</span>
      </button>
      {expanded && (
        <div className="mt-1.5 rounded-lg border border-white/[0.07] bg-[#111114] px-3 py-2 text-[11px] font-mono-code text-zinc-400 space-y-0.5 select-text">
          {stopInfo.detail && <div className="text-zinc-300">{stopInfo.detail}</div>}
          <div>
            reason={stopInfo.reason} · finish_reason={stopInfo.finishReason ?? 'none'}
            {stopInfo.rawFinishReason && stopInfo.rawFinishReason !== stopInfo.finishReason
              ? ` (raw=${stopInfo.rawFinishReason})`
              : ''}
            {stopInfo.sawDone !== undefined ? ` · saw_done=${String(stopInfo.sawDone)}` : ''}
          </div>
          <div>
            steps={stopInfo.steps} · tool_calls={stopInfo.toolCalls} · continuations={stopInfo.continuations} ·
            empty_retries={stopInfo.emptyRetries}
            {stopInfo.provider ? ` · provider=${stopInfo.provider}` : ''}
          </div>
        </div>
      )}
    </div>
  );
};

export const ActionFeed: React.FC<ActionFeedProps> = ({
  workspace,
  turns,
  undoDisabled = false,
  onPickWorkspace,
  onUndoCheckpoint,
  onQuickPrompt,
}) => {
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const isNearBottomRef = useRef(true);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);

  const handleScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom < 120;
    isNearBottomRef.current = nearBottom;
    setShowJumpToBottom(!nearBottom);
  }, []);

  const scrollToBottom = useCallback((smooth = true) => {
    const el = scrollContainerRef.current;
    if (!el) return;
    isNearBottomRef.current = true;
    setShowJumpToBottom(false);
    el.scrollTo({
      top: el.scrollHeight,
      behavior: smooth ? 'smooth' : 'auto',
    });
  }, []);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || !isNearBottomRef.current) return;
    // Use instant scroll during active streaming to prevent smooth-scroll jank
    const hasRunning = turns.some((t) => t.status === 'running');
    el.scrollTo({
      top: el.scrollHeight,
      behavior: hasRunning ? 'auto' : 'smooth',
    });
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
    <div className="relative flex-1 min-h-0 flex flex-col">
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-6"
      >
        {turns.map((turn) => (
          <motion.div
            key={turn.turnId}
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={SPRING_SMOOTH}
            className="max-w-4xl mx-auto space-y-3 min-w-0"
          >
            {/* User Prompt Bubble */}
            <div className="flex items-start justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#111114] px-4 py-3">
              <div className="text-[13.5px] text-zinc-100 whitespace-pre-wrap break-words min-w-0 leading-relaxed select-text">
                {turn.prompt}
              </div>
              <span className="text-[10px] font-mono-code text-zinc-500 shrink-0 pt-0.5">
                {turn.model}
              </span>
            </div>

            {/* Streaming Action Items */}
            <div className="pl-1 space-y-2 min-w-0">
              {turn.items.map((item) => (
                <ItemCard key={item.itemId} item={item} />
              ))}

              {turn.status === 'running' && turn.statusMessage ? (
                <motion.div
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={SPRING_SMOOTH}
                  className="flex items-center gap-2 px-3 py-2 rounded-lg border border-amber-500/30 bg-amber-500/10 text-xs text-amber-200"
                >
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400 shrink-0" />
                  <span>{turn.statusMessage}</span>
                </motion.div>
              ) : (
                turn.status === 'running' &&
                turn.items.length === 0 && (
                  <motion.div
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={SPRING_SMOOTH}
                    className="flex items-center gap-2 py-2 text-xs text-zinc-400"
                  >
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-pink-400 shrink-0" />
                    <span>Openmi is thinking…</span>
                  </motion.div>
                )
              )}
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

            {turn.status === 'cancelled' && (
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-white/[0.08] bg-white/[0.03] text-[11px] text-zinc-400">
                <XCircle className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                <span>
                  Stopped by user
                  {turn.stopInfo && turn.stopInfo.steps > 0
                    ? ` · ${turn.stopInfo.steps} ${turn.stopInfo.steps === 1 ? 'step' : 'steps'}${
                        turn.stopInfo.toolCalls > 0
                          ? ` · ${turn.stopInfo.toolCalls} ${turn.stopInfo.toolCalls === 1 ? 'tool' : 'tools'}`
                          : ''
                      }`
                    : ''}
                </span>
              </div>
            )}

            {turn.status === 'error' && turn.error && (
              <motion.div
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={SPRING_SMOOTH}
                className="px-3.5 py-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 text-xs text-rose-200 whitespace-pre-wrap break-words select-text space-y-1.5"
              >
                <div>{turn.error}</div>
                {turn.stopInfo && (
                  <div className="text-[11px] font-mono-code text-rose-300/75">
                    reason={turn.stopInfo.reason}
                    {turn.stopInfo.finishReason ? ` · finish_reason=${turn.stopInfo.finishReason}` : ''}
                    {turn.stopInfo.sawDone !== undefined ? ` · saw_done=${String(turn.stopInfo.sawDone)}` : ''}
                    {` · steps=${turn.stopInfo.steps} · tools=${turn.stopInfo.toolCalls}`}
                    {turn.stopInfo.continuations > 0 ? ` · cont=${turn.stopInfo.continuations}` : ''}
                    {turn.stopInfo.provider ? ` · ${turn.stopInfo.provider}` : ''}
                  </div>
                )}
              </motion.div>
            )}

            {turn.status === 'success' && turn.stopInfo && (
              <TurnStopFooter stopInfo={turn.stopInfo} />
            )}

            {turn.checkpoints.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {turn.checkpoints.map((cp) => (
                  <motion.button
                    key={cp.checkpointId}
                    type="button"
                    disabled={undoDisabled}
                    initial={{ opacity: 0, scale: 0.9 }}
                    animate={{ opacity: 1, scale: 1 }}
                    whileHover={undoDisabled ? undefined : { scale: 1.04 }}
                    whileTap={undoDisabled ? undefined : { scale: 0.95 }}
                    transition={SPRING_SNAPPY}
                    onClick={() => onUndoCheckpoint(cp.checkpointId)}
                    title={
                      undoDisabled
                        ? 'Pause or stop the AI before undoing'
                        : `Restore exact bytes before: ${cp.summary}`
                    }
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs bg-[#111114] hover:bg-pink-500/15 disabled:opacity-40 disabled:cursor-not-allowed border border-white/[0.1] hover:border-pink-500/40 text-zinc-200 hover:text-pink-200 transition-colors"
                  >
                    <History className="w-3 h-3 text-pink-400" />
                    <span>/undo {cp.files[0]}</span>
                  </motion.button>
                ))}
              </div>
            )}
          </motion.div>
        ))}
      </div>

      {/* Floating Jump-to-Latest Button when scrolled up */}
      <AnimatePresence>
        {showJumpToBottom && (
          <motion.button
            type="button"
            initial={{ opacity: 0, y: 10, scale: 0.94 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.94 }}
            transition={SPRING_SNAPPY}
            onClick={() => scrollToBottom(true)}
            className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium text-zinc-100 bg-[#16161B]/95 hover:bg-[#1E1E26] backdrop-blur-md border border-pink-500/35 shadow-[0_6px_24px_rgba(0,0,0,0.5)] transition-colors"
          >
            <ArrowDown className="w-3.5 h-3.5 text-pink-400" />
            <span>Jump to latest</span>
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  );
};
