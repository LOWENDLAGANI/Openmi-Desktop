import { useState, type FormEvent } from "react";
import { HardDrive, Lock, ShieldCheck } from "lucide-react";
import { getSupabaseClient, isSupabaseConfigured } from "../lib/supabase";

interface AuthGateProps {
  onEnterPreviewMode?: () => void;
}

export function AuthGate({ onEnterPreviewMode }: AuthGateProps) {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setInfo(null);

    const supabase = getSupabaseClient();
    if (!supabase) {
      setError(
        "Supabase URL and anon key are not configured in this build (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY).",
      );
      return;
    }

    setBusy(true);
    try {
      if (mode === "signin") {
        const { error: signInErr } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });
        if (signInErr) setError(signInErr.message);
      } else {
        const { error: signUpErr } = await supabase.auth.signUp({
          email: email.trim(),
          password,
        });
        if (signUpErr) {
          setError(signUpErr.message);
        } else {
          setInfo(
            "Account created. Check your email if confirmation is enabled, or sign in now.",
          );
          setMode("signin");
        }
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex h-full w-full items-center justify-center bg-[#121212] p-6">
      <div className="w-full max-w-[400px] rounded-md border border-[#27272A] bg-[#18181B] p-6">
        <div className="mb-5 flex items-center gap-2.5">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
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
          <div>
            <h1 className="text-sm font-semibold text-[#FAFAFA]">Openmi Desktop</h1>
            <p className="text-xs text-[#A1A1AA]">
              Local-first coding workbench for Windows
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div>
            <label
              htmlFor="openmi-email"
              className="mb-1 block text-xs font-medium text-[#A1A1AA]"
            >
              Email
            </label>
            <input
              id="openmi-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@domain.com"
              className="w-full rounded border border-[#27272A] bg-[#121212] px-3 py-2 text-xs text-[#FAFAFA] placeholder-[#52525B] focus:border-[#52525B] focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="openmi-password"
              className="mb-1 block text-xs font-medium text-[#A1A1AA]"
            >
              Password
            </label>
            <input
              id="openmi-password"
              type="password"
              required
              minLength={6}
              autoComplete={mode === "signin" ? "current-password" : "new-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full rounded border border-[#27272A] bg-[#121212] px-3 py-2 text-xs text-[#FAFAFA] placeholder-[#52525B] focus:border-[#52525B] focus:outline-none"
            />
          </div>

          {error && (
            <div className="rounded border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
              {error}
            </div>
          )}

          {info && (
            <div className="rounded border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
              {info}
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full rounded bg-[#FAFAFA] px-3 py-2 text-xs font-semibold text-[#121212] transition-colors hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy
              ? "Working..."
              : mode === "signin"
                ? "Sign In"
                : "Create Account"}
          </button>
        </form>

        <div className="mt-3 flex items-center justify-between text-xs text-[#A1A1AA]">
          <span>
            {mode === "signin" ? "No account yet?" : "Already have an account?"}
          </span>
          <button
            type="button"
            onClick={() => {
              setMode(mode === "signin" ? "signup" : "signin");
              setError(null);
              setInfo(null);
            }}
            className="font-medium text-[#FAFAFA] underline underline-offset-2 hover:text-zinc-300"
          >
            {mode === "signin" ? "Create account" : "Sign in"}
          </button>
        </div>

        {!isSupabaseConfigured && onEnterPreviewMode && (
          <button
            type="button"
            onClick={onEnterPreviewMode}
            className="mt-4 w-full rounded border border-[#27272A] bg-[#121212] px-3 py-2 text-xs font-medium text-[#A1A1AA] transition-colors hover:border-[#3F3F46] hover:text-[#FAFAFA]"
          >
            Open Local Workbench Preview
          </button>
        )}

        <div className="mt-5 space-y-2 border-t border-[#27272A] pt-4 text-[11px] text-[#71717A]">
          <div className="flex items-start gap-2">
            <HardDrive className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#A1A1AA]" />
            <span>
              Project files, diffs, terminal sessions, and Undo checkpoints stay 100%
              on your PC under <code className="text-[#A1A1AA]">%LOCALAPPDATA%\Openmi\</code>.
            </span>
          </div>
          <div className="flex items-start gap-2">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#A1A1AA]" />
            <span>
              No API keys required. Every turn costs 3 Credits with server-managed
              hourly passes (Free: 6/day, Paid: 16/day).
            </span>
          </div>
          <div className="flex items-start gap-2">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#A1A1AA]" />
            <span>Zero GitHub login required — open any local folder.</span>
          </div>
        </div>
      </div>
    </div>
  );
}
