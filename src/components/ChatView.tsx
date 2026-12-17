import React, { useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Eye,
  FileCode2,
  Folder,
  ListChecks,
  Loader2,
  Play,
  Plus,
  Shield,
  ShieldAlert,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import { DesktopStreamPacket, ipc, isTauriRuntime, ModelInfo } from "../lib/ipc";
import { isShellLanguage, parseStreamingMarkdown } from "../lib/markdown";
import {
  ChatMessage,
  PermissionMode,
  ReasoningEffort,
  ToolRunItem,
  useAppStore,
} from "../store/appStore";
import { AnimatePresence, motion } from "motion/react";
import { PopoverOption, SelectPopover } from "./Dropdown";
import { OpenmiMark } from "./OpenmiWordmark";
import { ReviewPane } from "./ReviewPane";
import {
  MorphSwap,
  SPRING_SMOOTH,
  SPRING_SNAPPY,
  StaggerGroup,
  StaggerItem,
} from "./Motion";

interface ChatViewProps {
  onRunInTerminal: (command: string) => void;
}

const EFFORT_OPTIONS: PopoverOption[] = [
  { value: "auto", label: "Default", description: "Model default reasoning" },
  { value: "low", label: "Low", description: "Fast responses" },
  { value: "medium", label: "Medium", description: "Balanced reasoning" },
  { value: "high", label: "High", description: "Deep multi-step reasoning", accentColor: "var(--accent-amber)" },
];

const PERM_OPTIONS: PopoverOption[] = [
  { value: "read_only", label: "Read-Only", description: "Inspect code only, no edits" },
  { value: "ask", label: "Ask", description: "Prompt before edits or shell runs" },
  { value: "trusted", label: "Trusted", description: "Allow safe workspace tools" },
  { value: "full_access", label: "Full Access", description: "Unrestricted local tools", accentColor: "var(--accent-amber)" },
];

function getDisplayName(email?: string | null): string | null {
  if (!email) return null;
  const handle = email.split("@")[0]?.trim();
  if (!handle) return null;
  return handle.charAt(0).toUpperCase() + handle.slice(1);
}

function formatDuration(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}m, ${s}s`;
}

function extractTouchedFiles(tools?: ToolRunItem[]): string[] {
  if (!tools || tools.length === 0) return [];
  const files = new Set<string>();
  for (const t of tools) {
    const lowerName = t.name.toLowerCase();
    if (
      lowerName.includes("write") ||
      lowerName.includes("edit") ||
      lowerName.includes("patch") ||
      lowerName.includes("create") ||
      lowerName.includes("file")
    ) {
      const m = t.summary.match(/([a-zA-Z0-9_./\\-]+\.[a-zA-Z0-9]{1,8})/);
      if (m?.[1]) files.add(m[1]);
    }
  }
  return Array.from(files);
}

export const ChatView: React.FC<ChatViewProps> = ({ onRunInTerminal }) => {
  const {
    auth,
    workspace,
    setWorkspace,
    setActiveTab,
    messages,
    setMessages,
    models,
    setModels,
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
    activeSessionId,
    activeSessionTitle,
    setActiveSession,
    pendingApproval,
    setPendingApproval,
    pendingAskUser,
    setPendingAskUser,
    checkpoints,
    setCheckpoints,
    checkpointDrawerOpen,
    setCheckpointDrawerOpen,
    reviewPaneWidth,
    setReviewPaneWidth,
    setPreviewFilePath,
    updateBalanceFromDoneFrame,
    updatePrefs,
  } = useAppStore();

  const [prompt, setPrompt] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({});
  const [expandedToolOutput, setExpandedToolOutput] = useState<Record<string, boolean>>({});
  const [attachments, setAttachments] = useState<
    { name: string; mimeType: string; dataBase64: string; previewUrl: string }[]
  >([]);
  const [atSuggestions, setAtSuggestions] = useState<string[]>([]);
  const [customAskAnswer, setCustomAskAnswer] = useState("");
  const [pendingConsentModel, setPendingConsentModel] = useState<ModelInfo | null>(null);
  const [pendingConsentAction, setPendingConsentAction] = useState<"select" | "send">("select");
  const [consentChecked, setConsentChecked] = useState(false);
  const [consentSaving, setConsentSaving] = useState(false);
  const [consentError, setConsentError] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(Date.now());
  const [draggingSplit, setDraggingSplit] = useState(false);

  const scrollAreaRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef(true);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const activeModelObj: ModelInfo | undefined = useMemo(
    () => models.find((m) => m.id === selectedModel),
    [models, selectedModel],
  );
  const modelSupportsVision = activeModelObj?.supports_vision ?? true;

  const modelOptions: PopoverOption[] = useMemo(() => {
    if (models.length === 0) {
      return [{ value: selectedModel, label: selectedModel }];
    }
    return models.map((m) => {
      const badges = [
        m.ultra_only ? "ULTRA" : m.paid_only ? "PRO" : "",
        m.is_byok ? "BYOK" : "",
        m.supports_vision ? "VISION" : "",
      ].filter(Boolean);
      return {
        value: m.id,
        label: m.display_name || m.label || m.id,
        description: m.provider_name || m.id,
        badges,
      };
    });
  }, [models, selectedModel]);

  const modeOptions: PopoverOption[] = useMemo(
    () => [
      {
        value: "build",
        label: "Build",
        description: "Edit files & run commands directly",
        accentColor: "var(--accent)",
      },
      {
        value: "plan",
        label: "Plan",
        description: "Design architecture before writing code",
        accentColor: "var(--accent-amber)",
      },
    ],
    [],
  );

  // Smart stick-to-bottom scrolling (zero scroll fighting during streaming)
  const handleStreamScroll = () => {
    const el = scrollAreaRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    isNearBottomRef.current = distanceFromBottom < 80;
  };

  useEffect(() => {
    const el = scrollAreaRef.current;
    if (!el || !isNearBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [messages, streaming]);

  // Auto-resize composer textarea cleanly
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(180, Math.max(44, ta.scrollHeight))}px`;
  }, [prompt, messages.length]);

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
    textareaRef.current?.focus();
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

  const needsDataConsent = (m: ModelInfo | undefined): boolean =>
    Boolean(m && m.requires_data_consent && !m.data_consent_accepted);

  const handleModelSelect = (modelId: string) => {
    const picked = models.find((m) => m.id === modelId);
    if (needsDataConsent(picked)) {
      setPendingConsentModel(picked!);
      setPendingConsentAction("select");
      setConsentChecked(false);
      setConsentError(null);
      return;
    }
    updatePrefs({ selectedModel: modelId });
  };

  const handleAcceptConsent = async () => {
    if (!pendingConsentModel || !consentChecked || consentSaving) return;
    setConsentSaving(true);
    setConsentError(null);
    try {
      await ipc.cloudAcceptModelDataConsent(pendingConsentModel.id);
      const acceptedId = pendingConsentModel.id;
      setModels(
        models.map((m) =>
          m.id === acceptedId ? { ...m, data_consent_accepted: true } : m,
        ),
      );
      const action = pendingConsentAction;
      setPendingConsentModel(null);
      setConsentChecked(false);
      if (action === "select") {
        updatePrefs({ selectedModel: acceptedId });
      } else if (action === "send") {
        void handleSend(true);
      }
    } catch (err) {
      setConsentError(String(err));
    } finally {
      setConsentSaving(false);
    }
  };

  const handleSend = async (skipConsentCheck: unknown = false) => {
    const text = prompt.trim();
    if ((!text && attachments.length === 0) || streaming) return;

    if (skipConsentCheck !== true && needsDataConsent(activeModelObj)) {
      setPendingConsentModel(activeModelObj!);
      setPendingConsentAction("send");
      setConsentChecked(false);
      setConsentError(null);
      return;
    }

    if (messages.length === 0 && text) {
      const cleanTitle = text.length > 68 ? `${text.slice(0, 65)}...` : text;
      setActiveSession(activeSessionId, cleanTitle);
    }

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

    isNearBottomRef.current = true;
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
          prev.map((m) =>
            m.id === assistantId ? { ...m, content: m.content + delta, queueNote: undefined } : m,
          ),
        );
      } else if (evType === "thinking_delta" || evType === "reasoning_delta") {
        const delta = String(ev.text ?? ev.delta ?? "");
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? { ...m, thinking: (m.thinking || "") + delta, queueNote: undefined }
              : m,
          ),
        );
      } else if (evType === "failover") {
        const note = String(
          ev.message ??
            (ev.to_provider ? `Switched to ${ev.to_provider}` : "Switched to backup Free API"),
        );
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantId ? { ...m, failoverNote: note } : m)),
        );
      } else if (evType === "queue_status") {
        const status = String(ev.status ?? "");
        if (status === "waiting") {
          const pos = Number(ev.position ?? 1);
          const eta = Number(ev.estimated_wait_sec ?? 5);
          const rawTier = String(ev.tier ?? "free").toLowerCase();
          const tierLabel = rawTier === "ultra" ? "Ultra" : rawTier === "paid" ? "Paid" : "Free";
          const note = `Queued (#${pos}) · Est. ~${eta}s · Priority: ${tierLabel}`;
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantId ? { ...m, queueNote: note } : m)),
          );
        } else {
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantId ? { ...m, queueNote: undefined } : m)),
          );
        }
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
      const errStr = String(e);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? { ...m, content: m.content || `**Error:** ${errStr}` }
            : m,
        ),
      );
      if (/session has expired|not signed in/i.test(errStr)) {
        ipc.authGetSession().then(useAppStore.getState().setAuth).catch(() => {});
      }
    } finally {
      setMessages((prev) =>
        prev.map((m) => (m.id === assistantId ? { ...m, finishedAt: Date.now() } : m)),
      );
      setStreaming(false);
    }
  };

  const handleSelectWorkspaceFolder = async () => {
    if (!isTauriRuntime()) {
      setActiveTab("explorer");
      return;
    }
    try {
      const selected = await open({ directory: true, multiple: false });
      if (typeof selected === "string" && selected.trim()) {
        const nextWs = await ipc.workspaceSetRoot(selected);
        setWorkspace(nextWs);
      }
    } catch {
      setActiveTab("explorer");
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

  const startSplitResize = (e: React.MouseEvent) => {
    e.preventDefault();
    setDraggingSplit(true);
    const startX = e.clientX;
    const startW = reviewPaneWidth;
    const onMove = (ev: MouseEvent) => {
      const delta = startX - ev.clientX;
      setReviewPaneWidth(startW + delta);
    };
    const onUp = () => {
      setDraggingSplit(false);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const handleComposerKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Tab" && !e.shiftKey && prompt.trim() === "") {
      e.preventDefault();
      setPlanMode(!planMode);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const displayName = useMemo(() => getDisplayName(auth?.email), [auth?.email]);
  const workspaceInitial = (workspace?.name || "O").trim().charAt(0).toUpperCase() || "O";

  const renderComposerCard = (variant: "hero" | "docked" = "docked") => {
    const modeColor = planMode ? "var(--accent-amber)" : "var(--accent)";
    const isHero = variant === "hero";
    const popoverDir = isHero ? "down" : "up";

    return (
      <div className="relative w-full">
        {/* `@file` autocomplete dropdown */}
        <AnimatePresence>
          {atSuggestions.length > 0 && (
            <motion.div
              initial={{ opacity: 0, y: 6, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 4, scale: 0.97 }}
              transition={SPRING_SNAPPY}
              className="absolute bottom-full left-0 right-0 mb-2 max-h-48 overflow-y-auto rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] p-1 shadow-2xl shadow-black/60 z-30"
            >
              {atSuggestions.map((file) => (
                <button
                  key={file}
                  type="button"
                  onClick={() => insertAtMention(file)}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-mono text-xs text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)] cursor-pointer"
                >
                  <FileCode2 className="h-3.5 w-3.5 shrink-0 opacity-60" />
                  <span className="truncate">@{file}</span>
                </button>
              ))}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Hidden file input */}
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

        {/* Composer Shell (Shared element between hero and docked states) */}
        <motion.div
          layoutId="chat-composer"
          transition={SPRING_SMOOTH}
          className="relative rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-[0_12px_40px_rgba(0,0,0,0.42)] transition-colors focus-within:border-[var(--border-strong)]"
        >
          {/* Top Context Strip (shown only in active docked chat; hero places pills below) */}
          {!isHero && (
            <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border)]/70 px-3 py-1.5 text-[12px] text-[var(--text-muted)]">
              <button
                type="button"
                onClick={handleSelectWorkspaceFolder}
                title={workspace?.root || "Select workspace folder"}
                className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[12px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)] transition cursor-pointer max-w-[220px]"
              >
                <Folder className="h-3.5 w-3.5 shrink-0 opacity-75" />
                <span className="truncate">{workspace?.name || "Workspace"}</span>
                <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
              </button>

              <span className="h-3.5 w-px bg-[var(--border)]" />

              <SelectPopover
                value={planMode ? "plan" : "build"}
                options={modeOptions}
                onChange={(v) => setPlanMode(v === "plan")}
                direction="up"
                menuWidthClassName="w-68"
                triggerClassName="text-[12px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
                renderTriggerLabel={() => (
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="h-1.5 w-1.5 rounded-full shrink-0"
                      style={{ backgroundColor: modeColor }}
                    />
                    <span className="font-medium text-[var(--text)]">
                      {planMode ? "Plan" : "Build"}
                    </span>
                  </span>
                )}
                title="Switch agent mode (Tab when prompt is empty)"
              />

              <SelectPopover
                value={permissionMode}
                options={PERM_OPTIONS}
                onChange={(v) => updatePrefs({ permissionMode: v as PermissionMode })}
                direction="up"
                menuWidthClassName="w-56"
                triggerClassName="text-[12px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
                renderTriggerLabel={(sel) => (
                  <span className="inline-flex items-center gap-1.5">
                    <Shield className="h-3.5 w-3.5 opacity-70" />
                    <span>{sel?.label}</span>
                  </span>
                )}
                title="Tool permission mode"
              />
            </div>
          )}

          {/* Pending attachments strip */}
          {attachments.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 px-3.5 pt-3">
              {attachments.map((a, idx) => (
                <div
                  key={idx}
                  className="relative group flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-elevated)] px-2.5 py-1.5 text-[11.5px] text-[var(--text-muted)]"
                >
                  {a.mimeType.startsWith("image/") && a.previewUrl ? (
                    <img
                      src={a.previewUrl}
                      alt={a.name}
                      className="h-8 w-8 rounded object-cover"
                    />
                  ) : (
                    <FileCode2 className="h-3.5 w-3.5 shrink-0 opacity-70" />
                  )}
                  <span className="max-w-[140px] truncate">{a.name}</span>
                  <button
                    type="button"
                    onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                    className="rounded-full p-0.5 text-[var(--text-subtle)] hover:bg-[var(--surface-hover)] hover:text-[var(--danger)] cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
              {!modelSupportsVision &&
                attachments.some((a) => a.mimeType.startsWith("image/")) && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-[var(--accent-amber)]">
                    <Eye className="h-3 w-3" /> Model may not support vision
                  </span>
                )}
            </div>
          )}

          {/* Textarea */}
          <textarea
            ref={textareaRef}
            rows={isHero ? 3 : 2}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onPaste={(e) => {
              if (e.clipboardData.files?.length) {
                addFilesAsAttachments(e.clipboardData.files);
              }
            }}
            onKeyDown={handleComposerKeyDown}
            placeholder="Ask anything, / for commands, @ for context..."
            className={`block w-full resize-none bg-transparent px-4 pb-2 text-[14px] leading-relaxed text-[var(--text)] placeholder:text-[var(--text-muted)]/65 outline-none ${
              isHero ? "pt-3.5" : "pt-3"
            }`}
          />

          {/* Bottom Controls Row: + & Model on left; Effort & Send on right */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 pb-2.5 pt-1">
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title="Attach image or file (or paste / drag-drop)"
                className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)] transition cursor-pointer"
              >
                <Plus className="h-4 w-4" />
              </button>

              <SelectPopover
                value={selectedModel}
                options={modelOptions}
                onChange={handleModelSelect}
                searchable
                searchPlaceholder="Filter models..."
                direction={popoverDir}
                menuWidthClassName="w-80"
                triggerClassName="text-[12.5px] text-[var(--text)] hover:bg-[var(--surface-hover)] max-w-[260px]"
                renderTriggerLabel={(sel) => (
                  <span className="inline-flex items-center gap-1.5 truncate">
                    <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                    <span className="truncate font-medium">
                      {sel?.label || activeModelObj?.label || selectedModel}
                    </span>
                  </span>
                )}
                title="Select AI model"
              />
            </div>

            <div className="flex items-center gap-1.5">
              <SelectPopover
                value={reasoningEffort}
                options={EFFORT_OPTIONS}
                onChange={(v) => updatePrefs({ reasoningEffort: v as ReasoningEffort })}
                direction={popoverDir}
                menuWidthClassName="w-52"
                triggerClassName="text-[12px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
                renderTriggerLabel={(sel) => (
                  <span
                    style={
                      reasoningEffort === "high"
                        ? { color: "var(--accent-amber)" }
                        : undefined
                    }
                  >
                    {sel?.label || "Default"}
                  </span>
                )}
                title="Reasoning effort"
              />

              <motion.button
                type="button"
                whileTap={{ scale: 0.9 }}
                animate={{
                  borderRadius: streaming ? 10 : isHero ? 8 : 999,
                  backgroundColor: streaming
                    ? "var(--danger)"
                    : isHero
                      ? "var(--surface-hover)"
                      : "var(--accent)",
                }}
                transition={SPRING_SNAPPY}
                disabled={!streaming && !prompt.trim() && attachments.length === 0}
                onClick={streaming ? () => ipc.agentCancelTurn() : handleSend}
                title={streaming ? "Stop generating" : "Send prompt (Enter)"}
                className={`flex h-8 w-8 items-center justify-center transition-opacity cursor-pointer disabled:cursor-not-allowed ${
                  streaming
                    ? "text-white hover:opacity-90"
                    : isHero
                      ? "text-[var(--text)] hover:bg-[var(--accent)] hover:text-white disabled:opacity-45"
                      : "text-white hover:brightness-110 disabled:opacity-35"
                }`}
              >
                <MorphSwap activeKey={streaming ? "stop" : isHero ? "send-hero" : "send-docked"}>
                  {streaming ? (
                    <Square className="h-3 w-3 fill-current" />
                  ) : isHero ? (
                    <ArrowUp className="h-4 w-4" />
                  ) : (
                    <ArrowRight className="h-4 w-4" />
                  )}
                </MorphSwap>
              </motion.button>
            </div>
          </div>
        </motion.div>
      </div>
    );
  };

  return (
    <div
      className="relative flex h-full w-full overflow-hidden bg-[var(--bg)]"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (e.dataTransfer.files?.length) addFilesAsAttachments(e.dataTransfer.files);
      }}
    >
      {/* === EMPTY START SCREEN (Centered Emblem + Greeting, Centered Composer, Pills Below) === */}
      {messages.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 pb-12 min-w-0 h-full bg-[var(--bg)]">
          <StaggerGroup className="flex w-full max-w-[700px] flex-col items-center">
            <StaggerItem className="mb-8 flex flex-col items-center select-none">
              <OpenmiMark className="h-14 w-14 text-[var(--text-muted)]/75 mb-4" />
              <h1 className="text-center text-[22px] sm:text-[24px] font-medium tracking-[-0.025em] text-[var(--text)]">
                {displayName
                  ? `Welcome back, ${displayName}. Where should we pick up?`
                  : "Welcome back. Where should we pick up?"}
              </h1>
            </StaggerItem>

            <StaggerItem className="w-full">{renderComposerCard("hero")}</StaggerItem>

            {/* Centered Workspace + Mode/Permission Pills Below Composer */}
            <StaggerItem className="mt-4 flex flex-wrap items-center justify-center gap-2 text-[12px] text-[var(--text-muted)]">
              <button
                type="button"
                onClick={handleSelectWorkspaceFolder}
                title={workspace?.root || "Select workspace folder"}
                className="inline-flex items-center gap-2 rounded-lg px-2 py-1 text-[12.5px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)] transition cursor-pointer max-w-[240px]"
              >
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-[var(--surface-elevated)] border border-[var(--border-strong)] text-[11px] font-semibold text-[var(--text)]">
                  {workspaceInitial}
                </span>
                <span className="truncate font-medium text-[var(--text)]/90">
                  {workspace?.name || "Default Project"}
                </span>
                <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
              </button>

              <SelectPopover
                value={planMode ? "plan" : "build"}
                options={modeOptions}
                onChange={(v) => setPlanMode(v === "plan")}
                direction="up"
                menuWidthClassName="w-68"
                triggerClassName="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[12px] text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text)]"
                renderTriggerLabel={() => (
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="h-1.5 w-1.5 rounded-full shrink-0"
                      style={{
                        backgroundColor: planMode ? "var(--accent-amber)" : "var(--accent)",
                      }}
                    />
                    <span className="font-medium text-[var(--text)]">
                      {planMode ? "Plan" : "Build"}
                    </span>
                  </span>
                )}
                title="Switch agent mode (Tab when prompt is empty)"
              />

              <SelectPopover
                value={permissionMode}
                options={PERM_OPTIONS}
                onChange={(v) => updatePrefs({ permissionMode: v as PermissionMode })}
                direction="up"
                menuWidthClassName="w-56"
                triggerClassName="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[12px] text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text)]"
                renderTriggerLabel={(sel) => (
                  <span className="inline-flex items-center gap-1.5">
                    <Shield className="h-3.5 w-3.5 opacity-70" />
                    <span>{sel?.label}</span>
                  </span>
                )}
                title="Tool permission mode"
              />
            </StaggerItem>
          </StaggerGroup>
        </div>
      ) : (
        /* === ACTIVE SPLIT WORKSPACE (OpenCode Desktop 3082.jpg) === */
        <>
          {/* Left Column: Conversation Stream + Docked Composer */}
          <div className="flex flex-1 flex-col min-w-[340px]">
            {/* Live todo_write progress strip */}
            {todos.length > 0 && (
              <div className="flex items-center gap-2 overflow-x-auto border-b border-[var(--border)] bg-[var(--surface)] px-4 py-1.5 text-[11px]">
                <ListChecks className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                {todos.map((t) => (
                  <span
                    key={t.id}
                    className={`shrink-0 rounded px-2 py-0.5 border ${
                      t.status === "completed"
                        ? "border-[var(--success)]/30 bg-[var(--success)]/10 text-[var(--success)] line-through"
                        : t.status === "in_progress"
                          ? "border-[var(--accent)]/40 bg-[var(--accent)]/10 text-[var(--accent)]"
                          : "border-[var(--border)] text-[var(--text-muted)]"
                    }`}
                  >
                    {t.content}
                  </span>
                ))}
              </div>
            )}

            {/* Document-Style Stream (No purple chat bubbles or bot avatars) */}
            <div
              ref={scrollAreaRef}
              onScroll={handleStreamScroll}
              className="flex-1 overflow-y-auto px-5 py-5"
            >
              <div className="mx-auto max-w-3xl space-y-6">
                {/* Session Heading */}
                <h2 className="text-[15px] font-semibold tracking-tight text-[var(--text)]">
                  {activeSessionTitle}
                </h2>

                {messages.map((msg, msgIdx) => {
                  const isLastMessage = msgIdx === messages.length - 1;
                  const isRunningTurn = streaming && isLastMessage && msg.role === "assistant";

                  if (msg.role === "user") {
                    return (
                      <div
                        key={msg.id}
                        className="rounded-md border border-[var(--border)] bg-[var(--surface-elevated)] px-3.5 py-2.5 text-[13.5px] leading-relaxed text-[var(--text)]"
                      >
                        {msg.attachments && msg.attachments.length > 0 && (
                          <div className="mb-2 flex flex-wrap gap-2">
                            {msg.attachments.map((att, idx) =>
                              att.previewUrl ? (
                                <img
                                  key={idx}
                                  src={att.previewUrl}
                                  alt={att.name}
                                  className="h-16 w-16 rounded border border-[var(--border)] object-cover"
                                />
                              ) : (
                                <span
                                  key={idx}
                                  className="rounded border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-muted)]"
                                >
                                  {att.name}
                                </span>
                              ),
                            )}
                          </div>
                        )}
                        <div className="whitespace-pre-wrap">{msg.content}</div>
                      </div>
                    );
                  }

                  const hasSteps = Boolean(msg.thinking || (msg.tools && msg.tools.length > 0));
                  const stepCount = (msg.tools?.length || 0) + (msg.thinking ? 1 : 0);
                  const turnElapsedMs =
                    (msg.finishedAt ?? (isRunningTurn ? nowTick : msg.createdAt)) - msg.createdAt;
                  const stepsOpen = expandedSteps[msg.id] ?? isRunningTurn;
                  const touchedFiles = extractTouchedFiles(msg.tools);

                  return (
                    <div key={msg.id} className="space-y-3">
                      {msg.queueNote && isRunningTurn && (
                        <div className="inline-flex items-center gap-2 rounded-full border border-sky-500/30 bg-sky-500/10 px-3 py-1 text-[11px] text-sky-300">
                          <Loader2 className="h-3 w-3 animate-spin" />
                          <span>{msg.queueNote}</span>
                        </div>
                      )}
                      {msg.failoverNote && (
                        <div className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-300">
                          <span>⚡</span>
                          <span>{msg.failoverNote}</span>
                        </div>
                      )}
                      {/* Collapsible "Show steps · Xm, Xs" bar matching 3082.jpg */}
                      {hasSteps && (
                        <div>
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedSteps((prev) => ({
                                ...prev,
                                [msg.id]: !stepsOpen,
                              }))
                            }
                            className="inline-flex items-center gap-1.5 rounded px-1 py-0.5 text-xs text-[var(--text-muted)] hover:text-[var(--text)] transition cursor-pointer"
                          >
                            {isRunningTurn ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                            ) : stepsOpen ? (
                              <ChevronDown className="h-3.5 w-3.5 opacity-70" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5 opacity-70" />
                            )}
                            <span>
                              {isRunningTurn
                                ? `Working · ${stepCount} step${stepCount === 1 ? "" : "s"}`
                                : stepsOpen
                                  ? "Hide steps"
                                  : "Show steps"}
                            </span>
                            <span className="text-[var(--text-subtle)]">·</span>
                            <span className="font-mono text-[11px] text-[var(--text-subtle)]">
                              {formatDuration(turnElapsedMs)}
                            </span>
                          </button>

                          {stepsOpen && (
                            <div className="mt-2 ml-1.5 space-y-2 border-l border-[var(--border)] pl-3.5">
                              {/* Thinking block */}
                              {msg.thinking && (
                                <div className="rounded-md border border-[var(--border)] bg-[var(--surface)] p-2.5">
                                  <div className="mb-1 text-[10.5px] font-mono uppercase tracking-wider text-[var(--text-subtle)]">
                                    Reasoning
                                  </div>
                                  <pre className="max-h-48 overflow-auto whitespace-pre-wrap font-mono text-[11.5px] leading-relaxed text-[var(--text-muted)]">
                                    {msg.thinking}
                                  </pre>
                                </div>
                              )}

                              {/* Tool calls */}
                              {msg.tools?.map((tool) => {
                                const elapsedSec = (
                                  ((tool.finishedAt ?? nowTick) - tool.startedAt) /
                                  1000
                                ).toFixed(1);
                                const progressPct = Math.min(
                                  100,
                                  (((tool.finishedAt ?? nowTick) - tool.startedAt) / 120_000) * 100,
                                );
                                const outOpen = expandedToolOutput[tool.id] ?? false;

                                return (
                                  <div
                                    key={tool.id}
                                    className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs"
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          tool.output &&
                                          setExpandedToolOutput((prev) => ({
                                            ...prev,
                                            [tool.id]: !outOpen,
                                          }))
                                        }
                                        className="flex items-center gap-1.5 min-w-0 text-left cursor-pointer"
                                      >
                                        <span
                                          className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                                            tool.status === "running"
                                              ? "bg-[var(--accent)] animate-pulse"
                                              : tool.status === "done"
                                                ? "bg-[var(--success)]"
                                                : "bg-[var(--danger)]"
                                          }`}
                                        />
                                        <span className="font-mono font-medium text-[var(--text)]">
                                          {tool.name}
                                        </span>
                                        {tool.summary && (
                                          <span className="truncate font-mono text-[11px] text-[var(--text-muted)]">
                                            {tool.summary}
                                          </span>
                                        )}
                                      </button>
                                      <span className="inline-flex items-center gap-1 shrink-0 font-mono text-[10.5px] text-[var(--text-subtle)]">
                                        <Clock className="h-3 w-3" /> {elapsedSec}s
                                      </span>
                                    </div>

                                    {tool.status === "running" && (
                                      <div className="mt-1.5 h-0.5 w-full overflow-hidden rounded-full bg-[var(--border)]">
                                        <div
                                          className="h-full bg-[var(--accent)] transition-all"
                                          style={{ width: `${Math.max(10, progressPct)}%` }}
                                        />
                                      </div>
                                    )}

                                    {outOpen && tool.output && (
                                      <pre className="mt-2 max-h-40 overflow-auto rounded border border-[var(--border)] bg-[var(--bg)] p-2 font-mono text-[10.5px] text-[var(--text-muted)] whitespace-pre-wrap">
                                        {tool.output}
                                      </pre>
                                    )}

                                    {tool.subagentLogs && tool.subagentLogs.length > 0 && (
                                      <div className="mt-1.5 max-h-24 overflow-y-auto rounded border border-[var(--border)] bg-[var(--bg)] p-2 font-mono text-[10.5px] text-[var(--text-muted)]">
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
                        </div>
                      )}

                      {/* Unboxed Response Prose */}
                      {(msg.content || isRunningTurn) && (
                        <div className="space-y-1.5">
                          <div className="text-[11px] font-medium text-[var(--text-subtle)]">
                            Response
                          </div>

                          {msg.content ? (
                            <div className="openmi-md space-y-2.5">
                              {parseStreamingMarkdown(msg.content).map((seg, i) =>
                                seg.type === "html" ? (
                                  <div
                                    key={i}
                                    dangerouslySetInnerHTML={{ __html: seg.html }}
                                  />
                                ) : (
                                  <div
                                    key={i}
                                    className="overflow-hidden rounded-md border border-[var(--border)] bg-[var(--surface)]"
                                  >
                                    <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-1.5 text-[11px]">
                                      <span className="font-mono text-[var(--text-muted)]">
                                        {seg.language || "text"}
                                      </span>
                                      <div className="flex items-center gap-1.5">
                                        {isShellLanguage(seg.language) && (
                                          <button
                                            type="button"
                                            onClick={() => onRunInTerminal(seg.code)}
                                            className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-[var(--text)] hover:border-[var(--border-strong)] cursor-pointer"
                                          >
                                            <Play className="h-2.5 w-2.5" /> Run
                                          </button>
                                        )}
                                        <motion.button
                                          type="button"
                                          whileTap={{ scale: 0.94 }}
                                          transition={SPRING_SNAPPY}
                                          onClick={() => copyCode(seg.code, `${msg.id}-${i}`)}
                                          className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
                                        >
                                          <MorphSwap
                                            activeKey={copiedKey === `${msg.id}-${i}` ? "copied" : "copy"}
                                            className="inline-flex items-center gap-1"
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
                                          </MorphSwap>
                                        </motion.button>
                                      </div>
                                    </div>
                                    <pre className="overflow-x-auto p-3 text-[12px] font-mono leading-relaxed text-[var(--text)]">
                                      <code>{seg.code}</code>
                                    </pre>
                                  </div>
                                ),
                              )}
                            </div>
                          ) : (
                            <div className="inline-flex items-center gap-2 text-xs text-[var(--text-muted)]">
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                              <span>Thinking...</span>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Clickable file rows matching 3082.jpg */}
                      {touchedFiles.length > 0 && (
                        <div className="space-y-1 pt-1">
                          {touchedFiles.map((filePath) => (
                            <button
                              key={filePath}
                              type="button"
                              onClick={() => {
                                setCheckpointDrawerOpen(true);
                                setPreviewFilePath(filePath);
                              }}
                              className="flex w-full items-center justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-left hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] transition cursor-pointer"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                <span className="truncate font-mono text-xs text-[var(--text)]">
                                  {filePath}
                                </span>
                              </div>
                              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-subtle)]" />
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Bottom Docked Composer */}
            <div className="shrink-0 bg-[var(--bg)] px-4 pb-5 pt-2">
              <div className="mx-auto w-full max-w-[740px]">{renderComposerCard()}</div>
            </div>
          </div>

          {/* Resizable Right Review / Session Changes Split Pane */}
          {checkpointDrawerOpen && (
            <>
              <div
                className="split-handle-x"
                data-dragging={draggingSplit ? "true" : "false"}
                onMouseDown={startSplitResize}
              />
              <aside
                className="shrink-0 overflow-hidden"
                style={{ width: `${reviewPaneWidth}px` }}
              >
                <ReviewPane onUndoCheckpoint={handleUndoCheckpoint} />
              </aside>
            </>
          )}
        </>
      )}

      {/* Interactive Approval Modal */}
      {pendingApproval && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-md rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] p-5 shadow-2xl">
            <div className="flex items-center gap-2 text-[var(--accent-amber)] mb-2">
              <ShieldAlert className="h-4 w-4" />
              <h3 className="font-semibold text-sm">Tool Approval Required</h3>
            </div>
            <p className="text-xs text-[var(--text-muted)] mb-2.5">
              Openmi wants to run{" "}
              <span className="font-mono text-[var(--text)]">{pendingApproval.tool_name}</span>:
            </p>
            <pre className="mb-4 max-h-40 overflow-auto rounded-md border border-[var(--border)] bg-[var(--bg)] p-3 font-mono text-[11.5px] whitespace-pre-wrap text-[var(--text)]">
              {pendingApproval.summary}
            </pre>
            <div className="flex justify-end gap-2 text-xs">
              <button
                type="button"
                onClick={() => {
                  ipc.agentRespondApproval(pendingApproval.call_id, "deny");
                  setPendingApproval(null);
                }}
                className="rounded-md border border-[var(--border)] px-3 py-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)] cursor-pointer"
              >
                Deny
              </button>
              <button
                type="button"
                onClick={() => {
                  ipc.agentRespondApproval(pendingApproval.call_id, "approve_always");
                  setPendingApproval(null);
                }}
                className="rounded-md border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3 py-1.5 text-[var(--text)] hover:bg-[var(--surface-hover)] cursor-pointer"
              >
                Approve Always
              </button>
              <button
                type="button"
                onClick={() => {
                  ipc.agentRespondApproval(pendingApproval.call_id, "approve");
                  setPendingApproval(null);
                }}
                className="rounded-md bg-[var(--primary)] px-3 py-1.5 font-medium text-[var(--primary-fg)] hover:opacity-90 cursor-pointer"
              >
                Approve Once
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Interactive ask_user Modal */}
      {pendingAskUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-md rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] p-5 shadow-2xl">
            <h3 className="font-semibold text-sm mb-2 text-[var(--text)]">Openmi asks</h3>
            <p className="text-xs text-[var(--text-muted)] mb-3.5 leading-relaxed">
              {pendingAskUser.question}
            </p>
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
                    className="block w-full rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-left text-xs text-[var(--text)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-elevated)] transition cursor-pointer"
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
                  className="flex-1 rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-xs text-[var(--text)] placeholder:text-[var(--text-subtle)] outline-none focus:border-[var(--border-strong)]"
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
                  className="rounded-md bg-[var(--primary)] px-3 py-1.5 text-xs font-medium text-[var(--primary-fg)] hover:opacity-90 cursor-pointer"
                >
                  Submit
                </button>
              </div>
            )}
          </div>
        </div>
      )}
      {/* One-time Model Data Collection Consent Modal */}
      {pendingConsentModel && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]">
          <div className="w-full max-w-md rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] p-5 shadow-2xl">
            <h3 className="font-semibold text-sm mb-2 text-[var(--text)]">
              Data usage notice · {pendingConsentModel.display_name || pendingConsentModel.label || pendingConsentModel.id}
            </h3>
            <p className="text-xs text-[var(--text-muted)] mb-4 leading-relaxed">
              Providers of this model MAY keep or train on your inputs. Do not enter personal data
              of others or sensitive data. If you object, this model is not available to you.
            </p>
            <label className="flex items-start gap-2.5 mb-4 cursor-pointer select-none text-xs text-[var(--text)]">
              <input
                type="checkbox"
                checked={consentChecked}
                onChange={(e) => setConsentChecked(e.target.checked)}
                disabled={consentSaving}
                className="mt-0.5 h-4 w-4 rounded border-[var(--border-strong)] accent-[var(--primary)] cursor-pointer"
              />
              <span>I understand my prompts and code may be used by providers.</span>
            </label>
            {consentError && (
              <p className="text-xs text-red-400 mb-3 break-words">{consentError}</p>
            )}
            <div className="flex justify-end gap-2 text-xs">
              <button
                type="button"
                disabled={consentSaving}
                onClick={() => {
                  setPendingConsentModel(null);
                  setConsentChecked(false);
                  setConsentError(null);
                }}
                className="rounded-md border border-[var(--border)] px-3 py-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)] transition cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!consentChecked || consentSaving}
                onClick={() => void handleAcceptConsent()}
                className="rounded-md bg-[var(--primary)] px-3 py-1.5 font-medium text-[var(--primary-fg)] hover:opacity-90 transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {consentSaving ? "Saving..." : "Continue"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
