import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  Coins,
  FileDiff as FileDiffIcon,
  FolderOpen,
  RotateCcw,
  Send,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Square,
  Terminal,
  Wrench,
  X,
} from "lucide-react";
import type {
  AiModel,
  ApprovalRequest,
  ChatTimelineEntry,
  PermissionMode,
  ProjectInfo,
  ToolTimelineItem,
} from "../types";

interface ChatPaneProps {
  project: ProjectInfo | null;
  timeline: ChatTimelineEntry[];
  models: AiModel[];
  selectedModel: string;
  permissionMode: PermissionMode;
  creditBalance: number;
  isRunning: boolean;
  pendingApproval: ApprovalRequest | null;
  onSelectModel: (modelId: string) => void;
  onRequestPermissionMode: (mode: PermissionMode) => void;
  onSendPrompt: (prompt: string) => void;
  onStopTurn: () => void;
  onResolveApproval: (callId: string, approved: boolean) => void;
  onOpenFolder: () => void;
  onInspectRunDiff: (runId: string) => void;
  onUndoRun: (runId: string) => void;
}

const PERMISSION_OPTIONS: {
  value: PermissionMode;
  label: string;
  desc: string;
}[] = [
  { value: "read_only", label: "Read-only", desc: "Inspect and search only" },
  { value: "ask", label: "Ask", desc: "Prompt before writes and commands" },
  {
    value: "trusted",
    label: "Trusted",
    desc: "Auto-run local edits/commands; ask on remote writes",
  },
  {
    value: "full_access",
    label: "Full Access",
    desc: "Run everything immediately with zero prompts",
  },
];

function PermissionIcon({ mode }: { mode: PermissionMode }) {
  switch (mode) {
    case "read_only":
      return <Shield className="h-3.5 w-3.5 text-zinc-400" />;
    case "ask":
      return <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />;
    case "trusted":
      return <ShieldAlert className="h-3.5 w-3.5 text-amber-400" />;
    case "full_access":
      return <ShieldOff className="h-3.5 w-3.5 text-red-400" />;
  }
}

function ToolCallRow({ item }: { item: ToolTimelineItem }) {
  const [expanded, setExpanded] = useState(false);

  const argPreview =
    typeof item.arguments.path === "string"
      ? item.arguments.path
      : typeof item.arguments.command === "string"
        ? item.arguments.command
        : typeof item.arguments.pattern === "string"
          ? item.arguments.pattern
          : "";

  return (
    <div className="rounded border border-[#27272A] bg-[#121212] text-xs">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-[#18181B]"
      >
        {expanded ? (
          <ChevronDown className="h-3 w-3 shrink-0 text-[#71717A]" />
        ) : (
          <ChevronRight className="h-3 w-3 shrink-0 text-[#71717A]" />
        )}
        {item.toolName === "run_command" ? (
          <Terminal className="h-3.5 w-3.5 shrink-0 text-[#A1A1AA]" />
        ) : (
          <Wrench className="h-3.5 w-3.5 shrink-0 text-[#A1A1AA]" />
        )}
        <span className="font-mono font-medium text-[#FAFAFA]">
          {item.toolName}
        </span>
        {argPreview && (
          <span className="truncate font-mono text-[11px] text-[#71717A]">
            {argPreview}
          </span>
        )}
        <span className="ml-auto shrink-0">
          {item.status === "running" && (
            <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-amber-400" />
          )}
          {item.status === "pending_approval" && (
            <span className="font-mono text-[10px] text-amber-300">AWAITING</span>
          )}
          {item.status === "completed" && (
            <Check className="h-3.5 w-3.5 text-emerald-400" />
          )}
          {item.status === "error" && (
            <AlertCircle className="h-3.5 w-3.5 text-red-400" />
          )}
        </span>
      </button>

      {expanded && (
        <div className="border-t border-[#27272A] px-2.5 py-2 font-mono text-[11px]">
          <div className="text-[#71717A]">
            args: {JSON.stringify(item.arguments)}
          </div>
          {item.outputPreview && (
            <pre className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-[#18181B] p-2 text-[#D4D4D8]">
              {item.outputPreview}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

export function ChatPane({
  project,
  timeline,
  models,
  selectedModel,
  permissionMode,
  creditBalance,
  isRunning,
  pendingApproval,
  onSelectModel,
  onRequestPermissionMode,
  onSendPrompt,
  onStopTurn,
  onResolveApproval,
  onOpenFolder,
  onInspectRunDiff,
  onUndoRun,
}: ChatPaneProps) {
  const [draft, setDraft] = useState("");
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [timeline, pendingApproval]);

  const canSend =
    Boolean(project) &&
    !isRunning &&
    draft.trim().length > 0 &&
    creditBalance >= 3;

  function submit() {
    if (!canSend) return;
    const text = draft.trim();
    setDraft("");
    onSendPrompt(text);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  }

  return (
    <div className="flex h-full flex-col bg-[#121212]">
      {/* Scrollable Message & Tool Stream */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {!project ? (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <div className="mb-3 flex h-10 w-10 items-center justify-center rounded border border-[#27272A] bg-[#18181B]">
              <FolderOpen className="h-5 w-5 text-[#A1A1AA]" />
            </div>
            <h2 className="text-sm font-semibold text-[#FAFAFA]">
              Open a local project folder
            </h2>
            <p className="mt-1 max-w-sm text-xs text-[#71717A]">
              Openmi works directly on any local folder—Git is optional. All file
              edits, diffs, terminal commands, and Undo checkpoints remain 100% on
              your PC.
            </p>
            <button
              type="button"
              onClick={onOpenFolder}
              className="mt-4 inline-flex items-center gap-1.5 rounded bg-[#FAFAFA] px-3.5 py-2 text-xs font-semibold text-[#121212] transition-colors hover:bg-zinc-200"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              Open Folder
            </button>
          </div>
        ) : timeline.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <p className="font-mono text-xs text-[#A1A1AA]">{project.root}</p>
            <p className="mt-1.5 max-w-md text-xs text-[#71717A]">
              Ask Openmi to inspect code, apply atomic edits, or run commands in
              the live ConPTY terminal. Every turn costs 3 Credits and creates an
              automatic pre-run checkpoint.
            </p>
          </div>
        ) : (
          <div className="mx-auto max-w-3xl space-y-4">
            {timeline.map((entry) => (
              <div key={entry.id} className="space-y-2">
                {entry.role === "user" ? (
                  <div className="rounded border border-[#27272A] bg-[#18181B] px-3.5 py-2.5 text-xs text-[#FAFAFA] whitespace-pre-wrap">
                    {entry.content}
                  </div>
                ) : entry.role === "system" ? (
                  <div className="rounded border border-[#27272A] bg-[#18181B]/50 px-3 py-1.5 font-mono text-[11px] text-[#A1A1AA]">
                    {entry.content}
                  </div>
                ) : (
                  <div className="space-y-2.5 px-0.5">
                    {entry.tools.length > 0 && (
                      <div className="space-y-1.5">
                        {entry.tools.map((t) => (
                          <ToolCallRow key={t.callId} item={t} />
                        ))}
                      </div>
                    )}

                    {entry.content && (
                      <div className="text-[13px] leading-relaxed text-[#E4E4E7] whitespace-pre-wrap">
                        {entry.content}
                        {entry.isStreaming && (
                          <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse bg-[#FAFAFA] align-middle" />
                        )}
                      </div>
                    )}

                    {entry.error && (
                      <div className="rounded border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                        {entry.error}
                      </div>
                    )}

                    {entry.runId &&
                      entry.modifiedFiles &&
                      entry.modifiedFiles.length > 0 && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#27272A] bg-[#18181B] px-3 py-2 text-xs">
                          <span className="text-[#A1A1AA] tabular-nums">
                            {entry.modifiedFiles.length}{" "}
                            {entry.modifiedFiles.length === 1 ? "file" : "files"}{" "}
                            changed · checkpoint saved
                          </span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onInspectRunDiff(entry.runId!)}
                              className="inline-flex items-center gap-1 rounded border border-[#27272A] bg-[#121212] px-2 py-1 text-[11px] text-[#FAFAFA] transition-colors hover:border-[#3F3F46]"
                            >
                              <FileDiffIcon className="h-3 w-3" />
                              Inspect Diff
                            </button>
                            <button
                              type="button"
                              onClick={() => onUndoRun(entry.runId!)}
                              className="inline-flex items-center gap-1 rounded border border-red-500/35 bg-red-500/10 px-2 py-1 text-[11px] font-medium text-red-200 transition-colors hover:bg-red-500/20"
                            >
                              <RotateCcw className="h-3 w-3" />
                              Undo Run
                            </button>
                          </div>
                        </div>
                      )}
                  </div>
                )}
              </div>
            ))}

            {/* Inline Interactive Approval Prompt (Ask & Trusted remote writes) */}
            {pendingApproval && (
              <div className="rounded border border-amber-500/40 bg-[#18181B] p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ShieldAlert className="h-4 w-4 text-amber-400" />
                    <span className="text-xs font-semibold text-[#FAFAFA]">
                      Approval Required
                    </span>
                    <span className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] uppercase text-amber-300">
                      {pendingApproval.risk.replace("_", " ")}
                    </span>
                  </div>
                </div>
                <p className="mt-2 font-mono text-xs text-[#E4E4E7]">
                  {pendingApproval.summary}
                </p>
                <div className="mt-3 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onResolveApproval(pendingApproval.call_id, true)}
                    className="inline-flex items-center gap-1 rounded bg-[#FAFAFA] px-3 py-1 text-xs font-semibold text-[#121212] transition-colors hover:bg-zinc-200"
                  >
                    <Check className="h-3.5 w-3.5" />
                    Approve
                  </button>
                  <button
                    type="button"
                    onClick={() => onResolveApproval(pendingApproval.call_id, false)}
                    className="inline-flex items-center gap-1 rounded border border-[#3F3F46] bg-[#121212] px-3 py-1 text-xs font-medium text-[#A1A1AA] transition-colors hover:border-red-500/40 hover:text-red-300"
                  >
                    <X className="h-3.5 w-3.5" />
                    Deny
                  </button>
                </div>
              </div>
            )}

            <div ref={endRef} />
          </div>
        )}
      </div>

      {/* Bottom Docked Composer with Permission Mode, Dynamic Model Picker, and 3-Credit Send */}
      <div className="shrink-0 border-t border-[#27272A] bg-[#18181B] p-3">
        <div className="mx-auto max-w-3xl rounded border border-[#27272A] bg-[#121212] focus-within:border-[#3F3F46]">
          <textarea
            rows={3}
            value={draft}
            disabled={!project || isRunning}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              project
                ? "Describe the change or task for Openmi... (Enter to send, Shift+Enter for newline)"
                : "Open a local project folder first..."
            }
            className="w-full resize-none bg-transparent px-3 pt-2.5 pb-1 text-[13px] text-[#FAFAFA] placeholder-[#52525B] focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
          />

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#27272A]/80 px-2.5 py-2">
            {/* Left controls: Permission Mode (saved per project) + Dynamic Model Picker */}
            <div className="flex flex-wrap items-center gap-2">
              <div
                className="inline-flex items-center gap-1.5 rounded border border-[#27272A] bg-[#18181B] px-2 py-1"
                title="Permission mode (saved per project)"
              >
                <PermissionIcon mode={permissionMode} />
                <select
                  aria-label="Permission mode"
                  value={permissionMode}
                  disabled={!project}
                  onChange={(e) =>
                    onRequestPermissionMode(e.target.value as PermissionMode)
                  }
                  className="bg-transparent text-xs font-medium text-[#FAFAFA] focus:outline-none disabled:opacity-50"
                >
                  {PERMISSION_OPTIONS.map((opt) => (
                    <option
                      key={opt.value}
                      value={opt.value}
                      className="bg-[#18181B] text-[#FAFAFA]"
                    >
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <select
                aria-label="Select AI model"
                value={selectedModel}
                onChange={(e) => onSelectModel(e.target.value)}
                className="max-w-[200px] truncate rounded border border-[#27272A] bg-[#18181B] px-2 py-1 text-xs text-[#E4E4E7] focus:border-[#52525B] focus:outline-none"
              >
                {models.map((m) => (
                  <option
                    key={m.id}
                    value={m.id}
                    className="bg-[#18181B] text-[#FAFAFA]"
                  >
                    {m.display_name} ({m.provider})
                  </option>
                ))}
              </select>
            </div>

            {/* Right controls: 3 Credits cost label + Send / Stop button */}
            <div className="flex items-center gap-2.5">
              <span
                className={`inline-flex items-center gap-1 text-[11px] font-medium tabular-nums ${
                  creditBalance < 3 ? "text-red-400" : "text-[#A1A1AA]"
                }`}
              >
                <Coins className="h-3 w-3" />
                3 Credits
              </span>

              {isRunning ? (
                <button
                  type="button"
                  onClick={onStopTurn}
                  className="inline-flex items-center gap-1.5 rounded border border-red-500/40 bg-red-500/15 px-3 py-1.5 text-xs font-semibold text-red-200 transition-colors hover:bg-red-500/25"
                >
                  <Square className="h-3 w-3 fill-current" />
                  Stop
                </button>
              ) : (
                <button
                  type="button"
                  onClick={submit}
                  disabled={!canSend}
                  className="inline-flex items-center gap-1.5 rounded bg-[#FAFAFA] px-3 py-1.5 text-xs font-semibold text-[#121212] transition-colors hover:bg-zinc-200 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
                >
                  <Send className="h-3 w-3" />
                  Send
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
