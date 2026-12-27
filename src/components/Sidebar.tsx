import React, { useState } from 'react';
import {
  Clock,
  Folder,
  History,
  Info,
  MessageSquare,
  Plus,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import type { CheckpointRecord, SessionSummary, WorkspaceInfo } from '../types/openmi';

interface SidebarProps {
  workspace: WorkspaceInfo | null;
  recentWorkspaces: string[];
  sessions: SessionSummary[];
  activeSessionId: string | null;
  checkpoints: CheckpointRecord[];
  onNewSession: () => void;
  onSelectSession: (sessionId: string) => void;
  onDeleteSession: (sessionId: string) => void;
  onOpenWorkspace: (folderPath: string) => void;
  onUndoCheckpoint: (checkpointId: string) => void;
  onOpenAbout: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  workspace,
  recentWorkspaces,
  sessions,
  activeSessionId,
  checkpoints,
  onNewSession,
  onSelectSession,
  onDeleteSession,
  onOpenWorkspace,
  onUndoCheckpoint,
  onOpenAbout,
}) => {
  const [tab, setTab] = useState<'sessions' | 'checkpoints'>('sessions');

  return (
    <aside className="w-64 shrink-0 bg-[#111114] border-r border-white/[0.08] flex flex-col select-none">
      {/* New Session Button */}
      <div className="p-3 border-b border-white/[0.06]">
        <button
          type="button"
          onClick={onNewSession}
          className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-xs font-medium text-white bg-gradient-to-r from-pink-500/90 to-purple-500/90 hover:from-pink-500 hover:to-purple-500 transition-all shadow-sm"
        >
          <Plus className="w-3.5 h-3.5" />
          New Session
        </button>
      </div>

      {/* Tab Switcher: Sessions vs /undo Checkpoints */}
      <div className="px-3 pt-2.5 pb-1 flex items-center gap-1">
        <button
          type="button"
          onClick={() => setTab('sessions')}
          className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-md text-[11px] font-medium transition-colors ${
            tab === 'sessions'
              ? 'bg-white/[0.07] text-zinc-100'
              : 'text-zinc-500 hover:text-zinc-300'
          }`}
        >
          <MessageSquare className="w-3 h-3" />
          Sessions
        </button>
        <button
          type="button"
          onClick={() => setTab('checkpoints')}
          className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-md text-[11px] font-medium transition-colors ${
            tab === 'checkpoints'
              ? 'bg-white/[0.07] text-pink-200'
              : 'text-zinc-500 hover:text-zinc-300'
          }`}
        >
          <History className="w-3 h-3" />
          /undo ({checkpoints.length})
        </button>
      </div>

      {/* Scrollable Middle */}
      <div className="flex-1 overflow-y-auto px-2 py-2 space-y-4">
        {tab === 'sessions' ? (
          <>
            {/* Session History */}
            <div className="space-y-0.5">
              <div className="px-2 pb-1 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                JSONL History
              </div>
              {sessions.length === 0 ? (
                <div className="px-2 py-3 text-xs text-zinc-500">No saved sessions yet.</div>
              ) : (
                sessions.map((s) => {
                  const active = s.sessionId === activeSessionId;
                  return (
                    <div
                      key={s.sessionId}
                      className={`group flex items-center justify-between gap-1 px-2.5 py-2 rounded-lg cursor-pointer transition-colors ${
                        active
                          ? 'bg-pink-500/12 border border-pink-500/30 text-zinc-100'
                          : 'border border-transparent hover:bg-white/[0.04] text-zinc-400 hover:text-zinc-200'
                      }`}
                      onClick={() => onSelectSession(s.sessionId)}
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium truncate">{s.title}</div>
                        <div className="text-[10px] text-zinc-500 flex items-center gap-1.5 mt-0.5">
                          <Clock className="w-2.5 h-2.5" />
                          <span>{new Date(s.updatedAt).toLocaleDateString()}</span>
                          {s.checkpointCount > 0 && (
                            <span className="text-purple-400">· {s.checkpointCount} cp</span>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteSession(s.sessionId);
                        }}
                        title="Delete session"
                        className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-rose-500/20 text-zinc-500 hover:text-rose-300 transition-all"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>

            {/* Recent Workspaces */}
            {recentWorkspaces.length > 0 && (
              <div className="space-y-0.5 pt-2 border-t border-white/[0.06]">
                <div className="px-2 pb-1 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
                  Recent Folders
                </div>
                {recentWorkspaces.slice(0, 6).map((folder) => {
                  const folderName = folder.split(/[/\\]/).filter(Boolean).pop() || folder;
                  const isCurrent = workspace?.path === folder;
                  return (
                    <button
                      key={folder}
                      type="button"
                      onClick={() => onOpenWorkspace(folder)}
                      title={folder}
                      className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left text-xs transition-colors ${
                        isCurrent
                          ? 'text-purple-300 bg-purple-500/10'
                          : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04]'
                      }`}
                    >
                      <Folder className="w-3.5 h-3.5 shrink-0 text-zinc-500" />
                      <span className="truncate">{folderName}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </>
        ) : (
          /* Exact-Byte /undo Checkpoint Timeline */
          <div className="space-y-1.5">
            <div className="px-2 pb-1 text-[10px] font-medium uppercase tracking-wider text-zinc-500">
              Exact-Byte /undo Timeline
            </div>
            {checkpoints.length === 0 ? (
              <div className="px-2 py-3 text-xs text-zinc-500 leading-relaxed">
                Checkpoints are captured automatically before every file edit or delete—no Git
                required.
              </div>
            ) : (
              checkpoints.map((cp) => (
                <div
                  key={cp.checkpointId}
                  className={`p-2.5 rounded-lg border transition-colors ${
                    cp.undone
                      ? 'border-white/[0.05] bg-[#0D0D10] opacity-60'
                      : 'border-white/[0.08] bg-[#0B0B0E] hover:border-pink-500/35'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-zinc-200 truncate">{cp.summary}</div>
                      <div className="text-[10px] font-mono-code text-zinc-500 truncate mt-0.5">
                        {cp.files.join(', ')}
                      </div>
                      <div className="text-[10px] text-zinc-600 mt-1">
                        {new Date(cp.timestamp).toLocaleTimeString()}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onUndoCheckpoint(cp.checkpointId)}
                      title="Restore exact file bytes"
                      className="shrink-0 flex items-center gap-1 px-2 py-1 rounded-md text-[10px] font-medium bg-pink-500/15 hover:bg-pink-500/25 text-pink-300 border border-pink-500/30 transition-colors"
                    >
                      <RotateCcw className="w-3 h-3" />
                      Undo
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Subtle Minetallest Creator Watermark Footer */}
      <div className="px-3 py-2.5 border-t border-white/[0.06] flex items-center justify-between">
        <button
          type="button"
          onClick={onOpenAbout}
          className="text-[11px] text-zinc-500 hover:text-zinc-300 transition-colors flex items-center gap-1.5"
        >
          <span className="tracking-wide">Minetallest</span>
        </button>
        <button
          type="button"
          onClick={onOpenAbout}
          title="About Openmi Desktop"
          className="p-1 rounded text-zinc-500 hover:text-zinc-300 hover:bg-white/[0.05] transition-colors"
        >
          <Info className="w-3.5 h-3.5" />
        </button>
      </div>
    </aside>
  );
};
