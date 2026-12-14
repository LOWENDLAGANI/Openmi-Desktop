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
    <div className="h-full overflow-y-auto p-5 space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-bold flex items-center gap-2">
          <Bell className="h-5 w-5 text-[var(--primary)]" /> Notifications Inbox
        </h2>
        <div className="flex items-center gap-2 text-xs">
          <button
            type="button"
            onClick={refresh}
            className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-1.5 hover:border-[var(--primary)] cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
          <button
            type="button"
            onClick={markAllRead}
            className="flex items-center gap-1 rounded-lg bg-[var(--primary)] px-3 py-1.5 font-semibold text-[var(--primary-fg)] cursor-pointer"
          >
            <CheckCheck className="h-3.5 w-3.5" /> Mark All Read
          </button>
        </div>
      </div>

      {notifications.length === 0 ? (
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-8 text-center text-xs text-[var(--text-muted)]">
          No notifications yet. Openmi Desktop polls every 60 seconds for announcements and payment
          updates.
        </div>
      ) : (
        <div className="space-y-2">
          {notifications.map((n) => (
            <div
              key={n.id}
              onClick={() => !n.read && markRead(n.id)}
              className={`rounded-2xl border p-4 cursor-pointer transition ${
                n.read
                  ? "border-[var(--border)] bg-[var(--surface)] opacity-75"
                  : "border-[var(--primary)]/50 bg-[var(--primary)]/10"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold">{n.title}</span>
                <span className="text-[10px] text-[var(--text-muted)]">
                  {new Date(n.created_at).toLocaleString()}
                </span>
              </div>
              <p className="mt-1 text-xs text-[var(--text-muted)]">{n.body}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
