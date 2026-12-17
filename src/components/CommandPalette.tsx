import React, { useEffect, useState } from "react";
import { Search } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { NavTab, useAppStore } from "../store/appStore";
import { ipc } from "../lib/ipc";
import { SPRING_SNAPPY, SharedPill } from "./Motion";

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
    sessionsDrawerOpen,
    setSessionsDrawerOpen,
    planMode,
    setPlanMode,
    setMessages,
    setTodos,
    setCheckpoints,
    setActiveSession,
    adminUnlocked,
  } = useAppStore();

  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);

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

  useEffect(() => {
    if (!commandPaletteOpen) {
      setQuery("");
      setSelectedIndex(0);
    }
  }, [commandPaletteOpen]);

  const nav = (tab: NavTab) => {
    setActiveTab(tab);
    setCommandPaletteOpen(false);
  };

  const commands: CommandItem[] = [
    {
      id: "new-chat",
      label: "New Session",
      hint: "Action",
      run: () => {
        ipc.agentNewChat().catch(() => {});
        setMessages([]);
        setTodos([]);
        setCheckpoints({ count: 0, latest_files: [], diff: "" });
        setActiveSession(null, "New session");
        nav("chat");
      },
    },
    {
      id: "toggle-plan",
      label: planMode ? "Switch to Build Mode" : "Switch to Plan Mode",
      hint: "Mode",
      run: () => {
        setPlanMode(!planMode);
        setCommandPaletteOpen(false);
      },
    },
    {
      id: "toggle-diff",
      label: checkpointDrawerOpen ? "Hide Review Split Pane" : "Show Review Split Pane",
      hint: "View",
      run: () => {
        setCheckpointDrawerOpen(!checkpointDrawerOpen);
        setCommandPaletteOpen(false);
      },
    },
    {
      id: "toggle-sessions",
      label: sessionsDrawerOpen ? "Hide Sessions Sidebar" : "Show Sessions Sidebar",
      hint: "View",
      run: () => {
        setSessionsDrawerOpen(!sessionsDrawerOpen);
        setCommandPaletteOpen(false);
      },
    },
    {
      id: "toggle-dock",
      label: terminalDockOpen ? "Close Terminal Dock" : "Open Terminal Dock",
      hint: "View",
      run: () => {
        setTerminalDockOpen(!terminalDockOpen);
        setCommandPaletteOpen(false);
      },
    },
    { id: "chat", label: "Go to Workspace Chat", hint: "Agent", run: () => nav("chat") },
    { id: "explorer", label: "Go to File Explorer & Editor", hint: "Files", run: () => nav("explorer") },
    { id: "terminal", label: "Go to Multi-Tab Terminal", hint: "ConPTY", run: () => nav("terminal") },
    { id: "mcp", label: "Go to MCP & Skills", hint: "Config", run: () => nav("mcp") },
    { id: "plans", label: "Go to Plans & Receipts", hint: "Billing", run: () => nav("plans") },
    { id: "byok", label: "Go to BYOK Providers", hint: "Keys", run: () => nav("byok") },
    { id: "notifications", label: "Go to Inbox", hint: "Alerts", run: () => nav("notifications") },
    { id: "settings", label: "Go to Themes & Settings", hint: "Prefs", run: () => nav("settings") },
    ...(adminUnlocked
      ? [{ id: "admin", label: "Go to Admin Panel", hint: "Admin", run: () => nav("admin") }]
      : []),
  ];

  const q = query.trim().toLowerCase();
  const filtered = commands.filter(
    (c) => !q || c.label.toLowerCase().includes(q) || c.hint.toLowerCase().includes(q),
  );

  const safeIndex = Math.min(selectedIndex, Math.max(0, filtered.length - 1));

  return (
    <AnimatePresence>
      {commandPaletteOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 pt-20 p-4 backdrop-blur-[2px]"
          onClick={() => setCommandPaletteOpen(false)}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.94, y: -12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: -8 }}
            transition={SPRING_SNAPPY}
            className="w-full max-w-lg overflow-hidden rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] shadow-2xl shadow-black/60"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2.5 border-b border-[var(--border)] px-3.5 py-2.5">
              <Search className="h-4 w-4 text-[var(--text-muted)]" />
              <input
                autoFocus
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setSelectedIndex(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setSelectedIndex((i) => Math.min(filtered.length - 1, i + 1));
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setSelectedIndex((i) => Math.max(0, i - 1));
                  } else if (e.key === "Enter" && filtered[safeIndex]) {
                    e.preventDefault();
                    filtered[safeIndex].run();
                  }
                }}
                placeholder="Type a command or destination..."
                className="flex-1 bg-transparent text-xs text-[var(--text)] placeholder:text-[var(--text-subtle)] outline-none"
              />
              <kbd className="rounded border border-[var(--border)] bg-[var(--bg)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                ESC
              </kbd>
            </div>

            <div className="max-h-72 overflow-y-auto p-1">
              {filtered.length === 0 ? (
                <div className="py-6 text-center text-xs text-[var(--text-subtle)]">
                  No matching commands
                </div>
              ) : (
                filtered.map((cmd, idx) => (
                  <button
                    key={cmd.id}
                    type="button"
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={cmd.run}
                    className={`relative flex w-full items-center justify-between rounded-md px-3 py-2 text-left text-xs transition cursor-pointer ${
                      idx === safeIndex
                        ? "text-[var(--text)]"
                        : "text-[var(--text-muted)] hover:text-[var(--text)]"
                    }`}
                  >
                    {idx === safeIndex && (
                      <SharedPill
                        layoutId="cmd-palette-active"
                        className="absolute inset-0 rounded-md bg-[var(--surface-elevated)]"
                      />
                    )}
                    <span className="relative z-10">{cmd.label}</span>
                    <span className="relative z-10 rounded border border-[var(--border)] bg-[var(--bg)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-subtle)]">
                      {cmd.hint}
                    </span>
                  </button>
                ))
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
