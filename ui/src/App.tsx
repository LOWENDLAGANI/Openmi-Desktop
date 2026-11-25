import { useCallback, useEffect, useRef, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { check as checkUpdater } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { FileDiff as FileDiffIcon, Terminal as TerminalIcon } from "lucide-react";
import { AuthGate } from "./components/AuthGate";
import { ChangesPane } from "./components/ChangesPane";
import { ChatPane } from "./components/ChatPane";
import { FullAccessModal } from "./components/FullAccessModal";
import {
  MandatoryUpdateGate,
  type PendingUpdateInfo,
} from "./components/MandatoryUpdateGate";
import { TerminalPane } from "./components/TerminalPane";
import { TopBar } from "./components/TopBar";
import {
  getSupabaseClient,
  isSupabaseConfigured,
  SUPABASE_ANON_KEY,
  SUPABASE_URL,
} from "./lib/supabase";
import {
  acknowledgeFullAccess,
  cancelTurn,
  DEFAULT_FALLBACK_MODELS,
  fetchCreditStatus,
  fetchModels,
  getRunDiff,
  getSettings,
  isTauriRuntime,
  listCheckpointRuns,
  newChat,
  openProject,
  pickProjectFolder,
  resolveApproval,
  sendTurn,
  setPermissionMode,
  subscribeAgentEvents,
  subscribeCheckpointReady,
  subscribeControlState,
  terminalReturnToAi,
  terminalTakeOver,
  undoCheckpointFile,
  undoCheckpointRun,
} from "./lib/tauri";
import type {
  AgentEvent,
  AiModel,
  ApprovalRequest,
  ChatTimelineEntry,
  ControlStateLabel,
  CreditStatus,
  LocalSettings,
  PermissionMode,
  ProjectInfo,
  RunDiff,
  RunSummary,
} from "./types";

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [previewMode, setPreviewMode] = useState(!isSupabaseConfigured);

  const [pendingUpdate, setPendingUpdate] = useState<PendingUpdateInfo | null>(
    null,
  );
  const [checkingUpdate, setCheckingUpdate] = useState<boolean>(() =>
    isTauriRuntime(),
  );
  const [settings, setSettings] = useState<LocalSettings | null>(null);
  const [project, setProject] = useState<ProjectInfo | null>(null);
  const [models, setModels] = useState<AiModel[]>(DEFAULT_FALLBACK_MODELS);
  const [selectedModel, setSelectedModel] = useState<string>("deepseek-chat");
  const [creditStatus, setCreditStatus] = useState<CreditStatus | null>(null);

  const [permissionMode, setPermissionModeState] =
    useState<PermissionMode>("ask");
  const [showFullAccessModal, setShowFullAccessModal] = useState(false);

  const [controlState, setControlState] =
    useState<ControlStateLabel>("AGENT_CONTROL");
  const [rightTab, setRightTab] = useState<"terminal" | "changes">("terminal");

  const [timeline, setTimeline] = useState<ChatTimelineEntry[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [pendingApproval, setPendingApproval] =
    useState<ApprovalRequest | null>(null);

  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [activeDiff, setActiveDiff] = useState<RunDiff | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);

  const activeAssistantIdRef = useRef<string | null>(null);
  const activeRunIdRef = useRef<string | null>(null);

  // 1. Mandatory Startup Update Gate (signed latest.json check via tauri-plugin-updater)
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    const timeoutId = window.setTimeout(() => {
      if (!cancelled) setCheckingUpdate(false);
    }, 5000);

    checkUpdater()
      .then((update) => {
        if (cancelled) return;
        window.clearTimeout(timeoutId);
        if (update) {
          setPendingUpdate({
            currentVersion: update.currentVersion,
            version: update.version,
            date: update.date,
            body: update.body,
            install: async (onProgress) => {
              let totalBytes = 0;
              let downloaded = 0;
              await update.downloadAndInstall((event) => {
                if (event.event === "Started") {
                  totalBytes = event.data.contentLength ?? 0;
                  onProgress(0);
                } else if (event.event === "Progress") {
                  downloaded += event.data.chunkLength;
                  if (totalBytes > 0) {
                    onProgress((downloaded / totalBytes) * 100);
                  } else {
                    onProgress(null);
                  }
                } else if (event.event === "Finished") {
                  onProgress(100);
                }
              });
              await relaunch();
            },
          });
        }
        setCheckingUpdate(false);
      })
      .catch(() => {
        // Offline or unreachable: unlock local workbench cleanly after startup check
        window.clearTimeout(timeoutId);
        if (!cancelled) setCheckingUpdate(false);
      });
    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
    };
  }, []);

  // 2. Supabase Auth session bootstrap & listener
  useEffect(() => {
    const supabase = getSupabaseClient();
    if (!supabase) {
      setAuthReady(true);
      return;
    }

    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session ?? null);
      setAuthReady(true);
    });

    const { data: sub } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next);
    });
    return () => sub.subscription.unsubscribe();
  }, []);

  const refreshCreditsAndModels = useCallback(async () => {
    const jwt = session?.access_token ?? "";
    const [fetchedModels, credits] = await Promise.all([
      fetchModels(SUPABASE_URL, SUPABASE_ANON_KEY, jwt),
      fetchCreditStatus(SUPABASE_URL, SUPABASE_ANON_KEY, jwt).catch(() => null),
    ]);
    if (fetchedModels.length > 0) {
      setModels(fetchedModels);
      setSelectedModel((prev) =>
        fetchedModels.some((m) => m.id === prev) ? prev : fetchedModels[0].id,
      );
    }
    if (credits) {
      setCreditStatus(credits);
    }
  }, [session?.access_token]);

  const refreshRuns = useCallback(async (selectId?: string) => {
    try {
      const list = await listCheckpointRuns();
      setRuns(list);
      const target = selectId ?? list[0]?.run_id ?? null;
      setSelectedRunId(target);
      if (target) {
        setLoadingDiff(true);
        try {
          const diff = await getRunDiff(target);
          setActiveDiff(diff);
        } finally {
          setLoadingDiff(false);
        }
      } else {
        setActiveDiff(null);
      }
    } catch {
      // Ignore if no project open yet
    }
  }, []);

  // 3. Load local settings, credits, and dynamic models once authenticated (or in preview mode)
  useEffect(() => {
    if (!session && !previewMode) return;
    getSettings().then((s) => {
      setSettings(s);
      if (s.last_project_root && !project) {
        openProject(s.last_project_root)
          .then((info) => {
            setProject(info);
            setPermissionModeState(info.permission_mode);
            setControlState(info.control_state);
            refreshRuns();
          })
          .catch(() => {});
      }
    });
    refreshCreditsAndModels();
  }, [session, previewMode, refreshCreditsAndModels, refreshRuns]);

  // 4. Subscribe to live Rust Tauri events (Agent stream, Control state, Checkpoint ready)
  useEffect(() => {
    let unlistenAgent: (() => void) | undefined;
    let unlistenControl: (() => void) | undefined;
    let unlistenCheckpoint: (() => void) | undefined;

    subscribeAgentEvents((ev: AgentEvent) => {
      const currentId = activeAssistantIdRef.current;
      if (!currentId) return;

      switch (ev.type) {
        case "text_delta":
          setTimeline((prev) =>
            prev.map((m) =>
              m.id === currentId
                ? { ...m, content: m.content + ev.delta, isStreaming: true }
                : m,
            ),
          );
          break;

        case "tool_call_requested":
          setTimeline((prev) =>
            prev.map((m) =>
              m.id === currentId
                ? {
                    ...m,
                    tools: [
                      ...m.tools,
                      {
                        callId: ev.call_id,
                        toolName: ev.tool_name,
                        risk: ev.risk,
                        arguments: ev.arguments,
                        status: "running",
                      },
                    ],
                  }
                : m,
            ),
          );
          break;

        case "approval_required":
          setPendingApproval(ev.request);
          setTimeline((prev) =>
            prev.map((m) =>
              m.id === currentId
                ? {
                    ...m,
                    tools: m.tools.map((t) =>
                      t.callId === ev.request.call_id
                        ? { ...t, status: "pending_approval" }
                        : t,
                    ),
                  }
                : m,
            ),
          );
          break;

        case "tool_started":
          setPendingApproval((curr) =>
            curr?.call_id === ev.call_id ? null : curr,
          );
          setTimeline((prev) =>
            prev.map((m) =>
              m.id === currentId
                ? {
                    ...m,
                    tools: m.tools.map((t) =>
                      t.callId === ev.call_id ? { ...t, status: "running" } : t,
                    ),
                  }
                : m,
            ),
          );
          break;

        case "tool_completed":
          setPendingApproval((curr) =>
            curr?.call_id === ev.call_id ? null : curr,
          );
          setTimeline((prev) =>
            prev.map((m) =>
              m.id === currentId
                ? {
                    ...m,
                    tools: m.tools.map((t) =>
                      t.callId === ev.call_id
                        ? {
                            ...t,
                            status: ev.is_error ? "error" : "completed",
                            outputPreview: ev.output_preview,
                            modifiedPath: ev.modified_path,
                          }
                        : t,
                    ),
                  }
                : m,
            ),
          );
          break;

        case "control_state_changed":
          setControlState(ev.state);
          break;

        case "turn_completed":
          setIsRunning(false);
          setPendingApproval(null);
          setTimeline((prev) =>
            prev.map((m) =>
              m.id === currentId
                ? {
                    ...m,
                    content: m.content || ev.final_text,
                    modifiedFiles: ev.modified_files,
                    runId: activeRunIdRef.current ?? undefined,
                    isStreaming: false,
                  }
                : m,
            ),
          );
          refreshCreditsAndModels();
          break;

        case "error":
          setIsRunning(false);
          setPendingApproval(null);
          setTimeline((prev) =>
            prev.map((m) =>
              m.id === currentId
                ? { ...m, error: ev.message, isStreaming: false }
                : m,
            ),
          );
          refreshCreditsAndModels();
          break;
      }
    }).then((fn) => {
      unlistenAgent = fn;
    });

    subscribeControlState((next) => setControlState(next)).then((fn) => {
      unlistenControl = fn;
    });

    subscribeCheckpointReady(({ run_id, modified_count }) => {
      if (modified_count > 0) {
        refreshRuns(run_id);
      }
    }).then((fn) => {
      unlistenCheckpoint = fn;
    });

    return () => {
      unlistenAgent?.();
      unlistenControl?.();
      unlistenCheckpoint?.();
    };
  }, [refreshCreditsAndModels, refreshRuns]);

  async function handleOpenFolder() {
    const folder = await pickProjectFolder();
    if (!folder) return;
    const info = await openProject(folder);
    setProject(info);
    setPermissionModeState(info.permission_mode);
    setControlState(info.control_state);
    setTimeline([]);
    setPendingApproval(null);
    setIsRunning(false);
    await refreshRuns();
  }

  async function handleNewChat() {
    await newChat();
    setTimeline([]);
    setPendingApproval(null);
  }

  async function handleRequestPermissionMode(mode: PermissionMode) {
    if (mode === "full_access" && !settings?.full_access_acknowledged) {
      setShowFullAccessModal(true);
      return;
    }
    const applied = await setPermissionMode(mode);
    setPermissionModeState(applied);
  }

  async function handleConfirmFullAccess() {
    const updated = await acknowledgeFullAccess();
    setSettings(updated);
    setShowFullAccessModal(false);
    const applied = await setPermissionMode("full_access");
    setPermissionModeState(applied);
  }

  async function handleSendPrompt(prompt: string) {
    if (!project) return;
    const userId = `u-${Date.now()}`;
    const assistantId = `a-${Date.now() + 1}`;
    activeAssistantIdRef.current = assistantId;

    setTimeline((prev) => [
      ...prev,
      { id: userId, role: "user", content: prompt, tools: [], timestamp: Date.now() },
      {
        id: assistantId,
        role: "assistant",
        content: "",
        tools: [],
        isStreaming: true,
        timestamp: Date.now(),
      },
    ]);
    setIsRunning(true);

    if (!isTauriRuntime()) {
      // Browser preview feedback when running outside Tauri shell
      window.setTimeout(() => {
        setTimeline((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? {
                  ...m,
                  content:
                    "Preview mode active (running outside the Tauri 2 Windows shell). Launch `openmi-desktop` to stream live turns through the Supabase proxy and ConPTY terminal.",
                  isStreaming: false,
                }
              : m,
          ),
        );
        setIsRunning(false);
      }, 300);
      return;
    }

    try {
      const jwt = session?.access_token ?? "";
      const { run_id } = await sendTurn({
        prompt,
        model: selectedModel,
        supabaseUrl: SUPABASE_URL,
        supabaseJwt: jwt,
      });
      activeRunIdRef.current = run_id;
    } catch (err) {
      setIsRunning(false);
      setTimeline((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? {
                ...m,
                error: err instanceof Error ? err.message : String(err),
                isStreaming: false,
              }
            : m,
        ),
      );
    }
  }

  async function handleStopTurn() {
    await cancelTurn();
    setIsRunning(false);
    setPendingApproval(null);
  }

  async function handleResolveApproval(callId: string, approved: boolean) {
    setPendingApproval(null);
    await resolveApproval(callId, approved);
  }

  async function handleTakeOver() {
    const next = await terminalTakeOver();
    setControlState(next);
  }

  async function handleReturnToAi() {
    const captured = await terminalReturnToAi();
    setControlState("AGENT_CONTROL");
    if (captured.trim().length > 0) {
      setTimeline((prev) => [
        ...prev,
        {
          id: `sys-${Date.now()}`,
          role: "system",
          content: `Returned terminal control to AI (${captured.trim().split("\n").length} line(s) captured as observation).`,
          tools: [],
          timestamp: Date.now(),
        },
      ]);
    }
  }

  async function handleSelectRun(runId: string) {
    setSelectedRunId(runId);
    if (!runId) {
      setActiveDiff(null);
      return;
    }
    setLoadingDiff(true);
    try {
      const diff = await getRunDiff(runId);
      setActiveDiff(diff);
    } finally {
      setLoadingDiff(false);
    }
  }

  async function handleUndoFile(runId: string, relPath: string) {
    await undoCheckpointFile(runId, relPath);
    await handleSelectRun(runId);
  }

  async function handleUndoRun(runId: string) {
    await undoCheckpointRun(runId);
    await refreshRuns(runId);
  }

  async function handleSignOut() {
    const supabase = getSupabaseClient();
    if (supabase) {
      await supabase.auth.signOut();
    }
    setPreviewMode(false);
    setSession(null);
  }

  // Mandatory Update Gate blocks the entire app until installed
  if (pendingUpdate) {
    return <MandatoryUpdateGate update={pendingUpdate} />;
  }

  if (checkingUpdate || !authReady) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[#121212] text-xs text-[#71717A]">
        {checkingUpdate ? "Checking for updates..." : "Loading Openmi..."}
      </div>
    );
  }

  if (!session && !previewMode) {
    return <AuthGate onEnterPreviewMode={() => setPreviewMode(true)} />;
  }

  return (
    <div className="flex h-full w-full flex-col bg-[#121212] text-[#FAFAFA]">
      <TopBar
        project={project}
        creditStatus={creditStatus}
        userEmail={session?.user.email ?? (previewMode ? "preview@local" : null)}
        isRunning={isRunning}
        onOpenFolder={handleOpenFolder}
        onNewChat={handleNewChat}
        onRefreshCredits={refreshCreditsAndModels}
        onSignOut={handleSignOut}
      />

      {/* Main Two-Pane Workbench */}
      <main className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(0,1.15fr)_minmax(380px,0.85fr)]">
        {/* Left: Agent Chat, Tool Stream, Approvals & Composer */}
        <section className="min-h-0 border-r border-[#27272A]">
          <ChatPane
            project={project}
            timeline={timeline}
            models={models}
            selectedModel={selectedModel}
            permissionMode={permissionMode}
            creditBalance={creditStatus?.credit_balance ?? 0}
            isRunning={isRunning}
            pendingApproval={pendingApproval}
            onSelectModel={setSelectedModel}
            onRequestPermissionMode={handleRequestPermissionMode}
            onSendPrompt={handleSendPrompt}
            onStopTurn={handleStopTurn}
            onResolveApproval={handleResolveApproval}
            onOpenFolder={handleOpenFolder}
            onInspectRunDiff={(runId) => {
              setRightTab("changes");
              handleSelectRun(runId);
            }}
            onUndoRun={handleUndoRun}
          />
        </section>

        {/* Right: Visible ConPTY Terminal (xterm.js) + Checkpoints/Undo Inspector */}
        <section className="flex min-h-0 flex-col bg-[#121212]">
          <div className="flex h-9 shrink-0 items-center justify-between border-b border-[#27272A] bg-[#18181B] px-2">
            <div className="flex items-center gap-1" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === "terminal"}
                onClick={() => setRightTab("terminal")}
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                  rightTab === "terminal"
                    ? "bg-[#121212] text-[#FAFAFA] border border-[#27272A]"
                    : "text-[#A1A1AA] hover:text-[#FAFAFA]"
                }`}
              >
                <TerminalIcon className="h-3.5 w-3.5" />
                Terminal
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === "changes"}
                onClick={() => {
                  setRightTab("changes");
                  refreshRuns(selectedRunId ?? undefined);
                }}
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                  rightTab === "changes"
                    ? "bg-[#121212] text-[#FAFAFA] border border-[#27272A]"
                    : "text-[#A1A1AA] hover:text-[#FAFAFA]"
                }`}
              >
                <FileDiffIcon className="h-3.5 w-3.5" />
                Changes &amp; Undo
                {runs.length > 0 && (
                  <span className="rounded bg-[#27272A] px-1.5 py-0.2 font-mono text-[10px] text-[#E4E4E7] tabular-nums">
                    {runs.length}
                  </span>
                )}
              </button>
            </div>
          </div>

          {/* Keep TerminalPane mounted so xterm.js never drops ConPTY scrollback when switching tabs */}
          <div
            className={`min-h-0 flex-1 ${rightTab === "terminal" ? "block" : "hidden"}`}
          >
            <TerminalPane
              project={project}
              controlState={controlState}
              onTakeOver={handleTakeOver}
              onReturnToAi={handleReturnToAi}
              onControlStateSync={setControlState}
            />
          </div>

          {rightTab === "changes" && (
            <div className="min-h-0 flex-1">
              <ChangesPane
                runs={runs}
                selectedRunId={selectedRunId}
                activeDiff={activeDiff}
                loadingDiff={loadingDiff}
                onSelectRun={handleSelectRun}
                onUndoFile={handleUndoFile}
                onUndoRun={handleUndoRun}
              />
            </div>
          )}
        </section>
      </main>

      <FullAccessModal
        open={showFullAccessModal}
        onCancel={() => setShowFullAccessModal(false)}
        onConfirm={handleConfirmFullAccess}
      />
    </div>
  );
}
export default App;
