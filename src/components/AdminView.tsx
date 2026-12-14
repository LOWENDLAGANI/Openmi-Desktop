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

  // Quick action states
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
    <div className="flex h-full flex-col overflow-hidden p-5 space-y-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold flex items-center gap-2">
            <Shield className="h-5 w-5 text-[var(--primary)]" /> Admin Panel (Openmi Cloud)
          </h2>
          <p className="text-[var(--text-muted)]">
            Unlocked via 10 logo clicks · Connected to `mobile-admin` Edge Function
          </p>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="password"
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            placeholder="Admin passphrase (optional)"
            className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 outline-none"
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => callAdmin("overview")}
            className="flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3 py-1.5 font-semibold text-[var(--primary-fg)] cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} /> Sync
          </button>
        </div>
      </div>

      {/* 6 Admin Tabs */}
      <div className="flex flex-wrap gap-1.5 border-b border-[var(--border)] pb-2">
        {ADMIN_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`rounded-lg px-3 py-1.5 font-medium cursor-pointer ${
              tab === t.id
                ? "bg-[var(--primary)] text-[var(--primary-fg)]"
                : "bg-[var(--surface)] text-[var(--text-muted)] hover:text-[var(--text)]"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Per-tab controls */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
        {tab === "dashboard" && (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => callAdmin("overview")}
              className="rounded-lg bg-[var(--primary)] px-3 py-1.5 font-semibold text-[var(--primary-fg)] cursor-pointer"
            >
              Load Live Metrics
            </button>
            <button
              type="button"
              onClick={() => callAdmin("list_payments")}
              className="rounded-lg border border-[var(--border)] px-3 py-1.5 cursor-pointer"
            >
              Pending Payments
            </button>
          </div>
        )}
        {tab === "users" && (
          <button
            type="button"
            onClick={() => callAdmin("list_users")}
            className="rounded-lg bg-[var(--primary)] px-3 py-1.5 font-semibold text-[var(--primary-fg)] cursor-pointer"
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
              className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 outline-none"
            />
            <input
              value={notifyBody}
              onChange={(e) => setNotifyBody(e.target.value)}
              placeholder="Message body..."
              className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 outline-none"
            />
            <button
              type="button"
              onClick={() =>
                callAdmin("broadcast_notification", { title: notifyTitle, body: notifyBody })
              }
              className="rounded-lg bg-[var(--primary)] px-3 py-1.5 font-semibold text-[var(--primary-fg)] cursor-pointer"
            >
              Send Broadcast
            </button>
          </div>
        )}
        {tab === "plans" && (
          <button
            type="button"
            onClick={() => callAdmin("list_plans")}
            className="rounded-lg bg-[var(--primary)] px-3 py-1.5 font-semibold text-[var(--primary-fg)] cursor-pointer"
          >
            Load Plans & Promo Codes
          </button>
        )}
        {tab === "ai" && (
          <button
            type="button"
            onClick={() => callAdmin("list_models")}
            className="rounded-lg bg-[var(--primary)] px-3 py-1.5 font-semibold text-[var(--primary-fg)] cursor-pointer"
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
              className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 font-mono outline-none"
            />
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={desktopForceUpdate}
                onChange={(e) => setDesktopForceUpdate(e.target.checked)}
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
              className="rounded-lg bg-[var(--primary)] px-3 py-1.5 font-semibold text-[var(--primary-fg)] cursor-pointer"
            >
              Save Desktop Gate
            </button>
          </div>
        )}
      </div>

      <pre className="flex-1 overflow-auto rounded-2xl border border-[var(--border)] bg-[var(--bg)] p-4 font-mono text-[11px] text-[var(--text-muted)]">
        {output || "Select a tab and run an admin action to inspect live Openmi Cloud data."}
      </pre>
    </div>
  );
};
