import { useEffect, useState } from "react";
import {
  Clock,
  Coins,
  FolderOpen,
  GitBranch,
  LogOut,
  Plus,
  RefreshCw,
} from "lucide-react";
import type { CreditStatus, ProjectInfo } from "../types";

interface TopBarProps {
  project: ProjectInfo | null;
  creditStatus: CreditStatus | null;
  userEmail: string | null;
  isRunning: boolean;
  onOpenFolder: () => void;
  onNewChat: () => void;
  onRefreshCredits: () => void;
  onSignOut: () => void;
}

function formatCountdown(targetIso: string, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.parse(targetIso) - nowMs) / 1000));
  if (Number.isNaN(diffSec)) return "--:--";
  if (diffSec === 0) return "Ready";
  const hrs = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

export function TopBar({
  project,
  creditStatus,
  userEmail,
  isRunning,
  onOpenFolder,
  onNewChat,
  onRefreshCredits,
  onSignOut,
}: TopBarProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const isPaid = creditStatus?.tier === "paid";
  const countdown = creditStatus
    ? formatCountdown(creditStatus.next_grant_at, nowMs)
    : "--:--";

  return (
    <header className="flex h-11 shrink-0 items-center justify-between border-b border-[#27272A] bg-[#18181B] px-3 select-none">
      {/* Left: Openmi wordmark + local project folder switcher */}
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="flex items-center gap-2 pr-1">
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
            className="shrink-0"
          >
            <rect
              x="1"
              y="1"
              width="22"
              height="22"
              rx="4"
              fill="#121212"
              stroke="#3F3F46"
              strokeWidth="1.25"
            />
            <circle cx="12" cy="12" r="5.5" stroke="#FAFAFA" strokeWidth="2.2" />
          </svg>
          <span className="text-[13px] font-semibold tracking-tight text-[#FAFAFA]">
            Openmi
          </span>
        </div>

        <span className="h-4 w-px bg-[#27272A]" aria-hidden="true" />

        <button
          type="button"
          onClick={onOpenFolder}
          title={project?.root ?? "Open a local project folder"}
          className="flex max-w-[320px] items-center gap-1.5 rounded border border-[#27272A] bg-[#121212] px-2.5 py-1 text-xs text-[#FAFAFA] transition-colors hover:border-[#3F3F46] hover:bg-[#1F1F23] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zinc-400"
        >
          <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[#A1A1AA]" />
          <span className="truncate font-medium">
            {project ? project.name : "Open Folder"}
          </span>
          {project && (
            <span className="ml-1 inline-flex shrink-0 items-center gap-1 rounded bg-[#18181B] px-1.5 py-0.5 text-[10px] font-medium text-[#A1A1AA]">
              {project.is_git ? (
                <>
                  <GitBranch className="h-2.5 w-2.5 text-emerald-400" />
                  Git
                </>
              ) : (
                "Local"
              )}
            </span>
          )}
        </button>

        {project && (
          <button
            type="button"
            onClick={onNewChat}
            disabled={isRunning}
            className="inline-flex items-center gap-1 rounded border border-[#27272A] bg-transparent px-2 py-1 text-xs text-[#A1A1AA] transition-colors hover:border-[#3F3F46] hover:bg-[#1F1F23] hover:text-[#FAFAFA] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" />
            New Chat
          </button>
        )}
      </div>

      {/* Right: Credit balance, tier badge, next hourly grant countdown, account */}
      <div className="flex items-center gap-2">
        {creditStatus && (
          <div className="flex items-center gap-2 rounded border border-[#27272A] bg-[#121212] px-2.5 py-1 text-xs">
            <span className="inline-flex items-center gap-1.5 font-medium text-[#FAFAFA] tabular-nums">
              <Coins className="h-3.5 w-3.5 text-zinc-300" />
              {creditStatus.credit_balance}{" "}
              {creditStatus.credit_balance === 1 ? "Credit" : "Credits"}
            </span>

            <span className="h-3 w-px bg-[#27272A]" aria-hidden="true" />

            <span
              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold tracking-wide uppercase tabular-nums ${
                isPaid
                  ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                  : "bg-zinc-800 text-zinc-300 border border-zinc-700"
              }`}
            >
              {isPaid ? "Paid · 16/day" : "Free · 6/day"}
            </span>

            <span className="h-3 w-px bg-[#27272A]" aria-hidden="true" />

            <span
              className="inline-flex items-center gap-1 text-[11px] text-[#A1A1AA] tabular-nums"
              title={`Granted today: ${creditStatus.daily_granted}/${creditStatus.daily_allowance} Credits`}
            >
              <Clock className="h-3 w-3 text-[#71717A]" />
              {countdown === "Ready" ? (
                <button
                  type="button"
                  onClick={onRefreshCredits}
                  className="text-emerald-400 underline underline-offset-2 hover:text-emerald-300"
                >
                  Claim grant
                </button>
              ) : (
                <>Next grant in {countdown}</>
              )}
            </span>

            <button
              type="button"
              onClick={onRefreshCredits}
              title="Refresh Credit balance"
              className="ml-0.5 rounded p-0.5 text-[#71717A] transition-colors hover:bg-[#1F1F23] hover:text-[#FAFAFA]"
            >
              <RefreshCw className="h-3 w-3" />
            </button>
          </div>
        )}

        {userEmail && (
          <div className="flex items-center gap-1.5 pl-1">
            <span
              className="hidden max-w-[160px] truncate text-xs text-[#71717A] xl:inline"
              title={userEmail}
            >
              {userEmail}
            </span>
            <button
              type="button"
              onClick={onSignOut}
              title="Sign out"
              className="inline-flex items-center gap-1 rounded border border-[#27272A] px-2 py-1 text-xs text-[#A1A1AA] transition-colors hover:border-[#3F3F46] hover:bg-[#1F1F23] hover:text-[#FAFAFA]"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
