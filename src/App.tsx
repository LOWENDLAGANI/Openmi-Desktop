import React, { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import {
  Bell,
  Command,
  CreditCard,
  FolderTree,
  KeyRound,
  MessageSquare,
  PanelBottom,
  Server,
  Settings,
  Shield,
  Terminal,
} from "lucide-react";
import { ipc, isTauriRuntime } from "./lib/ipc";
import { formatTokenBalanceM } from "./lib/currency";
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

const APP_VERSION = "1.0.0";

function isVersionBelow(current: string, minimum: string): boolean {
  const a = current.split(".").map((n) => parseInt(n, 10) || 0);
  const b = minimum.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) < (b[i] || 0)) return true;
    if ((a[i] || 0) > (b[i] || 0)) return false;
  }
  return false;
}

export const App: React.FC = () => {
  const {
    auth,
    setAuth,
    activeTab,
    setActiveTab,
    terminalDockOpen,
    setTerminalDockOpen,
    setCommandPaletteOpen,
    adminUnlocked,
    registerLogoClick,
    runtimeConfig,
    setRuntimeConfig,
    credits,
    setCredits,
    workspace,
    setWorkspace,
    setModels,
    setSessions,
    setCheckpoints,
    notifications,
    setNotifications,
    activeTerminalTabId,
    addTerminalTab,
    detectedShells,
  } = useAppStore();

  const lastNotifIdRef = useRef<string | null>(null);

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
      return;
    }

    ipc.authGetSession().then(setAuth).catch(() => {});
    ipc.cloudGetConfig().then(setRuntimeConfig).catch(() => {});

    const unlistenTray = listen<string>("tray-action", (ev) => {
      if (ev.payload === "new_chat") {
        ipc.agentNewChat().catch(() => {});
        useAppStore.getState().setMessages([]);
        setActiveTab("chat");
      } else if (ev.payload === "terminal") {
        setActiveTab("terminal");
      }
    });

    const unlistenDeepLink = listen<string>("deep-link-url", () => {
      ipc.authGetSession().then(setAuth).catch(() => {});
    });

    return () => {
      unlistenTray.then((f) => f());
      unlistenDeepLink.then((f) => f());
    };
  }, [setAuth, setRuntimeConfig, setActiveTab]);

  // Load workspace, models, credits, sessions, and poll notifications every 60s when signed in
  useEffect(() => {
    if (!auth?.signed_in || !isTauriRuntime()) return;

    ipc.workspaceGetInfo().then(setWorkspace).catch(() => {});
    ipc.agentListModels().then(setModels).catch(() => {});
    ipc.agentListSessions(30).then(setSessions).catch(() => {});
    ipc.checkpointStatus().then(setCheckpoints).catch(() => {});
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
  }, [auth?.signed_in, setWorkspace, setModels, setSessions, setCheckpoints, setCredits, setNotifications]);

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

  // Mandatory desktop update gate
  if (
    runtimeConfig?.desktop_force_update &&
    isVersionBelow(APP_VERSION, runtimeConfig.min_desktop_version)
  ) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[var(--bg)] p-6">
        <div className="max-w-md rounded-2xl border border-[var(--warning)]/50 bg-[var(--surface)] p-6 text-center space-y-3">
          <h1 className="text-lg font-bold">Update Required</h1>
          <p className="text-xs text-[var(--text-muted)]">
            Openmi Desktop v{APP_VERSION} is below the minimum required version v
            {runtimeConfig.min_desktop_version}. Please download the latest release to continue.
          </p>
          <button
            type="button"
            onClick={() => ipc.cloudOpenExternal("https://www.openmi.space/download")}
            className="rounded-xl bg-[var(--primary)] px-4 py-2 text-xs font-semibold text-[var(--primary-fg)] cursor-pointer"
          >
            Download Latest Release
          </button>
        </div>
      </div>
    );
  }

  if (!auth?.signed_in) {
    return <AuthGate />;
  }

  const unreadCount = notifications.filter((n) => !n.read).length;
  const totalBalanceUnits = (credits?.pass_quota_remaining ?? 0) + (credits?.quota_wallet ?? 0);

  const navItems: { id: NavTab; label: string; icon: React.ReactNode; badge?: number }[] = [
    { id: "chat", label: "Chat Studio", icon: <MessageSquare className="h-4 w-4" /> },
    { id: "explorer", label: "Explorer", icon: <FolderTree className="h-4 w-4" /> },
    { id: "terminal", label: "Terminal", icon: <Terminal className="h-4 w-4" /> },
    { id: "mcp", label: "MCP & Skills", icon: <Server className="h-4 w-4" /> },
    { id: "plans", label: "Plans & Receipts", icon: <CreditCard className="h-4 w-4" /> },
    { id: "byok", label: "BYOK Keys", icon: <KeyRound className="h-4 w-4" /> },
    {
      id: "notifications",
      label: "Inbox",
      icon: <Bell className="h-4 w-4" />,
      badge: unreadCount > 0 ? unreadCount : undefined,
    },
    { id: "settings", label: "Settings", icon: <Settings className="h-4 w-4" /> },
    ...(adminUnlocked
      ? [{ id: "admin" as NavTab, label: "Admin", icon: <Shield className="h-4 w-4" /> }]
      : []),
  ];

  return (
    <div className="flex h-full w-full overflow-hidden bg-[var(--bg)] text-[var(--text)]">
      {/* Left Navigation Rail */}
      <aside className="flex w-52 shrink-0 flex-col border-r border-[var(--border)] bg-[var(--surface)]">
        <div className="flex items-center gap-2.5 border-b border-[var(--border)] px-3.5 py-3">
          <button
            type="button"
            onClick={() => registerLogoClick()}
            className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] font-extrabold text-sm select-none cursor-pointer"
            title="Openmi Desktop"
          >
            O
          </button>
          <div className="min-w-0">
            <div className="truncate text-xs font-bold">Openmi Desktop</div>
            <div className="truncate text-[10px] text-[var(--text-muted)]">
              {workspace?.name || "Workspace"}
            </div>
          </div>
        </div>

        <nav className="flex-1 overflow-y-auto p-2 space-y-0.5 text-xs">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`flex w-full items-center justify-between rounded-xl px-3 py-2 font-medium transition cursor-pointer ${
                activeTab === item.id
                  ? "bg-[var(--primary)]/18 text-[var(--primary)]"
                  : "text-[var(--text-muted)] hover:bg-[var(--surface-elevated)] hover:text-[var(--text)]"
              }`}
            >
              <span className="flex items-center gap-2.5">
                {item.icon}
                {item.label}
              </span>
              {item.badge !== undefined && (
                <span className="rounded-full bg-[var(--danger)] px-1.5 py-0.5 text-[10px] font-bold text-white">
                  {item.badge}
                </span>
              )}
            </button>
          ))}
        </nav>

        {/* Live 3-decimal M Token Balance card */}
        <div className="border-t border-[var(--border)] p-3 text-xs">
          <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-2.5">
            <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
              <span>Balance</span>
              <span className="uppercase font-semibold text-[var(--primary)]">
                {credits?.plan || "free"}
              </span>
            </div>
            <div className="mt-0.5 font-mono text-sm font-bold">
              {formatTokenBalanceM(totalBalanceUnits)}
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content + Optional Split Terminal Dock */}
      <div className="flex flex-1 flex-col min-w-0">
        {/* Compact Top Bar */}
        <header className="flex h-11 shrink-0 items-center justify-between border-b border-[var(--border)] bg-[var(--surface)] px-3.5 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-mono text-[11px] text-[var(--text-muted)] truncate">
              {workspace?.root || ""}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setCommandPaletteOpen(true)}
              className="flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11px] text-[var(--text-muted)] hover:border-[var(--primary)] cursor-pointer"
            >
              <Command className="h-3 w-3" /> Command Palette
              <kbd className="rounded bg-[var(--surface-elevated)] px-1 font-mono text-[10px]">
                Ctrl+K
              </kbd>
            </button>
            <button
              type="button"
              onClick={() => setTerminalDockOpen(!terminalDockOpen)}
              className={`flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] cursor-pointer ${
                terminalDockOpen
                  ? "border-[var(--primary)] bg-[var(--primary)]/15 text-[var(--primary)]"
                  : "border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)]"
              }`}
              title="Toggle Split Terminal Dock"
            >
              <PanelBottom className="h-3.5 w-3.5" /> Dock
            </button>
          </div>
        </header>

        {/* Active View */}
        <main className="flex-1 min-h-0 overflow-hidden">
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

        {/* Split Terminal Dock */}
        {terminalDockOpen && activeTab !== "terminal" && (
          <div className="h-64 shrink-0 border-t border-[var(--border)]">
            <TerminalView compact onCloseDock={() => setTerminalDockOpen(false)} />
          </div>
        )}
      </div>

      <CommandPalette />
      <BindAccountModal />
    </div>
  );
};
