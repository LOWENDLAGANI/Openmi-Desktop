import React from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Folder,
  Minus,
  PanelLeft,
  PanelRight,
  Pause,
  Play,
  Smartphone,
  Square,
  X,
} from 'lucide-react';
import type { RemoteStatus, WorkspaceInfo } from '../types/openmi';
import { SPRING_SNAPPY } from '../lib/motion';

interface TopBarProps {
  workspace: WorkspaceInfo | null;
  activeSessionTitle?: string;
  remoteStatus: RemoteStatus | null;
  isRunning: boolean;
  isPaused: boolean;
  sidebarOpen: boolean;
  reviewPaneOpen: boolean;
  changedFileCount: number;
  totalAddedLines: number;
  totalRemovedLines: number;
  onToggleSidebar: () => void;
  onToggleReviewPane: () => void;
  onPickWorkspace: () => void;
  onTogglePause: () => void;
  onCancelRun: () => void;
  onOpenRemote: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  workspace,
  activeSessionTitle,
  remoteStatus,
  isRunning,
  isPaused,
  sidebarOpen,
  reviewPaneOpen,
  changedFileCount,
  totalAddedLines,
  totalRemovedLines,
  onToggleSidebar,
  onToggleReviewPane,
  onPickWorkspace,
  onTogglePause,
  onCancelRun,
  onOpenRemote,
}) => {
  return (
    <header className="h-11 shrink-0 bg-[var(--bg-app)] border-b border-[var(--border-subtle)] flex items-center justify-between px-3 gap-3 app-drag select-none">
      {/* Left: Sidebar Toggle, Active Thread Title & Workspace Chip */}
      <div className="flex items-center gap-2 min-w-0 app-no-drag">
        <button
          type="button"
          onClick={onToggleSidebar}
          title={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
          aria-label={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
          className={`p-1.5 rounded-lg transition-colors ${
            sidebarOpen
              ? 'text-[var(--text-primary)] bg-[var(--bg-surface)]'
              : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
          }`}
        >
          <PanelLeft className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[13px] font-medium text-[var(--text-primary)] truncate max-w-[260px] sm:max-w-[360px]">
            {activeSessionTitle || 'New thread'}
          </span>

          <button
            type="button"
            onClick={onPickWorkspace}
            title={workspace ? workspace.path : 'Select project folder'}
            className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-subtle)] text-[11.5px] text-[var(--text-secondary)] max-w-[180px] transition-colors shrink-0"
          >
            <Folder className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
            <span className="truncate">{workspace ? workspace.name : 'Select folder'}</span>
          </button>
        </div>
      </div>

      {/* Right: Run Controls, Changes Review Toggle, Remote Status & Window Controls */}
      <div className="flex items-center gap-1.5 app-no-drag shrink-0">
        <AnimatePresence>
          {isRunning && (
            <motion.div
              initial={{ opacity: 0, scale: 0.94, x: 6 }}
              animate={{ opacity: 1, scale: 1, x: 0 }}
              exit={{ opacity: 0, scale: 0.94, x: 6 }}
              transition={SPRING_SNAPPY}
              className="flex items-center gap-1.5 mr-1"
            >
              <button
                type="button"
                onClick={onTogglePause}
                className={`inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg text-xs font-medium transition-colors ${
                  isPaused
                    ? 'bg-[var(--accent-primary)] hover:bg-[var(--accent-primary-hover)] text-[var(--accent-primary-text)]'
                    : 'bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] text-[var(--text-primary)] border border-[var(--border-strong)]'
                }`}
              >
                {isPaused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
                <span>{isPaused ? 'Resume' : 'Pause'}</span>
              </button>
              <button
                type="button"
                onClick={onCancelRun}
                title="Stop run"
                className="h-7 px-2.5 rounded-lg text-xs font-medium bg-[var(--bg-surface)] hover:bg-[var(--status-danger-bg)] text-[var(--text-secondary)] hover:text-[var(--status-danger-text)] border border-[var(--border-subtle)] hover:border-[var(--status-danger-border)] transition-colors"
              >
                Stop
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Remote Control Live Indicator (shown prominently when active) */}
        {remoteStatus?.running && (
          <button
            type="button"
            onClick={onOpenRemote}
            title={`Remote Control active on port ${remoteStatus.port} (${remoteStatus.connectedClients} connected)`}
            className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg text-[11.5px] font-medium bg-[var(--status-success-bg)] border border-[var(--status-success-border)] text-[var(--status-success-text)] hover:opacity-90 transition-opacity"
          >
            <Smartphone className="w-3 h-3" />
            <span className="hidden md:inline">
              {remoteStatus.connectedClients > 0
                ? `Remote · ${remoteStatus.connectedClients}`
                : 'Remote'}
            </span>
          </button>
        )}

        {/* Right Review / Changes Pane Toggle */}
        <button
          type="button"
          onClick={onToggleReviewPane}
          title={reviewPaneOpen ? 'Hide changes pane' : 'Show changes pane'}
          className={`inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg text-xs font-medium border transition-colors ${
            reviewPaneOpen
              ? 'bg-[var(--bg-surface-active)] border-[var(--border-strong)] text-[var(--text-primary)]'
              : 'bg-transparent border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)]'
          }`}
        >
          <PanelRight className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Changes</span>
          {changedFileCount > 0 && (
            <span className="inline-flex items-center gap-1 font-mono-code text-[11px] pl-0.5">
              {totalAddedLines > 0 && (
                <span className="text-[var(--diff-add-text)]">+{totalAddedLines}</span>
              )}
              {totalRemovedLines > 0 && (
                <span className="text-[var(--diff-del-text)]">-{totalRemovedLines}</span>
              )}
            </span>
          )}
        </button>

        {/* Frameless Window Controls */}
        <div className="h-4 w-px bg-[var(--border-subtle)] mx-1" />
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => void window.openmi.windowMinimize()}
            aria-label="Minimize"
            className="w-7 h-7 flex items-center justify-center rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void window.openmi.windowMaximize()}
            aria-label="Maximize"
            className="w-7 h-7 flex items-center justify-center rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors"
          >
            <Square className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => void window.openmi.windowClose()}
            aria-label="Close"
            className="w-7 h-7 flex items-center justify-center rounded-md text-[var(--text-muted)] hover:text-white hover:bg-rose-600 transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </header>
  );
};
