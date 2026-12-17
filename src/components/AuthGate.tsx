import React, { useEffect, useRef, useState } from "react";
import { ExternalLink, KeyRound, Laptop, Loader2, LogIn, Mail, Terminal } from "lucide-react";
import { DeviceStartResponse, ipc } from "../lib/ipc";
import { useAppStore } from "../store/appStore";
import { AnimatePresence, motion } from "motion/react";
import { OpenmiWordmark } from "./OpenmiWordmark";
import { SPRING_SMOOTH, SPRING_SNAPPY, SharedPill } from "./Motion";

export const AuthGate: React.FC = () => {
  const setAuth = useAppStore((s) => s.setAuth);
  const [mode, setMode] = useState<"device" | "email" | "signup">("device");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [deviceFlow, setDeviceFlow] = useState<DeviceStartResponse | null>(null);
  const pollRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
  }, []);

  const startDeviceLogin = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const start = await ipc.authDeviceStart(true);
      setDeviceFlow(start);
      const intervalMs = Math.max((start.interval || 5) * 1000, 3000);
      if (pollRef.current) window.clearInterval(pollRef.current);
      pollRef.current = window.setInterval(async () => {
        try {
          const poll = await ipc.authDevicePoll(start.device_code);
          if (poll.status === "approved" && poll.session?.signed_in) {
            if (pollRef.current) window.clearInterval(pollRef.current);
            setAuth(poll.session);
          } else if (poll.status === "denied" || poll.status === "expired") {
            if (pollRef.current) window.clearInterval(pollRef.current);
            setDeviceFlow(null);
            setError(`Device login ${poll.status}. Please try again.`);
          }
        } catch {
          // keep polling on transient errors
        }
      }, intervalMs);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleOAuth = async (provider: "google" | "github") => {
    setBusy(true);
    setError(null);
    setNotice(`Complete ${provider === "google" ? "Google" : "GitHub"} sign-in in your browser...`);
    try {
      const session = await ipc.authOauthPkceStart(provider);
      setAuth(session);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
      setNotice(null);
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (mode === "email") {
        const session = await ipc.authEmailLogin(email, password);
        setAuth(session);
      } else {
        const res = await ipc.authEmailSignup(email, password);
        if (res.confirmed && res.session) {
          setAuth(res.session);
        } else {
          setNotice(res.message || "Check your email to confirm your account.");
        }
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleImportCli = async () => {
    setBusy(true);
    setError(null);
    try {
      const session = await ipc.authImportCli();
      if (session.signed_in) {
        setAuth(session);
      } else {
        setError("No saved Openmi CLI credentials found in %APPDATA%\\openmi\\credentials.json.");
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="openmi-wireframe-bg relative flex h-full w-full items-center justify-center overflow-y-auto p-6">
      {/* Architectural hairline frame echoing the OpenCode splash aesthetic */}
      <div className="pointer-events-none fixed inset-6 border border-[var(--border)]/50 hidden md:block" />
      <div className="pointer-events-none fixed inset-y-6 left-16 w-px bg-[var(--border)]/35 hidden lg:block" />
      <div className="pointer-events-none fixed inset-y-6 right-16 w-px bg-[var(--border)]/35 hidden lg:block" />

      <div className="relative z-10 w-full max-w-md space-y-6">
        {/* Centered Modern Wordmark Header */}
        <div className="flex flex-col items-center text-center space-y-2.5">
          <OpenmiWordmark size="lg" />
          <p className="text-[13px] text-[var(--text-muted)]">
            The open AI coding workspace
          </p>
        </div>

        {/* Crisp Flat Matte Auth Card */}
        <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)]/95 p-6 shadow-2xl shadow-black/50 backdrop-blur-sm">
          {/* OAuth PKCE Row */}
          <div className="mb-4 grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => handleOAuth("google")}
              className="flex items-center justify-center gap-2 rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs font-medium text-[var(--text)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-elevated)] transition cursor-pointer disabled:opacity-50"
            >
              <LogIn className="h-3.5 w-3.5 text-[var(--text-muted)]" /> Google
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => handleOAuth("github")}
              className="flex items-center justify-center gap-2 rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs font-medium text-[var(--text)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-elevated)] transition cursor-pointer disabled:opacity-50"
            >
              <KeyRound className="h-3.5 w-3.5 text-[var(--text-muted)]" /> GitHub
            </button>
          </div>

          <div className="mb-4 flex items-center gap-3">
            <div className="h-px flex-1 bg-[var(--border)]" />
            <span className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-subtle)]">
              or continue with
            </span>
            <div className="h-px flex-1 bg-[var(--border)]" />
          </div>

          {/* Segmented Mode Selector */}
          <div className="mb-4 flex rounded-md border border-[var(--border)] bg-[var(--bg)] p-0.5 text-xs">
            {(
              [
                ["device", "Device Code"],
                ["email", "Email"],
                ["signup", "Sign Up"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setMode(id);
                  setError(null);
                }}
                className={`relative flex-1 rounded py-1.5 font-medium transition cursor-pointer ${
                  mode === id
                    ? "text-[var(--text)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text)]"
                }`}
              >
                {mode === id && (
                  <SharedPill
                    layoutId="auth-mode-pill"
                    className="absolute inset-0 rounded border border-[var(--border-strong)] bg-[var(--surface-elevated)]"
                  />
                )}
                <span className="relative z-10">{label}</span>
              </button>
            ))}
          </div>

          {mode === "device" ? (
            <div className="space-y-3">
              <AnimatePresence mode="wait" initial={false}>
                {deviceFlow ? (
                  <motion.div
                    key="device-code-card"
                    layoutId="auth-device-morph"
                    initial={{ opacity: 0, scale: 0.96 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.96 }}
                    transition={SPRING_SMOOTH}
                    className="rounded-md border border-[var(--border-strong)] bg-[var(--bg)] p-4 text-center"
                  >
                    <p className="text-[11px] text-[var(--text-muted)] mb-1.5">
                      Enter this code at <span className="font-mono text-[var(--text)]">openmi.space/verify</span>
                    </p>
                    <div className="font-mono text-2xl font-bold tracking-[0.2em] text-[var(--text)] select-all">
                      {deviceFlow.user_code}
                    </div>
                    <div className="mt-3 flex items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" /> Waiting for browser approval...
                    </div>
                    <button
                      type="button"
                      onClick={() => ipc.cloudOpenExternal(deviceFlow.verify_url)}
                      className="mt-3 inline-flex items-center gap-1.5 text-xs text-[var(--accent)] hover:underline cursor-pointer"
                    >
                      <ExternalLink className="h-3.5 w-3.5" /> Re-open verification page
                    </button>
                  </motion.div>
                ) : (
                  <motion.button
                    key="device-code-btn"
                    layoutId="auth-device-morph"
                    type="button"
                    whileTap={{ scale: 0.98 }}
                    transition={SPRING_SNAPPY}
                    disabled={busy}
                    onClick={startDeviceLogin}
                    className="flex w-full items-center justify-center gap-2 rounded-md bg-[var(--primary)] px-4 py-2.5 text-xs font-semibold text-[var(--primary-fg)] hover:opacity-90 transition cursor-pointer disabled:opacity-50"
                  >
                    {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Laptop className="h-3.5 w-3.5" />}
                    Sign in with Browser Device Code
                  </motion.button>
                )}
              </AnimatePresence>
            </div>
          ) : (
            <form onSubmit={handleEmailSubmit} className="space-y-3">
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">Email</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--text)] placeholder:text-[var(--text-subtle)] outline-none focus:border-[var(--border-strong)]"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">Password</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--text)] placeholder:text-[var(--text-subtle)] outline-none focus:border-[var(--border-strong)]"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="flex w-full items-center justify-center gap-2 rounded-md bg-[var(--primary)] px-4 py-2.5 text-xs font-semibold text-[var(--primary-fg)] hover:opacity-90 transition cursor-pointer disabled:opacity-50"
              >
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Mail className="h-3.5 w-3.5" />}
                {mode === "email" ? "Sign In" : "Create Account"}
              </button>
            </form>
          )}

          {error && (
            <div className="mt-4 rounded-md border border-[var(--danger)]/40 bg-[var(--danger)]/10 px-3 py-2 text-xs text-[var(--danger)]">
              {error}
            </div>
          )}
          {notice && (
            <div className="mt-4 rounded-md border border-[var(--accent)]/40 bg-[var(--accent)]/10 px-3 py-2 text-xs text-[var(--text)]">
              {notice}
            </div>
          )}

          <div className="mt-5 border-t border-[var(--border)] pt-4">
            <button
              type="button"
              disabled={busy}
              onClick={handleImportCli}
              className="flex w-full items-center justify-center gap-2 rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text)] transition cursor-pointer disabled:opacity-50"
            >
              <Terminal className="h-3.5 w-3.5" /> Import existing Openmi CLI login
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
