import React, { useState } from "react";
import { RefreshCw, Shield } from "lucide-react";
import { ipc } from "../lib/ipc";

type AdminTab = "dashboard" | "users" | "notify" | "plans" | "ai" | "system";

const ADMIN_TABS: { id: AdminTab; label: string }[] = [
  { id: "dashboard", label: "Dashboard" },
  { id: "users", label: "Users" },
  { id: "notify", label: "Notify" },
  { id: "plans", label: "Plans" },
  { id: "ai", label: "AI & Models" },
  { id: "system", label: "System" },
];

export const AdminView: React.FC = () => {
  const [tab, setTab] = useState<AdminTab>("dashboard");
  const [passphrase, setPassphrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [output, setOutput] = useState<string>("");

  const [notifyTitle, setNotifyTitle] = useState("");
  const [notifyBody, setNotifyBody] = useState("");
  const [minDesktopVersion, setMinDesktopVersion] = useState("1.0.0");
  const [desktopForceUpdate, setDesktopForceUpdate] = useState(false);

  const callAdmin = async (action: string, extra: Record<string, unknown> = {}) => {
    setBusy(true);
    try {
      const headers: Record<string, string> = {};
      if (passphrase.trim()) headers["x-admin-passphrase"] = passphrase.trim();
      const res = await ipc.cloudFunctionCall(
        "mobile-admin",
        "POST",
        { action, ...extra },
        headers,
      );
      setOutput(JSON.stringify(res, null, 2));
    } catch (e) {
      setOutput(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--bg)] p-6 space-y-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold tracking-tight flex items-center gap-2 text-[var(--text)]">
            <Shield className="h-4 w-4 text-[var(--text-muted)]" /> Admin Panel (Openmi Cloud)
          </h2>
          <p className="mt-0.5 text-[var(--text-muted)]">
            Unlocked via 10 logo clicks · Connected to{" "}
            <span className="font-mono text-[var(--text)]">mobile-admin</span> Edge Function
          </p>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="password"
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            placeholder="Admin passphrase (optional)"
            className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[var(--text)] placeholder:text-[var(--text-subtle)] outline-none focus:border-[var(--border-strong)]"
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => callAdmin("overview")}
            className="inline-flex items-center gap-1.5 rounded-md bg-[var(--primary)] px-3 py-1.5 font-medium text-[var(--primary-fg)] hover:opacity-90 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} /> Sync
          </button>
        </div>
      </div>

      {/* 6 Admin Tabs */}
      <div className="flex flex-wrap gap-1 border-b border-[var(--border)] pb-2.5">
        {ADMIN_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`rounded-md border px-3 py-1.5 font-medium transition cursor-pointer ${
              tab === t.id
                ? "border-[var(--border-strong)] bg-[var(--surface-elevated)] text-[var(--text)]"
                : "border-transparent text-[var(--text-muted)] hover:bg-[var(--surface)] hover:text-[var(--text)]"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Per-tab controls */}
      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
        {tab === "dashboard" && (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => callAdmin("overview")}
              className="rounded-md bg-[var(--primary)] px-3 py-1.5 font-medium text-[var(--primary-fg)] hover:opacity-90 cursor-pointer"
            >
              Load Live Metrics
            </button>
            <button
              type="button"
              onClick={() => callAdmin("list_payments")}
              className="rounded-md border border-[var(--border-strong)] bg-[var(--bg)] px-3 py-1.5 text-[var(--text)] hover:bg-[var(--surface-hover)] cursor-pointer"
            >
              Pending Payments
            </button>
          </div>
        )}
        {tab === "users" && (
          <button
            type="button"
            onClick={() => callAdmin("list_users")}
            className="rounded-md bg-[var(--primary)] px-3 py-1.5 font-medium text-[var(--primary-fg)] cursor-pointer"
          >
            Load Users
          </button>
        )}
        {tab === "notify" && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            <input
              value={notifyTitle}
              onChange={(e) => setNotifyTitle(e.target.value)}
              placeholder="Announcement Title"
              className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[var(--text)] placeholder:text-[var(--text-subtle)] outline-none focus:border-[var(--border-strong)]"
            />
            <input
              value={notifyBody}
              onChange={(e) => setNotifyBody(e.target.value)}
              placeholder="Message body..."
              className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[var(--text)] placeholder:text-[var(--text-subtle)] outline-none focus:border-[var(--border-strong)]"
            />
            <button
              type="button"
              onClick={() =>
                callAdmin("broadcast_notification", { title: notifyTitle, body: notifyBody })
              }
              className="rounded-md bg-[var(--primary)] px-3 py-1.5 font-medium text-[var(--primary-fg)] cursor-pointer"
            >
              Send Broadcast
            </button>
          </div>
        )}
        {tab === "plans" && (
          <button
            type="button"
            onClick={() => callAdmin("list_plans")}
            className="rounded-md bg-[var(--primary)] px-3 py-1.5 font-medium text-[var(--primary-fg)] cursor-pointer"
          >
            Load Plans & Promo Codes
          </button>
        )}
        {tab === "ai" && (
          <button
            type="button"
            onClick={() => callAdmin("list_models")}
            className="rounded-md bg-[var(--primary)] px-3 py-1.5 font-medium text-[var(--primary-fg)] cursor-pointer"
          >
            Load AI Models & Weights
          </button>
        )}
        {tab === "system" && (
          <div className="flex flex-wrap items-center gap-3">
            <input
              value={minDesktopVersion}
              onChange={(e) => setMinDesktopVersion(e.target.value)}
              placeholder="Min Desktop Version (e.g. 1.0.0)"
              className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 font-mono text-[var(--text)] outline-none focus:border-[var(--border-strong)]"
            />
            <label className="flex items-center gap-1.5 text-[var(--text)]">
              <input
                type="checkbox"
                checked={desktopForceUpdate}
                onChange={(e) => setDesktopForceUpdate(e.target.checked)}
                className="accent-[var(--accent)]"
              />
              Force Desktop Update
            </label>
            <button
              type="button"
              onClick={() =>
                callAdmin("update_settings", {
                  min_desktop_version: minDesktopVersion,
                  desktop_force_update: desktopForceUpdate,
                })
              }
              className="rounded-md bg-[var(--primary)] px-3 py-1.5 font-medium text-[var(--primary-fg)] cursor-pointer"
            >
              Save Desktop Gate
            </button>
          </div>
        )}
      </div>

      <pre className="flex-1 overflow-auto rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 font-mono text-[11px] leading-relaxed text-[var(--text-muted)]">
        {output || "Select a tab and run an admin action to inspect live Openmi Cloud data."}
      </pre>
    </div>
  );
};
