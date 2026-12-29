import React, { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Folder,
  FolderPlus,
  History,
  Info,
  MessageSquare,
  Monitor,
  Moon,
  Plus,
  RotateCcw,
  Settings,
  Smartphone,
  SquarePen,
  Sun,
  Trash2,
} from 'lucide-react';
import type { CheckpointRecord, RemoteStatus, SessionSummary, WorkspaceInfo } from '../types/openmi';
import type { ThemePreference } from '../hooks/useTheme';
import { EASE_OUT_EXPO, SPRING_SMOOTH } from '../lib/motion';
import { filterSidebarSessions } from '../lib/sessionReuse';
import { OpenmiLogo } from './OpenmiLogo';

interface SidebarProps {
  workspace: WorkspaceInfo | null;
  recentWorkspaces: string[];
  sessions: SessionSummary[];
  activeSessionId: string | null;
  runningSessionId: string | null;
  isRunning: boolean;
  isPaused: boolean;
  pendingApprovalSessionIds: string[];
  checkpoints: CheckpointRecord[];
  remoteStatus: RemoteStatus | null;
  themePreference: ThemePreference;
  onChangeTheme: (next: ThemePreference) => void;
  onNewSession: () => void;
  onSelectSession: (sessionId: string) => void;
  onDeleteSession: (sessionId: string) => void;
  onOpenWorkspace: (folderPath: string) => void;
  onPickWorkspace: () => void;
  onUndoCheckpoint: (checkpointId: string) => void;
  onOpenRemote: () => void;
  onOpenSettings: () => void;
  onOpenAbout: () => void;
}

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const THEME_CYCLE: ThemePreference[] = ['system', 'dark', 'light'];

export const Sidebar: React.FC<SidebarProps> = ({
  workspace,
  recentWorkspaces,
  sessions,
  activeSessionId,
  runningSessionId,
  isRunning,
  isPaused,
  pendingApprovalSessionIds,
  checkpoints,
  remoteStatus,
  themePreference,
  onChangeTheme,
  onNewSession,
  onSelectSession,
  onDeleteSession,
  onOpenWorkspace,
  onPickWorkspace,
  onUndoCheckpoint,
  onOpenRemote,
  onOpenSettings,
  onOpenAbout,
}) => {
  const [view, setView] = useState<'threads' | 'checkpoints'>('threads');
  const undoDisabled = isRunning && !isPaused;
  const visibleSessions = filterSidebarSessions(sessions, runningSessionId);

  const cycleTheme = () => {
    const idx = THEME_CYCLE.indexOf(themePreference);
    const next = THEME_CYCLE[(idx + 1) % THEME_CYCLE.length];
    onChangeTheme(next);
  };

  const ThemeIcon = themePreference === 'dark' ? Moon : themePreference === 'light' ? Sun : Monitor;
  const themeLabel =
    themePreference === 'dark' ? 'Dark' : themePreference === 'light' ? 'Light' : 'System';

  return (
    <aside className="w-64 h-full shrink-0 bg-[var(--bg-sidebar)] border-r border-[var(--border-subtle)] flex flex-col select-none">
      {/* Top Brand + Primary Actions (Codex Style) */}
      <div className="px-2.5 pt-2.5 pb-2 space-y-0.5">
        <div className="flex items-center justify-between px-2 pb-2">
          <div className="flex items-center gap-2">
            <OpenmiLogo size={20} />
            <span className="text-[13px] font-semibold tracking-tight text-[var(--text-primary)]">
              Openmi
            </span>
          </div>
          <button
            type="button"
            onClick={onPickWorkspace}
            title="Open project folder"
            aria-label="Open project folder"
            className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors"
          >
            <FolderPlus className="w-3.5 h-3.5" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => {
            setView('threads');
            onNewSession();
          }}
          className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors"
        >
          <SquarePen className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
          <span>New thread</span>
        </button>

        <button
          type="button"
          onClick={() => setView(view === 'checkpoints' ? 'threads' : 'checkpoints')}
          className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[13px] transition-colors ${
            view === 'checkpoints'
              ? 'bg-[var(--bg-surface-active)] text-[var(--text-primary)] font-medium'
              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
          }`}
        >
          <span className="flex items-center gap-2.5">
            <History className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
            <span>Checkpoints</span>
          </span>
          {checkpoints.length > 0 && (
            <span className="text-[11px] font-mono-code text-[var(--text-muted)] px-1.5 py-0.5 rounded bg-[var(--bg-surface)]">
              {checkpoints.length}
            </span>
          )}
        </button>
      </div>

      {/* Scrollable Middle */}
      <div className="flex-1 overflow-y-auto px-2 py-1.5">
        <AnimatePresence mode="wait">
          {view === 'threads' ? (
            <motion.div
              key="view-threads"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.14, ease: EASE_OUT_EXPO }}
              className="space-y-4"
            >
              {/* Projects / Workspaces */}
              {recentWorkspaces.length > 0 && (
                <div className="space-y-0.5">
                  <div className="px-2.5 pt-1 pb-1 text-[11px] font-medium text-[var(--text-muted)]">
                    Projects
                  </div>
                  {recentWorkspaces.slice(0, 6).map((folder) => {
                    const folderName = folder.split(/[/\\]/).filter(Boolean).pop() || folder;
                    const isCurrent = workspace?.path === folder;
                    return (
                      <div
                        key={folder}
                        className={`group flex items-center justify-between gap-1 px-2.5 py-1.5 rounded-lg text-[12.5px] transition-colors cursor-pointer ${
                          isCurrent
                            ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] font-medium'
                            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
                        }`}
                        onClick={() => onOpenWorkspace(folder)}
                        title={folder}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onOpenWorkspace(folder);
                          }
                        }}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <Folder
                            className={`w-3.5 h-3.5 shrink-0 ${
                              isCurrent ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
                            }`}
                          />
                          <span className="truncate">{folderName}</span>
                        </div>
                        {isCurrent && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onNewSession();
                            }}
                            title={`New thread in ${folderName}`}
                            aria-label={`New thread in ${folderName}`}
                            className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-0.5 rounded hover:bg-[var(--bg-surface-active)] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-all"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Threads List */}
              <div className="space-y-0.5">
                <div className="px-2.5 pt-1 pb-1 text-[11px] font-medium text-[var(--text-muted)]">
                  Threads
                </div>
                {visibleSessions.length === 0 ? (
                  <div className="px-2.5 py-3 text-xs text-[var(--text-muted)]">
                    No threads yet. Start one below.
                  </div>
                ) : (
                  <AnimatePresence initial={false}>
                    {visibleSessions.map((s) => {
                      const active = s.sessionId === activeSessionId;
                      const sessionRunning = s.sessionId === runningSessionId;
                      const needsApproval = pendingApprovalSessionIds.includes(s.sessionId);
                      return (
                        <motion.div
                          key={s.sessionId}
                          layout
                          role="button"
                          tabIndex={0}
                          initial={{ opacity: 0, y: 4 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, x: -8, transition: { duration: 0.12 } }}
                          transition={SPRING_SMOOTH}
                          className={`group flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg cursor-pointer transition-colors focus:outline-none focus:ring-1 focus:ring-[var(--border-strong)] ${
                            active
                              ? 'bg-[var(--bg-surface-active)] text-[var(--text-primary)]'
                              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
                          }`}
                          onClick={() => onSelectSession(s.sessionId)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              onSelectSession(s.sessionId);
                            }
                          }}
                        >
                          <div className="flex items-center gap-2 min-w-0 flex-1">
                            {sessionRunning ? (
                              <span
                                className={`w-2 h-2 rounded-full shrink-0 ${
                                  needsApproval
                                    ? 'bg-amber-400 animate-pulse'
                                    : isPaused
                                      ? 'bg-[var(--text-muted)]'
                                      : 'bg-[var(--text-primary)] animate-pulse'
                                }`}
                                title={
                                  needsApproval
                                    ? 'Waiting for approval'
                                    : isPaused
                                      ? 'Paused'
                                      : 'Running'
                                }
                              />
                            ) : (
                              <MessageSquare className="w-3.5 h-3.5 shrink-0 text-[var(--text-faint)]" />
                            )}
                            <span className="text-[12.5px] truncate">{s.title}</span>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <span className="text-[11px] text-[var(--text-faint)] group-hover:hidden">
                              {needsApproval
                                ? 'Approve'
                                : formatRelativeTime(s.updatedAt)}
                            </span>
                            <button
                              type="button"
                              disabled={sessionRunning}
                              onClick={(e) => {
                                e.stopPropagation();
                                onDeleteSession(s.sessionId);
                              }}
                              title={sessionRunning ? 'Stop run before deleting' : 'Delete thread'}
                              aria-label={`Delete thread ${s.title}`}
                              className="hidden group-hover:flex focus:flex disabled:opacity-25 p-1 rounded hover:bg-[var(--status-danger-bg)] text-[var(--text-muted)] hover:text-[var(--status-danger-text)] transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </motion.div>
                      );
                    })}
                  </AnimatePresence>
                )}
              </div>
            </motion.div>
          ) : (
            /* Exact-Byte /undo Checkpoint Timeline */
            <motion.div
              key="view-checkpoints"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.14, ease: EASE_OUT_EXPO }}
              className="space-y-1.5"
            >
              <div className="px-2.5 pt-1 pb-1 text-[11px] font-medium text-[var(--text-muted)]">
                Exact-Byte /undo Timeline
              </div>
              {checkpoints.length === 0 ? (
                <div className="px-2.5 py-3 text-xs text-[var(--text-muted)] leading-relaxed">
                  Checkpoints are captured automatically before every file edit or delete—no Git
                  required.
                </div>
              ) : (
                checkpoints.map((cp) => (
                  <div
                    key={cp.checkpointId}
                    className={`p-2.5 rounded-lg border transition-colors ${
                      cp.undone
                        ? 'opacity-60 border-[var(--border-subtle)] bg-[var(--bg-app)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-[var(--text-primary)] truncate">
                          {cp.summary}
                        </div>
                        <div className="text-[11px] font-mono-code text-[var(--text-muted)] truncate mt-0.5">
                          {cp.files.join(', ')}
                        </div>
                        <div className="text-[10.5px] text-[var(--text-faint)] mt-1">
                          {new Date(cp.timestamp).toLocaleTimeString()}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={undoDisabled}
                        onClick={() => onUndoCheckpoint(cp.checkpointId)}
                        title={
                          undoDisabled
                            ? 'Pause or stop the AI before undoing'
                            : 'Restore exact file bytes'
                        }
                        className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium bg-[var(--bg-app)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-40 disabled:cursor-not-allowed text-[var(--text-primary)] border border-[var(--border-subtle)] transition-colors"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Undo
                      </button>
                    </div>
                  </div>
                ))
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Bottom Utility Footer (Codex Style) */}
      <div className="p-2 border-t border-[var(--border-subtle)] space-y-0.5">
        <button
          type="button"
          onClick={onOpenRemote}
          className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[12.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors"
        >
          <span className="flex items-center gap-2.5">
            <Smartphone className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            <span>Remote Control</span>
          </span>
          {remoteStatus?.running && (
            <span className="w-2 h-2 rounded-full bg-emerald-400" title="Remote active" />
          )}
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-[12.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors"
        >
          <Settings className="w-3.5 h-3.5 text-[var(--text-muted)]" />
          <span>Settings</span>
        </button>

        <div className="flex items-center justify-between pt-1 px-1">
          <button
            type="button"
            onClick={cycleTheme}
            title={`Theme: ${themeLabel} (click to switch)`}
            className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors"
          >
            <ThemeIcon className="w-3.5 h-3.5" />
            <span>{themeLabel}</span>
          </button>

          <button
            type="button"
            onClick={onOpenAbout}
            title="About Openmi Desktop"
            aria-label="About Openmi Desktop"
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors"
          >
            <Info className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </aside>
  );
};
