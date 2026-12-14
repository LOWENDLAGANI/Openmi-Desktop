import React, { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import { Minus, Plus, Terminal as TermIcon, X } from "lucide-react";
import { ipc, isTauriRuntime } from "../lib/ipc";
import { useAppStore } from "../store/appStore";

interface TerminalViewProps {
  compact?: boolean;
  onCloseDock?: () => void;
}

export const TerminalView: React.FC<TerminalViewProps> = ({ compact, onCloseDock }) => {
  const {
    detectedShells,
    setDetectedShells,
    terminalTabs,
    activeTerminalTabId,
    addTerminalTab,
    removeTerminalTab,
    markTerminalExited,
    setActiveTerminalTabId,
    terminalFontSize,
    updatePrefs,
  } = useAppStore();

  const [selectedShell, setSelectedShell] = useState<string>("");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const xtermsRef = useRef<Map<string, { term: Terminal; fit: FitAddon }>>(new Map());
  const buffersRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    if (!isTauriRuntime()) return;
    ipc
      .terminalDetectShells()
      .then((shells) => {
        setDetectedShells(shells);
        if (shells[0]) setSelectedShell(shells[0].id);
      })
      .catch(() => {});
  }, [setDetectedShells]);

  // Listen to backend PTY output & exit events
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const unlistenOut = listen<{ tab_id: string; data: string }>("terminal-output", (ev) => {
      const { tab_id, data } = ev.payload;
      const existing = xtermsRef.current.get(tab_id);
      if (existing) {
        existing.term.write(data);
      } else {
        buffersRef.current.set(tab_id, (buffersRef.current.get(tab_id) || "") + data);
      }
    });
    const unlistenExit = listen<{ tab_id: string }>("terminal-exit", (ev) => {
      markTerminalExited(ev.payload.tab_id);
    });
    return () => {
      unlistenOut.then((fn) => fn());
      unlistenExit.then((fn) => fn());
    };
  }, [markTerminalExited]);

  const spawnTab = async (shellOverride?: string) => {
    const shellId = shellOverride || selectedShell || detectedShells[0]?.id;
    const shellLabel =
      detectedShells.find((s) => s.id === shellId)?.label || shellId || "Terminal";
    try {
      const id = await ipc.terminalCreate(shellId, 110, compact ? 14 : 28);
      addTerminalTab({ id, label: shellLabel, shellId: shellId || "default", exited: false });
    } catch {
      // ignore if outside Tauri
    }
  };

  // Mount active xterm instance into container
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !activeTerminalTabId) return;

    el.innerHTML = "";
    let entry = xtermsRef.current.get(activeTerminalTabId);
    if (!entry) {
      const term = new Terminal({
        fontSize: terminalFontSize,
        fontFamily: '"JetBrains Mono", "Cascadia Code", Consolas, monospace',
        cursorBlink: true,
        theme: {
          background: "#0b0b10",
          foreground: "#e7e4f0",
          cursor: "#8083ff",
        },
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.loadAddon(new WebLinksAddon());
      const tabId = activeTerminalTabId;
      term.onData((data) => {
        ipc.terminalWrite(tabId, data).catch(() => {});
      });
      entry = { term, fit };
      xtermsRef.current.set(tabId, entry);
      term.open(el);
      const buffered = buffersRef.current.get(tabId);
      if (buffered) {
        term.write(buffered);
        buffersRef.current.delete(tabId);
      }
    } else {
      entry.term.open(el);
    }

    const activeEntry = entry;
    const doFit = () => {
      try {
        activeEntry.fit.fit();
        ipc
          .terminalResize(activeTerminalTabId, activeEntry.term.cols, activeEntry.term.rows)
          .catch(() => {});
      } catch {
        // ignore resize before layout
      }
    };
    doFit();
    const ro = new ResizeObserver(doFit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [activeTerminalTabId, terminalFontSize]);

  // Update font size on all open terminals
  useEffect(() => {
    xtermsRef.current.forEach(({ term, fit }) => {
      term.options.fontSize = terminalFontSize;
      try {
        fit.fit();
      } catch {
        // ignore
      }
    });
  }, [terminalFontSize]);

  const closeTab = async (id: string) => {
    await ipc.terminalClose(id).catch(() => {});
    const inst = xtermsRef.current.get(id);
    inst?.term.dispose();
    xtermsRef.current.delete(id);
    removeTerminalTab(id);
  };

  return (
    <div className="flex h-full w-full flex-col bg-[#0b0b10]">
      {/* Tab bar + shell selector + font zoom */}
      <div className="flex items-center gap-1.5 border-b border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-xs">
        <div className="flex flex-1 items-center gap-1 overflow-x-auto">
          {terminalTabs.map((tab) => (
            <div
              key={tab.id}
              onClick={() => setActiveTerminalTabId(tab.id)}
              className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 cursor-pointer border ${
                activeTerminalTabId === tab.id
                  ? "border-[var(--primary)] bg-[var(--primary)]/15 text-[var(--text)]"
                  : "border-transparent text-[var(--text-muted)] hover:bg-[var(--surface-elevated)]"
              }`}
            >
              <TermIcon className="h-3 w-3" />
              <span className="truncate max-w-[120px]">
                {tab.label}
                {tab.exited ? " (exited)" : ""}
              </span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(tab.id);
                }}
                className="rounded p-0.5 hover:text-[var(--danger)]"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>

        <select
          value={selectedShell}
          onChange={(e) => setSelectedShell(e.target.value)}
          className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-xs outline-none"
        >
          {detectedShells.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>

        <button
          type="button"
          onClick={() => spawnTab()}
          className="flex items-center gap-1 rounded-lg bg-[var(--primary)] px-2.5 py-1 font-medium text-[var(--primary-fg)] cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5" /> New Tab
        </button>

        <div className="flex items-center rounded-lg border border-[var(--border)] bg-[var(--bg)]">
          <button
            type="button"
            onClick={() => updatePrefs({ terminalFontSize: Math.max(10, terminalFontSize - 1) })}
            className="p-1 hover:text-[var(--primary)] cursor-pointer"
            title="Zoom out"
          >
            <Minus className="h-3 w-3" />
          </button>
          <span className="px-1.5 text-[10px] font-mono">{terminalFontSize}px</span>
          <button
            type="button"
            onClick={() => updatePrefs({ terminalFontSize: Math.min(22, terminalFontSize + 1) })}
            className="p-1 hover:text-[var(--primary)] cursor-pointer"
            title="Zoom in"
          >
            <Plus className="h-3 w-3" />
          </button>
        </div>

        {compact && onCloseDock && (
          <button
            type="button"
            onClick={onCloseDock}
            className="rounded p-1 text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
            title="Hide terminal dock"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {/* Terminal viewport */}
      {terminalTabs.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
          <TermIcon className="h-6 w-6 opacity-60" />
          <p>No active terminal tabs.</p>
          <button
            type="button"
            onClick={() => spawnTab()}
            className="rounded-lg bg-[var(--primary)] px-3 py-1.5 font-semibold text-[var(--primary-fg)] cursor-pointer"
          >
            Launch {detectedShells[0]?.label || "Terminal"}
          </button>
        </div>
      ) : (
        <div ref={containerRef} className="flex-1 w-full overflow-hidden p-1.5" />
      )}
    </div>
  );
};
