import React, { useCallback, useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Check,
  Copy,
  Globe,
  KeyRound,
  Link2,
  Loader2,
  Power,
  QrCode,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Terminal,
  Wifi,
  X,
} from 'lucide-react';
import type { OpenmiConfig, RemotePairingPayload, RemoteStatus } from '../types/openmi';
import { formatDesktopUiError } from '../lib/errorFormat';
import { EASE_OUT_EXPO, SPRING_SMOOTH, SPRING_SNAPPY } from '../lib/motion';

interface RemoteControlModalProps {
  open: boolean;
  config: OpenmiConfig | null;
  status: RemoteStatus | null;
  onClose: () => void;
  onToast: (msg: string) => void;
  onStatusUpdated: (status: RemoteStatus) => void;
  onRequestConfirm?: (opts: {
    title: string;
    description: string;
    confirmLabel: string;
    onConfirm: () => void;
  }) => void;
}

export const RemoteControlModal: React.FC<RemoteControlModalProps> = ({
  open,
  config,
  status,
  onClose,
  onToast,
  onStatusUpdated,
  onRequestConfirm,
}) => {
  const [pairing, setPairing] = useState<RemotePairingPayload | null>(null);
  const [busy, setBusy] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(0);

  // Editable remote settings
  const [deviceName, setDeviceName] = useState('');
  const [portText, setPortText] = useState('4097');
  const [bindHost, setBindHost] = useState('127.0.0.1');
  const [customUrl, setCustomUrl] = useState('');
  const [tunnelEnabled, setTunnelEnabled] = useState(true);
  const [allowTerminal, setAllowTerminal] = useState(false);
  const [allowFileWrite, setAllowFileWrite] = useState(false);
  const [allowPermissionElevation, setAllowPermissionElevation] = useState(false);
  const [allowMcpControl, setAllowMcpControl] = useState(false);

  const isLoopbackOnly = (urls: string[] | undefined): boolean => {
    if (!urls || urls.length === 0) return true;
    return urls.every((u) => /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::|\/|$)/i.test(u));
  };

  const tunnelPending =
    status?.running &&
    (status.tunnelState === 'downloading' || status.tunnelState === 'starting') &&
    isLoopbackOnly(status.urls);

  const statusUrlsKey = status?.urls.join('|') ?? '';
  const pairingUrlsKey = pairing?.urls.join('|') ?? '';

  useEffect(() => {
    if (!config?.remote) return;
    setDeviceName(config.remote.deviceName || '');
    setPortText(String(config.remote.port || 4097));
    setBindHost(config.remote.bindHost || '127.0.0.1');
    setCustomUrl(config.remote.customUrl || '');
    setTunnelEnabled(Boolean(config.remote.tunnelEnabled));
    setAllowTerminal(Boolean(config.remote.allowTerminal));
    setAllowFileWrite(Boolean(config.remote.allowFileWrite));
    setAllowPermissionElevation(Boolean(config.remote.allowPermissionElevation));
    setAllowMcpControl(Boolean(config.remote.allowMcpControl));
  }, [config, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const generatePairing = useCallback(async () => {
    setBusy(true);
    try {
      const next = await window.openmi.remoteCreatePairing();
      setPairing(next);
      const refreshed = await window.openmi.remoteGetStatus();
      onStatusUpdated(refreshed);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to generate pairing QR');
    } finally {
      setBusy(false);
    }
  }, [onStatusUpdated, onToast]);

  // Auto-generate or refresh pairing QR when modal opens or when Cloudflare tunnel URL arrives/changes
  useEffect(() => {
    if (!open || !status?.running) return;
    if (tunnelPending) return;
    if (!pairing || (statusUrlsKey && pairingUrlsKey !== statusUrlsKey)) {
      void generatePairing();
    }
  }, [open, status?.running, tunnelPending, pairing, statusUrlsKey, pairingUrlsKey, generatePairing]);

  // Pairing code countdown timer
  useEffect(() => {
    if (!pairing) {
      setSecondsLeft(0);
      return;
    }
    const tick = () => {
      const rem = Math.max(0, Math.floor((pairing.expiresAt - Date.now()) / 1000));
      setSecondsLeft(rem);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [pairing]);

  const handleToggleServer = async () => {
    setBusy(true);
    try {
      if (status?.running) {
        const next = await window.openmi.remoteStop();
        onStatusUpdated(next);
        setPairing(null);
        onToast('Remote Control stopped');
      } else {
        setPairing(null);
        const next = await window.openmi.remoteStart();
        onStatusUpdated(next);
        if (next.tunnelState === 'downloading' || next.tunnelState === 'starting') {
          setTunnelEnabled(true);
          onToast('Remote Control started — connecting Cloudflare Tunnel…');
        } else {
          const pair = await window.openmi.remoteCreatePairing();
          setPairing(pair);
          onToast('Remote Control started — scan QR in Openmi Android');
        }
      }
    } catch (err) {
      onToast(formatDesktopUiError(err, 'Failed to toggle Remote Control'));
    } finally {
      setBusy(false);
    }
  };

  const handleRetryTunnel = async () => {
    setBusy(true);
    try {
      setPairing(null);
      const next = await window.openmi.remoteUpdateConfig({
        tunnelEnabled: true,
      });
      setTunnelEnabled(true);
      onStatusUpdated(next);
      onToast('Retrying Cloudflare Tunnel…');
    } catch (err) {
      onToast(formatDesktopUiError(err, 'Failed to retry Cloudflare Tunnel'));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSettings = async () => {
    const parsedPort = Number.parseInt(portText, 10);
    if (!Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535) {
      onToast('Port must be between 1024 and 65535');
      return;
    }
    setBusy(true);
    try {
      setPairing(null);
      const next = await window.openmi.remoteUpdateConfig({
        deviceName: deviceName.trim() || 'Openmi Desktop',
        port: parsedPort,
        bindHost,
        customUrl: customUrl.trim(),
        tunnelEnabled,
        allowTerminal,
        allowFileWrite,
        allowPermissionElevation,
        allowMcpControl,
      });
      onStatusUpdated(next);
      if (next.running && next.tunnelState !== 'downloading' && next.tunnelState !== 'starting') {
        const pair = await window.openmi.remoteCreatePairing();
        setPairing(pair);
      }
      onToast('Remote Control settings saved');
    } catch (err) {
      onToast(formatDesktopUiError(err, 'Failed to save Remote Control settings'));
    } finally {
      setBusy(false);
    }
  };

  const executeRotateSecret = async () => {
    setBusy(true);
    try {
      const next = await window.openmi.remoteRotateSecret();
      onStatusUpdated(next);
      setPairing(null);
      onToast('All paired Android devices were revoked');
    } catch (err) {
      onToast(formatDesktopUiError(err, 'Failed to revoke devices'));
    } finally {
      setBusy(false);
    }
  };

  const handleRotateSecret = () => {
    if (onRequestConfirm) {
      onRequestConfirm({
        title: 'Revoke all paired devices?',
        description:
          'Rotating the server secret immediately disconnects all paired Android phones. You will need to scan a new QR code to reconnect.',
        confirmLabel: 'Revoke All',
        onConfirm: () => void executeRotateSecret(),
      });
      return;
    }
    void executeRotateSecret();
  };

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1800);
    } catch {
      onToast('Could not copy to clipboard');
    }
  };

  const primaryLink = pairing?.connectLinks[0] || '';
  const mins = Math.floor(secondsLeft / 60);
  const secs = String(secondsLeft % 60).padStart(2, '0');

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="remote-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Remote Control for Openmi Android"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-overlay)] backdrop-blur-sm p-4"
        >
          <motion.div
            key="remote-modal-card"
            initial={{ opacity: 0, scale: 0.94, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 10, transition: { duration: 0.15, ease: EASE_OUT_EXPO } }}
            transition={SPRING_SMOOTH}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl max-h-[88vh] overflow-y-auto rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-2xl"
          >
            {/* Header */}
            <div className="sticky top-0 z-10 flex items-center justify-between px-5 py-4 bg-[var(--bg-elevated)]/95 backdrop-blur-md border-b border-[var(--border-subtle)]">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-strong)] flex items-center justify-center">
                  <Smartphone className="w-4 h-4 text-[var(--text-primary)]" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-[var(--text-primary)]">Remote Control for Openmi Android</h2>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    Same pairing protocol as Openmi CLI — control chat, approvals, files &amp; terminal from Android
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close"
                className="p-1.5 rounded-lg text-[var(--text-faint)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)] transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {/* Server Status & Power Switch */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-4 flex items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span
                      className={`w-2 h-2 rounded-full ${
                        status?.running ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]' : 'bg-zinc-600'
                      }`}
                    />
                    <span className="text-xs font-semibold text-[var(--text-primary)]">
                      {status?.running ? `Listening on port ${status.port}` : 'Remote Control is Off'}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 text-[11px] text-[var(--text-muted)]">
                    <span className="inline-flex items-center gap-1">
                      <Wifi className="w-3 h-3 text-[var(--text-faint)]" />
                      {status?.connectedClients ?? 0} phone{(status?.connectedClients ?? 0) === 1 ? '' : 's'} connected
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Terminal className="w-3 h-3 text-[var(--text-faint)]" />
                      {status?.activePtys ?? 0} remote shell{(status?.activePtys ?? 0) === 1 ? '' : 's'}
                    </span>
                  </div>
                </div>

                <motion.button
                  type="button"
                  disabled={busy}
                  whileHover={{ scale: 1.03 }}
                  whileTap={{ scale: 0.97 }}
                  transition={SPRING_SNAPPY}
                  onClick={() => void handleToggleServer()}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors ${
                    status?.running
                      ? 'bg-[var(--status-danger-bg)] hover:bg-rose-500/25 text-[var(--status-danger-text)] border border-[var(--status-danger-border)]'
                      : 'bg-[var(--accent-primary)] hover:bg-[var(--accent-primary-hover)] !text-[var(--accent-primary-text)] text-white '
                  }`}
                >
                  {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Power className="w-3.5 h-3.5" />}
                  <span>{status?.running ? 'Stop Server' : 'Enable Remote Control'}</span>
                </motion.button>
              </div>

              {status?.error && (
                <div className="rounded-lg border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-3 py-2 text-xs text-[var(--status-danger-text)]">
                  {status.error}
                </div>
              )}

              {/* Pairing QR Code Section */}
              {status?.running && (
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-4">
                  <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                      <QrCode className="w-3.5 h-3.5 text-[var(--text-primary)]" />
                      <span>Pair Openmi Android</span>
                    </div>
                    <div className="flex items-center gap-2">
                      {pairing && secondsLeft > 0 && (
                        <span className="text-[11px] font-mono-code text-[var(--text-muted)]">
                          Expires in {mins}:{secs}
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void generatePairing()}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-active)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-primary)]"
                      >
                        <RefreshCw className={`w-3 h-3 ${busy ? 'animate-spin' : ''}`} />
                        <span>New Code</span>
                      </button>
                    </div>
                  </div>

                  {tunnelPending ? (
                    <div className="py-8 flex flex-col items-center justify-center gap-2 text-center">
                      <Loader2 className="w-6 h-6 text-[var(--text-primary)] animate-spin" />
                      <div className="text-xs font-medium text-[var(--text-primary)]">
                        {status.tunnelState === 'downloading'
                          ? 'Downloading Cloudflare Tunnel (first time only)…'
                          : 'Connecting encrypted Cloudflare Tunnel…'}
                      </div>
                      <p className="text-[11px] text-[var(--text-muted)] max-w-sm">
                        Generating a secure HTTPS link so Openmi Android can connect from any Wi-Fi or cellular network.
                      </p>
                    </div>
                  ) : status.tunnelState === 'error' && isLoopbackOnly(status.urls) ? (
                    <div className="py-6 flex flex-col items-center justify-center gap-2.5 text-center">
                      <p className="text-xs text-[var(--status-danger-text)] max-w-md">
                        {status.tunnelError || 'Could not establish Cloudflare Tunnel.'}
                      </p>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleRetryTunnel()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-active)] border border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)]"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                        <span>Retry Cloudflare Tunnel</span>
                      </button>
                    </div>
                  ) : pairing ? (
                    <div className="flex flex-col sm:flex-row items-center gap-4">
                      <div className="p-2 rounded-xl bg-white shrink-0 shadow-lg">
                        <img
                          src={pairing.qrDataUrl}
                          alt="Openmi Desktop Pairing QR"
                          className="w-40 h-40 block"
                        />
                      </div>

                      <div className="flex-1 min-w-0 space-y-2.5 w-full">
                        <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                          Open <span className="text-[var(--text-primary)] font-medium">Openmi Android</span> → tap the{' '}
                          <span className="text-[var(--text-primary)] font-medium">Computers</span> pill →{' '}
                          <span className="text-[var(--text-primary)] font-medium">Scan QR</span> or paste the one-time connect link below.
                        </p>

                        {status.cloudSynced && (
                          <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-emerald-500/10 border border-emerald-500/25 text-[11px] text-emerald-400">
                            <Check className="w-3 h-3 shrink-0" />
                            <span>Synced with Openmi Cloud — Android auto-reconnects after restarts</span>
                          </div>
                        )}

                        {primaryLink && (
                          <div className="space-y-1">
                            <span className="text-[10px] uppercase tracking-wider text-[var(--text-faint)]">
                              One-Time Pairing Link
                            </span>
                            <div className="flex items-center gap-1.5">
                              <input
                                type="text"
                                readOnly
                                value={primaryLink}
                                className="flex-1 min-w-0 h-8 px-2.5 rounded-lg bg-[#141419] border border-[var(--border-subtle)] text-[11px] font-mono-code text-[var(--text-primary)] focus:outline-none"
                              />
                              <button
                                type="button"
                                onClick={() => void copyText('link', primaryLink)}
                                className="h-8 px-2.5 rounded-lg bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-active)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] inline-flex items-center gap-1 shrink-0"
                              >
                                {copiedKey === 'link' ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                                <span>{copiedKey === 'link' ? 'Copied' : 'Copy'}</span>
                              </button>
                            </div>
                          </div>
                        )}

                        {status.urls.length > 0 && (
                          <div className="space-y-1">
                            <span className="text-[10px] uppercase tracking-wider text-[var(--text-faint)]">
                              Reachable Addresses
                            </span>
                            <div className="flex flex-wrap gap-1.5">
                              {status.urls.map((u) => (
                                <span
                                  key={u}
                                  className="px-2 py-0.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10px] font-mono-code text-[var(--text-secondary)]"
                                >
                                  {u}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="py-6 text-center text-xs text-[var(--text-faint)]">
                      Click “New Code” to generate a pairing QR code.
                    </div>
                  )}
                </div>
              )}

              {/* Settings: Device Name, Port, Custom URL & Internet Tunnel */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[var(--text-primary)]">Connection Settings</span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSaveSettings()}
                    className="px-3 py-1 rounded-lg bg-[var(--bg-surface-active)] hover:bg-[var(--bg-surface-active)] border border-[var(--border-strong)] text-[11px] font-medium text-[var(--text-primary)] transition-colors"
                  >
                    Save &amp; Apply
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] text-[var(--text-muted)] mb-1">Computer Name</label>
                    <input
                      type="text"
                      value={deviceName}
                      onChange={(e) => setDeviceName(e.target.value)}
                      placeholder="My Windows PC"
                      className="w-full h-8 px-2.5 rounded-lg bg-[#141419] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[var(--text-muted)] mb-1">Port</label>
                    <input
                      type="number"
                      value={portText}
                      onChange={(e) => setPortText(e.target.value)}
                      min={1024}
                      max={65535}
                      className="w-full h-8 px-2.5 rounded-lg bg-[#141419] border border-[var(--border-subtle)] text-xs font-mono-code text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Network Binding</label>
                  <select
                    value={bindHost}
                    onChange={(e) => setBindHost(e.target.value)}
                    className="w-full h-8 px-2.5 rounded-lg bg-[#141419] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
                  >
                    <option value="127.0.0.1">Localhost only (127.0.0.1 — Recommended with Cloudflare Tunnel)</option>
                    <option value="0.0.0.0">Local Network / LAN (0.0.0.0 — Unencrypted HTTP on Wi-Fi)</option>
                  </select>
                  {bindHost === '0.0.0.0' && (
                    <p className="mt-1 text-[11px] text-[var(--status-warning-text)]">
                      LAN mode serves unencrypted HTTP on your local network. Use only on trusted private Wi-Fi, or prefer Localhost + Cloudflare Tunnel.
                    </p>
                  )}
                </div>

                <div>
                  <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] mb-1">
                    <Link2 className="w-3 h-3" />
                    <span>Static Public URL (optional — custom Cloudflare domain, Tailscale Funnel, reverse proxy)</span>
                  </label>
                  <input
                    type="text"
                    value={customUrl}
                    onChange={(e) => setCustomUrl(e.target.value)}
                    placeholder="https://my-pc.example.com"
                    className="w-full h-8 px-2.5 rounded-lg bg-[#141419] border border-[var(--border-subtle)] text-xs font-mono-code text-[var(--text-primary)] focus:border-[var(--border-strong)] focus:outline-none"
                  />
                </div>

                <label className="flex items-start gap-2.5 pt-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={tunnelEnabled}
                    onChange={(e) => setTunnelEnabled(e.target.checked)}
                    className="mt-0.5 accent-[var(--text-primary)]"
                  />
                  <div className="text-xs">
                    <div className="flex items-center gap-1.5 text-[var(--text-primary)] font-medium">
                      <Globe className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                      <span>Cloudflare Tunnel — access from any network over HTTPS</span>
                    </div>
                    <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                      Connect from Openmi Android over cellular or any Wi-Fi with end-to-end TLS. Managed automatically by Openmi Desktop — no manual setup required.
                    </p>
                    {status?.tunnelState === 'downloading' && (
                      <p className="text-[11px] text-[var(--text-primary)] mt-1">Downloading Cloudflare Tunnel…</p>
                    )}
                    {status?.tunnelState === 'starting' && (
                      <p className="text-[11px] text-[var(--text-primary)] mt-1">Connecting Cloudflare Tunnel…</p>
                    )}
                    {status?.tunnelUrl && (
                      <p className="text-[11px] font-mono-code text-[var(--status-success-text)] mt-1">
                        Tunnel live: {status.tunnelUrl}
                      </p>
                    )}
                    {status?.tunnelError && (
                      <p className="text-[11px] text-[var(--status-danger-text)] mt-1">{status.tunnelError}</p>
                    )}
                  </div>
                </label>

                {/* Least-Privilege Remote Permissions */}
                <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
                  <div className="text-[11px] font-semibold text-[var(--text-primary)]">
                    Connected Phone Permissions (Least Privilege)
                  </div>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    By default, paired phones can chat, view files, and approve individual actions. High-risk PC controls stay off unless you explicitly enable them.
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                    <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allowTerminal}
                        onChange={(e) => setAllowTerminal(e.target.checked)}
                        className="accent-[var(--text-primary)]"
                      />
                      <span>Allow remote shell / PTY</span>
                    </label>
                    <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allowFileWrite}
                        onChange={(e) => setAllowFileWrite(e.target.checked)}
                        className="accent-[var(--text-primary)]"
                      />
                      <span>Allow direct file writes</span>
                    </label>
                    <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allowPermissionElevation}
                        onChange={(e) => setAllowPermissionElevation(e.target.checked)}
                        className="accent-[var(--text-primary)]"
                      />
                      <span>Allow switching to Trusted mode</span>
                    </label>
                    <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allowMcpControl}
                        onChange={(e) => setAllowMcpControl(e.target.checked)}
                        className="accent-[var(--text-primary)]"
                      />
                      <span>Allow toggling MCP servers</span>
                    </label>
                  </div>
                </div>
              </div>

              {/* Security / Revoke */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] px-4 py-3 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                  <ShieldAlert className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                  <span>Rotating the server secret immediately disconnects all paired Android devices.</span>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleRotateSecret}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[var(--bg-surface)] hover:bg-[var(--status-danger-bg)] border border-[var(--border-subtle)] hover:border-[var(--status-danger-border)] text-[11px] text-[var(--text-primary)] hover:text-[var(--status-danger-text)] shrink-0 transition-colors"
                >
                  <KeyRound className="w-3 h-3" />
                  <span>Revoke All</span>
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
