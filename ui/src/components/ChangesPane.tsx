import { useState } from "react";
import { FileCode2, GitBranch, HardDrive, RotateCcw } from "lucide-react";
import type { RunDiff, RunSummary } from "../types";

interface ChangesPaneProps {
  runs: RunSummary[];
  selectedRunId: string | null;
  activeDiff: RunDiff | null;
  loadingDiff: boolean;
  onSelectRun: (runId: string) => void;
  onUndoFile: (runId: string, relPath: string) => Promise<void>;
  onUndoRun: (runId: string) => Promise<void>;
}

export function ChangesPane({
  runs,
  selectedRunId,
  activeDiff,
  loadingDiff,
  onSelectRun,
  onUndoFile,
  onUndoRun,
}: ChangesPaneProps) {
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [undoBusy, setUndoBusy] = useState<string | null>(null);

  const visibleFile =
    activeDiff?.files.find((f) => f.rel_path === selectedFile) ??
    activeDiff?.files[0] ??
    null;

  async function handleUndoFile(runId: string, relPath: string) {
    setUndoBusy(relPath);
    try {
      await onUndoFile(runId, relPath);
    } finally {
      setUndoBusy(null);
    }
  }

  async function handleUndoRun(runId: string) {
    setUndoBusy("__ALL__");
    try {
      await onUndoRun(runId);
    } finally {
      setUndoBusy(null);
    }
  }

  return (
    <div className="flex h-full flex-col bg-[#121212]">
      {/* Run Picker & Whole-Run Undo Bar */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[#27272A] bg-[#18181B] px-3">
        <div className="flex min-w-0 items-center gap-2">
          <select
            aria-label="Select checkpointed run"
            value={selectedRunId ?? ""}
            onChange={(e) => {
              setSelectedFile(null);
              onSelectRun(e.target.value);
            }}
            disabled={runs.length === 0}
            className="max-w-[210px] truncate rounded border border-[#27272A] bg-[#121212] px-2 py-1 font-mono text-xs text-[#FAFAFA] focus:border-[#52525B] focus:outline-none disabled:opacity-40"
          >
            {runs.length === 0 ? (
              <option value="">No checkpoints yet</option>
            ) : (
              runs.map((r) => (
                <option key={r.run_id} value={r.run_id}>
                  {r.run_id} ({r.file_count} {r.file_count === 1 ? "file" : "files"})
                </option>
              ))
            )}
          </select>

          {activeDiff && (
            <span
              className="hidden items-center gap-1 rounded border border-[#27272A] bg-[#121212] px-1.5 py-0.5 font-mono text-[10px] text-[#A1A1AA] sm:inline-flex"
              title={activeDiff.git_ref ?? "Local object store (%LOCALAPPDATA%\\Openmi)"}
            >
              {activeDiff.git_ref ? (
                <>
                  <GitBranch className="h-3 w-3 text-emerald-400" />
                  hidden ref
                </>
              ) : (
                <>
                  <HardDrive className="h-3 w-3 text-zinc-400" />
                  local store
                </>
              )}
            </span>
          )}
        </div>

        {activeDiff && activeDiff.files.length > 0 && (
          <button
            type="button"
            disabled={undoBusy !== null}
            onClick={() => handleUndoRun(activeDiff.run_id)}
            className="inline-flex shrink-0 items-center gap-1.5 rounded border border-red-500/35 bg-red-500/10 px-2.5 py-1 text-xs font-semibold text-red-200 transition-colors hover:bg-red-500/20 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {undoBusy === "__ALL__" ? "Restoring..." : "Undo Entire Run"}
          </button>
        )}
      </div>

      {loadingDiff ? (
        <div className="flex flex-1 items-center justify-center text-xs text-[#71717A]">
          Computing unified diff...
        </div>
      ) : !activeDiff || activeDiff.files.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
          <FileCode2 className="mb-2 h-6 w-6 text-[#52525B]" />
          <p className="text-xs font-medium text-[#A1A1AA]">
            Automatic pre-run checkpoints
          </p>
          <p className="mt-1 max-w-xs text-[11px] text-[#71717A]">
            Every edit applies directly to disk and records exact pre-run bytes
            locally so you can inspect diffs or restore with one click.
          </p>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* File list with Per-File Undo */}
          <div className="max-h-44 shrink-0 overflow-y-auto border-b border-[#27272A] bg-[#18181B]/60">
            {activeDiff.files.map((file) => {
              const isSelected = visibleFile?.rel_path === file.rel_path;
              return (
                <div
                  key={file.rel_path}
                  className={`flex items-center justify-between gap-2 border-b border-[#27272A]/60 px-3 py-1.5 text-xs transition-colors last:border-b-0 ${
                    isSelected ? "bg-[#202024]" : "hover:bg-[#1F1F23]/60"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setSelectedFile(file.rel_path)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    <span
                      className={`inline-block w-1.5 h-1.5 shrink-0 rounded-full ${
                        file.status === "created"
                          ? "bg-emerald-400"
                          : file.status === "deleted"
                            ? "bg-red-400"
                            : file.status === "modified"
                              ? "bg-amber-400"
                              : "bg-zinc-600"
                      }`}
                    />
                    <span className="truncate font-mono text-[12px] text-[#FAFAFA]">
                      {file.rel_path}
                    </span>
                    <span className="ml-auto flex shrink-0 items-center gap-1.5 font-mono text-[11px] tabular-nums">
                      <span className="text-emerald-400">+{file.additions}</span>
                      <span className="text-red-400">-{file.deletions}</span>
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={undoBusy !== null || file.status === "unchanged"}
                    onClick={() => handleUndoFile(activeDiff.run_id, file.rel_path)}
                    title={`Restore exact pre-run bytes for ${file.rel_path}`}
                    className="inline-flex shrink-0 items-center gap-1 rounded border border-[#27272A] bg-[#121212] px-2 py-0.5 text-[11px] text-[#A1A1AA] transition-colors hover:border-[#3F3F46] hover:text-[#FAFAFA] disabled:cursor-not-allowed disabled:opacity-35"
                  >
                    <RotateCcw className="h-3 w-3" />
                    {undoBusy === file.rel_path ? "..." : "Undo File"}
                  </button>
                </div>
              );
            })}
          </div>

          {/* Unified Diff Viewer */}
          <div className="min-h-0 flex-1 overflow-auto bg-[#121212] p-3 font-mono text-[12px] leading-5">
            {visibleFile ? (
              visibleFile.status === "unchanged" ? (
                <div className="text-xs text-[#71717A]">
                  `{visibleFile.rel_path}` matches its pre-run checkpoint bytes.
                </div>
              ) : (
                <pre className="m-0 whitespace-pre">
                  {visibleFile.unified_diff.split("\n").map((line, i) => {
                    let cls = "text-[#A1A1AA]";
                    if (line.startsWith("+") && !line.startsWith("+++")) {
                      cls = "bg-emerald-500/10 text-emerald-300";
                    } else if (line.startsWith("-") && !line.startsWith("---")) {
                      cls = "bg-red-500/10 text-red-300";
                    } else if (line.startsWith("@@")) {
                      cls = "text-zinc-400 bg-zinc-900/80";
                    }
                    return (
                      <div key={i} className={`px-1.5 ${cls}`}>
                        {line || " "}
                      </div>
                    );
                  })}
                </pre>
              )
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
