import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { Bot, Hand, Terminal as TerminalIcon } from "lucide-react";
import type { ControlStateLabel, ProjectInfo } from "../types";
import {
  isTauriRuntime,
  subscribePtyOutput,
  terminalResize,
  terminalWriteInput,
} from "../lib/tauri";

interface TerminalPaneProps {
  project: ProjectInfo | null;
  controlState: ControlStateLabel;
  onTakeOver: () => void;
  onReturnToAi: () => void;
  onControlStateSync: (next: ControlStateLabel) => void;
}

export function TerminalPane({
  project,
  controlState,
  onTakeOver,
  onReturnToAi,
  onControlStateSync,
}: TerminalPaneProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);

  useEffect(() => {
    const container = hostRef.current;
    if (!container) return;

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 12.5,
      lineHeight: 1.35,
      fontFamily:
        '"Cascadia Mono", "JetBrains Mono", "Consolas", ui-monospace, monospace',
      theme: {
        background: "#121212",
        foreground: "#E4E4E7",
        cursor: "#FAFAFA",
        cursorAccent: "#121212",
        selectionBackground: "#3F3F46",
        black: "#18181B",
        red: "#EF4444",
        green: "#10B981",
        yellow: "#F59E0B",
        blue: "#60A5FA",
        magenta: "#A1A1AA",
        cyan: "#22D3EE",
        white: "#FAFAFA",
        brightBlack: "#52525B",
        brightRed: "#F87171",
        brightGreen: "#34D399",
        brightYellow: "#FBBF24",
        brightBlue: "#93C5FD",
        brightMagenta: "#D4D4D8",
        brightCyan: "#67E8F9",
        brightWhite: "#FFFFFF",
      },
      scrollback: 5000,
    });

    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(container);
    fit.fit();

    termRef.current = term;
    fitRef.current = fit;

    if (!isTauriRuntime()) {
      term.writeln("\x1b[90mOpenmi ConPTY Terminal (Preview Mode)\x1b[0m");
      term.writeln(
        "\x1b[90mBound to Windows Job Object (KILL_ON_JOB_CLOSE) · PowerShell 7 (pwsh)\x1b[0m\r\n",
      );
      term.write("PS C:\\Users\\Dev\\Projects\\openmi-sample> ");
    }

    const onDataDisposable = term.onData((data) => {
      if (!isTauriRuntime()) {
        // Local echo in browser preview mode so interactive takeover can be verified
        onControlStateSync("USER_CONTROL");
        if (data === "\r") {
          term.write("\r\nPS C:\\Users\\Dev\\Projects\\openmi-sample> ");
        } else if (data === "\u007f") {
          term.write("\b \b");
        } else {
          term.write(data);
        }
        return;
      }
      terminalWriteInput(data)
        .then((nextState) => onControlStateSync(nextState))
        .catch(() => {});
    });

    let unlistenPty: (() => void) | undefined;
    subscribePtyOutput((bytes) => {
      term.write(bytes);
    }).then((unlisten) => {
      unlistenPty = unlisten;
    });

    const ro = new ResizeObserver(() => {
      try {
        fit.fit();
        if (term.cols > 0 && term.rows > 0) {
          terminalResize(term.cols, term.rows).catch(() => {});
        }
      } catch {
        // Ignore transient zero-size layout ticks
      }
    });
    ro.observe(container);

    return () => {
      ro.disconnect();
      onDataDisposable.dispose();
      unlistenPty?.();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [onControlStateSync]);

  // Clear terminal view cleanly when switching project folders
  useEffect(() => {
    const term = termRef.current;
    if (!term || !project) return;
    if (isTauriRuntime()) {
      term.reset();
    }
  }, [project?.root]);

  const isUserControl = controlState === "USER_CONTROL";

  return (
    <div className="flex h-full flex-col bg-[#121212]">
      {/* Terminal Control Header */}
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-[#27272A] bg-[#18181B] px-3">
        <div className="flex min-w-0 items-center gap-2">
          <TerminalIcon className="h-3.5 w-3.5 shrink-0 text-[#A1A1AA]" />
          <span className="truncate font-mono text-xs text-[#FAFAFA]">
            {project ? project.shell : "ConPTY"}
          </span>
          <span className="h-3 w-px bg-[#27272A]" aria-hidden="true" />
          <span
            className={`inline-flex items-center gap-1.5 rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold tracking-wide ${
              isUserControl
                ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isUserControl ? "bg-amber-400" : "bg-emerald-400"
              }`}
            />
            {controlState}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {isUserControl ? (
            <button
              type="button"
              onClick={onReturnToAi}
              className="inline-flex items-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-xs font-semibold text-emerald-200 transition-colors hover:bg-emerald-500/25"
            >
              <Bot className="h-3.5 w-3.5" />
              Return to AI
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                onTakeOver();
                termRef.current?.focus();
              }}
              disabled={!project}
              className="inline-flex items-center gap-1.5 rounded border border-[#3F3F46] bg-[#202024] px-2.5 py-1 text-xs font-medium text-[#FAFAFA] transition-colors hover:border-amber-500/50 hover:bg-amber-500/10 hover:text-amber-200 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Hand className="h-3.5 w-3.5" />
              Take Over
            </button>
          )}
        </div>
      </div>

      {/* Mid-run Takeover Banner */}
      {isUserControl && (
        <div className="flex shrink-0 items-center justify-between border-b border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200">
          <span>
            Manual control active — agent loop &amp; timeout paused. Type commands or
            Ctrl+C directly below.
          </span>
          <span className="font-mono text-[10px] text-amber-300/80">
            Session output captured for AI
          </span>
        </div>
      )}

      {/* xterm.js Canvas */}
      <div
        ref={hostRef}
        className="min-h-0 flex-1 overflow-hidden bg-[#121212]"
        aria-label="Visible ConPTY Terminal"
      />
    </div>
  );
}
