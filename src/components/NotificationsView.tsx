import React from "react";
import { Bell, CheckCheck, RefreshCw } from "lucide-react";
import { ipc } from "../lib/ipc";
import { NotificationItem, useAppStore } from "../store/appStore";

export const NotificationsView: React.FC = () => {
  const { notifications, setNotifications } = useAppStore();

  const refresh = async () => {
    try {
      const list = await ipc.cloudRestCall<NotificationItem[]>(
        "notifications?select=*&order=created_at.desc&limit=50",
        "GET",
      );
      if (Array.isArray(list)) setNotifications(list);
    } catch {
      // ignore offline
    }
  };

  const markRead = async (id: string) => {
    setNotifications(notifications.map((n) => (n.id === id ? { ...n, read: true } : n)));
    await ipc
      .cloudRestCall(`notifications?id=eq.${encodeURIComponent(id)}`, "PATCH", { read: true })
      .catch(() => {});
  };

  const markAllRead = async () => {
    const unreadIds = notifications.filter((n) => !n.read).map((n) => n.id);
    setNotifications(notifications.map((n) => ({ ...n, read: true })));
    for (const id of unreadIds) {
      await ipc
        .cloudRestCall(`notifications?id=eq.${encodeURIComponent(id)}`, "PATCH", { read: true })
        .catch(() => {});
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-[var(--bg)] p-6">
      <div className="mx-auto max-w-3xl space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold tracking-tight flex items-center gap-2 text-[var(--text)]">
            <Bell className="h-4 w-4 text-[var(--text-muted)]" /> Inbox
          </h2>
          <div className="flex items-center gap-2 text-xs">
            <button
              type="button"
              onClick={refresh}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text)] transition cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Refresh
            </button>
            <button
              type="button"
              onClick={markAllRead}
              className="inline-flex items-center gap-1.5 rounded-md bg-[var(--primary)] px-2.5 py-1.5 font-medium text-[var(--primary-fg)] hover:opacity-90 transition cursor-pointer"
            >
              <CheckCheck className="h-3.5 w-3.5" /> Mark All Read
            </button>
          </div>
        </div>

        {notifications.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[var(--border)] bg-[var(--surface)]/50 p-10 text-center text-xs text-[var(--text-subtle)]">
            No notifications yet. Openmi Desktop polls every 60 seconds for announcements and
            payment updates.
          </div>
        ) : (
          <div className="space-y-2">
            {notifications.map((n) => (
              <div
                key={n.id}
                onClick={() => !n.read && markRead(n.id)}
                className={`rounded-md border p-3.5 cursor-pointer transition ${
                  n.read
                    ? "border-[var(--border)] bg-[var(--surface)] opacity-75"
                    : "border-[var(--border-strong)] bg-[var(--surface-elevated)]"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2 text-xs font-semibold text-[var(--text)]">
                    {!n.read && <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />}
                    {n.title}
                  </span>
                  <span className="font-mono text-[10px] text-[var(--text-subtle)]">
                    {new Date(n.created_at).toLocaleString()}
                  </span>
                </div>
                <p className="mt-1 text-xs text-[var(--text-muted)] leading-relaxed">{n.body}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
