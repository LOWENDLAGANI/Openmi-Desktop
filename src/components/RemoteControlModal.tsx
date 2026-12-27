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
  const [tunnelEnabled, setTunnelEnabled] = useState(false);
  const [allowTerminal, setAllowTerminal] = useState(false);
  const [allowFileWrite, setAllowFileWrite] = useState(false);
  const [allowPermissionElevation, setAllowPermissionElevation] = useState(false);
  const [allowMcpControl, setAllowMcpControl] = useState(false);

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

  // Auto-generate pairing QR when opening modal while server is running
  useEffect(() => {
    if (!open) return;
    if (status?.running && !pairing) {
      void generatePairing();
    }
  }, [open, status?.running, pairing, generatePairing]);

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
        const next = await window.openmi.remoteStart();
        onStatusUpdated(next);
        const pair = await window.openmi.remoteCreatePairing();
        setPairing(pair);
        onToast('Remote Control started — scan QR in Openmi Android');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to toggle Remote Control');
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
      if (next.running) {
        const pair = await window.openmi.remoteCreatePairing();
        setPairing(pair);
      }
      onToast('Remote Control settings saved');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save Remote Control settings');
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
      onToast(err instanceof Error ? err.message : 'Failed to revoke devices');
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
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
        >
          <motion.div
            key="remote-modal-card"
            initial={{ opacity: 0, scale: 0.94, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 10, transition: { duration: 0.15, ease: EASE_OUT_EXPO } }}
            transition={SPRING_SMOOTH}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl max-h-[88vh] overflow-y-auto rounded-2xl border border-white/[0.1] bg-[#111114] shadow-2xl"
          >
            {/* Header */}
            <div className="sticky top-0 z-10 flex items-center justify-between px-5 py-4 bg-[#111114]/95 backdrop-blur-md border-b border-white/[0.08]">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-pink-500/20 to-purple-500/20 border border-pink-500/35 flex items-center justify-center">
                  <Smartphone className="w-4 h-4 text-pink-300" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-zinc-100">Remote Control for Openmi Android</h2>
                  <p className="text-[11px] text-zinc-400">
                    Same pairing protocol as Openmi CLI — control chat, approvals, files &amp; terminal from Android
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close"
                className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-200 hover:bg-white/[0.06] transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              {/* Server Status & Power Switch */}
              <div className="rounded-xl border border-white/[0.08] bg-[#09090B] p-4 flex items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span
                      className={`w-2 h-2 rounded-full ${
                        status?.running ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]' : 'bg-zinc-600'
                      }`}
                    />
                    <span className="text-xs font-semibold text-zinc-100">
                      {status?.running ? `Listening on port ${status.port}` : 'Remote Control is Off'}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 text-[11px] text-zinc-400">
                    <span className="inline-flex items-center gap-1">
                      <Wifi className="w-3 h-3 text-zinc-500" />
                      {status?.connectedClients ?? 0} phone{(status?.connectedClients ?? 0) === 1 ? '' : 's'} connected
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Terminal className="w-3 h-3 text-zinc-500" />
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
                      ? 'bg-rose-500/15 hover:bg-rose-500/25 text-rose-200 border border-rose-500/35'
                      : 'bg-gradient-to-r from-pink-500 to-purple-500 text-white shadow-[0_0_16px_rgba(236,72,153,0.3)]'
                  }`}
                >
                  {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Power className="w-3.5 h-3.5" />}
                  <span>{status?.running ? 'Stop Server' : 'Enable Remote Control'}</span>
                </motion.button>
              </div>

              {status?.error && (
                <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                  {status.error}
                </div>
              )}

              {/* Pairing QR Code Section */}
              {status?.running && (
                <div className="rounded-xl border border-white/[0.08] bg-[#09090B] p-4">
                  <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
                      <QrCode className="w-3.5 h-3.5 text-pink-400" />
                      <span>Pair Openmi Android</span>
                    </div>
                    <div className="flex items-center gap-2">
                      {pairing && secondsLeft > 0 && (
                        <span className="text-[11px] font-mono-code text-zinc-400">
                          Expires in {mins}:{secs}
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void generatePairing()}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-[11px] text-zinc-200"
                      >
                        <RefreshCw className={`w-3 h-3 ${busy ? 'animate-spin' : ''}`} />
                        <span>New Code</span>
                      </button>
                    </div>
                  </div>

                  {pairing ? (
                    <div className="flex flex-col sm:flex-row items-center gap-4">
                      <div className="p-2 rounded-xl bg-white shrink-0 shadow-lg">
                        <img
                          src={pairing.qrDataUrl}
                          alt="Openmi Desktop Pairing QR"
                          className="w-40 h-40 block"
                        />
                      </div>

                      <div className="flex-1 min-w-0 space-y-2.5 w-full">
                        <p className="text-xs text-zinc-300 leading-relaxed">
                          Open <span className="text-zinc-100 font-medium">Openmi Android</span> → tap the{' '}
                          <span className="text-pink-300 font-medium">Computers</span> pill →{' '}
                          <span className="text-zinc-100 font-medium">Scan QR</span> or paste the one-time connect link below.
                        </p>

                        {primaryLink && (
                          <div className="space-y-1">
                            <span className="text-[10px] uppercase tracking-wider text-zinc-500">
                              One-Time Pairing Link
                            </span>
                            <div className="flex items-center gap-1.5">
                              <input
                                type="text"
                                readOnly
                                value={primaryLink}
                                className="flex-1 min-w-0 h-8 px-2.5 rounded-lg bg-[#141419] border border-white/[0.08] text-[11px] font-mono-code text-zinc-200 focus:outline-none"
                              />
                              <button
                                type="button"
                                onClick={() => void copyText('link', primaryLink)}
                                className="h-8 px-2.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/[0.08] text-xs text-zinc-200 inline-flex items-center gap-1 shrink-0"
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
                            <span className="text-[10px] uppercase tracking-wider text-zinc-500">
                              Reachable Addresses
                            </span>
                            <div className="flex flex-wrap gap-1.5">
                              {status.urls.map((u) => (
                                <span
                                  key={u}
                                  className="px-2 py-0.5 rounded-md bg-white/[0.04] border border-white/[0.08] text-[10px] font-mono-code text-zinc-300"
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
                    <div className="py-6 text-center text-xs text-zinc-500">
                      Click “New Code” to generate a pairing QR code.
                    </div>
                  )}
                </div>
              )}

              {/* Settings: Device Name, Port, Custom URL & Internet Tunnel */}
              <div className="rounded-xl border border-white/[0.08] bg-[#09090B] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-zinc-200">Connection Settings</span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSaveSettings()}
                    className="px-3 py-1 rounded-lg bg-pink-500/20 hover:bg-pink-500/30 border border-pink-500/35 text-[11px] font-medium text-pink-200 transition-colors"
                  >
                    Save &amp; Apply
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] text-zinc-400 mb-1">Computer Name</label>
                    <input
                      type="text"
                      value={deviceName}
                      onChange={(e) => setDeviceName(e.target.value)}
                      placeholder="My Windows PC"
                      className="w-full h-8 px-2.5 rounded-lg bg-[#141419] border border-white/[0.08] text-xs text-zinc-100 focus:border-pink-500/50 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-zinc-400 mb-1">Port</label>
                    <input
                      type="number"
                      value={portText}
                      onChange={(e) => setPortText(e.target.value)}
                      min={1024}
                      max={65535}
                      className="w-full h-8 px-2.5 rounded-lg bg-[#141419] border border-white/[0.08] text-xs font-mono-code text-zinc-100 focus:border-pink-500/50 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] text-zinc-300 mb-1">Network Binding</label>
                  <select
                    value={bindHost}
                    onChange={(e) => setBindHost(e.target.value)}
                    className="w-full h-8 px-2.5 rounded-lg bg-[#141419] border border-white/[0.08] text-xs text-zinc-100 focus:border-pink-500/50 focus:outline-none"
                  >
                    <option value="127.0.0.1">Localhost only (127.0.0.1 — Recommended with HTTPS Tunnel)</option>
                    <option value="0.0.0.0">Local Network / LAN (0.0.0.0 — Unencrypted HTTP on Wi-Fi)</option>
                  </select>
                  {bindHost === '0.0.0.0' && (
                    <p className="mt-1 text-[11px] text-amber-300">
                      LAN mode serves unencrypted HTTP on your local network. Use only on trusted private Wi-Fi, or prefer Localhost + HTTPS Tunnel.
                    </p>
                  )}
                </div>

                <div>
                  <label className="flex items-center gap-1.5 text-[11px] text-zinc-300 mb-1">
                    <Link2 className="w-3 h-3" />
                    <span>Static Public URL (optional — Tailscale Funnel, Cloudflare, reverse proxy)</span>
                  </label>
                  <input
                    type="text"
                    value={customUrl}
                    onChange={(e) => setCustomUrl(e.target.value)}
                    placeholder="https://my-pc.tailnet.ts.net"
                    className="w-full h-8 px-2.5 rounded-lg bg-[#141419] border border-white/[0.08] text-xs font-mono-code text-zinc-100 focus:border-pink-500/50 focus:outline-none"
                  />
                </div>

                <label className="flex items-start gap-2.5 pt-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={tunnelEnabled}
                    onChange={(e) => setTunnelEnabled(e.target.checked)}
                    className="mt-0.5 accent-pink-500"
                  />
                  <div className="text-xs">
                    <div className="flex items-center gap-1.5 text-zinc-200 font-medium">
                      <Globe className="w-3.5 h-3.5 text-purple-400" />
                      <span>Expose over encrypted HTTPS via Cloudflare Quick Tunnel (`cloudflared`)</span>
                    </div>
                    <p className="text-[11px] text-zinc-400 mt-0.5">
                      Connect from Android over cellular or remote Wi-Fi with TLS encryption. Requires{' '}
                      <span className="font-mono-code text-zinc-300">cloudflared</span> on PATH.
                    </p>
                    {status?.tunnelState === 'starting' && (
                      <p className="text-[11px] text-pink-300 mt-1">Starting internet tunnel…</p>
                    )}
                    {status?.tunnelUrl && (
                      <p className="text-[11px] font-mono-code text-emerald-300 mt-1">
                        Tunnel live: {status.tunnelUrl}
                      </p>
                    )}
                    {status?.tunnelError && (
                      <p className="text-[11px] text-rose-300 mt-1">{status.tunnelError}</p>
                    )}
                  </div>
                </label>

                {/* Least-Privilege Remote Permissions */}
                <div className="pt-2 border-t border-white/[0.06] space-y-2">
                  <div className="text-[11px] font-semibold text-zinc-200">
                    Connected Phone Permissions (Least Privilege)
                  </div>
                  <p className="text-[11px] text-zinc-400">
                    By default, paired phones can chat, view files, and approve individual actions. High-risk PC controls stay off unless you explicitly enable them.
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                    <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allowTerminal}
                        onChange={(e) => setAllowTerminal(e.target.checked)}
                        className="accent-pink-500"
                      />
                      <span>Allow remote shell / PTY</span>
                    </label>
                    <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allowFileWrite}
                        onChange={(e) => setAllowFileWrite(e.target.checked)}
                        className="accent-pink-500"
                      />
                      <span>Allow direct file writes</span>
                    </label>
                    <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allowPermissionElevation}
                        onChange={(e) => setAllowPermissionElevation(e.target.checked)}
                        className="accent-pink-500"
                      />
                      <span>Allow switching to Trusted mode</span>
                    </label>
                    <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={allowMcpControl}
                        onChange={(e) => setAllowMcpControl(e.target.checked)}
                        className="accent-pink-500"
                      />
                      <span>Allow toggling MCP servers</span>
                    </label>
                  </div>
                </div>
              </div>

              {/* Security / Revoke */}
              <div className="rounded-xl border border-white/[0.08] bg-[#09090B] px-4 py-3 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs text-zinc-300">
                  <ShieldAlert className="w-4 h-4 text-zinc-400 shrink-0" />
                  <span>Rotating the server secret immediately disconnects all paired Android devices.</span>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleRotateSecret}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/[0.04] hover:bg-rose-500/15 border border-white/[0.08] hover:border-rose-500/35 text-[11px] text-zinc-200 hover:text-rose-200 shrink-0 transition-colors"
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
