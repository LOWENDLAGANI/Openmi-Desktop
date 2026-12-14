import React, { useEffect, useState } from "react";
import { Search } from "lucide-react";
import { NavTab, useAppStore } from "../store/appStore";
import { ipc } from "../lib/ipc";

interface CommandItem {
  id: string;
  label: string;
  hint: string;
  run: () => void;
}

export const CommandPalette: React.FC = () => {
  const {
    commandPaletteOpen,
    setCommandPaletteOpen,
    setActiveTab,
    terminalDockOpen,
    setTerminalDockOpen,
    checkpointDrawerOpen,
    setCheckpointDrawerOpen,
    setMessages,
    setTodos,
    adminUnlocked,
  } = useAppStore();

  const [query, setQuery] = useState("");

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandPaletteOpen(!useAppStore.getState().commandPaletteOpen);
      } else if (e.key === "Escape" && useAppStore.getState().commandPaletteOpen) {
        setCommandPaletteOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setCommandPaletteOpen]);

  if (!commandPaletteOpen) return null;

  const nav = (tab: NavTab) => {
    setActiveTab(tab);
    setCommandPaletteOpen(false);
  };

  const commands: CommandItem[] = [
    { id: "chat", label: "Go to Chat Studio", hint: "Agent", run: () => nav("chat") },
    { id: "explorer", label: "Go to File Explorer & Editor", hint: "Files", run: () => nav("explorer") },
    { id: "terminal", label: "Go to Multi-Tab Terminal", hint: "ConPTY", run: () => nav("terminal") },
    { id: "mcp", label: "Go to MCP & Skills Manager", hint: "Config", run: () => nav("mcp") },
    { id: "plans", label: "Go to Plans & Receipts", hint: "Billing", run: () => nav("plans") },
    { id: "byok", label: "Go to BYOK Providers", hint: "API Keys", run: () => nav("byok") },
    { id: "notifications", label: "Go to Notifications Inbox", hint: "Alerts", run: () => nav("notifications") },
    { id: "settings", label: "Go to Themes & Settings", hint: "OKLCH", run: () => nav("settings") },
    ...(adminUnlocked
      ? [{ id: "admin", label: "Go to Hidden Admin Panel", hint: "Admin", run: () => nav("admin") }]
      : []),
    {
      id: "new-chat",
      label: "Start New Chat",
      hint: "Action",
      run: () => {
        ipc.agentNewChat().catch(() => {});
        setMessages([]);
        setTodos([]);
        nav("chat");
      },
    },
    {
      id: "toggle-dock",
      label: terminalDockOpen ? "Close Split Terminal Dock" : "Open Split Terminal Dock",
      hint: "View",
      run: () => {
        setTerminalDockOpen(!terminalDockOpen);
        setCommandPaletteOpen(false);
      },
    },
    {
      id: "toggle-diff",
      label: checkpointDrawerOpen ? "Hide Checkpoint Diff Drawer" : "Show Checkpoint Diff Drawer",
      hint: "Undo",
      run: () => {
        setCheckpointDrawerOpen(!checkpointDrawerOpen);
        setCommandPaletteOpen(false);
      },
    },
  ];

  const q = query.trim().toLowerCase();
  const filtered = commands.filter(
    (c) => !q || c.label.toLowerCase().includes(q) || c.hint.toLowerCase().includes(q),
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 pt-20 p-4"
      onClick={() => setCommandPaletteOpen(false)}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-[var(--border)] px-3.5 py-2.5">
          <Search className="h-4 w-4 text-[var(--text-muted)]" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Type a command or destination..."
            className="flex-1 bg-transparent text-sm outline-none"
          />
          <kbd className="rounded border border-[var(--border)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
            ESC
          </kbd>
        </div>
        <div className="max-h-72 overflow-y-auto p-1.5">
          {filtered.map((cmd) => (
            <button
              key={cmd.id}
              type="button"
              onClick={cmd.run}
              className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs hover:bg-[var(--primary)]/15 cursor-pointer"
            >
              <span>{cmd.label}</span>
              <span className="rounded bg-[var(--surface-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                {cmd.hint}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
