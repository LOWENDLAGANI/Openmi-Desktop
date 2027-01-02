import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertTriangle,
  ArrowDown,
  Bot,
  Brain,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  FileCode2,
  FilePenLine,
  FileText,
  FileX2,
  FolderOpen,
  HelpCircle,
  Info,
  ListTodo,
  Loader2,
  MousePointerClick,
  PauseCircle,
  Terminal,
  Wrench,
  XCircle,
  Zap,
} from 'lucide-react';
import type {
  CloudCredits,
  FeedItem,
  FeedTurn,
  QueueWaitInfo,
  TurnStopInfo,
  WorkspaceInfo,
} from '../types/openmi';
import {
  SPRING_GENTLE,
  SPRING_SMOOTH,
  SPRING_SNAPPY,
  TWEEN_COLLAPSE,
  staggerContainer,
  staggerItem,
} from '../lib/motion';
import { formatDesktopUiError } from '../lib/errorFormat';
import { DiffCard } from './DiffCard';
import { MarkdownRenderer } from './MarkdownRenderer';
import { OpenmiLogo } from './OpenmiLogo';

const QUEUE_UPGRADE_PROMPT_THRESHOLD_SEC = 10;

function formatQueueDuration(totalSeconds: number): string {
  const secs = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  if (mins > 0 && rem > 0) return `${mins}m ${rem}s`;
  if (mins > 0) return `${mins}m`;
  return `${rem}s`;
}

const QueueWaitCard: React.FC<{
  info: QueueWaitInfo;
  isFreePlan: boolean;
  payUrl: string;
}> = ({ info, isFreePlan, payUrl }) => {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [info.startedAtMs, info.nextRetryAtMs]);

  const remainingSec = Math.max(0, Math.floor((info.nextRetryAtMs - nowMs + 500) / 1000));
  const elapsedSec = Math.max(0, Math.floor((nowMs - info.startedAtMs) / 1000));
  const showUpgradePrompt = isFreePlan && elapsedSec >= QUEUE_UPGRADE_PROMPT_THRESHOLD_SEC;

  const posBadge = info.isEstimatedPosition ? `Est. #${info.position}` : `#${info.position}`;
  const trimmedReason = (info.reason || '').trim();
  const hasProviderReason = trimmedReason.length > 0 && trimmedReason.toLowerCase() !== 'in queue';
  const subtitleText = hasProviderReason
    ? `${trimmedReason} · ${
        remainingSec > 0 ? `Next retry in ${formatQueueDuration(remainingSec)}` : 'Connecting…'
      }${elapsedSec >= 5 ? ` · Waited ${formatQueueDuration(elapsedSec)}` : ''}`
    : 'Waiting in queue';

  return (
    <div className="rounded-xl border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-3.5 py-2.5 space-y-2">
      <div className="flex items-center gap-2.5">
        <Loader2 className="w-4 h-4 animate-spin shrink-0 text-[var(--status-warning-text)]" />
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-semibold text-[var(--status-warning-text)]">
              In Queue
            </span>
            <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[11px] font-bold bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--border-subtle)]">
              {posBadge}
            </span>
            {hasProviderReason && info.attempt > 1 && (
              <span className="text-[11px] text-[var(--status-warning-text)] opacity-75">
                · Try #{info.attempt}
              </span>
            )}
          </div>
          <div className="text-xs text-[var(--status-warning-text)] opacity-90">
            {subtitleText}
          </div>
        </div>
      </div>

      <AnimatePresence>
        {showUpgradePrompt && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={SPRING_SMOOTH}
            className="overflow-hidden"
          >
            <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
              <div className="flex items-center gap-2 min-w-0">
                <Zap className="w-3.5 h-3.5 shrink-0 text-[var(--text-primary)]" />
                <div className="min-w-0">
                  <div className="text-xs font-medium text-[var(--text-primary)]">
                    Waiting on Free tier queue
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Upgrade for priority queue &amp; faster models.
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void window.openmi.openExternal(payUrl)}
                className="shrink-0 px-2.5 py-1 rounded-lg text-xs font-semibold bg-[var(--text-primary)] text-[var(--bg-app)] hover:opacity-90 transition-opacity cursor-pointer"
              >
                Upgrade
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

const URL_TOKEN_RE = /(https?:\/\/[^\s)>,;]+)/g;

function renderLinkedErrorText(text: string): React.ReactNode {
  const parts = text.split(URL_TOKEN_RE);
  return parts.map((part, idx) => {
    if (!/^https?:\/\//i.test(part)) {
      return <React.Fragment key={idx}>{part}</React.Fragment>;
    }
    const cleanUrl = part.replace(/[.,;!?]+$/, '');
    const trailing = part.slice(cleanUrl.length);
    return (
      <React.Fragment key={idx}>
        <button
          type="button"
          onClick={() => void window.openmi.openExternal(cleanUrl)}
          className="underline underline-offset-2 font-medium hover:opacity-80 transition-opacity cursor-pointer"
        >
          {cleanUrl}
        </button>
        {trailing}
      </React.Fragment>
    );
  });
}

interface ActionFeedProps {
  workspace: WorkspaceInfo | null;
  turns: FeedTurn[];
  cloudCredits?: CloudCredits | null;
  onPickWorkspace: () => void;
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
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors ${className}`}
    >
      {copied ? (
        <>
          <Check className="w-3 h-3 text-[var(--status-success-text)]" />
          <span className="text-[var(--status-success-text)]">Copied</span>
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
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        transition={SPRING_SMOOTH}
        className="group relative py-1.5 min-w-0"
      >
        <MarkdownRenderer content={item.content} streaming={item.status === 'running'} />
        {item.status !== 'running' && item.content.trim() && (
          <div className="mt-1.5 flex items-center gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
            <CopyButton text={item.content} label="Copy" />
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
      <div className="my-1 min-w-0">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)] transition-colors"
        >
          <motion.span
            animate={{ rotate: expanded ? 90 : 0 }}
            transition={SPRING_SNAPPY}
            className="inline-flex shrink-0"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </motion.span>
          <Brain className="w-3.5 h-3.5 shrink-0" />
          <span className="font-medium">
            {item.status === 'running' ? 'Thinking…' : 'Thought'}
          </span>
          {item.status === 'running' && (
            <Loader2 className="w-3 h-3 animate-spin shrink-0 ml-0.5" />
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
              <div className="mt-1 ml-2 pl-3.5 pr-3 py-2 max-h-72 overflow-y-auto border-l-2 border-[var(--border-subtle)]">
                <MarkdownRenderer
                  content={item.content}
                  compact
                  streaming={item.status === 'running'}
                />
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    );
  }

  const iconMap: Record<Exclude<FeedItem['itemType'], 'thought' | 'assistant'>, React.ReactNode> = {
    file_read: <FileCode2 className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />,
    file_edit: <FilePenLine className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />,
    file_delete: <FileX2 className="w-3.5 h-3.5 text-[var(--status-danger-text)] shrink-0" />,
    command: <Terminal className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />,
    mcp_tool: <Wrench className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />,
    computer_use: <MousePointerClick className="w-3.5 h-3.5 text-[var(--accent-primary)] shrink-0" />,
    subagent: <Bot className="w-3.5 h-3.5 text-[var(--accent-primary)] shrink-0" />,
    todo: <ListTodo className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />,
    question: <HelpCircle className="w-3.5 h-3.5 text-[var(--status-warning-text)] shrink-0" />,
  };

  const timeoutSec = item.timeoutMs && item.timeoutMs > 0 ? Math.round(item.timeoutMs / 1000) : null;
  const nearTimeout = Boolean(timeoutSec && elapsedSec >= Math.floor((timeoutSec * 3) / 4));

  const statusBadge =
    item.status === 'running' ? (
      <Loader2
        className={`w-3.5 h-3.5 animate-spin shrink-0 ${
          nearTimeout ? 'text-[var(--status-warning-text)]' : 'text-[var(--text-muted)]'
        }`}
      />
    ) : item.status === 'done' ? (
      <CheckCircle2 className="w-3.5 h-3.5 text-[var(--text-faint)] shrink-0" />
    ) : (
      <XCircle className="w-3.5 h-3.5 text-[var(--status-danger-text)] shrink-0" />
    );

  return (
    <div className="my-0.5 min-w-0">
      <div
        className={`rounded-xl transition-colors ${
          expanded
            ? 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden'
            : ''
        }`}
      >
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left transition-colors ${
            expanded ? '' : 'hover:bg-[var(--bg-surface)]'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <motion.span
              animate={{ rotate: expanded ? 90 : 0 }}
              transition={SPRING_SNAPPY}
              className="inline-flex shrink-0 text-[var(--text-faint)]"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </motion.span>
            {iconMap[item.itemType]}
            <span className="text-xs font-medium text-[var(--text-secondary)] shrink-0">
              {item.label || item.itemType}
            </span>
            {item.target && (
              <span className="font-mono-code text-xs text-[var(--text-muted)] truncate">
                {item.target}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {item.status === 'running' && item.itemType === 'command' && (
              <span
                className={`font-mono-code text-[11px] ${
                  nearTimeout ? 'text-[var(--status-warning-text)]' : 'text-[var(--text-muted)]'
                }`}
                title={timeoutSec ? `AI timeout: ${timeoutSec}s` : undefined}
              >
                {timeoutSec ? `${elapsedSec}s/${timeoutSec}s` : `${elapsedSec}s`}
              </span>
            )}
            {item.summary && (
              <span className="text-[11px] text-[var(--text-faint)] hidden sm:inline">
                {item.summary}
              </span>
            )}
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
              <div className="relative group/output border-t border-[var(--border-subtle)] bg-[var(--bg-code)]">
                <div className="absolute top-1.5 right-2 z-10 opacity-0 group-hover/output:opacity-100 transition-opacity">
                  <CopyButton
                    text={item.content}
                    className="bg-[var(--bg-elevated)] border border-[var(--border-subtle)]"
                  />
                </div>
                <pre className="m-0 px-3 py-2 font-mono-code text-[11.5px] leading-5 text-[var(--text-secondary)] max-h-60 overflow-auto whitespace-pre-wrap break-words select-text">
                  {item.content}
                </pre>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {item.diff && <DiffCard diff={item.diff} />}
    </div>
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
  } else if (info.completionStatus === 'needs_input') {
    parts.push('Waiting for input');
  } else if (info.completionStatus === 'blocked') {
    parts.push('Blocked');
  } else if (info.completionStatus === 'completed') {
    parts.push('Completed');
  } else {
    parts.push(`finish_reason: ${finishLabel}`);
  }
  if (info.steps > 0) parts.push(`${info.steps} ${info.steps === 1 ? 'step' : 'steps'}`);
  if (info.toolCalls > 0) parts.push(`${info.toolCalls} ${info.toolCalls === 1 ? 'tool' : 'tools'}`);
  if (info.continuations > 0) parts.push(`${info.continuations} cont.`);
  if (info.emptyRetries > 0) parts.push(`${info.emptyRetries} empty retries`);
  if (info.completionNudges && info.completionNudges > 0) {
    parts.push(`${info.completionNudges} ${info.completionNudges === 1 ? 'nudge' : 'nudges'}`);
  }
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
      <div className="rounded-xl border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-3 py-2 text-xs text-[var(--status-warning-text)] select-text">
        <div className="flex items-start gap-2">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <div className="min-w-0 space-y-0.5">
            <div className="font-medium">{summary}</div>
            {stopInfo.detail && <div className="text-[11px] opacity-85">{stopInfo.detail}</div>}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="pt-0.5">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-mono-code text-[var(--text-faint)] hover:text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] transition-colors text-left"
        title={stopInfo.detail || 'Click to inspect turn stop diagnostics'}
      >
        <Info className="w-3 h-3 shrink-0" />
        <span className="truncate">{summary}</span>
      </button>
      {expanded && (
        <div className="mt-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[11px] font-mono-code text-[var(--text-muted)] space-y-0.5 select-text">
          {stopInfo.detail && <div className="text-[var(--text-secondary)]">{stopInfo.detail}</div>}
          <div>
            reason={stopInfo.reason}
            {stopInfo.completionStatus ? ` · completion_status=${stopInfo.completionStatus}` : ''}
            {` · finish_reason=${stopInfo.finishReason ?? 'none'}`}
            {stopInfo.rawFinishReason && stopInfo.rawFinishReason !== stopInfo.finishReason
              ? ` (raw=${stopInfo.rawFinishReason})`
              : ''}
            {stopInfo.sawDone !== undefined ? ` · saw_done=${String(stopInfo.sawDone)}` : ''}
          </div>
          <div>
            steps={stopInfo.steps} · tool_calls={stopInfo.toolCalls} · continuations=
            {stopInfo.continuations} · empty_retries={stopInfo.emptyRetries}
            {stopInfo.completionNudges ? ` · completion_nudges=${stopInfo.completionNudges}` : ''}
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
  cloudCredits,
  onPickWorkspace,
  onQuickPrompt,
}) => {
  const planName = (cloudCredits?.plan ?? '').trim().toLowerCase();
  const isFreePlan = planName === '' || planName === 'free';
  const payUrl = cloudCredits?.payUrl || 'https://www.openmi.space/pay';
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
    const hasRunning = turns.some((t) => t.status === 'running');
    el.scrollTo({
      top: el.scrollHeight,
      behavior: hasRunning ? 'auto' : 'smooth',
    });
  }, [turns]);

  if (!workspace) {
    return (
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={SPRING_SMOOTH}
        className="flex-1 flex flex-col items-center justify-center p-8 text-center"
      >
        <motion.div
          initial={{ scale: 0.9, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={SPRING_GENTLE}
          className="mb-5"
        >
          <OpenmiLogo size={48} />
        </motion.div>
        <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
          Open a project folder
        </h1>
        <p className="mt-2 max-w-md text-[13.5px] text-[var(--text-muted)] leading-relaxed">
          Lock PathGuard to a local folder on your machine. Openmi reads{' '}
          <span className="font-mono-code text-[var(--text-secondary)]">OPENMI.md</span>, streams
          live diffs, and saves exact-byte{' '}
          <span className="font-mono-code text-[var(--text-secondary)]">/undo</span> checkpoints.
        </p>
        <button
          type="button"
          onClick={onPickWorkspace}
          className="mt-6 inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-medium bg-[var(--accent-primary)] hover:bg-[var(--accent-primary-hover)] text-[var(--accent-primary-text)] transition-colors"
        >
          <FolderOpen className="w-4 h-4" />
          Choose folder
        </button>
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
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={SPRING_SMOOTH}
        className="flex-1 flex flex-col items-center justify-center p-8 text-center"
      >
        <div className="mb-4">
          <OpenmiLogo size={42} />
        </div>
        <h2 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
          Let&apos;s build
        </h2>
        <div className="mt-2 inline-flex items-center gap-2 text-xs text-[var(--text-muted)]">
          <span className="font-medium text-[var(--text-secondary)]">{workspace.name}</span>
          {workspace.instructionFiles.length > 0 && (
            <>
              <span>·</span>
              <span className="inline-flex items-center gap-1 font-mono-code text-[11px] px-2 py-0.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)]">
                <FileText className="w-3 h-3" />
                {workspace.instructionFiles.join(', ')}
              </span>
            </>
          )}
        </div>

        <motion.div
          variants={staggerContainer}
          initial="hidden"
          animate="visible"
          className="mt-8 grid grid-cols-1 sm:grid-cols-3 gap-2.5 max-w-2xl w-full"
        >
          {suggestions.map((s) => (
            <motion.button
              key={s}
              type="button"
              variants={staggerItem}
              onClick={() => onQuickPrompt(s)}
              className="p-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] hover:border-[var(--border-strong)] text-left text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] leading-relaxed transition-colors"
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
        className="flex-1 overflow-y-auto px-4 sm:px-6 py-6 space-y-7"
      >
        {turns.map((turn) => (
          <motion.div
            key={turn.turnId}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={SPRING_SMOOTH}
            className="max-w-3xl mx-auto space-y-3 min-w-0"
          >
            {/* User Prompt Bubble (Codex Style) */}
            <div className="flex justify-end">
              <div className="max-w-[85%] rounded-2xl bg-[var(--bg-bubble)] border border-[var(--border-subtle)] px-4 py-2.5">
                <div className="text-[14px] text-[var(--text-primary)] whitespace-pre-wrap break-words leading-relaxed select-text">
                  {turn.prompt}
                </div>
              </div>
            </div>

            {/* Streaming Action Items & Assistant Prose */}
            <div className="space-y-1.5 min-w-0">
              {turn.items.map((item) => (
                <ItemCard key={item.itemId} item={item} />
              ))}

              {turn.status === 'running' && turn.queueWait ? (
                <QueueWaitCard
                  info={turn.queueWait}
                  isFreePlan={isFreePlan}
                  payUrl={payUrl}
                />
              ) : turn.status === 'running' && turn.statusMessage ? (
                <div className="flex items-center gap-2 px-3 py-2 rounded-xl border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-xs text-[var(--status-warning-text)]">
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span>{turn.statusMessage}</span>
                </div>
              ) : (
                turn.status === 'running' &&
                turn.items.length === 0 && (
                  <div className="flex items-center gap-2 py-2 text-xs text-[var(--text-muted)]">
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                    <span>Thinking…</span>
                  </div>
                )
              )}
            </div>

            {/* Turn Status & Inline Checkpoints */}
            <AnimatePresence>
              {turn.status === 'paused' && (
                <motion.div
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={SPRING_SMOOTH}
                  className="flex items-center gap-2 px-3 py-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-[var(--text-secondary)]"
                >
                  <PauseCircle className="w-4 h-4 text-[var(--text-primary)] shrink-0" />
                  <span>
                    Run paused for takeover. Type an instruction below to redirect, or click{' '}
                    <strong className="text-[var(--text-primary)]">Resume</strong>.
                  </span>
                </motion.div>
              )}
            </AnimatePresence>

            {turn.status === 'cancelled' && (
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] text-[var(--text-muted)]">
                <XCircle className="w-3.5 h-3.5 shrink-0" />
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
              <div className="px-3.5 py-2.5 rounded-xl border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-xs text-[var(--status-danger-text)] whitespace-pre-wrap break-words select-text space-y-1.5">
                <div>{renderLinkedErrorText(formatDesktopUiError(turn.error, 'Something went wrong. Please try again.'))}</div>
                {turn.stopInfo && (
                  <div className="text-[11px] font-mono-code opacity-80">
                    reason={turn.stopInfo.reason}
                    {turn.stopInfo.finishReason
                      ? ` · finish_reason=${turn.stopInfo.finishReason}`
                      : ''}
                    {turn.stopInfo.sawDone !== undefined
                      ? ` · saw_done=${String(turn.stopInfo.sawDone)}`
                      : ''}
                    {` · steps=${turn.stopInfo.steps} · tools=${turn.stopInfo.toolCalls}`}
                    {turn.stopInfo.continuations > 0 ? ` · cont=${turn.stopInfo.continuations}` : ''}
                    {turn.stopInfo.provider ? ` · ${turn.stopInfo.provider}` : ''}
                  </div>
                )}
              </div>
            )}

            {turn.status === 'success' && turn.stopInfo && (
              <TurnStopFooter stopInfo={turn.stopInfo} />
            )}
          </motion.div>
        ))}
      </div>

      {/* Floating Jump-to-Latest Button */}
      <AnimatePresence>
        {showJumpToBottom && (
          <motion.button
            type="button"
            initial={{ opacity: 0, y: 8, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.96 }}
            transition={SPRING_SNAPPY}
            onClick={() => scrollToBottom(true)}
            style={{ boxShadow: 'var(--shadow-popover)' }}
            className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium text-[var(--text-primary)] bg-[var(--bg-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-strong)] transition-colors"
          >
            <ArrowDown className="w-3.5 h-3.5" />
            <span>Jump to latest</span>
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  );
};
