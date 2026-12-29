import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FileDiff,
  FilePlus2,
  FileX2,
  History,
  RotateCcw,
  X,
} from 'lucide-react';
import type { CheckpointRecord, DiffProposal, FeedTurn } from '../types/openmi';

interface ReviewPaneProps {
  turns: FeedTurn[];
  checkpoints: CheckpointRecord[];
  undoDisabled: boolean;
  onUndoCheckpoint: (checkpointId: string) => void;
  onClose: () => void;
}

interface AggregatedFileChange {
  filePath: string;
  latestDiff: DiffProposal;
  totalAdded: number;
  totalRemoved: number;
  editCount: number;
}

export const ReviewPane: React.FC<ReviewPaneProps> = ({
  turns,
  checkpoints,
  undoDisabled,
  onUndoCheckpoint,
  onClose,
}) => {
  const [tab, setTab] = useState<'files' | 'checkpoints'>('files');
  const [collapsedFiles, setCollapsedFiles] = useState<Record<string, boolean>>({});

  const fileChanges = useMemo<AggregatedFileChange[]>(() => {
    const map = new Map<string, AggregatedFileChange>();
    for (const turn of turns) {
      for (const item of turn.items) {
        if (!item.diff) continue;
        const existing = map.get(item.diff.filePath);
        if (existing) {
          existing.latestDiff = item.diff;
          existing.totalAdded += item.diff.addedLines;
          existing.totalRemoved += item.diff.removedLines;
          existing.editCount += 1;
        } else {
          map.set(item.diff.filePath, {
            filePath: item.diff.filePath,
            latestDiff: item.diff,
            totalAdded: item.diff.addedLines,
            totalRemoved: item.diff.removedLines,
            editCount: 1,
          });
        }
      }
    }
    return Array.from(map.values());
  }, [turns]);

  const totalAdded = fileChanges.reduce((sum, f) => sum + f.totalAdded, 0);
  const totalRemoved = fileChanges.reduce((sum, f) => sum + f.totalRemoved, 0);

  const toggleFile = (filePath: string) => {
    setCollapsedFiles((prev) => ({ ...prev, [filePath]: !prev[filePath] }));
  };

  return (
    <aside className="w-[380px] xl:w-[420px] h-full shrink-0 bg-[var(--bg-sidebar)] border-l border-[var(--border-subtle)] flex flex-col select-none">
      {/* Pane Header */}
      <div className="h-11 px-3 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[13px] font-semibold text-[var(--text-primary)]">Review</span>
          {fileChanges.length > 0 && (
            <span className="text-[11px] font-mono-code flex items-center gap-1.5">
              {totalAdded > 0 && <span className="text-[var(--diff-add-text)]">+{totalAdded}</span>}
              {totalRemoved > 0 && (
                <span className="text-[var(--diff-del-text)]">-{totalRemoved}</span>
              )}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close review pane"
          className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Pane Sub-tabs */}
      <div className="px-3 py-2 border-b border-[var(--border-subtle)] flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={() => setTab('files')}
          className={`flex-1 flex items-center justify-center gap-1.5 py-1 rounded-md text-xs font-medium transition-colors ${
            tab === 'files'
              ? 'bg-[var(--bg-surface-active)] text-[var(--text-primary)]'
              : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
          }`}
        >
          <FileDiff className="w-3.5 h-3.5" />
          <span>Files ({fileChanges.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setTab('checkpoints')}
          className={`flex-1 flex items-center justify-center gap-1.5 py-1 rounded-md text-xs font-medium transition-colors ${
            tab === 'checkpoints'
              ? 'bg-[var(--bg-surface-active)] text-[var(--text-primary)]'
              : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
          }`}
        >
          <History className="w-3.5 h-3.5" />
          <span>Undo ({checkpoints.length})</span>
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
        {tab === 'files' ? (
          fileChanges.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-6 py-12">
              <FileDiff className="w-7 h-7 text-[var(--text-faint)] mb-2.5" />
              <div className="text-xs font-medium text-[var(--text-secondary)]">
                No file changes in this thread
              </div>
              <p className="text-[11.5px] text-[var(--text-muted)] mt-1 leading-relaxed">
                When Openmi creates, edits, or deletes files, reviewable diffs will appear here.
              </p>
            </div>
          ) : (
            fileChanges.map((entry) => {
              const isExpanded = !collapsedFiles[entry.filePath];
              const diff = entry.latestDiff;
              const Icon =
                diff.changeType === 'created'
                  ? FilePlus2
                  : diff.changeType === 'deleted'
                    ? FileX2
                    : FileDiff;
              const lines = diff.diff.split('\n');

              return (
                <div
                  key={entry.filePath}
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => toggleFile(entry.filePath)}
                    className="w-full flex items-center justify-between gap-2 px-3 py-2 bg-[var(--bg-code-header)] hover:bg-[var(--bg-surface-hover)] transition-colors text-left"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      {isExpanded ? (
                        <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                      )}
                      <Icon className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
                      <span
                        className="font-mono-code text-[11.5px] text-[var(--text-primary)] truncate"
                        title={entry.filePath}
                      >
                        {entry.filePath}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 font-mono-code text-[11px] shrink-0">
                      {entry.totalAdded > 0 && (
                        <span className="text-[var(--diff-add-text)]">+{entry.totalAdded}</span>
                      )}
                      {entry.totalRemoved > 0 && (
                        <span className="text-[var(--diff-del-text)]">-{entry.totalRemoved}</span>
                      )}
                    </div>
                  </button>

                  {isExpanded && (
                    <div className="max-h-72 overflow-auto font-mono-code text-[11px] leading-[1.55] bg-[var(--bg-code)] border-t border-[var(--border-subtle)] select-text">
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
                          <div key={i} style={style} className="px-3 whitespace-pre">
                            {line || ' '}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })
          )
        ) : checkpoints.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-6 py-12">
            <History className="w-7 h-7 text-[var(--text-faint)] mb-2.5" />
            <div className="text-xs font-medium text-[var(--text-secondary)]">
              No checkpoints yet
            </div>
            <p className="text-[11.5px] text-[var(--text-muted)] mt-1 leading-relaxed">
              Exact-byte snapshots are saved automatically before every file edit so you can undo
              safely.
            </p>
          </div>
        ) : (
          checkpoints.map((cp) => (
            <div
              key={cp.checkpointId}
              className={`p-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] ${
                cp.undone ? 'opacity-60' : ''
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
                  className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-[var(--bg-app)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-40 disabled:cursor-not-allowed text-[var(--text-primary)] border border-[var(--border-subtle)] transition-colors"
                >
                  <RotateCcw className="w-3 h-3" />
                  Restore
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </aside>
  );
};
