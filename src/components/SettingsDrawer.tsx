import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Cloud,
  ExternalLink,
  KeyRound,
  LogOut,
  Monitor,
  Moon,
  Plus,
  RefreshCw,
  Save,
  Server,
  Sparkles,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ByokProviderId,
  CatalogProvider,
  CloudAuthState,
  CloudCredits,
  CloudProviderInfo,
  McpServerConfig,
  McpServerStatus,
  OpenmiConfig,
} from '../types/openmi';
import type { ThemePreference } from '../hooks/useTheme';
import { formatDesktopUiError } from '../lib/errorFormat';
import { EASE_OUT_EXPO, SPRING_SMOOTH, SPRING_SNAPPY } from '../lib/motion';

interface SettingsDrawerProps {
  open: boolean;
  config: OpenmiConfig | null;
  cloudAuth: CloudAuthState;
  cloudCredits: CloudCredits | null;
  freePoolPct: number | null;
  cloudProviders: CloudProviderInfo[];
  themePreference: ThemePreference;
  onChangeTheme: (next: ThemePreference) => void;
  onClose: () => void;
  onSaveConfig: (next: OpenmiConfig) => Promise<OpenmiConfig>;
  onRefreshCloud: () => Promise<void>;
  onToast: (msg: string) => void;
  onRerunSetup: () => void;
}

function formatUnits(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export const SettingsDrawer: React.FC<SettingsDrawerProps> = ({
  open,
  config,
  cloudAuth,
  cloudCredits,
  freePoolPct,
  cloudProviders,
  themePreference,
  onChangeTheme,
  onClose,
  onSaveConfig,
  onRefreshCloud,
  onToast,
  onRerunSetup,
}) => {
  const [tab, setTab] = useState<'cloud' | 'byok' | 'mcp'>('byok');
  const [draft, setDraft] = useState<OpenmiConfig | null>(config);
  const [selectedProvider, setSelectedProvider] = useState<ByokProviderId>('openai');
  const [catalogProviders, setCatalogProviders] = useState<CatalogProvider[]>([]);
  const [catalogSearch, setCatalogSearch] = useState('');
  const [catalogLoading, setCatalogLoading] = useState(false);

  // Cloud auth form state
  const [authMode, setAuthMode] = useState<'signin' | 'signup' | 'quick'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [quickCode, setQuickCode] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Cloud BYOK add form
  const [showAddCloudByok, setShowAddCloudByok] = useState(false);
  const [cbName, setCbName] = useState('');
  const [cbPreset, setCbPreset] = useState('openai');
  const [cbBaseUrl, setCbBaseUrl] = useState('https://api.openai.com/v1');
  const [cbApiKey, setCbApiKey] = useState('');
  const [cbModels, setCbModels] = useState('gpt-4.1');
  const [cbBusy, setCbBusy] = useState(false);

  // MCP add form & live runtime statuses
  const [mcpName, setMcpName] = useState('');
  const [mcpCommand, setMcpCommand] = useState('');
  const [mcpArgs, setMcpArgs] = useState('');
  const [mcpStatuses, setMcpStatuses] = useState<McpServerStatus[]>([]);
  const [mcpSyncing, setMcpSyncing] = useState(false);

  useEffect(() => {
    if (config) {
      setDraft(JSON.parse(JSON.stringify(config)) as OpenmiConfig);
      setSelectedProvider(config.activeProvider);
    }
    if (open) {
      window.openmi
        .mcpGetStatus()
        .then(setMcpStatuses)
        .catch(() => undefined);
      setCatalogLoading(true);
      window.openmi
        .catalogGetProviders(false)
        .then(setCatalogProviders)
        .catch(() => undefined)
        .finally(() => setCatalogLoading(false));
    }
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

  const activeProv = draft?.providers[selectedProvider];

  const updateProviderField = <K extends keyof NonNullable<typeof activeProv>>(
    key: K,
    val: NonNullable<typeof activeProv>[K]
  ) => {
    setDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        providers: {
          ...prev.providers,
          [selectedProvider]: {
            ...prev.providers[selectedProvider],
            [key]: val,
          },
        },
      };
    });
  };

  const handleSaveByok = async (activateThis = false) => {
    if (!draft) return;
    const next: OpenmiConfig = {
      ...draft,
      ...(activateThis
        ? {
            activeSource: 'byok',
            activeProvider: selectedProvider,
            activeModel:
              draft.providers[selectedProvider].defaultModel ||
              draft.providers[selectedProvider].models[0] ||
              draft.activeModel,
          }
        : {}),
    };
    await onSaveConfig(next);
    onToast(
      activateThis
        ? `Saved & switched to ${next.providers[selectedProvider].name}`
        : 'Saved local provider settings'
    );
  };

  const handleOAuth = async (provider: 'google' | 'github') => {
    setAuthError(null);
    try {
      await window.openmi.cloudStartOAuth(provider);
      onToast(`Opened ${provider === 'google' ? 'Google' : 'GitHub'} sign-in in your browser`);
    } catch (err) {
      setAuthError(formatDesktopUiError(err, 'Failed to start OAuth sign-in'));
    }
  };

  const handleCloudAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    setAuthError(null);
    try {
      if (authMode === 'quick') {
        await window.openmi.cloudQuickLogin(quickCode);
        setQuickCode('');
        onToast('Signed in to Openmi Cloud');
      } else if (authMode === 'signin') {
        await window.openmi.cloudSignInEmail(email, password);
        setPassword('');
        onToast('Signed in to Openmi Cloud');
      } else {
        const res = await window.openmi.cloudSignUpEmail(email, password);
        setPassword('');
        if (res.needsVerification) {
          onToast('Check your email to verify your Openmi account');
        } else {
          onToast('Account created & signed in');
        }
      }
      await onRefreshCloud();
    } catch (err) {
      setAuthError(formatDesktopUiError(err, 'Authentication failed'));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleAddCloudByok = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cbName.trim() || !cbBaseUrl.trim() || !cbApiKey.trim()) return;
    setCbBusy(true);
    try {
      await window.openmi.cloudAddProvider({
        preset: cbPreset,
        name: cbName.trim(),
        baseUrl: cbBaseUrl.trim(),
        apiKey: cbApiKey.trim(),
        models: cbModels
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      });
      setCbName('');
      setCbApiKey('');
      setShowAddCloudByok(false);
      await onRefreshCloud();
      onToast('Synced BYOK provider to Openmi Cloud');
    } catch (err) {
      onToast(formatDesktopUiError(err, 'Failed to sync provider'));
    } finally {
      setCbBusy(false);
    }
  };

  const handleSignOut = async () => {
    await window.openmi.cloudSignOut();
    await onRefreshCloud();
    onToast('Signed out of Openmi Cloud');
  };

  const handleAddMcp = async () => {
    if (!draft || !mcpName.trim() || !mcpCommand.trim()) return;
    const entry: McpServerConfig = {
      id: mcpName.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_'),
      name: mcpName.trim(),
      command: mcpCommand.trim(),
      args: mcpArgs.trim() ? mcpArgs.trim().split(/\s+/) : [],
      enabled: true,
    };
    const next: OpenmiConfig = {
      ...draft,
      mcpServers: [...draft.mcpServers, entry],
    };
    setDraft(next);
    setMcpName('');
    setMcpCommand('');
    setMcpArgs('');
    await onSaveConfig(next);
    setMcpSyncing(true);
    try {
      const statuses = await window.openmi.mcpSync();
      setMcpStatuses(statuses);
      onToast(`Connected MCP server "${entry.name}"`);
    } finally {
      setMcpSyncing(false);
    }
  };

  const handleDeleteMcp = async (id: string) => {
    if (!draft) return;
    const next: OpenmiConfig = {
      ...draft,
      mcpServers: draft.mcpServers.filter((s) => s.id !== id),
    };
    setDraft(next);
    await onSaveConfig(next);
    const statuses = await window.openmi.mcpSync();
    setMcpStatuses(statuses);
  };

  const handleSyncMcp = async () => {
    setMcpSyncing(true);
    try {
      const statuses = await window.openmi.mcpSync();
      setMcpStatuses(statuses);
      onToast('Synced MCP servers');
    } finally {
      setMcpSyncing(false);
    }
  };

  return (
    <AnimatePresence>
      {open && draft && activeProv && (
        <motion.div
          key="settings-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2, ease: EASE_OUT_EXPO }}
          onClick={onClose}
          className="fixed inset-0 z-40 flex justify-end bg-[var(--bg-overlay)] backdrop-blur-[2px]"
        >
          <motion.div
            key="settings-panel"
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%', transition: { duration: 0.2, ease: EASE_OUT_EXPO } }}
            transition={SPRING_SMOOTH}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg h-full bg-[var(--bg-elevated)] border-l border-[var(--border-subtle)] flex flex-col shadow-2xl"
          >
            {/* Header */}
            <div className="h-12 px-4 border-b border-[var(--border-subtle)] flex items-center justify-between shrink-0">
              <span className="text-sm font-semibold text-[var(--text-primary)]">Settings</span>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close settings"
                className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Appearance Selector (Codex Style) */}
            <div className="px-4 py-2.5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 shrink-0">
              <span className="text-xs font-medium text-[var(--text-secondary)]">Appearance</span>
              <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                {(
                  [
                    { id: 'system', label: 'System', icon: Monitor },
                    { id: 'dark', label: 'Dark', icon: Moon },
                    { id: 'light', label: 'Light', icon: Sun },
                  ] as const
                ).map((item) => {
                  const Icon = item.icon;
                  const active = themePreference === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onChangeTheme(item.id)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-colors ${
                        active
                          ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-xs'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <Icon className="w-3 h-3" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Usage Analytics Opt-Out Toggle */}
            <div className="px-4 py-2.5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <div className="text-xs font-medium text-[var(--text-secondary)]">Usage Analytics</div>
                <div className="text-[10.5px] text-[var(--text-faint)] leading-snug">
                  Active presence, model tier &amp; BYOK provider slug. Never prompts, code, or API keys.
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={draft.telemetryEnabled !== false}
                onClick={() => {
                  const nextEnabled = draft.telemetryEnabled === false;
                  const next: OpenmiConfig = { ...draft, telemetryEnabled: nextEnabled };
                  setDraft(next);
                  void onSaveConfig(next).then(() => {
                    onToast(nextEnabled ? 'Usage analytics enabled' : 'Usage analytics turned off');
                  });
                }}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors ${
                  draft.telemetryEnabled !== false
                    ? 'bg-[var(--accent-primary)] border-[var(--accent-primary)]'
                    : 'bg-[var(--bg-surface)] border-[var(--border-strong)]'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-[var(--bg-elevated)] shadow-xs transition-transform ${
                    draft.telemetryEnabled !== false ? 'translate-x-4' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>

            {/* Tabs */}
            <div className="px-4 pt-2.5 pb-2 flex items-center gap-1.5 border-b border-[var(--border-subtle)] shrink-0">
              {[
                { id: 'byok' as const, label: 'Local BYOK', icon: KeyRound },
                { id: 'cloud' as const, label: 'Openmi Cloud', icon: Cloud },
                { id: 'mcp' as const, label: 'MCP Servers', icon: Server },
              ].map((t) => {
                const Icon = t.icon;
                const active = tab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTab(t.id)}
                    className={`relative flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                      active
                        ? 'text-[var(--text-primary)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="settings-tab-pill"
                        transition={SPRING_SNAPPY}
                        className="absolute inset-0 rounded-lg bg-[var(--bg-surface-active)] border border-[var(--border-strong)]"
                      />
                    )}
                    <Icon className="relative z-10 w-3.5 h-3.5" />
                    <span className="relative z-10">{t.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {tab === 'byok' && (
            <>
              <div className="text-[11px] font-mono-code text-[var(--text-faint)] bg-[var(--bg-app)] border border-[var(--border-subtle)] rounded-lg px-3 py-2">
                Stored locally in: {draft.configPath}
              </div>

              {/* models.dev 200+ Provider Discovery */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[11px] font-medium text-[var(--text-secondary)]">
                    Discover providers & models via models.dev ({catalogProviders.length} available)
                  </div>
                  <button
                    type="button"
                    disabled={catalogLoading}
                    onClick={() => {
                      setCatalogLoading(true);
                      window.openmi
                        .catalogGetProviders(true)
                        .then((list) => {
                          setCatalogProviders(list);
                          onToast(`Loaded ${list.length} providers from models.dev`);
                        })
                        .catch(() => onToast('Failed to refresh models.dev catalog'))
                        .finally(() => setCatalogLoading(false));
                    }}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] border border-[var(--border-subtle)]"
                  >
                    <RefreshCw className={`w-3 h-3 ${catalogLoading ? 'animate-spin' : ''}`} />
                    Refresh
                  </button>
                </div>
                <input
                  type="text"
                  value={catalogSearch}
                  onChange={(e) => setCatalogSearch(e.target.value)}
                  placeholder="Search 200+ providers (e.g. mistral, xai, fireworks, together, perplexity)..."
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--border-strong)]"
                />
                {catalogSearch.trim().length > 0 && (
                  <div className="max-h-36 overflow-y-auto space-y-1">
                    {catalogProviders
                      .filter((cp) => {
                        const q = catalogSearch.trim().toLowerCase();
                        return cp.name.toLowerCase().includes(q) || cp.id.toLowerCase().includes(q);
                      })
                      .slice(0, 12)
                      .map((cp) => (
                        <button
                          key={cp.id}
                          type="button"
                          onClick={() => {
                            const existing = draft.providers[cp.id];
                            const modelIds = cp.models.slice(0, 25).map((m) => m.id);
                            const ctxWindows: Record<string, number> = {};
                            const maxOutputs: Record<string, number> = {};
                            for (const m of cp.models.slice(0, 25)) {
                              ctxWindows[m.id] = m.contextWindow;
                              maxOutputs[m.id] = m.maxOutput;
                            }
                            setDraft({
                              ...draft,
                              providers: {
                                ...draft.providers,
                                [cp.id]: {
                                  id: cp.id,
                                  name: cp.name,
                                  enabled: existing?.enabled ?? true,
                                  apiKey: existing?.apiKey ?? '',
                                  baseUrl: existing?.baseUrl || cp.apiUrl,
                                  defaultModel: existing?.defaultModel || modelIds[0] || '',
                                  models: modelIds.length > 0 ? modelIds : existing?.models ?? [],
                                  apiFormat: cp.apiFormat,
                                  modelContextWindows: ctxWindows,
                                  modelMaxOutputs: maxOutputs,
                                },
                              },
                            });
                            setSelectedProvider(cp.id);
                            setCatalogSearch('');
                            onToast(`Imported ${cp.name} (${cp.models.length} models)`);
                          }}
                          className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-left text-xs bg-[var(--bg-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-subtle)]"
                        >
                          <span className="font-medium text-[var(--text-primary)]">{cp.name}</span>
                          <span className="text-[11px] text-[var(--text-muted)]">
                            {cp.models.length} models · Add
                          </span>
                        </button>
                      ))}
                  </div>
                )}
              </div>

              {/* Provider Pills */}
              <div className="flex flex-wrap gap-1.5">
                {(Object.keys(draft.providers) as ByokProviderId[]).map((id) => {
                  const p = draft.providers[id];
                  const active = selectedProvider === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setSelectedProvider(id)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                        active
                          ? 'bg-[var(--bg-surface-active)] border-[var(--border-strong)] text-[var(--text-primary)]'
                          : 'bg-[var(--bg-app)] border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {p.name}
                      {p.enabled && (
                        <span className="ml-1.5 inline-block w-1.5 h-1.5 rounded-full bg-emerald-400 align-middle" />
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Selected Provider Form */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="text-sm font-medium text-[var(--text-primary)]">{activeProv.name}</div>
                  <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={activeProv.enabled}
                      onChange={(e) => updateProviderField('enabled', e.target.checked)}
                      className="accent-[var(--text-primary)]"
                    />
                    Enabled
                  </label>
                </div>

                <div>
                  <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                    API Key {selectedProvider === 'ollama' ? '(optional for local Ollama)' : ''}
                  </label>
                  <input
                    type="password"
                    value={activeProv.apiKey}
                    onChange={(e) => updateProviderField('apiKey', e.target.value)}
                    placeholder={selectedProvider === 'ollama' ? 'ollama' : 'sk-...'}
                    className="w-full px-3 py-2 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] focus:border-[var(--border-strong)] focus:outline-none text-xs font-mono-code text-[var(--text-primary)]"
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-[var(--text-muted)] mb-1">Base URL</label>
                  <input
                    type="text"
                    value={activeProv.baseUrl}
                    onChange={(e) => updateProviderField('baseUrl', e.target.value)}
                    placeholder="https://api.openai.com/v1"
                    className="w-full px-3 py-2 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] focus:border-[var(--border-strong)] focus:outline-none text-xs font-mono-code text-[var(--text-primary)]"
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-[var(--text-muted)] mb-1">Default Model</label>
                  <input
                    type="text"
                    value={activeProv.defaultModel}
                    onChange={(e) => updateProviderField('defaultModel', e.target.value)}
                    placeholder="gpt-4.1"
                    className="w-full px-3 py-2 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] focus:border-[var(--border-strong)] focus:outline-none text-xs font-mono-code text-[var(--text-primary)]"
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                    Available Models (comma-separated)
                  </label>
                  <input
                    type="text"
                    value={activeProv.models.join(', ')}
                    onChange={(e) =>
                      updateProviderField(
                        'models',
                        e.target.value
                          .split(',')
                          .map((s) => s.trim())
                          .filter(Boolean)
                      )
                    }
                    className="w-full px-3 py-2 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] focus:border-[var(--border-strong)] focus:outline-none text-xs font-mono-code text-[var(--text-primary)]"
                  />
                </div>

                <div className="pt-2 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleSaveByok(false)}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-active)] text-[var(--text-primary)] transition-colors"
                  >
                    <Save className="w-3.5 h-3.5" />
                    Save config.toml
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveByok(true)}
                    className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium text-white bg-[var(--accent-primary)] hover:bg-[var(--accent-primary-hover)] !text-[var(--accent-primary-text)] transition-all"
                  >
                    Save & Use Provider
                  </button>
                </div>
              </div>
            </>
          )}

          {tab === 'cloud' && (
            <div className="space-y-4">
              {!cloudAuth.signedIn ? (
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-4 space-y-3.5">
                  {/* OAuth PKCE Buttons (openmi://auth-callback) */}
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => void handleOAuth('google')}
                      className="flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-xs font-medium bg-[var(--bg-elevated)] hover:bg-[var(--bg-surface-hover)] border border-white/[0.09] text-[var(--text-primary)] transition-colors"
                    >
                      Continue with Google
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleOAuth('github')}
                      className="flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-xs font-medium bg-[var(--bg-elevated)] hover:bg-[var(--bg-surface-hover)] border border-white/[0.09] text-[var(--text-primary)] transition-colors"
                    >
                      Continue with GitHub
                    </button>
                  </div>

                  <div className="flex items-center gap-2 text-[10px] uppercase tracking-wider text-zinc-600">
                    <div className="flex-1 h-px bg-[var(--bg-surface-active)]" />
                    <span>or</span>
                    <div className="flex-1 h-px bg-[var(--bg-surface-active)]" />
                  </div>

                  <form onSubmit={handleCloudAuth} className="space-y-3">
                    <div className="flex items-center gap-1.5">
                      {(
                        [
                          ['signin', 'Sign In'],
                          ['signup', 'Sign Up'],
                          ['quick', 'Quick Code'],
                        ] as const
                      ).map(([m, label]) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => {
                            setAuthMode(m);
                            setAuthError(null);
                          }}
                          className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                            authMode === m
                              ? 'bg-[var(--bg-surface-active)] text-[var(--text-primary)] border border-[var(--border-strong)]'
                              : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    {authMode === 'quick' ? (
                      <div>
                        <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                          8-Character Quick Login Code (from openmi.space/dashboard)
                        </label>
                        <input
                          type="text"
                          required
                          value={quickCode}
                          onChange={(e) => setQuickCode(e.target.value)}
                          placeholder="ABCD-1234"
                          className="w-full px-3 py-2 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] focus:border-[var(--border-strong)] focus:outline-none text-xs font-mono-code uppercase text-[var(--text-primary)]"
                        />
                      </div>
                    ) : (
                      <>
                        <div>
                          <label className="block text-[11px] text-[var(--text-muted)] mb-1">Email</label>
                          <input
                            type="email"
                            required
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            placeholder="you@example.com"
                            className="w-full px-3 py-2 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] focus:border-[var(--border-strong)] focus:outline-none text-xs text-[var(--text-primary)]"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-[var(--text-muted)] mb-1">Password</label>
                          <input
                            type="password"
                            required
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            placeholder="••••••••"
                            className="w-full px-3 py-2 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] focus:border-[var(--border-strong)] focus:outline-none text-xs text-[var(--text-primary)]"
                          />
                        </div>
                      </>
                    )}

                    {authError && (
                      <div className="text-xs text-[var(--status-danger-text)] bg-[var(--status-danger-bg)] border border-[var(--status-danger-border)] rounded-lg px-3 py-2">
                        {authError}
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={authBusy}
                      className="w-full py-2 rounded-lg text-xs font-medium text-white bg-[var(--accent-primary)] hover:bg-[var(--accent-primary-hover)] !text-[var(--accent-primary-text)] disabled:opacity-50"
                    >
                      {authBusy
                        ? 'Connecting...'
                        : authMode === 'quick'
                          ? 'Exchange Quick Login Code'
                          : authMode === 'signin'
                            ? 'Sign In to Openmi Cloud'
                            : 'Create Openmi Account'}
                    </button>
                  </form>
                </div>
              ) : (
                <>
                  {/* Signed-In Account & Token Wallet */}
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="text-xs font-medium text-[var(--text-primary)]">{cloudAuth.email}</div>
                        <div className="text-[11px] text-[var(--text-faint)] mt-0.5 uppercase tracking-wider">
                          Plan: <span className="text-[var(--text-primary)]">{cloudCredits?.plan ?? 'free'}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void onRefreshCloud()}
                          title="Refresh balance"
                          className="p-1.5 rounded-lg bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-active)] text-[var(--text-secondary)]"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleSignOut()}
                          title="Sign out"
                          className="p-1.5 rounded-lg bg-[var(--bg-surface)] hover:bg-rose-500/20 text-[var(--text-secondary)] hover:text-[var(--status-danger-text)]"
                        >
                          <LogOut className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {cloudCredits && (
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <div className="p-2.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)]">
                          <div className="text-[10px] uppercase text-[var(--text-faint)]">Spendable Quota</div>
                          <div className="text-sm font-semibold text-[var(--text-primary)] mt-0.5">
                            {formatUnits(cloudCredits.spendableUnits)}
                          </div>
                        </div>
                        <div className="p-2.5 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)]">
                          <div className="text-[10px] uppercase text-[var(--text-faint)]">Wallet Coins</div>
                          <div className="text-sm font-semibold text-[var(--text-secondary)] mt-0.5">
                            {cloudCredits.walletCredit}
                          </div>
                        </div>
                      </div>
                    )}

                    {freePoolPct !== null && (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-[var(--text-muted)]">Free Pool Availability</span>
                          <span className="font-mono-code text-[var(--text-primary)]">{freePoolPct}%</span>
                        </div>
                        <div className="h-1.5 rounded-full bg-[var(--bg-surface)] overflow-hidden">
                          <div
                            className="h-full bg-[var(--accent-primary)] hover:bg-[var(--accent-primary-hover)] !text-[var(--accent-primary-text)]"
                            style={{ width: `${Math.min(100, Math.max(0, freePoolPct))}%` }}
                          />
                        </div>
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={() =>
                        void window.openmi.openExternal(
                          cloudCredits?.payUrl || 'https://www.openmi.space/pay'
                        )
                      }
                      className="w-full flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-medium bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-active)] text-[var(--text-primary)] transition-colors"
                    >
                      Top Up / Manage Plan on openmi.space
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Cloud-Synced BYOK Providers */}
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-4 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-[var(--text-primary)]">
                        Cloud-Synced BYOK Providers
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setShowAddCloudByok((v) => !v)}
                          className="text-[11px] text-[var(--text-secondary)] hover:underline flex items-center gap-1"
                        >
                          <Plus className="w-3 h-3" /> Add
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void window.openmi.openExternal('https://www.openmi.space/provider')
                          }
                          className="text-[11px] text-[var(--text-primary)] hover:underline flex items-center gap-1"
                        >
                          Web <ExternalLink className="w-3 h-3" />
                        </button>
                      </div>
                    </div>

                    {showAddCloudByok && (
                      <form
                        onSubmit={handleAddCloudByok}
                        className="p-3 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] space-y-2"
                      >
                        <div className="grid grid-cols-2 gap-2">
                          <input
                            type="text"
                            required
                            value={cbName}
                            onChange={(e) => setCbName(e.target.value)}
                            placeholder="Label (e.g. My OpenAI)"
                            className="px-2.5 py-1.5 rounded-md bg-[var(--bg-app)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                          />
                          <select
                            value={cbPreset}
                            onChange={(e) => {
                              const p = e.target.value;
                              setCbPreset(p);
                              const urls: Record<string, string> = {
                                openai: 'https://api.openai.com/v1',
                                openrouter: 'https://openrouter.ai/api/v1',
                                anthropic: 'https://api.anthropic.com/v1',
                                gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
                                deepseek: 'https://api.deepseek.com/v1',
                                groq: 'https://api.groq.com/openai/v1',
                                custom: '',
                              };
                              setCbBaseUrl(urls[p] ?? '');
                            }}
                            className="px-2 py-1.5 rounded-md bg-[var(--bg-app)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
                          >
                            <option value="openai">OpenAI</option>
                            <option value="openrouter">OpenRouter</option>
                            <option value="anthropic">Anthropic</option>
                            <option value="gemini">Google Gemini</option>
                            <option value="deepseek">DeepSeek</option>
                            <option value="groq">Groq</option>
                            <option value="custom">Custom</option>
                          </select>
                        </div>
                        <input
                          type="text"
                          required
                          value={cbBaseUrl}
                          onChange={(e) => setCbBaseUrl(e.target.value)}
                          placeholder="Base URL"
                          className="w-full px-2.5 py-1.5 rounded-md bg-[var(--bg-app)] border border-[var(--border-subtle)] text-xs font-mono-code text-[var(--text-primary)]"
                        />
                        <input
                          type="password"
                          required
                          value={cbApiKey}
                          onChange={(e) => setCbApiKey(e.target.value)}
                          placeholder="API Key (encrypted server-side)"
                          className="w-full px-2.5 py-1.5 rounded-md bg-[var(--bg-app)] border border-[var(--border-subtle)] text-xs font-mono-code text-[var(--text-primary)]"
                        />
                        <input
                          type="text"
                          value={cbModels}
                          onChange={(e) => setCbModels(e.target.value)}
                          placeholder="Models (comma-separated)"
                          className="w-full px-2.5 py-1.5 rounded-md bg-[var(--bg-app)] border border-[var(--border-subtle)] text-xs font-mono-code text-[var(--text-primary)]"
                        />
                        <button
                          type="submit"
                          disabled={cbBusy}
                          className="px-3 py-1.5 rounded-md text-xs font-medium text-white bg-[var(--accent-primary)] hover:bg-[var(--accent-primary-hover)] !text-[var(--accent-primary-text)] disabled:opacity-50"
                        >
                          {cbBusy ? 'Syncing...' : 'Save to Openmi Cloud'}
                        </button>
                      </form>
                    )}

                    {cloudProviders.length === 0 ? (
                      <div className="text-xs text-[var(--text-faint)]">
                        No cloud-synced BYOK providers yet.
                      </div>
                    ) : (
                      cloudProviders.map((cp) => (
                        <div
                          key={cp.id}
                          className="flex items-center justify-between px-3 py-2 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)]"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-[var(--text-primary)] truncate">
                              {cp.name}
                            </div>
                            <div className="text-[10px] font-mono-code text-[var(--text-faint)] truncate">
                              {cp.apiKeyHint || cp.baseUrl}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={async () => {
                              await window.openmi.cloudDeleteProvider(cp.id);
                              await onRefreshCloud();
                            }}
                            className="p-1 rounded text-[var(--text-faint)] hover:text-[var(--status-danger-text)] hover:bg-[var(--status-danger-bg)]"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {tab === 'mcp' && (
            <div className="space-y-4">
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-medium text-[var(--text-primary)]">Add MCP Stdio Server</div>
                  <button
                    type="button"
                    disabled={mcpSyncing}
                    onClick={() => void handleSyncMcp()}
                    className="inline-flex items-center gap-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-secondary)] disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${mcpSyncing ? 'animate-spin' : ''}`} />
                    Reconnect
                  </button>
                </div>
                <input
                  type="text"
                  value={mcpName}
                  onChange={(e) => setMcpName(e.target.value)}
                  placeholder="Server name (e.g. filesystem)"
                  className="w-full px-3 py-2 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] focus:border-[var(--border-strong)] focus:outline-none text-xs text-[var(--text-primary)]"
                />
                <input
                  type="text"
                  value={mcpCommand}
                  onChange={(e) => setMcpCommand(e.target.value)}
                  placeholder="Command (e.g. npx)"
                  className="w-full px-3 py-2 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] focus:border-[var(--border-strong)] focus:outline-none text-xs font-mono-code text-[var(--text-primary)]"
                />
                <input
                  type="text"
                  value={mcpArgs}
                  onChange={(e) => setMcpArgs(e.target.value)}
                  placeholder="Args (e.g. -y @modelcontextprotocol/server-github)"
                  className="w-full px-3 py-2 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] focus:border-[var(--border-strong)] focus:outline-none text-xs font-mono-code text-[var(--text-primary)]"
                />
                <button
                  type="button"
                  onClick={() => void handleAddMcp()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-white bg-[var(--accent-primary)] hover:bg-[var(--accent-primary-hover)] !text-[var(--accent-primary-text)]"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add & Connect
                </button>
              </div>

              <div className="space-y-2">
                {draft.mcpServers.length === 0 ? (
                  <div className="text-xs text-[var(--text-faint)] px-1">
                    No MCP servers configured in ~/.openmi/config.toml.
                  </div>
                ) : (
                  draft.mcpServers.map((srv) => {
                    const st = mcpStatuses.find((s) => s.id === srv.id);
                    const badge =
                      st?.status === 'connected' ? (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--status-success-bg)] text-[var(--status-success-text)] border border-[var(--status-success-border)]">
                          connected · {st.toolCount} tools
                        </span>
                      ) : st?.status === 'error' ? (
                        <span
                          title={st.error}
                          className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--status-danger-bg)] text-[var(--status-danger-text)] border border-[var(--status-danger-border)]"
                        >
                          error
                        </span>
                      ) : st?.status === 'connecting' ? (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-surface-active)] text-[var(--text-secondary)]">
                          connecting...
                        </span>
                      ) : (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-surface)] text-[var(--text-muted)]">
                          offline
                        </span>
                      );

                    return (
                      <div
                        key={srv.id}
                        className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-[var(--bg-app)] border border-[var(--border-subtle)]"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-medium text-[var(--text-primary)]">{srv.name}</span>
                            {badge}
                          </div>
                          <div className="text-[11px] font-mono-code text-[var(--text-faint)] truncate mt-0.5">
                            {srv.command} {srv.args.join(' ')}
                          </div>
                          {st?.error && (
                            <div className="text-[10px] text-rose-400 truncate mt-0.5">
                              {st.error}
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleDeleteMcp(srv.id)}
                          className="p-1.5 rounded-lg text-[var(--text-faint)] hover:text-[var(--status-danger-text)] hover:bg-[var(--status-danger-bg)] shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
            </div>

            {/* Footer with Re-run Setup Wizard */}
            <div className="px-4 py-3 border-t border-[var(--border-subtle)] bg-[var(--bg-code)] flex items-center justify-between shrink-0">
              <span className="text-[11px] text-[var(--text-faint)]">Need to reconfigure onboarding?</span>
              <motion.button
                type="button"
                whileHover={{ scale: 1.03 }}
                whileTap={{ scale: 0.96 }}
                transition={SPRING_SNAPPY}
                onClick={onRerunSetup}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-[var(--text-primary)] bg-[var(--bg-surface-active)] hover:bg-[var(--bg-surface-active)] border border-[var(--border-strong)] transition-colors"
              >
                <Sparkles className="w-3.5 h-3.5 text-[var(--text-primary)]" />
                Re-run Setup
              </motion.button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
