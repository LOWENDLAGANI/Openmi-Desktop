import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Eye,
  History,
  ImagePlus,
  ListChecks,
  Loader2,
  Play,
  Plus,
  Send,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { DesktopStreamPacket, ipc, ModelInfo } from "../lib/ipc";
import { isShellLanguage, parseStreamingMarkdown } from "../lib/markdown";
import { ChatMessage, PermissionMode, ReasoningEffort, ToolRunItem, useAppStore } from "../store/appStore";

interface ChatViewProps {
  onRunInTerminal: (command: string) => void;
}

const EFFORT_OPTIONS: { id: ReasoningEffort; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "low", label: "Low" },
  { id: "medium", label: "Med" },
  { id: "high", label: "High" },
];

const PERM_OPTIONS: { id: PermissionMode; label: string }[] = [
  { id: "read_only", label: "Read-Only" },
  { id: "ask", label: "Ask" },
  { id: "trusted", label: "Trusted" },
  { id: "full_access", label: "Full Access" },
];

export const ChatView: React.FC<ChatViewProps> = ({ onRunInTerminal }) => {
  const {
    messages,
    setMessages,
    models,
    selectedModel,
    permissionMode,
    reasoningEffort,
    planMode,
    setPlanMode,
    streaming,
    setStreaming,
    todos,
    setTodos,
    sessions,
    setSessions,
    pendingApproval,
    setPendingApproval,
    pendingAskUser,
    setPendingAskUser,
    checkpoints,
    setCheckpoints,
    checkpointDrawerOpen,
    setCheckpointDrawerOpen,
    updateBalanceFromDoneFrame,
    updatePrefs,
  } = useAppStore();

  const [prompt, setPrompt] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [expandedThinking, setExpandedThinking] = useState<Record<string, boolean>>({});
  const [attachments, setAttachments] = useState<
    { name: string; mimeType: string; dataBase64: string; previewUrl: string }[]
  >([]);
  const [atSuggestions, setAtSuggestions] = useState<string[]>([]);
  const [customAskAnswer, setCustomAskAnswer] = useState("");
  const [nowTick, setNowTick] = useState(Date.now());
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const activeModelObj: ModelInfo | undefined = useMemo(
    () => models.find((m) => m.id === selectedModel),
    [models, selectedModel],
  );
  const modelSupportsVision = activeModelObj?.supports_vision ?? true;

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, streaming]);

  useEffect(() => {
    if (!streaming) return;
    const t = window.setInterval(() => setNowTick(Date.now()), 250);
    return () => window.clearInterval(t);
  }, [streaming]);

  // `@file` autocomplete
  useEffect(() => {
    const match = prompt.match(/(?:^|\s)@([a-zA-Z0-9_./\\-]*)$/);
    if (!match) {
      setAtSuggestions([]);
      return;
    }
    const q = match[1];
    let cancelled = false;
    ipc
      .workspaceSearchFiles(q, 12)
      .then((list) => {
        if (!cancelled) setAtSuggestions(list);
      })
      .catch(() => {
        if (!cancelled) setAtSuggestions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [prompt]);

  const insertAtMention = (relPath: string) => {
    setPrompt((prev) => prev.replace(/(^|\s)@([a-zA-Z0-9_./\\-]*)$/, `$1@${relPath} `));
    setAtSuggestions([]);
  };

  const addFilesAsAttachments = async (files: FileList | File[]) => {
    const arr = Array.from(files);
    const added: { name: string; mimeType: string; dataBase64: string; previewUrl: string }[] = [];
    for (const file of arr) {
      if (file.size > 5 * 1024 * 1024) continue;
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;
      added.push({
        name: file.name,
        mimeType: file.type || "application/octet-stream",
        dataBase64: base64,
        previewUrl: dataUrl,
      });
    }
    setAttachments((prev) => [...prev, ...added].slice(0, 6));
  };

  const handleSend = async () => {
    const text = prompt.trim();
    if ((!text && attachments.length === 0) || streaming) return;

    const userMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: "user",
      content: text,
      attachments: attachments.map((a) => ({
        name: a.name,
        mimeType: a.mimeType,
        previewUrl: a.mimeType.startsWith("image/") ? a.previewUrl : undefined,
      })),
      createdAt: Date.now(),
    };

    const assistantId = crypto.randomUUID();
    const assistantMsg: ChatMessage = {
      id: assistantId,
      role: "assistant",
      content: "",
      thinking: "",
      tools: [],
      createdAt: Date.now(),
    };

    const imageAttachments = attachments
      .filter((a) => a.mimeType.startsWith("image/"))
      .map((a) => ({ mime_type: a.mimeType, data_base64: a.dataBase64 }));

    setMessages((prev) => [...prev, userMsg, assistantMsg]);
    setPrompt("");
    setAttachments([]);
    setAtSuggestions([]);
    setStreaming(true);

    const onPacket = (packet: DesktopStreamPacket) => {
      if (packet.kind === "approval_request") {
        setPendingApproval(packet.request);
        return;
      }
      if (packet.kind === "ask_user_request") {
        setPendingAskUser(packet.request);
        return;
      }
      const ev = packet.event;
      const evType = String(ev.type || "");

      if (evType === "token" || evType === "text_delta" || evType === "assistant_delta") {
        const delta = String(ev.text ?? ev.delta ?? ev.content ?? "");
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantId ? { ...m, content: m.content + delta } : m)),
        );
      } else if (evType === "thinking_delta" || evType === "reasoning_delta") {
        const delta = String(ev.text ?? ev.delta ?? "");
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId ? { ...m, thinking: (m.thinking || "") + delta } : m,
          ),
        );
      } else if (evType === "tool_started" || evType === "tool_call") {
        const toolItem: ToolRunItem = {
          id: String(ev.call_id ?? ev.id ?? crypto.randomUUID()),
          name: String(ev.tool_name ?? ev.name ?? "tool"),
          summary: String(ev.summary ?? ev.arguments ?? ""),
          status: "running",
          startedAt: Date.now(),
          subagentLogs: [],
        };
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId ? { ...m, tools: [...(m.tools || []), toolItem] } : m,
          ),
        );
      } else if (evType === "tool_finished" || evType === "tool_result") {
        const callId = String(ev.call_id ?? ev.id ?? "");
        const ok = ev.is_error !== true && ev.ok !== false;
        const output = String(ev.output ?? ev.result ?? "");
        setMessages((prev) =>
          prev.map((m) => {
            if (m.id !== assistantId) return m;
            return {
              ...m,
              tools: (m.tools || []).map((t) =>
                t.id === callId || (!callId && t.status === "running")
                  ? { ...t, status: ok ? "done" : "error", output, finishedAt: Date.now() }
                  : t,
              ),
            };
          }),
        );
      } else if (evType === "subagent_event" || evType === "subagent_log") {
        const msg = String(ev.message ?? ev.summary ?? JSON.stringify(ev));
        setMessages((prev) =>
          prev.map((m) => {
            if (m.id !== assistantId) return m;
            const tools = [...(m.tools || [])];
            const last = tools[tools.length - 1];
            if (last) {
              last.subagentLogs = [...(last.subagentLogs || []), msg];
            }
            return { ...m, tools };
          }),
        );
      } else if (evType === "todo_updated" && Array.isArray(ev.todos)) {
        setTodos(
          ev.todos.map((t: Record<string, unknown>, idx: number) => ({
            id: String(t.id ?? idx),
            content: String(t.content ?? ""),
            status: (t.status as "pending" | "in_progress" | "completed") || "pending",
          })),
        );
      } else if (evType === "quota_updated" || evType === "done") {
        const rem = Number(ev.quota_remaining ?? ev.balance ?? NaN);
        if (Number.isFinite(rem)) {
          updateBalanceFromDoneFrame(rem);
        }
      } else if (evType === "error") {
        const errText = String(ev.message ?? "Unknown agent error");
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? { ...m, content: m.content + `\n\n> **Error:** ${errText}` }
              : m,
          ),
        );
      }
    };

    try {
      await ipc.agentSendMessage(
        {
          prompt: text,
          model: selectedModel,
          permission_mode: permissionMode,
          plan_mode: planMode,
          reasoning_effort: reasoningEffort,
          attachments: imageAttachments,
        },
        onPacket,
      );
      const [cp, sessList] = await Promise.all([
        ipc.checkpointStatus().catch(() => checkpoints),
        ipc.agentListSessions(30).catch(() => sessions),
      ]);
      setCheckpoints(cp);
      setSessions(sessList);
    } catch (e) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? { ...m, content: m.content || `**Error:** ${String(e)}` }
            : m,
        ),
      );
    } finally {
      setStreaming(false);
    }
  };

  const handleNewChat = async () => {
    await ipc.agentNewChat().catch(() => {});
    setMessages([]);
    setTodos([]);
    setCheckpoints({ count: 0, latest_files: [], diff: "" });
  };

  const handleLoadSession = async (id: string) => {
    try {
      const saved = await ipc.agentLoadSession(id);
      setMessages(
        saved.messages.map((m, idx) => ({
          id: `${saved.id}-${idx}`,
          role: m.role === "user" ? "user" : "assistant",
          content: m.content,
          createdAt: saved.updated_at * 1000,
        })),
      );
      updatePrefs({ selectedModel: saved.model });
      setHistoryOpen(false);
    } catch {
      // ignore
    }
  };

  const handleUndoCheckpoint = async () => {
    try {
      await ipc.checkpointUndo();
      const cp = await ipc.checkpointStatus();
      setCheckpoints(cp);
    } catch {
      // ignore
    }
  };

  const copyCode = (code: string, key: string) => {
    navigator.clipboard?.writeText(code).catch(() => {});
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 1500);
  };

  return (
    <div
      className="relative flex h-full w-full overflow-hidden"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (e.dataTransfer.files?.length) addFilesAsAttachments(e.dataTransfer.files);
      }}
    >
      {/* Collapsible chat history drawer */}
      {historyOpen && (
        <aside className="flex w-64 shrink-0 flex-col border-r border-[var(--border)] bg-[var(--surface)]">
          <div className="flex items-center justify-between border-b border-[var(--border)] px-3 py-2.5">
            <span className="text-xs font-semibold">Chat History</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleNewChat}
                className="rounded p-1 hover:bg-[var(--surface-elevated)] cursor-pointer"
                title="New Chat"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setHistoryOpen(false)}
                className="rounded p-1 hover:bg-[var(--surface-elevated)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
          <div className="flex-1 overflow-y-auto p-2 space-y-1">
            {sessions.length === 0 ? (
              <p className="p-3 text-xs text-[var(--text-muted)]">No saved sessions yet.</p>
            ) : (
              sessions.map((s) => (
                <div
                  key={s.id}
                  className="group flex items-start justify-between gap-2 rounded-lg p-2 hover:bg-[var(--surface-elevated)] cursor-pointer"
                  onClick={() => handleLoadSession(s.id)}
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-medium">{s.preview}</p>
                    <p className="truncate text-[10px] text-[var(--text-muted)]">
                      {s.model} · {s.message_count} msgs
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={async (e) => {
                      e.stopPropagation();
                      await ipc.agentDeleteSession(s.id).catch(() => {});
                      setSessions(sessions.filter((x) => x.id !== s.id));
                    }}
                    className="opacity-0 group-hover:opacity-100 rounded p-1 text-[var(--text-muted)] hover:text-[var(--danger)]"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))
            )}
          </div>
        </aside>
      )}

      {/* Main chat column */}
      <div className="flex flex-1 flex-col min-w-0">
        {/* Controls strip */}
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs">
          <button
            type="button"
            onClick={() => setHistoryOpen((v) => !v)}
            className="flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-elevated)] px-2.5 py-1 hover:border-[var(--primary)] cursor-pointer"
          >
            <History className="h-3.5 w-3.5" /> History
          </button>
          <button
            type="button"
            onClick={handleNewChat}
            className="flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-elevated)] px-2.5 py-1 hover:border-[var(--primary)] cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" /> New
          </button>

          {/* Model Picker with PRO / ULTRA / BYOK / VISION badges */}
          <select
            value={selectedModel}
            onChange={(e) => updatePrefs({ selectedModel: e.target.value })}
            className="max-w-[260px] rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-xs outline-none focus:border-[var(--primary)]"
          >
            {models.length === 0 ? (
              <option value={selectedModel}>{selectedModel}</option>
            ) : (
              models.map((m) => {
                const badges = [
                  m.ultra_only ? "ULTRA" : m.paid_only ? "PRO" : "",
                  m.is_byok ? "BYOK" : "",
                  m.supports_vision ? "VISION" : "",
                ]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <option key={m.id} value={m.id}>
                    {m.display_name || m.label || m.id}
                    {badges ? ` [${badges}]` : ""}
                  </option>
                );
              })
            )}
          </select>

          {/* Reasoning Effort */}
          <select
            value={reasoningEffort}
            onChange={(e) => updatePrefs({ reasoningEffort: e.target.value as ReasoningEffort })}
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-xs outline-none focus:border-[var(--primary)]"
            title="Reasoning effort"
          >
            {EFFORT_OPTIONS.map((o) => (
              <option key={o.id} value={o.id}>
                Effort: {o.label}
              </option>
            ))}
          </select>

          {/* Permission Mode */}
          <select
            value={permissionMode}
            onChange={(e) => updatePrefs({ permissionMode: e.target.value as PermissionMode })}
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-xs outline-none focus:border-[var(--primary)]"
            title="Permission mode"
          >
            {PERM_OPTIONS.map((o) => (
              <option key={o.id} value={o.id}>
                Mode: {o.label}
              </option>
            ))}
          </select>

          {/* Plan Mode */}
          <button
            type="button"
            onClick={() => setPlanMode(!planMode)}
            className={`rounded-lg border px-2.5 py-1 font-medium transition cursor-pointer ${
              planMode
                ? "border-[var(--primary)] bg-[var(--primary)]/20 text-[var(--primary)]"
                : "border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)]"
            }`}
          >
            Plan Mode
          </button>

          {/* Checkpoint Diff / Undo toggle */}
          <button
            type="button"
            onClick={() => setCheckpointDrawerOpen(!checkpointDrawerOpen)}
            className="ml-auto flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-elevated)] px-2.5 py-1 hover:border-[var(--primary)] cursor-pointer"
          >
            <Undo2 className="h-3.5 w-3.5" />
            Checkpoints ({checkpoints.count})
          </button>
        </div>

        {/* Live todo_write strip */}
        {todos.length > 0 && (
          <div className="flex items-center gap-2 overflow-x-auto border-b border-[var(--border)] bg-[var(--surface-elevated)]/60 px-3 py-1.5 text-xs">
            <ListChecks className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" />
            {todos.map((t) => (
              <span
                key={t.id}
                className={`shrink-0 rounded-full px-2 py-0.5 border ${
                  t.status === "completed"
                    ? "border-[var(--success)]/40 bg-[var(--success)]/15 text-[var(--success)] line-through"
                    : t.status === "in_progress"
                      ? "border-[var(--primary)] bg-[var(--primary)]/20 text-[var(--primary)]"
                      : "border-[var(--border)] text-[var(--text-muted)]"
                }`}
              >
                {t.content}
              </span>
            ))}
          </div>
        )}

        {/* Messages scroll area */}
        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
          {messages.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center text-center max-w-lg mx-auto">
              <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--primary)]/15 text-[var(--primary)]">
                <Sparkles className="h-7 w-7" />
              </div>
              <h2 className="text-lg font-bold">Openmi Desktop Coding Studio</h2>
              <p className="mt-1 text-xs text-[var(--text-muted)] leading-relaxed">
                15-tool autonomous agent with sub-agents, checkpoint diff/undo, multi-tab ConPTY
                terminal, `@file` mentions, and full Openmi Cloud parity. Press{" "}
                <kbd className="rounded border border-[var(--border)] px-1.5 py-0.5 font-mono text-[10px]">
                  Ctrl+K
                </kbd>{" "}
                for the command palette.
              </p>
            </div>
          ) : (
            messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex gap-3 ${msg.role === "user" ? "justify-end" : "justify-start"}`}
              >
                {msg.role !== "user" && (
                  <div className="mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--primary)]/20 text-[var(--primary)]">
                    <Bot className="h-4 w-4" />
                  </div>
                )}
                <div
                  className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm ${
                    msg.role === "user"
                      ? "bg-[var(--primary)] text-[var(--primary-fg)]"
                      : "border border-[var(--border)] bg-[var(--surface)]"
                  }`}
                >
                  {/* Image attachment previews */}
                  {msg.attachments && msg.attachments.length > 0 && (
                    <div className="mb-2 flex flex-wrap gap-2">
                      {msg.attachments.map((att, idx) =>
                        att.previewUrl ? (
                          <img
                            key={idx}
                            src={att.previewUrl}
                            alt={att.name}
                            className="h-20 w-20 rounded-lg object-cover border border-white/20"
                          />
                        ) : (
                          <span
                            key={idx}
                            className="rounded bg-black/20 px-2 py-1 text-[11px] font-mono"
                          >
                            {att.name}
                          </span>
                        ),
                      )}
                    </div>
                  )}

                  {/* Collapsible Thinking Card */}
                  {msg.thinking && (
                    <div className="mb-2 rounded-xl border border-[var(--border)] bg-[var(--bg)]/70">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedThinking((prev) => ({
                            ...prev,
                            [msg.id]: !prev[msg.id],
                          }))
                        }
                        className="flex w-full items-center gap-1.5 px-3 py-1.5 text-xs text-[var(--text-muted)] cursor-pointer"
                      >
                        {expandedThinking[msg.id] ? (
                          <ChevronDown className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" />
                        )}
                        Thinking ({msg.thinking.length} chars)
                      </button>
                      {expandedThinking[msg.id] && (
                        <pre className="max-h-56 overflow-auto border-t border-[var(--border)] p-3 text-xs text-[var(--text-muted)] whitespace-pre-wrap font-mono">
                          {msg.thinking}
                        </pre>
                      )}
                    </div>
                  )}

                  {/* ToolRunCards with live elapsed/timeout bar & sub-agent logs */}
                  {msg.tools && msg.tools.length > 0 && (
                    <div className="mb-2 space-y-1.5">
                      {msg.tools.map((tool) => {
                        const elapsedSec = (
                          ((tool.finishedAt ?? nowTick) - tool.startedAt) /
                          1000
                        ).toFixed(1);
                        const progressPct = Math.min(
                          100,
                          (((tool.finishedAt ?? nowTick) - tool.startedAt) / 120_000) * 100,
                        );
                        return (
                          <div
                            key={tool.id}
                            className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-2.5 text-xs"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono font-semibold text-[var(--primary)]">
                                {tool.name}
                              </span>
                              <span className="flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
                                <Clock className="h-3 w-3" /> {elapsedSec}s ·{" "}
                                {tool.status === "running" ? (
                                  <Loader2 className="h-3 w-3 animate-spin text-[var(--primary)]" />
                                ) : tool.status === "done" ? (
                                  <span className="text-[var(--success)]">done</span>
                                ) : (
                                  <span className="text-[var(--danger)]">error</span>
                                )}
                              </span>
                            </div>
                            {tool.summary && (
                              <p className="mt-0.5 truncate text-[11px] text-[var(--text-muted)] font-mono">
                                {tool.summary}
                              </p>
                            )}
                            {tool.status === "running" && (
                              <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-[var(--surface-elevated)]">
                                <div
                                  className="h-full bg-[var(--primary)] transition-all"
                                  style={{ width: `${Math.max(8, progressPct)}%` }}
                                />
                              </div>
                            )}
                            {tool.subagentLogs && tool.subagentLogs.length > 0 && (
                              <div className="mt-1.5 rounded bg-[var(--surface)] p-1.5 font-mono text-[10px] text-[var(--text-muted)] max-h-24 overflow-y-auto">
                                {tool.subagentLogs.map((log, i) => (
                                  <div key={i}>{log}</div>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Streaming GFM Markdown with Copy & Run in Terminal */}
                  {msg.role === "user" ? (
                    <div className="whitespace-pre-wrap">{msg.content}</div>
                  ) : (
                    <div className="openmi-md space-y-2">
                      {parseStreamingMarkdown(msg.content).map((seg, i) =>
                        seg.type === "html" ? (
                          <div key={i} dangerouslySetInnerHTML={{ __html: seg.html }} />
                        ) : (
                          <div
                            key={i}
                            className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--bg)]"
                          >
                            <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-1 text-[11px]">
                              <span className="font-mono text-[var(--text-muted)]">
                                {seg.language}
                              </span>
                              <div className="flex items-center gap-1.5">
                                {isShellLanguage(seg.language) && (
                                  <button
                                    type="button"
                                    onClick={() => onRunInTerminal(seg.code)}
                                    className="flex items-center gap-1 rounded bg-[var(--primary)]/20 px-2 py-0.5 text-[var(--primary)] hover:bg-[var(--primary)]/30 cursor-pointer"
                                  >
                                    <Play className="h-3 w-3" /> Run in Terminal
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => copyCode(seg.code, `${msg.id}-${i}`)}
                                  className="flex items-center gap-1 rounded px-2 py-0.5 text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
                                >
                                  {copiedKey === `${msg.id}-${i}` ? (
                                    <>
                                      <Check className="h-3 w-3 text-[var(--success)]" /> Copied
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="h-3 w-3" /> Copy
                                    </>
                                  )}
                                </button>
                              </div>
                            </div>
                            <pre className="overflow-x-auto p-3 text-xs font-mono leading-relaxed">
                              <code>{seg.code}</code>
                            </pre>
                          </div>
                        ),
                      )}
                    </div>
                  )}
                </div>
              </div>
            ))
          )}
          <div ref={bottomRef} />
        </div>

        {/* Composer */}
        <div className="relative border-t border-[var(--border)] bg-[var(--surface)] p-3">
          {/* @file autocomplete dropdown */}
          {atSuggestions.length > 0 && (
            <div className="absolute bottom-full left-3 right-3 mb-1 max-h-48 overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--surface-elevated)] p-1 shadow-xl z-20">
              {atSuggestions.map((file) => (
                <button
                  key={file}
                  type="button"
                  onClick={() => insertAtMention(file)}
                  className="block w-full rounded-lg px-2.5 py-1.5 text-left font-mono text-xs hover:bg-[var(--primary)]/20 cursor-pointer"
                >
                  @{file}
                </button>
              ))}
            </div>
          )}

          {/* Pending attachments strip */}
          {attachments.length > 0 && (
            <div className="mb-2 flex flex-wrap items-center gap-2">
              {attachments.map((a, idx) => (
                <div
                  key={idx}
                  className="flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-xs"
                >
                  <span className="max-w-[140px] truncate">{a.name}</span>
                  <button
                    type="button"
                    onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                    className="text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
              {!modelSupportsVision && attachments.some((a) => a.mimeType.startsWith("image/")) && (
                <span className="flex items-center gap-1 text-[11px] text-[var(--warning)]">
                  <Eye className="h-3.5 w-3.5" /> Selected model may not support vision
                </span>
              )}
            </div>
          )}

          <div className="flex items-end gap-2">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/*,.txt,.md,.json,.ts,.tsx,.rs,.py"
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) addFilesAsAttachments(e.target.files);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)] hover:border-[var(--primary)] hover:text-[var(--text)] cursor-pointer"
              title="Attach image or file (or paste / drag-drop)"
            >
              <ImagePlus className="h-4 w-4" />
            </button>

            <textarea
              rows={2}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onPaste={(e) => {
                if (e.clipboardData.files?.length) {
                  addFilesAsAttachments(e.clipboardData.files);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              placeholder="Ask Openmi to edit files, run commands, or explain code... (use @file to mention files)"
              className="flex-1 resize-none rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm outline-none focus:border-[var(--primary)]"
            />

            {streaming ? (
              <button
                type="button"
                onClick={() => ipc.agentCancelTurn()}
                className="flex h-10 items-center gap-1.5 rounded-xl bg-[var(--danger)] px-4 text-xs font-semibold text-white hover:opacity-90 cursor-pointer"
              >
                <Square className="h-3.5 w-3.5" /> Stop
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSend}
                className="flex h-10 items-center gap-1.5 rounded-xl bg-[var(--primary)] px-4 text-xs font-semibold text-[var(--primary-fg)] hover:opacity-90 cursor-pointer"
              >
                <Send className="h-3.5 w-3.5" /> Send
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Checkpoint Diff / Undo Drawer */}
      {checkpointDrawerOpen && (
        <aside className="flex w-96 shrink-0 flex-col border-l border-[var(--border)] bg-[var(--surface)]">
          <div className="flex items-center justify-between border-b border-[var(--border)] px-3 py-2.5">
            <span className="text-xs font-semibold">Checkpoint Diff & Undo</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={checkpoints.count === 0}
                onClick={handleUndoCheckpoint}
                className="flex items-center gap-1 rounded-lg bg-[var(--warning)]/20 px-2.5 py-1 text-xs font-medium text-[var(--warning)] disabled:opacity-40 cursor-pointer"
              >
                <Undo2 className="h-3.5 w-3.5" /> Undo Last
              </button>
              <button
                type="button"
                onClick={() => setCheckpointDrawerOpen(false)}
                className="rounded p-1 hover:bg-[var(--surface-elevated)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
          <pre className="flex-1 overflow-auto p-3 font-mono text-[11px] leading-relaxed text-[var(--text-muted)] whitespace-pre-wrap">
            {checkpoints.diff || "No file changes recorded yet."}
          </pre>
        </aside>
      )}

      {/* Interactive Approval Modal */}
      {pendingApproval && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-2xl border border-[var(--warning)]/50 bg-[var(--surface)] p-5 shadow-2xl">
            <div className="flex items-center gap-2 text-[var(--warning)] mb-2">
              <ShieldAlert className="h-5 w-5" />
              <h3 className="font-bold text-sm">Tool Approval Required</h3>
            </div>
            <p className="text-xs text-[var(--text-muted)] mb-2">
              Openmi wants to run <span className="font-mono text-[var(--text)]">{pendingApproval.tool_name}</span>:
            </p>
            <pre className="mb-4 max-h-40 overflow-auto rounded-lg bg-[var(--bg)] p-3 font-mono text-xs whitespace-pre-wrap">
              {pendingApproval.summary}
            </pre>
            <div className="flex justify-end gap-2 text-xs">
              <button
                type="button"
                onClick={() => {
                  ipc.agentRespondApproval(pendingApproval.call_id, "deny");
                  setPendingApproval(null);
                }}
                className="rounded-lg border border-[var(--border)] px-3 py-1.5 hover:bg-[var(--surface-elevated)] cursor-pointer"
              >
                Deny
              </button>
              <button
                type="button"
                onClick={() => {
                  ipc.agentRespondApproval(pendingApproval.call_id, "approve_always");
                  setPendingApproval(null);
                }}
                className="rounded-lg border border-[var(--primary)] px-3 py-1.5 text-[var(--primary)] cursor-pointer"
              >
                Approve Always
              </button>
              <button
                type="button"
                onClick={() => {
                  ipc.agentRespondApproval(pendingApproval.call_id, "approve");
                  setPendingApproval(null);
                }}
                className="rounded-lg bg-[var(--primary)] px-3 py-1.5 font-semibold text-[var(--primary-fg)] cursor-pointer"
              >
                Approve Once
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Interactive ask_user Modal */}
      {pendingAskUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-2xl border border-[var(--primary)]/50 bg-[var(--surface)] p-5 shadow-2xl">
            <h3 className="font-bold text-sm mb-2">Openmi asks:</h3>
            <p className="text-xs text-[var(--text)] mb-3">{pendingAskUser.question}</p>
            {pendingAskUser.options.length > 0 && (
              <div className="mb-3 space-y-1.5">
                {pendingAskUser.options.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => {
                      ipc.agentRespondAskUser(pendingAskUser.call_id, opt);
                      setPendingAskUser(null);
                      setCustomAskAnswer("");
                    }}
                    className="block w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-left text-xs hover:border-[var(--primary)] cursor-pointer"
                  >
                    {opt}
                  </button>
                ))}
              </div>
            )}
            {pendingAskUser.allow_custom && (
              <div className="flex gap-2">
                <input
                  value={customAskAnswer}
                  onChange={(e) => setCustomAskAnswer(e.target.value)}
                  placeholder="Type a custom answer..."
                  className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-xs outline-none focus:border-[var(--primary)]"
                />
                <button
                  type="button"
                  onClick={() => {
                    ipc.agentRespondAskUser(
                      pendingAskUser.call_id,
                      customAskAnswer.trim() || null,
                    );
                    setPendingAskUser(null);
                    setCustomAskAnswer("");
                  }}
                  className="rounded-lg bg-[var(--primary)] px-3 py-1.5 text-xs font-semibold text-[var(--primary-fg)] cursor-pointer"
                >
                  Submit
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
