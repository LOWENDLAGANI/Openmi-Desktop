import React, { useState } from "react";
import { Link2, X } from "lucide-react";
import { ipc } from "../lib/ipc";
import { useAppStore } from "../store/appStore";

export const BindAccountModal: React.FC = () => {
  const { bindAccountOpen, setBindAccountOpen, setAuth } = useAppStore();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  if (!bindAccountOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const updated = await ipc.authBindAccount(email, password);
      setAuth(updated);
      setMsg("Account email & password bound successfully.");
      setEmail("");
      setPassword("");
    } catch (err) {
      setMsg(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-[2px]"
      onClick={() => setBindAccountOpen(false)}
    >
      <div
        className="w-full max-w-sm rounded-lg border border-[var(--border-strong)] bg-[var(--surface)] p-5 shadow-2xl text-xs"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text)]">
            <Link2 className="h-4 w-4 text-[var(--text-muted)]" /> Bind Email & Password
          </div>
          <button
            type="button"
            onClick={() => setBindAccountOpen(false)}
            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="mb-3.5 text-[var(--text-muted)] leading-relaxed">
          Link an email and password to your Openmi Cloud account so you can sign in on any device.
        </p>
        <form onSubmit={handleSubmit} className="space-y-3">
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            className="w-full rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[var(--text)] placeholder:text-[var(--text-subtle)] outline-none focus:border-[var(--border-strong)]"
          />
          <input
            type="password"
            required
            minLength={6}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="New password (min 6 chars)"
            className="w-full rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[var(--text)] placeholder:text-[var(--text-subtle)] outline-none focus:border-[var(--border-strong)]"
          />
          {msg && <p className="text-[var(--accent)]">{msg}</p>}
          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-md bg-[var(--primary)] py-2 font-medium text-[var(--primary-fg)] hover:opacity-90 transition cursor-pointer disabled:opacity-50"
          >
            {busy ? "Binding..." : "Bind Account"}
          </button>
        </form>
      </div>
    </div>
  );
};
