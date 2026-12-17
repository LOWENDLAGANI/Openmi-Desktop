import React, { useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Columns2,
  FileCode2,
  FileDiff,
  Plus,
  Search,
  Undo2,
  UnfoldVertical,
  X,
} from "lucide-react";
import { buildSplitRows, parseUnifiedDiff, ParsedDiffFile } from "../lib/diffParser";
import { AnimatePresence, motion } from "motion/react";
import { ipc } from "../lib/ipc";
import { useAppStore } from "../store/appStore";
import { RollingNumber, SPRING_SNAPPY, SharedPill } from "./Motion";

interface ReviewPaneProps {
  onUndoCheckpoint: () => void;
}

export const ReviewPane: React.FC<ReviewPaneProps> = ({ onUndoCheckpoint }) => {
  const { checkpoints, previewFilePath, setPreviewFilePath } = useAppStore();

  const [activePaneTab, setActivePaneTab] = useState<"review" | "file">("review");
  const [diffMode, setDiffMode] = useState<"unified" | "split">("unified");
  const [collapsedMap, setCollapsedMap] = useState<Record<string, boolean>>({});
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const [fileQuery, setFileQuery] = useState("");
  const [fileMatches, setFileMatches] = useState<string[]>([]);
  const [previewContent, setPreviewContent] = useState<string>("");
  const [previewError, setPreviewError] = useState<string | null>(null);

  const parsedFiles: ParsedDiffFile[] = useMemo(
    () => parseUnifiedDiff(checkpoints.diff || "", checkpoints.latest_files || []),
    [checkpoints.diff, checkpoints.latest_files],
  );

  // Switch to file tab when a file is selected externally
  useEffect(() => {
    if (!previewFilePath) return;
    setActivePaneTab("file");
    setPreviewError(null);
    ipc
      .workspaceReadFile(previewFilePath)
      .then((content) => setPreviewContent(content))
      .catch((e) => {
        setPreviewContent("");
        setPreviewError(String(e));
      });
  }, [previewFilePath]);

  // Search files when `+` quick file picker is open
  useEffect(() => {
    if (!filePickerOpen) return;
    let cancelled = false;
    ipc
      .workspaceSearchFiles(fileQuery, 20)
      .then((list) => {
        if (!cancelled) setFileMatches(list);
      })
      .catch(() => {
        if (!cancelled) setFileMatches([]);
      });
    return () => {
      cancelled = true;
    };
  }, [filePickerOpen, fileQuery]);

  const allCollapsed =
    parsedFiles.length > 0 && parsedFiles.every((f) => collapsedMap[f.path] === true);

  const toggleAllCollapsed = () => {
    const nextVal = !allCollapsed;
    const next: Record<string, boolean> = {};
    for (const f of parsedFiles) {
      next[f.path] = nextVal;
    }
    setCollapsedMap(next);
  };

  return (
    <div className="flex h-full w-full flex-col bg-[var(--bg)] min-w-0">
      {/* Top Tab Strip matching OpenCode Desktop ("Review 2  |  +") */}
      <div className="relative flex h-9 shrink-0 items-center border-b border-[var(--border)] bg-[var(--surface)] text-xs">
        <button
          type="button"
          onClick={() => setActivePaneTab("review")}
          className={`flex h-full items-center gap-2 border-r border-[var(--border)] px-3.5 transition cursor-pointer ${
            activePaneTab === "review"
              ? "bg-[var(--bg)] text-[var(--text)] font-medium"
              : "text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-hover)]"
          }`}
        >
          <Columns2 className="h-3.5 w-3.5 text-[var(--text-muted)]" />
          <span>Review</span>
          {parsedFiles.length > 0 && (
            <span className="rounded bg-[var(--surface-elevated)] px-1.5 py-0.2 font-mono text-[10px] text-[var(--text-muted)]">
              <RollingNumber value={parsedFiles.length} />
            </span>
          )}
        </button>

        {previewFilePath && (
          <div
            onClick={() => setActivePaneTab("file")}
            className={`flex h-full max-w-[220px] items-center gap-1.5 border-r border-[var(--border)] px-3 transition cursor-pointer ${
              activePaneTab === "file"
                ? "bg-[var(--bg)] text-[var(--text)] font-medium"
                : "text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-hover)]"
            }`}
          >
            <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            <span className="truncate font-mono text-[11px]">
              {previewFilePath.split(/[\\/]/).pop()}
            </span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setPreviewFilePath(null);
                setActivePaneTab("review");
              }}
              className="rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
              title="Close file preview"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={() => setFilePickerOpen((v) => !v)}
          title="Open workspace file in preview tab"
          className="flex h-full w-9 items-center justify-center text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)] transition cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>

        {/* Quick File Picker Popover */}
        <AnimatePresence>
          {filePickerOpen && (
            <motion.div
              initial={{ opacity: 0, scale: 0.94, y: -6 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: -4 }}
              transition={SPRING_SNAPPY}
              className="absolute left-2 top-full mt-1 z-40 w-80 origin-top-left overflow-hidden rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] shadow-2xl shadow-black/50"
            >
              <div className="flex items-center gap-1.5 border-b border-[var(--border)] px-2.5 py-2">
                <Search className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                <input
                  autoFocus
                  value={fileQuery}
                  onChange={(e) => setFileQuery(e.target.value)}
                  placeholder="Open workspace file..."
                  className="w-full bg-transparent text-xs text-[var(--text)] placeholder:text-[var(--text-subtle)] outline-none"
                />
                <button
                  type="button"
                  onClick={() => setFilePickerOpen(false)}
                  className="text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
              <div className="max-h-56 overflow-y-auto p-1">
                {fileMatches.length === 0 ? (
                  <div className="px-3 py-4 text-center text-[11px] text-[var(--text-subtle)]">
                    No files found
                  </div>
                ) : (
                  fileMatches.map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => {
                        setPreviewFilePath(f);
                        setFilePickerOpen(false);
                        setFileQuery("");
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left font-mono text-[11px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)] cursor-pointer"
                    >
                      <FileCode2 className="h-3 w-3 shrink-0 opacity-70" />
                      <span className="truncate">{f}</span>
                    </button>
                  ))
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Tab Body */}
      {activePaneTab === "review" ? (
        <div className="flex flex-1 flex-col min-h-0">
          {/* Sub-header: Session changes | Unified/Split | Collapse all | Undo */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <h3 className="text-xs font-semibold text-[var(--text)]">Session changes</h3>

            <div className="flex items-center gap-1.5 text-[11px]">
              {/* Segmented Unified | Split toggle */}
              <div className="inline-flex rounded-md border border-[var(--border)] bg-[var(--surface)] p-0.5">
                {(["unified", "split"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setDiffMode(m)}
                    className={`relative rounded px-2 py-0.5 transition cursor-pointer ${
                      diffMode === m
                        ? "text-[var(--text)] font-medium"
                        : "text-[var(--text-muted)] hover:text-[var(--text)]"
                    }`}
                  >
                    {diffMode === m && (
                      <SharedPill
                        layoutId="review-diff-mode"
                        className="absolute inset-0 rounded bg-[var(--surface-elevated)]"
                      />
                    )}
                    <span className="relative z-10">{m === "unified" ? "Unified" : "Split"}</span>
                  </button>
                ))}
              </div>

              {parsedFiles.length > 0 && (
                <button
                  type="button"
                  onClick={toggleAllCollapsed}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text)] transition cursor-pointer"
                >
                  <UnfoldVertical className="h-3 w-3" />
                  <span>{allCollapsed ? "Expand all" : "Collapse all"}</span>
                </button>
              )}

              {checkpoints.count > 0 && (
                <button
                  type="button"
                  onClick={onUndoCheckpoint}
                  title="Undo last checkpoint"
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--accent-amber)]/35 bg-[var(--accent-amber)]/10 px-2 py-1 text-[var(--accent-amber)] hover:bg-[var(--accent-amber)]/18 transition cursor-pointer"
                >
                  <Undo2 className="h-3 w-3" />
                  <span>Undo ({checkpoints.count})</span>
                </button>
              )}
            </div>
          </div>

          {/* Per-file Collapsible Diff Cards */}
          <div className="flex-1 overflow-y-auto px-4 pb-4 space-y-2">
            {parsedFiles.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-[var(--border)] bg-[var(--surface)]/50 px-6 py-12 text-center">
                <FileDiff className="mb-2.5 h-5 w-5 text-[var(--text-subtle)]" />
                <p className="text-xs font-medium text-[var(--text-muted)]">No session changes yet</p>
                <p className="mt-1 max-w-[240px] text-[11px] text-[var(--text-subtle)] leading-relaxed">
                  File edits made by Openmi will appear here with Unified/Split diffs and checkpoint undo.
                </p>
              </div>
            ) : (
              parsedFiles.map((file) => {
                const isCollapsed = collapsedMap[file.path] === true;
                return (
                  <div
                    key={file.path}
                    className="overflow-hidden rounded-md border border-[var(--border)] bg-[var(--surface)]"
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setCollapsedMap((prev) => ({
                          ...prev,
                          [file.path]: !isCollapsed,
                        }))
                      }
                      className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-[var(--surface-hover)] transition cursor-pointer"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                        <span className="truncate font-mono text-[11.5px] text-[var(--text)]">
                          {file.path}
                        </span>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {(file.additions > 0 || file.deletions > 0) && (
                          <span className="flex items-center gap-1 font-mono text-[10.5px]">
                            {file.additions > 0 && (
                              <span className="text-[var(--success)]">+{file.additions}</span>
                            )}
                            {file.deletions > 0 && (
                              <span className="text-[var(--danger)]">-{file.deletions}</span>
                            )}
                          </span>
                        )}
                        {isCollapsed ? (
                          <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                        )}
                      </div>
                    </button>

                    {!isCollapsed && (
                      <div className="border-t border-[var(--border)] bg-[var(--bg)] overflow-x-auto font-mono text-[11px] leading-[1.55]">
                        {file.hunks.length === 0 ? (
                          <div className="px-3 py-2.5 text-[var(--text-subtle)]">
                            Modified in checkpoint (no textual hunks available).
                          </div>
                        ) : diffMode === "unified" ? (
                          <table className="w-full border-collapse">
                            <tbody>
                              {file.hunks.map((hunk, hIdx) => (
                                <React.Fragment key={hIdx}>
                                  <tr className="diff-line-hunk">
                                    <td
                                      colSpan={4}
                                      className="px-3 py-1 text-[10.5px] select-none border-y border-[var(--border)]/60"
                                    >
                                      {hunk.header}
                                    </td>
                                  </tr>
                                  {hunk.lines.map((line, lIdx) => (
                                    <tr
                                      key={`${hIdx}-${lIdx}`}
                                      className={
                                        line.type === "add"
                                          ? "diff-line-add"
                                          : line.type === "del"
                                            ? "diff-line-del"
                                            : ""
                                      }
                                    >
                                      <td className="w-9 select-none px-2 text-right text-[10px] text-[var(--text-subtle)]">
                                        {line.oldLine ?? ""}
                                      </td>
                                      <td className="w-9 select-none px-2 text-right text-[10px] text-[var(--text-subtle)] border-r border-[var(--border)]/50">
                                        {line.newLine ?? ""}
                                      </td>
                                      <td
                                        className={`w-5 select-none text-center ${
                                          line.type === "add"
                                            ? "text-[var(--success)]"
                                            : line.type === "del"
                                              ? "text-[var(--danger)]"
                                              : "text-[var(--text-subtle)]"
                                        }`}
                                      >
                                        {line.type === "add" ? "+" : line.type === "del" ? "-" : " "}
                                      </td>
                                      <td className="px-2 py-0.2 whitespace-pre text-[var(--text)]">
                                        {line.text}
                                      </td>
                                    </tr>
                                  ))}
                                </React.Fragment>
                              ))}
                            </tbody>
                          </table>
                        ) : (
                          <table className="w-full border-collapse table-fixed">
                            <tbody>
                              {file.hunks.map((hunk, hIdx) => {
                                const rows = buildSplitRows(hunk.lines);
                                return (
                                  <React.Fragment key={hIdx}>
                                    <tr className="diff-line-hunk">
                                      <td
                                        colSpan={4}
                                        className="px-3 py-1 text-[10.5px] select-none border-y border-[var(--border)]/60"
                                      >
                                        {hunk.header}
                                      </td>
                                    </tr>
                                    {rows.map((row, rIdx) => (
                                      <tr key={`${hIdx}-${rIdx}`}>
                                        <td
                                          className={`w-9 select-none px-1.5 text-right text-[10px] text-[var(--text-subtle)] ${
                                            row.left?.type === "del" ? "diff-line-del" : ""
                                          }`}
                                        >
                                          {row.left?.oldLine ?? ""}
                                        </td>
                                        <td
                                          className={`px-2 py-0.2 whitespace-pre-wrap break-all border-r border-[var(--border)] ${
                                            row.left?.type === "del"
                                              ? "diff-line-del text-[var(--text)]"
                                              : "text-[var(--text-muted)]"
                                          }`}
                                        >
                                          {row.left ? row.left.text : ""}
                                        </td>
                                        <td
                                          className={`w-9 select-none px-1.5 text-right text-[10px] text-[var(--text-subtle)] ${
                                            row.right?.type === "add" ? "diff-line-add" : ""
                                          }`}
                                        >
                                          {row.right?.newLine ?? ""}
                                        </td>
                                        <td
                                          className={`px-2 py-0.2 whitespace-pre-wrap break-all ${
                                            row.right?.type === "add"
                                              ? "diff-line-add text-[var(--text)]"
                                              : "text-[var(--text-muted)]"
                                          }`}
                                        >
                                          {row.right ? row.right.text : ""}
                                        </td>
                                      </tr>
                                    ))}
                                  </React.Fragment>
                                );
                              })}
                            </tbody>
                          </table>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      ) : (
        /* File Preview Tab */
        <div className="flex flex-1 flex-col min-h-0">
          <div className="flex items-center justify-between border-b border-[var(--border)] px-3.5 py-2 text-[11px] font-mono text-[var(--text-muted)]">
            <span className="truncate">{previewFilePath}</span>
          </div>
          {previewError ? (
            <div className="p-4 text-xs text-[var(--danger)]">{previewError}</div>
          ) : (
            <pre className="flex-1 overflow-auto p-3.5 font-mono text-[11.5px] leading-relaxed text-[var(--text)] whitespace-pre">
              {previewContent}
            </pre>
          )}
        </div>
      )}
    </div>
  );
};
