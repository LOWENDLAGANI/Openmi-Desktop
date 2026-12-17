import React, { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import {
  Bell,
  CreditCard,
  Download,
  ExternalLink,
  FolderTree,
  KeyRound,
  Loader2,
  PanelBottom,
  PanelLeft,
  PanelRight,
  Plus,
  RefreshCw,
  Search,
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
import { AnimatePresence, LayoutGroup, MotionConfig, motion } from "motion/react";
import { OpenmiGlyph } from "./components/OpenmiWordmark";
import {
  RollingNumber,
  SPRING_SMOOTH,
  SPRING_SNAPPY,
  SharedPill,
} from "./components/Motion";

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
    reduceMotion,
  } = useAppStore();

  const lastNotifIdRef = useRef<string | null>(null);
  const [draggingDock, setDraggingDock] = useState(false);

  // Initial session + runtime config bootstrap
  useEffect(() => {
    if (!isTauriRuntime()) {
      setAuth({
        signed_in: true,
        user_id: "preview",
        email: "minetallest@openmi.space",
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
      setSessions([
        {
          id: "preview-1",
          model: "anthropic/claude-opus-4.5",
          cwd: "C:\\Projects\\openmi-desktop",
          updated_at: Math.floor(Date.now() / 1000) - 180,
          message_count: 6,
          preview: "UI Design Feedback And Layout Polish",
        },
        {
          id: "preview-2",
          model: "openai/gpt-4o-mini",
          cwd: "C:\\Projects\\openmi-desktop",
          updated_at: Math.floor(Date.now() / 1000) - 3600,
          message_count: 12,
          preview: "Tauri Release Setup And Auto-Updater",
        },
        {
          id: "preview-3",
          model: "anthropic/claude-opus-4.5",
          cwd: "C:\\Projects\\openmi-desktop",
          updated_at: Math.floor(Date.now() / 1000) - 7200,
          message_count: 4,
          preview: "Fix Terminal Split Pane Resize Glitch",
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
    setActiveSession(null, "New conversation");
    setActiveTab("chat");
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
      setActiveSession(saved.id, preview || "Untitled conversation");
      setActiveTab("chat");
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
    return (
      <MotionConfig reducedMotion={reduceMotion ? "always" : "user"}>
        <AuthGate />
      </MotionConfig>
    );
  }

  const unreadCount = notifications.filter((n) => !n.read).length;
  const totalBalanceUnits = (credits?.pass_quota_remaining ?? 0) + (credits?.quota_wallet ?? 0);
  const hasAvailableUpdate =
    updater.availableVersion !== null &&
    (updater.status === "available" ||
      updater.status === "downloading" ||
      updater.status === "installing");

  const sidebarNavItems: {
    id: NavTab;
    label: string;
    icon: React.ReactNode;
    meta?: string;
    dot?: boolean;
  }[] = [
    { id: "explorer", label: "Explorer", icon: <FolderTree className="h-[15px] w-[15px]" /> },
    { id: "terminal", label: "Terminal", icon: <Terminal className="h-[15px] w-[15px]" /> },
    {
      id: "mcp",
      label: "Plugins & MCP",
      icon: <Server className="h-[15px] w-[15px]" />,
      meta: mcpServerCount > 0 ? String(mcpServerCount) : undefined,
    },
    { id: "byok", label: "BYOK Keys", icon: <KeyRound className="h-[15px] w-[15px]" /> },
    { id: "plans", label: "Plans & Credits", icon: <CreditCard className="h-[15px] w-[15px]" /> },
    {
      id: "notifications",
      label: "Inbox",
      icon: <Bell className="h-[15px] w-[15px]" />,
      dot: unreadCount > 0,
    },
    ...(adminUnlocked
      ? [{ id: "admin" as NavTab, label: "Admin Panel", icon: <Shield className="h-[15px] w-[15px]" /> }]
      : []),
  ];

  const tabTitles: Record<NavTab, string> = {
    chat: activeSessionTitle || "New conversation",
    explorer: `Explorer · ${workspace?.name || "Workspace"}`,
    terminal: "Terminal",
    mcp: "Plugins & MCP",
    plans: "Plans & Credits",
    byok: "BYOK Providers",
    notifications: "Inbox",
    settings: "Settings",
    admin: "Admin Panel",
  };

  const showUpdateBanner =
    (updater.status === "available" &&
      updater.availableVersion &&
      updater.dismissedVersion !== updater.availableVersion) ||
    updater.status === "downloading" ||
    updater.status === "installing" ||
    (updater.status === "error" &&
      updater.availableVersion !== null &&
      activeTab !== "settings");

  return (
    <MotionConfig reducedMotion={reduceMotion ? "always" : "user"}>
      <LayoutGroup>
        <div className="flex h-full w-full flex-col overflow-hidden bg-[var(--surface)] text-[var(--text)] select-none">
          {/* Slim Top Chrome Bar */}
          <header className="flex h-10 shrink-0 items-center justify-between bg-[var(--surface)] px-3 text-xs">
            {/* Left: Emblem + Sidebar Toggle + Search/Command Palette */}
            <div className="flex items-center gap-1 min-w-0">
              <motion.button
                type="button"
                whileTap={{ scale: 0.9 }}
                transition={SPRING_SNAPPY}
                onClick={() => registerLogoClick()}
                className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text)] hover:bg-[var(--surface-hover)] transition cursor-pointer"
                title={`Openmi Desktop v${updater.currentVersion}`}
              >
                <OpenmiGlyph className="h-[17px] w-[17px]" />
              </motion.button>

              <motion.button
                type="button"
                whileTap={{ scale: 0.92 }}
                transition={SPRING_SNAPPY}
                onClick={() => setSessionsDrawerOpen(!sessionsDrawerOpen)}
                title={sessionsDrawerOpen ? "Hide sidebar" : "Show sidebar"}
                className={`flex h-7 w-7 items-center justify-center rounded-md transition cursor-pointer ${
                  sessionsDrawerOpen
                    ? "text-[var(--text)] hover:bg-[var(--surface-hover)]"
                    : "text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
                }`}
              >
                <PanelLeft className="h-[15px] w-[15px]" />
              </motion.button>

              <motion.button
                type="button"
                whileTap={{ scale: 0.92 }}
                transition={SPRING_SNAPPY}
                onClick={() => setCommandPaletteOpen(true)}
                title="Search & Commands (Ctrl+K)"
                className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)] transition cursor-pointer"
              >
                <Search className="h-[15px] w-[15px]" />
              </motion.button>

              {(activeTab !== "chat" || !sessionsDrawerOpen) && (
                <span className="ml-2 truncate text-[12.5px] font-medium text-[var(--text-muted)] max-w-[320px]">
                  {tabTitles[activeTab]}
                </span>
              )}
            </div>

            {/* Right: Balance pill + Workspace pane toggles */}
            <div className="flex items-center gap-1.5 shrink-0">
              <motion.button
                type="button"
                whileTap={{ scale: 0.95 }}
                transition={SPRING_SNAPPY}
                onClick={() => setActiveTab("plans")}
                title={`Openmi Cloud (${credits?.plan || "free"}) · Click for Plans & Credits`}
                className="hidden sm:inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] font-medium text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)] transition cursor-pointer"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--success)]" />
                <RollingNumber value={formatTokenBalanceM(totalBalanceUnits)} />
              </motion.button>

              {activeTab === "chat" && (
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.92 }}
                  transition={SPRING_SNAPPY}
                  onClick={() => setCheckpointDrawerOpen(!checkpointDrawerOpen)}
                  title="Toggle Review & Session Changes pane"
                  className={`flex h-7 w-7 items-center justify-center rounded-md transition cursor-pointer ${
                    checkpointDrawerOpen
                      ? "bg-[var(--surface-elevated)] text-[var(--text)]"
                      : "text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
                  }`}
                >
                  <PanelRight className="h-[15px] w-[15px]" />
                </motion.button>
              )}

              <motion.button
                type="button"
                whileTap={{ scale: 0.92 }}
                transition={SPRING_SNAPPY}
                onClick={() => setTerminalDockOpen(!terminalDockOpen)}
                title="Toggle Split Terminal Dock"
                className={`flex h-7 w-7 items-center justify-center rounded-md transition cursor-pointer ${
                  terminalDockOpen
                    ? "bg-[var(--surface-elevated)] text-[var(--text)]"
                    : "text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
                }`}
              >
                <PanelBottom className="h-[15px] w-[15px]" />
              </motion.button>
            </div>
          </header>

          {/* Main Horizontal Split: Left Sidebar + Framed Deep-Black Canvas */}
          <div className="flex flex-1 min-h-0 overflow-hidden">
            {/* Left Navigation & Conversations Sidebar */}
            <AnimatePresence initial={false}>
              {sessionsDrawerOpen && (
                <motion.aside
                  initial={{ width: 0, opacity: 0 }}
                  animate={{ width: 244, opacity: 1 }}
                  exit={{ width: 0, opacity: 0 }}
                  transition={SPRING_SMOOTH}
                  className="flex shrink-0 flex-col overflow-hidden bg-[var(--surface)]"
                >
                  <div className="flex w-[244px] flex-1 min-h-0 flex-col px-2.5 pb-2.5 pt-0.5">
                    {/* Primary + New Conversation Button */}
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.97 }}
                      transition={SPRING_SNAPPY}
                      onClick={handleStartNewSession}
                      className="flex w-full items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-2 text-[13px] font-medium text-[var(--text)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] transition cursor-pointer"
                    >
                      <Plus className="h-4 w-4 text-[var(--text-muted)]" />
                      <span>New Conversation</span>
                    </motion.button>

                    {/* Primary Navigation Links */}
                    <nav className="mt-2 space-y-0.5">
                      {sidebarNavItems.map((item) => {
                        const active = activeTab === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => setActiveTab(item.id)}
                            className={`relative flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[13px] transition cursor-pointer ${
                              active
                                ? "font-medium text-[var(--text)]"
                                : "text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
                            }`}
                          >
                            {active && <SharedPill layoutId="desktop-sidebar-nav" />}
                            <span className="relative z-10 flex items-center gap-2.5 min-w-0">
                              <span className={active ? "text-[var(--text)]" : "text-[var(--text-muted)]"}>
                                {item.icon}
                              </span>
                              <span className="truncate">{item.label}</span>
                            </span>
                            {item.meta && (
                              <span className="relative z-10 rounded-md bg-[var(--surface-hover)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)]">
                                <RollingNumber value={item.meta} />
                              </span>
                            )}
                            {item.dot && (
                              <motion.span
                                initial={{ scale: 0 }}
                                animate={{ scale: 1 }}
                                transition={SPRING_SNAPPY}
                                className="relative z-10 h-2 w-2 rounded-full bg-[var(--accent)] shrink-0"
                              />
                            )}
                          </button>
                        );
                      })}
                    </nav>

                    {/* Conversations Section */}
                    <div className="mt-5 mb-1.5 flex items-center justify-between px-2.5">
                      <span className="text-[11.5px] font-medium text-[var(--text-subtle)]">
                        Recent
                      </span>
                      {sessions.length > 0 && (
                        <RollingNumber
                          value={sessions.length}
                          className="text-[11px] text-[var(--text-subtle)]"
                        />
                      )}
                    </div>

                    <div className="flex-1 min-h-0 overflow-y-auto space-y-0.5 pr-0.5">
                      {sessions.length === 0 ? (
                        <p className="px-2.5 py-3 text-[12px] text-[var(--text-subtle)]">
                          No conversations yet
                        </p>
                      ) : (
                        sessions.map((s, idx) => {
                          const isActive = activeTab === "chat" && activeSessionId === s.id;
                          return (
                            <motion.div
                              key={s.id}
                              initial={{ opacity: 0, x: -6 }}
                              animate={{ opacity: 1, x: 0 }}
                              transition={{ ...SPRING_SMOOTH, delay: Math.min(idx * 0.025, 0.2) }}
                              onClick={() => handleQuickLoadSession(s.id, s.preview)}
                              className={`relative group flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[13px] cursor-pointer transition ${
                                isActive
                                  ? "font-medium text-[var(--text)]"
                                  : "text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
                              }`}
                            >
                              {isActive && <SharedPill layoutId="desktop-recent-session" />}
                              <span className="relative z-10 truncate flex-1">{s.preview || "Untitled"}</span>
                              <div className="relative z-10 flex items-center gap-1.5 shrink-0">
                                {isActive && (
                                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
                                )}
                                <button
                                  type="button"
                                  onClick={async (e) => {
                                    e.stopPropagation();
                                    await ipc.agentDeleteSession(s.id).catch(() => {});
                                    setSessions(sessions.filter((x) => x.id !== s.id));
                                  }}
                                  className="opacity-0 group-hover:opacity-100 rounded p-0.5 text-[var(--text-subtle)] hover:text-[var(--danger)] transition cursor-pointer"
                                  title="Delete conversation"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </div>
                            </motion.div>
                          );
                        })
                      )}
                    </div>

                    {/* Pinned Bottom Settings Footer */}
                    <div className="mt-2 pt-2 border-t border-[var(--border)]/60">
                      <button
                        type="button"
                        onClick={() => setActiveTab("settings")}
                        className={`relative flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[13px] transition cursor-pointer ${
                          activeTab === "settings"
                            ? "font-medium text-[var(--text)]"
                            : "text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
                        }`}
                      >
                        {activeTab === "settings" && <SharedPill layoutId="desktop-sidebar-nav" />}
                        <span className="relative z-10 flex items-center gap-2.5">
                          <Settings className="h-[15px] w-[15px]" />
                          <span>Settings</span>
                        </span>
                        {hasAvailableUpdate && (
                          <span
                            title={`v${updater.availableVersion} ready`}
                            className="relative z-10 h-2 w-2 rounded-full bg-[var(--accent)]"
                          />
                        )}
                      </button>
                    </div>
                  </div>
                </motion.aside>
              )}
            </AnimatePresence>

            {/* Inset Rounded Main Viewport Frame */}
            <div
              className={`flex flex-1 flex-col min-w-0 min-h-0 pb-2 pr-2 ${
                sessionsDrawerOpen ? "" : "pl-2"
              }`}
            >
              <div className="flex flex-1 flex-col min-h-0 overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--bg)]">
                {/* Non-intrusive Auto-Update Banner */}
                <AnimatePresence initial={false}>
                  {showUpdateBanner && (
                    <motion.div
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: "auto", opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      transition={SPRING_SMOOTH}
                      className="shrink-0 overflow-hidden border-b border-[var(--accent)]/30 bg-[var(--accent)]/10 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-1.5">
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
                                <span className="font-mono font-medium">v{updater.availableVersion}</span>{" "}
                                is available
                              </>
                            )}
                            {updater.status === "downloading" && (
                              <>
                                Downloading{" "}
                                <span className="font-mono font-medium">v{updater.availableVersion}</span>
                                {" · "}
                                <span className="font-mono text-[var(--text-muted)]">
                                  {updater.percent !== null ? <RollingNumber value={`${updater.percent}%`} /> : ""}
                                  {updater.totalBytes
                                    ? `${updater.percent !== null ? " (" : ""}${formatBytes(updater.downloadedBytes)} / ${formatBytes(updater.totalBytes)}${updater.percent !== null ? ")" : ""}`
                                    : ` ${formatBytes(updater.downloadedBytes)}`}
                                </span>
                              </>
                            )}
                            {updater.status === "installing" && (
                              <>
                                Installing{" "}
                                <span className="font-mono font-medium">v{updater.availableVersion}</span>{" "}
                                & restarting...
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
                              <motion.div
                                className={`h-full rounded-full bg-[var(--accent)] ${
                                  updater.percent === null ? "w-1/2 animate-pulse" : ""
                                }`}
                                animate={updater.percent !== null ? { width: `${updater.percent}%` } : undefined}
                                transition={SPRING_SMOOTH}
                              />
                            </div>
                          )}

                          {updater.status === "available" && (
                            <>
                              <motion.button
                                type="button"
                                whileTap={{ scale: 0.95 }}
                                transition={SPRING_SNAPPY}
                                onClick={() => downloadAndInstallUpdate()}
                                className="inline-flex items-center gap-1 rounded-md bg-[var(--primary)] px-2.5 py-1 text-[11px] font-medium text-[var(--primary-fg)] hover:opacity-90 transition cursor-pointer"
                              >
                                Update & Restart
                              </motion.button>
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
                              <motion.button
                                type="button"
                                whileTap={{ scale: 0.95 }}
                                transition={SPRING_SNAPPY}
                                onClick={() => downloadAndInstallUpdate()}
                                className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11px] text-[var(--text)] hover:border-[var(--border-strong)] transition cursor-pointer"
                              >
                                <RefreshCw className="h-3 w-3" /> Retry
                              </motion.button>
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
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Active View with subtle spring cross-transition */}
                <main className="relative flex-1 min-h-0 overflow-hidden select-text">
                  <AnimatePresence mode="wait" initial={false}>
                    <motion.div
                      key={activeTab}
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: -4 }}
                      transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                      className="h-full w-full"
                    >
                      {activeTab === "chat" && <ChatView onRunInTerminal={handleRunInTerminal} />}
                      {activeTab === "explorer" && <ExplorerView />}
                      {activeTab === "terminal" && <TerminalView />}
                      {activeTab === "mcp" && <McpSkillsView />}
                      {activeTab === "plans" && <PlansReceiptsView />}
                      {activeTab === "byok" && <ByokView />}
                      {activeTab === "notifications" && <NotificationsView />}
                      {activeTab === "settings" && <SettingsView />}
                      {activeTab === "admin" && adminUnlocked && <AdminView />}
                    </motion.div>
                  </AnimatePresence>
                </main>

                {/* Resizable Split Terminal Dock */}
                <AnimatePresence initial={false}>
                  {terminalDockOpen && activeTab !== "terminal" && (
                    <motion.div
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: terminalDockHeight + 5, opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      transition={SPRING_SMOOTH}
                      className="flex shrink-0 flex-col overflow-hidden"
                    >
                      <div
                        className="split-handle-y"
                        data-dragging={draggingDock ? "true" : "false"}
                        onMouseDown={startDockResize}
                      />
                      <div
                        className="flex-1 min-h-0 overflow-hidden"
                        style={{ height: `${terminalDockHeight}px` }}
                      >
                        <TerminalView compact onCloseDock={() => setTerminalDockOpen(false)} />
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </div>
          </div>

          <CommandPalette />
          <BindAccountModal />
        </div>
      </LayoutGroup>
    </MotionConfig>
  );
};
