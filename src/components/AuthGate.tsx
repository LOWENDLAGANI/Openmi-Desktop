import React, { useEffect, useRef, useState } from "react";
import { ExternalLink, KeyRound, Laptop, Loader2, LogIn, Mail, Terminal } from "lucide-react";
import { DeviceStartResponse, ipc } from "../lib/ipc";
import { useAppStore } from "../store/appStore";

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
    <div className="flex h-full w-full items-center justify-center bg-[var(--bg)] p-6">
      <div className="w-full max-w-md rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-7 shadow-2xl">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--primary)] text-[var(--primary-fg)] font-bold text-lg">
            O
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight">Openmi Desktop</h1>
            <p className="text-xs text-[var(--text-muted)]">
              Sign in to sync Openmi Cloud models, credits, and BYOK providers
            </p>
          </div>
        </div>

        <div className="mb-5 grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => handleOAuth("google")}
            className="flex items-center justify-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-2 text-xs font-medium hover:border-[var(--primary)] transition cursor-pointer"
          >
            <LogIn className="h-3.5 w-3.5" /> Google (PKCE)
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => handleOAuth("github")}
            className="flex items-center justify-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-elevated)] px-3 py-2 text-xs font-medium hover:border-[var(--primary)] transition cursor-pointer"
          >
            <KeyRound className="h-3.5 w-3.5" /> GitHub (PKCE)
          </button>
        </div>

        <div className="mb-4 flex rounded-lg border border-[var(--border)] bg-[var(--bg)] p-1 text-xs">
          {(
            [
              ["device", "Device Code"],
              ["email", "Email Login"],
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
              className={`flex-1 rounded-md py-1.5 font-medium transition cursor-pointer ${
                mode === id
                  ? "bg-[var(--primary)] text-[var(--primary-fg)]"
                  : "text-[var(--text-muted)] hover:text-[var(--text)]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {mode === "device" ? (
          <div className="space-y-4">
            {deviceFlow ? (
              <div className="rounded-xl border border-[var(--primary)]/40 bg-[var(--bg)] p-4 text-center">
                <p className="text-xs text-[var(--text-muted)] mb-1">
                  Enter this code at openmi.space/verify
                </p>
                <div className="font-mono text-2xl font-bold tracking-widest text-[var(--primary)] select-all">
                  {deviceFlow.user_code}
                </div>
                <div className="mt-3 flex items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Waiting for browser approval...
                </div>
                <button
                  type="button"
                  onClick={() => ipc.cloudOpenExternal(deviceFlow.verify_url)}
                  className="mt-3 inline-flex items-center gap-1.5 text-xs text-[var(--primary)] hover:underline cursor-pointer"
                >
                  <ExternalLink className="h-3.5 w-3.5" /> Re-open verification page
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={startDeviceLogin}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--primary)] px-4 py-2.5 text-sm font-semibold text-[var(--primary-fg)] hover:opacity-90 transition cursor-pointer"
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Laptop className="h-4 w-4" />}
                Sign in with Browser Device Code
              </button>
            )}
          </div>
        ) : (
          <form onSubmit={handleEmailSubmit} className="space-y-3">
            <div>
              <label className="mb-1 block text-xs text-[var(--text-muted)]">Email</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm outline-none focus:border-[var(--primary)]"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-[var(--text-muted)]">Password</label>
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm outline-none focus:border-[var(--primary)]"
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--primary)] px-4 py-2.5 text-sm font-semibold text-[var(--primary-fg)] hover:opacity-90 transition cursor-pointer"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
              {mode === "email" ? "Sign In" : "Create Account"}
            </button>
          </form>
        )}

        {error && (
          <div className="mt-4 rounded-lg border border-[var(--danger)]/40 bg-[var(--danger)]/10 px-3 py-2 text-xs text-[var(--danger)]">
            {error}
          </div>
        )}
        {notice && (
          <div className="mt-4 rounded-lg border border-[var(--primary)]/40 bg-[var(--primary)]/10 px-3 py-2 text-xs text-[var(--text)]">
            {notice}
          </div>
        )}

        <div className="mt-5 border-t border-[var(--border)] pt-4">
          <button
            type="button"
            disabled={busy}
            onClick={handleImportCli}
            className="flex w-full items-center justify-center gap-2 rounded-lg border border-[var(--border)] px-3 py-2 text-xs text-[var(--text-muted)] hover:border-[var(--primary)] hover:text-[var(--text)] transition cursor-pointer"
          >
            <Terminal className="h-3.5 w-3.5" /> Import existing Openmi CLI login
          </button>
        </div>
      </div>
    </div>
  );
};
