import React, { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import {
  Bell,
  ChevronDown,
  Command,
  CreditCard,
  Download,
  ExternalLink,
  FolderTree,
  KeyRound,
  Loader2,
  MessageSquare,
  PanelBottom,
  PanelLeft,
  PanelRight,
  Plus,
  RefreshCw,
  Server,
  Settings,
  Shield,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { ipc, isTauriRuntime } from "./lib/ipc";
import { formatTokenBalanceM } from "./lib/currency";
import {
  checkForUpdates,
  downloadAndInstallUpdate,
  formatBytes,
  isVersionBelow,
  loadCurrentAppVersion,
} from "./lib/updater";
import { CreditBalance, NavTab, NotificationItem, useAppStore } from "./store/appStore";
import { AuthGate } from "./components/AuthGate";
import { ChatView } from "./components/ChatView";
import { ExplorerView } from "./components/ExplorerView";
import { TerminalView } from "./components/TerminalView";
import { McpSkillsView } from "./components/McpSkillsView";
import { PlansReceiptsView } from "./components/PlansReceiptsView";
import { ByokView } from "./components/ByokView";
import { NotificationsView } from "./components/NotificationsView";
import { SettingsView } from "./components/SettingsView";
import { AdminView } from "./components/AdminView";
import { CommandPalette } from "./components/CommandPalette";
import { BindAccountModal } from "./components/BindAccountModal";
import { OpenmiGlyph } from "./components/OpenmiWordmark";

function countMcpServers(jsonText: string): number {
  try {
    const parsed = JSON.parse(jsonText);
    const map = parsed?.mcpServers || parsed?.servers || parsed;
    if (map && typeof map === "object" && !Array.isArray(map)) {
      return Object.keys(map).length;
    }
  } catch {
    // ignore malformed json
  }
  return 0;
}

export const App: React.FC = () => {
  const {
    auth,
    setAuth,
    activeTab,
    setActiveTab,
    terminalDockOpen,
    setTerminalDockOpen,
    terminalDockHeight,
    setTerminalDockHeight,
    checkpointDrawerOpen,
    setCheckpointDrawerOpen,
    sessionsDrawerOpen,
    setSessionsDrawerOpen,
    setCommandPaletteOpen,
    adminUnlocked,
    registerLogoClick,
    runtimeConfig,
    setRuntimeConfig,
    credits,
    setCredits,
    workspace,
    setWorkspace,
    mcpServerCount,
    setMcpServerCount,
    setModels,
    sessions,
    setSessions,
    activeSessionId,
    activeSessionTitle,
    setActiveSession,
    setMessages,
    setTodos,
    setCheckpoints,
    updatePrefs,
    notifications,
    setNotifications,
    updater,
    dismissUpdateBanner,
    activeTerminalTabId,
    addTerminalTab,
    detectedShells,
  } = useAppStore();

  const lastNotifIdRef = useRef<string | null>(null);
  const [sessionMenuOpen, setSessionMenuOpen] = useState(false);
  const sessionMenuRef = useRef<HTMLDivElement | null>(null);
  const [draggingDock, setDraggingDock] = useState(false);

  // Close session dropdown on outside click / Escape
  useEffect(() => {
    if (!sessionMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (sessionMenuRef.current && !sessionMenuRef.current.contains(e.target as Node)) {
        setSessionMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSessionMenuOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [sessionMenuOpen]);

  // Initial session + runtime config bootstrap
  useEffect(() => {
    if (!isTauriRuntime()) {
      setAuth({
        signed_in: true,
        user_id: "preview",
        email: "preview@openmi.space",
        api_base_url: "https://umjlmqeghfrfpduhkits.supabase.co",
        expires_at: 0,
      });
      setWorkspace({
        root: "C:\\Projects\\openmi-desktop",
        name: "openmi-desktop",
        trusted: true,
        has_openmi_md: true,
        has_agents_md: true,
      });
      setCredits({
        plan: "pro",
        quota_wallet: 4_820_000,
        pass_quota_remaining: 10_000_000,
        pass_quota_total: 15_000_000,
        wallet_credit: 250,
        is_paid: true,
      });
      setModels([
        {
          id: "anthropic/claude-opus-4.5",
          label: "Claude Opus 4.5",
          display_name: "Claude Opus 4.5",
          context_window: 200000,
          credit_cost: 5,
          token_multiplier: 1,
          paid_only: true,
          ultra_only: true,
          is_byok: false,
          supports_vision: true,
        },
        {
          id: "openai/gpt-4o-mini",
          label: "GPT-4o Mini",
          display_name: "GPT-4o Mini",
          context_window: 128000,
          credit_cost: 1,
          token_multiplier: 1,
          paid_only: false,
          ultra_only: false,
          is_byok: false,
          supports_vision: true,
        },
      ]);
      return;
    }

    loadCurrentAppVersion().catch(() => {});
    ipc.authGetSession().then(setAuth).catch(() => {});
    ipc.cloudGetConfig().then(setRuntimeConfig).catch(() => {});

    // Non-blocking silent startup update check
    const startupUpdateTimer = window.setTimeout(() => {
      checkForUpdates({ silent: true, source: "auto" }).catch(() => {});
    }, 2000);

    const unlistenTray = listen<string>("tray-action", (ev) => {
      if (ev.payload === "new_chat") {
        ipc.agentNewChat().catch(() => {});
        useAppStore.getState().setMessages([]);
        useAppStore.getState().setTodos([]);
        useAppStore.getState().setActiveSession(null, "New session");
        setActiveTab("chat");
      } else if (ev.payload === "terminal") {
        setActiveTab("terminal");
      }
    });

    const unlistenDeepLink = listen<string>("deep-link-url", () => {
      ipc.authGetSession().then(setAuth).catch(() => {});
    });

    return () => {
      window.clearTimeout(startupUpdateTimer);
      unlistenTray.then((f) => f());
      unlistenDeepLink.then((f) => f());
    };
  }, [setAuth, setRuntimeConfig, setActiveTab, setWorkspace, setCredits, setModels]);

  const forceUpdateRequired = Boolean(
    runtimeConfig?.desktop_force_update &&
      isVersionBelow(updater.currentVersion, runtimeConfig.min_desktop_version),
  );

  // Immediately check for a signed update if the cloud force-update gate is active
  useEffect(() => {
    if (!forceUpdateRequired || !isTauriRuntime()) return;
    if (updater.status === "idle") {
      checkForUpdates({ silent: false, source: "force" }).catch(() => {});
    }
  }, [forceUpdateRequired, updater.status]);

  // Load workspace, models, credits, MCP count, sessions, and poll notifications every 60s when signed in
  useEffect(() => {
    if (!auth?.signed_in || !isTauriRuntime()) return;

    ipc.workspaceGetInfo().then(setWorkspace).catch(() => {});
    ipc.agentListModels().then(setModels).catch(() => {});
    ipc.agentListSessions(30).then(setSessions).catch(() => {});
    ipc.checkpointStatus().then(setCheckpoints).catch(() => {});
    ipc
      .mcpGetConfig()
      .then((cfg) => {
        const total = countMcpServers(cfg.global_json) + countMcpServers(cfg.project_json);
        setMcpServerCount(total);
      })
      .catch(() => {});
    ipc
      .cloudFunctionCall<CreditBalance>("credits", "GET")
      .then(setCredits)
      .catch(() => {});

    const pollNotifications = async () => {
      try {
        const list = await ipc.cloudRestCall<NotificationItem[]>(
          "notifications?select=*&order=created_at.desc&limit=50",
          "GET",
        );
        if (!Array.isArray(list)) return;
        setNotifications(list);
        const newestUnread = list.find((n) => !n.read);
        if (newestUnread && newestUnread.id !== lastNotifIdRef.current) {
          lastNotifIdRef.current = newestUnread.id;
          let granted = await isPermissionGranted().catch(() => false);
          if (!granted) {
            const perm = await requestPermission().catch(() => "denied");
            granted = perm === "granted";
          }
          if (granted) {
            sendNotification({ title: newestUnread.title, body: newestUnread.body });
          }
        }
      } catch {
        // ignore offline polling errors
      }
    };

    pollNotifications();
    const timer = window.setInterval(pollNotifications, 60_000);
    return () => window.clearInterval(timer);
  }, [
    auth?.signed_in,
    setWorkspace,
    setModels,
    setSessions,
    setCheckpoints,
    setMcpServerCount,
    setCredits,
    setNotifications,
  ]);

  // "Run in Terminal" handler from ChatView Markdown code blocks
  const handleRunInTerminal = async (command: string) => {
    setTerminalDockOpen(true);
    let targetId = activeTerminalTabId;
    if (!targetId) {
      const shellId = detectedShells[0]?.id;
      const label = detectedShells[0]?.label || "Terminal";
      try {
        targetId = await ipc.terminalCreate(shellId, 110, 14);
        addTerminalTab({ id: targetId, label, shellId: shellId || "default", exited: false });
      } catch {
        return;
      }
    }
    const payload = command.endsWith("\n") ? command : `${command}\r`;
    await ipc.terminalWrite(targetId, payload).catch(() => {});
  };

  const handleStartNewSession = async () => {
    await ipc.agentNewChat().catch(() => {});
    setMessages([]);
    setTodos([]);
    setCheckpoints({ count: 0, latest_files: [], diff: "" });
    setActiveSession(null, "New session");
    setActiveTab("chat");
    setSessionMenuOpen(false);
  };

  const handleQuickLoadSession = async (id: string, preview: string) => {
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
      setActiveSession(saved.id, preview || "Untitled session");
      setActiveTab("chat");
      setSessionMenuOpen(false);
    } catch {
      // ignore
    }
  };

  const startDockResize = (e: React.MouseEvent) => {
    e.preventDefault();
    setDraggingDock(true);
    const startY = e.clientY;
    const startH = terminalDockHeight;
    const onMove = (ev: MouseEvent) => {
      const delta = startY - ev.clientY;
      setTerminalDockHeight(startH + delta);
    };
    const onUp = () => {
      setDraggingDock(false);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  // Mandatory desktop update gate (wired to in-app Tauri updater + manual fallback)
  if (forceUpdateRequired && runtimeConfig) {
    const busy =
      updater.status === "checking" ||
      updater.status === "downloading" ||
      updater.status === "installing";

    return (
      <div className="flex h-full w-full items-center justify-center bg-[var(--bg)] p-6">
        <div className="w-full max-w-md rounded-lg border border-[var(--warning)]/40 bg-[var(--surface)] p-6 text-center space-y-4">
          <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full border border-[var(--warning)]/40 bg-[var(--warning)]/10 text-[var(--warning)]">
            {busy ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : (
              <Download className="h-5 w-5" />
            )}
          </div>
          <div className="space-y-1.5">
            <h1 className="text-base font-semibold text-[var(--text)]">Update Required</h1>
            <p className="text-xs text-[var(--text-muted)] leading-relaxed">
              Openmi Desktop <span className="font-mono text-[var(--text)]">v{updater.currentVersion}</span>{" "}
              is below the minimum required version{" "}
              <span className="font-mono text-[var(--text)]">v{runtimeConfig.min_desktop_version}</span>.
              Install the latest signed release to continue.
            </p>
          </div>

          {(updater.status === "downloading" || updater.status === "installing") && (
            <div className="space-y-1.5 text-left rounded-md border border-[var(--border)] bg-[var(--bg)] p-3">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-[var(--text)] font-medium">
                  {updater.status === "installing"
                    ? `Installing v${updater.availableVersion ?? runtimeConfig.min_desktop_version}...`
                    : `Downloading v${updater.availableVersion ?? runtimeConfig.min_desktop_version}...`}
                </span>
                <span className="font-mono text-[var(--text-muted)]">
                  {updater.percent !== null ? `${updater.percent}%` : formatBytes(updater.downloadedBytes)}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-elevated)]">
                <div
                  className={`h-full rounded-full bg-[var(--primary)] transition-all duration-150 ${
                    updater.percent === null && updater.status === "downloading" ? "w-1/2 animate-pulse" : ""
                  }`}
                  style={
                    updater.percent !== null
                      ? { width: `${updater.percent}%` }
                      : updater.status === "installing"
                        ? { width: "100%" }
                        : undefined
                  }
                />
              </div>
              {updater.status === "downloading" && (
                <div className="text-[10px] font-mono text-[var(--text-subtle)]">
                  {updater.totalBytes
                    ? `${formatBytes(updater.downloadedBytes)} / ${formatBytes(updater.totalBytes)}`
                    : `${formatBytes(updater.downloadedBytes)} downloaded`}
                </div>
              )}
            </div>
          )}

          {updater.status === "checking" && (
            <div className="text-[11px] text-[var(--text-muted)]">
              Checking signed release feed...
            </div>
          )}

          {updater.status === "error" && updater.error && (
            <div className="rounded-md border border-[var(--danger)]/35 bg-[var(--danger)]/10 px-3 py-2 text-left text-[11px] text-[var(--danger)] break-words">
              {updater.error}
            </div>
          )}

          <div className="flex flex-col gap-2 pt-1">
            <button
              type="button"
              disabled={busy}
              onClick={() => downloadAndInstallUpdate()}
              className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-[var(--primary)] px-4 py-2 text-xs font-medium text-[var(--primary-fg)] hover:opacity-90 disabled:opacity-55 transition cursor-pointer disabled:cursor-not-allowed"
            >
              {busy ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {updater.status === "checking"
                    ? "Checking for Update..."
                    : updater.status === "installing"
                      ? "Installing & Restarting..."
                      : "Downloading Update..."}
                </>
              ) : (
                <>
                  <Download className="h-3.5 w-3.5" />
                  {updater.availableVersion
                    ? `Download & Install v${updater.availableVersion}`
                    : updater.status === "error"
                      ? "Retry In-App Update"
                      : "Check & Install Update"}
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => ipc.cloudOpenExternal("https://www.openmi.space/download")}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--bg)] px-4 py-2 text-xs text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text)] transition cursor-pointer"
            >
              <ExternalLink className="h-3.5 w-3.5" /> Download Manually (openmi.space)
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!auth?.signed_in) {
    return <AuthGate />;
  }

  const unreadCount = notifications.filter((n) => !n.read).length;
  const totalBalanceUnits = (credits?.pass_quota_remaining ?? 0) + (credits?.quota_wallet ?? 0);
  const hasAvailableUpdate =
    updater.availableVersion !== null &&
    (updater.status === "available" ||
      updater.status === "downloading" ||
      updater.status === "installing");

  const primaryRailItems: { id: NavTab; label: string; icon: React.ReactNode }[] = [
    { id: "chat", label: "Workspace Chat", icon: <MessageSquare className="h-[18px] w-[18px]" /> },
    { id: "explorer", label: "File Explorer", icon: <FolderTree className="h-[18px] w-[18px]" /> },
    { id: "terminal", label: "Terminal", icon: <Terminal className="h-[18px] w-[18px]" /> },
  ];

  const utilityRailItems: { id: NavTab; label: string; icon: React.ReactNode; badge?: number }[] = [
    { id: "mcp", label: "MCP & Skills", icon: <Server className="h-[17px] w-[17px]" /> },
    { id: "byok", label: "BYOK Keys", icon: <KeyRound className="h-[17px] w-[17px]" /> },
    { id: "plans", label: "Plans & Receipts", icon: <CreditCard className="h-[17px] w-[17px]" /> },
    {
      id: "notifications",
      label: "Inbox",
      icon: <Bell className="h-[17px] w-[17px]" />,
      badge: unreadCount > 0 ? unreadCount : undefined,
    },
    {
      id: "settings",
      label: hasAvailableUpdate ? `Settings (v${updater.availableVersion} ready)` : "Settings",
      icon: <Settings className="h-[17px] w-[17px]" />,
      badge: hasAvailableUpdate ? 1 : undefined,
    },
    ...(adminUnlocked
      ? [{ id: "admin" as NavTab, label: "Admin Panel", icon: <Shield className="h-[17px] w-[17px]" /> }]
      : []),
  ];

  const tabTitles: Record<NavTab, string> = {
    chat: activeSessionTitle || "New session",
    explorer: `Explorer · ${workspace?.name || "Workspace"}`,
    terminal: "Terminal",
    mcp: "MCP & Skills",
    plans: "Plans & Receipts",
    byok: "BYOK Providers",
    notifications: "Inbox",
    settings: "Settings",
    admin: "Admin Panel",
  };

  return (
    <div className="flex h-full w-full overflow-hidden bg-[var(--bg)] text-[var(--text)] select-none">
      {/* Ultra-slim 48px Left Icon Rail */}
      <aside className="flex w-12 shrink-0 flex-col items-center justify-between border-r border-[var(--border)] bg-[var(--surface)] py-2">
        <div className="flex flex-col items-center gap-1.5 w-full">
          {/* Geometric Openmi logo button (10-click admin unlock preserved) */}
          <button
            type="button"
            onClick={() => registerLogoClick()}
            className="mb-1 flex h-8 w-8 items-center justify-center rounded-md text-[var(--text)] hover:bg-[var(--surface-hover)] transition cursor-pointer"
            title={`Openmi Desktop v${updater.currentVersion}`}
          >
            <OpenmiGlyph className="h-[18px] w-[18px]" />
          </button>

          <div className="h-px w-6 bg-[var(--border)] mb-0.5" />

          {primaryRailItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                title={item.label}
                className={`relative flex h-9 w-9 items-center justify-center rounded-md transition cursor-pointer ${
                  active
                    ? "bg-[var(--surface-elevated)] text-[var(--text)]"
                    : "text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
                }`}
              >
                {active && (
                  <span className="absolute -left-1.5 top-2 bottom-2 w-0.5 rounded-r bg-[var(--text)]" />
                )}
                {item.icon}
              </button>
            );
          })}
        </div>

        {/* Bottom utility icons */}
        <div className="flex flex-col items-center gap-1 w-full">
          <div className="h-px w-6 bg-[var(--border)] mb-1" />
          {utilityRailItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                title={item.label}
                className={`relative flex h-8 w-9 items-center justify-center rounded-md transition cursor-pointer ${
                  active
                    ? "bg-[var(--surface-elevated)] text-[var(--text)]"
                    : "text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
                }`}
              >
                {active && (
                  <span className="absolute -left-1.5 top-1.5 bottom-1.5 w-0.5 rounded-r bg-[var(--text)]" />
                )}
                {item.icon}
                {item.badge !== undefined && (
                  <span className="absolute top-1 right-1.5 h-2 w-2 rounded-full bg-[var(--danger)] ring-2 ring-[var(--surface)]" />
                )}
              </button>
            );
          })}
        </div>
      </aside>

      {/* Main Column: Slim OpenCode Top Bar + Active View + Resizable Terminal Dock */}
      <div className="flex flex-1 flex-col min-w-0">
        {/* Ultra-slim 40px OpenCode Header */}
        <header className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--border)] bg-[var(--surface)] px-3 text-xs">
          {/* Left: Sessions drawer toggle + Session/Workspace title selector */}
          <div className="flex items-center gap-1.5 min-w-0">
            {activeTab === "chat" && (
              <button
                type="button"
                onClick={() => setSessionsDrawerOpen(!sessionsDrawerOpen)}
                title="Toggle sessions sidebar"
                className={`flex h-7 w-7 items-center justify-center rounded-md transition cursor-pointer ${
                  sessionsDrawerOpen
                    ? "bg-[var(--surface-elevated)] text-[var(--text)]"
                    : "text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
                }`}
              >
                <PanelLeft className="h-3.5 w-3.5" />
              </button>
            )}

            {activeTab === "chat" ? (
              <div ref={sessionMenuRef} className="relative min-w-0">
                <button
                  type="button"
                  onClick={() => setSessionMenuOpen((v) => !v)}
                  className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-[var(--text)] hover:bg-[var(--surface-hover)] transition cursor-pointer max-w-[360px]"
                >
                  <span className="truncate">{tabTitles.chat}</span>
                  <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                </button>

                {sessionMenuOpen && (
                  <div className="absolute left-0 top-full mt-1.5 z-50 w-80 overflow-hidden rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] shadow-2xl shadow-black/50">
                    <div className="flex items-center justify-between border-b border-[var(--border)] px-3 py-2">
                      <span className="text-[11px] font-medium text-[var(--text-muted)] truncate">
                        {workspace?.name || "Workspace"}
                      </span>
                      <button
                        type="button"
                        onClick={handleStartNewSession}
                        className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium text-[var(--text)] bg-[var(--bg)] border border-[var(--border)] hover:border-[var(--border-strong)] cursor-pointer"
                      >
                        <Plus className="h-3 w-3" /> New
                      </button>
                    </div>
                    <div className="max-h-72 overflow-y-auto p-1">
                      {sessions.length === 0 ? (
                        <div className="px-3 py-4 text-center text-[11px] text-[var(--text-subtle)]">
                          No saved sessions yet
                        </div>
                      ) : (
                        sessions.map((s) => (
                          <div
                            key={s.id}
                            onClick={() => handleQuickLoadSession(s.id, s.preview)}
                            className={`group flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5 cursor-pointer ${
                              activeSessionId === s.id
                                ? "bg-[var(--surface-hover)] text-[var(--text)]"
                                : "text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-xs">{s.preview || "Untitled"}</div>
                              <div className="truncate font-mono text-[10px] text-[var(--text-subtle)]">
                                {s.model} · {s.message_count} msgs
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={async (e) => {
                                e.stopPropagation();
                                await ipc.agentDeleteSession(s.id).catch(() => {});
                                setSessions(sessions.filter((x) => x.id !== s.id));
                              }}
                              className="opacity-0 group-hover:opacity-100 rounded p-1 text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
                              title="Delete session"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        ))
                      )}
                    </div>
                    {workspace?.root && (
                      <div className="border-t border-[var(--border)] px-3 py-1.5 font-mono text-[10px] text-[var(--text-subtle)] truncate">
                        {workspace.root}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="flex items-center gap-2 min-w-0 px-1">
                <span className="text-xs font-medium text-[var(--text)] truncate">
                  {tabTitles[activeTab]}
                </span>
                {workspace?.root && (
                  <span className="hidden md:inline font-mono text-[11px] text-[var(--text-subtle)] truncate max-w-[300px]">
                    {workspace.root}
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Right: OpenCode-style status indicators & panel toggle buttons */}
          <div className="flex items-center gap-2 shrink-0">
            {/* Cloud / Balance status pill */}
            <button
              type="button"
              onClick={() => setActiveTab("plans")}
              title={`Openmi Cloud (${credits?.plan || "free"}) · Click for Plans & Credits`}
              className="hidden sm:inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-mono text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)] transition cursor-pointer"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--success)]" />
              <span>{formatTokenBalanceM(totalBalanceUnits)}</span>
            </button>

            {/* MCP status pill */}
            <button
              type="button"
              onClick={() => setActiveTab("mcp")}
              title="MCP servers configured"
              className="hidden sm:inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-mono text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)] transition cursor-pointer"
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  mcpServerCount > 0 ? "bg-[var(--success)]" : "bg-[var(--text-subtle)]"
                }`}
              />
              <span>{mcpServerCount} MCP</span>
            </button>

            <div className="h-3.5 w-px bg-[var(--border)]" />

            {/* Toggle Review Split Pane (in Chat view) */}
            {activeTab === "chat" && (
              <button
                type="button"
                onClick={() => setCheckpointDrawerOpen(!checkpointDrawerOpen)}
                title="Toggle Review & Session Changes pane"
                className={`flex h-7 w-7 items-center justify-center rounded-md transition cursor-pointer ${
                  checkpointDrawerOpen
                    ? "bg-[var(--surface-elevated)] text-[var(--text)]"
                    : "text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
                }`}
              >
                <PanelRight className="h-3.5 w-3.5" />
              </button>
            )}

            {/* Toggle Bottom Terminal Dock */}
            <button
              type="button"
              onClick={() => setTerminalDockOpen(!terminalDockOpen)}
              title="Toggle Split Terminal Dock"
              className={`flex h-7 w-7 items-center justify-center rounded-md transition cursor-pointer ${
                terminalDockOpen
                  ? "bg-[var(--surface-elevated)] text-[var(--text)]"
                  : "text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
              }`}
            >
              <PanelBottom className="h-3.5 w-3.5" />
            </button>

            {/* Command Palette trigger */}
            <button
              type="button"
              onClick={() => setCommandPaletteOpen(true)}
              title="Command Palette (Ctrl+K)"
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 text-[11px] text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text)] transition cursor-pointer"
            >
              <Command className="h-3 w-3" />
              <span className="font-mono text-[10px]">Ctrl+K</span>
            </button>
          </div>
        </header>

        {/* Non-intrusive Auto-Update Banner */}
        {((updater.status === "available" &&
          updater.availableVersion &&
          updater.dismissedVersion !== updater.availableVersion) ||
          updater.status === "downloading" ||
          updater.status === "installing" ||
          (updater.status === "error" &&
            updater.availableVersion !== null &&
            activeTab !== "settings")) && (
          <div className="shrink-0 border-b border-[var(--accent)]/30 bg-[var(--accent)]/10 px-3 py-1.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                {updater.status === "downloading" || updater.status === "installing" ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
                ) : (
                  <Download className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                )}
                <span className="text-[var(--text)] truncate">
                  {updater.status === "available" && (
                    <>
                      Openmi Desktop{" "}
                      <span className="font-mono font-medium">v{updater.availableVersion}</span> is
                      available
                    </>
                  )}
                  {updater.status === "downloading" && (
                    <>
                      Downloading{" "}
                      <span className="font-mono font-medium">v{updater.availableVersion}</span>
                      {" · "}
                      <span className="font-mono text-[var(--text-muted)]">
                        {updater.percent !== null ? `${updater.percent}%` : ""}
                        {updater.totalBytes
                          ? `${updater.percent !== null ? " (" : ""}${formatBytes(updater.downloadedBytes)} / ${formatBytes(updater.totalBytes)}${updater.percent !== null ? ")" : ""}`
                          : ` ${formatBytes(updater.downloadedBytes)}`}
                      </span>
                    </>
                  )}
                  {updater.status === "installing" && (
                    <>
                      Installing{" "}
                      <span className="font-mono font-medium">v{updater.availableVersion}</span> &
                      restarting...
                    </>
                  )}
                  {updater.status === "error" && (
                    <span className="text-[var(--danger)]">
                      Update failed: {updater.error || "Unknown error"}
                    </span>
                  )}
                </span>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {updater.status === "downloading" && (
                  <div className="w-28 h-1.5 overflow-hidden rounded-full bg-[var(--surface-elevated)]">
                    <div
                      className={`h-full rounded-full bg-[var(--accent)] transition-all duration-150 ${
                        updater.percent === null ? "w-1/2 animate-pulse" : ""
                      }`}
                      style={updater.percent !== null ? { width: `${updater.percent}%` } : undefined}
                    />
                  </div>
                )}

                {updater.status === "available" && (
                  <>
                    <button
                      type="button"
                      onClick={() => downloadAndInstallUpdate()}
                      className="inline-flex items-center gap-1 rounded-md bg-[var(--primary)] px-2.5 py-1 text-[11px] font-medium text-[var(--primary-fg)] hover:opacity-90 transition cursor-pointer"
                    >
                      Update & Restart
                    </button>
                    <button
                      type="button"
                      onClick={() => dismissUpdateBanner()}
                      title="Dismiss until next version"
                      className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)] transition cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </>
                )}

                {updater.status === "error" && (
                  <>
                    <button
                      type="button"
                      onClick={() => downloadAndInstallUpdate()}
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11px] text-[var(--text)] hover:border-[var(--border-strong)] transition cursor-pointer"
                    >
                      <RefreshCw className="h-3 w-3" /> Retry
                    </button>
                    <button
                      type="button"
                      onClick={() => dismissUpdateBanner()}
                      title="Dismiss"
                      className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)] transition cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Active View */}
        <main className="flex-1 min-h-0 overflow-hidden select-text">
          {activeTab === "chat" && <ChatView onRunInTerminal={handleRunInTerminal} />}
          {activeTab === "explorer" && <ExplorerView />}
          {activeTab === "terminal" && <TerminalView />}
          {activeTab === "mcp" && <McpSkillsView />}
          {activeTab === "plans" && <PlansReceiptsView />}
          {activeTab === "byok" && <ByokView />}
          {activeTab === "notifications" && <NotificationsView />}
          {activeTab === "settings" && <SettingsView />}
          {activeTab === "admin" && adminUnlocked && <AdminView />}
        </main>

        {/* Resizable Split Terminal Dock */}
        {terminalDockOpen && activeTab !== "terminal" && (
          <>
            <div
              className="split-handle-y"
              data-dragging={draggingDock ? "true" : "false"}
              onMouseDown={startDockResize}
            />
            <div
              className="shrink-0 overflow-hidden"
              style={{ height: `${terminalDockHeight}px` }}
            >
              <TerminalView compact onCloseDock={() => setTerminalDockOpen(false)} />
            </div>
          </>
        )}
      </div>

      <CommandPalette />
      <BindAccountModal />
    </div>
  );
};
