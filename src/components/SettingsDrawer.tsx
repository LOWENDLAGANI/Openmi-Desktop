import React, { useEffect, useState } from 'react';
import {
  Cloud,
  ExternalLink,
  KeyRound,
  LogOut,
  Plus,
  RefreshCw,
  Save,
  Server,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ByokProviderId,
  CloudAuthState,
  CloudCredits,
  CloudProviderInfo,
  McpServerConfig,
  OpenmiConfig,
} from '../types/openmi';

interface SettingsDrawerProps {
  open: boolean;
  config: OpenmiConfig | null;
  cloudAuth: CloudAuthState;
  cloudCredits: CloudCredits | null;
  freePoolPct: number | null;
  cloudProviders: CloudProviderInfo[];
  onClose: () => void;
  onSaveConfig: (next: OpenmiConfig) => Promise<OpenmiConfig>;
  onRefreshCloud: () => Promise<void>;
  onToast: (msg: string) => void;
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
  onClose,
  onSaveConfig,
  onRefreshCloud,
  onToast,
}) => {
  const [tab, setTab] = useState<'cloud' | 'byok' | 'mcp'>('byok');
  const [draft, setDraft] = useState<OpenmiConfig | null>(config);
  const [selectedProvider, setSelectedProvider] = useState<ByokProviderId>('openai');

  // Cloud auth form state
  const [authMode, setAuthMode] = useState<'signin' | 'signup' | 'quick'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [quickCode, setQuickCode] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // MCP add form
  const [mcpName, setMcpName] = useState('');
  const [mcpCommand, setMcpCommand] = useState('');
  const [mcpArgs, setMcpArgs] = useState('');

  useEffect(() => {
    if (config) {
      setDraft(JSON.parse(JSON.stringify(config)) as OpenmiConfig);
      setSelectedProvider(config.activeProvider);
    }
  }, [config, open]);

  if (!open || !draft) return null;

  const activeProv = draft.providers[selectedProvider];

  const updateProviderField = <K extends keyof typeof activeProv>(
    key: K,
    val: (typeof activeProv)[K]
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
        : 'Saved ~/.openmi/config.toml'
    );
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
      setAuthError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    await window.openmi.cloudSignOut();
    await onRefreshCloud();
    onToast('Signed out of Openmi Cloud');
  };

  const handleAddMcp = async () => {
    if (!mcpName.trim() || !mcpCommand.trim()) return;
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
    onToast(`Added MCP server "${entry.name}"`);
  };

  const handleDeleteMcp = async (id: string) => {
    const next: OpenmiConfig = {
      ...draft,
      mcpServers: draft.mcpServers.filter((s) => s.id !== id),
    };
    setDraft(next);
    await onSaveConfig(next);
  };

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/60 backdrop-blur-[2px]">
      <div className="w-full max-w-lg h-full bg-[#111114] border-l border-white/[0.08] flex flex-col shadow-2xl">
        {/* Header */}
        <div className="h-12 px-4 border-b border-white/[0.08] flex items-center justify-between shrink-0">
          <span className="text-sm font-semibold text-zinc-100">Settings, BYOK & Cloud</span>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="px-4 pt-3 pb-2 flex items-center gap-1.5 border-b border-white/[0.06]">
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
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                  active
                    ? 'bg-gradient-to-r from-pink-500/20 to-purple-500/20 text-zinc-100 border border-pink-500/35'
                    : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.04] border border-transparent'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {tab === 'byok' && (
            <>
              <div className="text-[11px] font-mono-code text-zinc-500 bg-[#09090B] border border-white/[0.06] rounded-lg px-3 py-2">
                Stored locally in: {draft.configPath}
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
                          ? 'bg-pink-500/15 border-pink-500/45 text-pink-200'
                          : 'bg-[#09090B] border-white/[0.07] text-zinc-400 hover:text-zinc-200'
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
              <div className="rounded-xl border border-white/[0.08] bg-[#09090B] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="text-sm font-medium text-zinc-100">{activeProv.name}</div>
                  <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={activeProv.enabled}
                      onChange={(e) => updateProviderField('enabled', e.target.checked)}
                      className="accent-pink-500"
                    />
                    Enabled
                  </label>
                </div>

                <div>
                  <label className="block text-[11px] text-zinc-400 mb-1">
                    API Key {selectedProvider === 'ollama' ? '(optional for local Ollama)' : ''}
                  </label>
                  <input
                    type="password"
                    value={activeProv.apiKey}
                    onChange={(e) => updateProviderField('apiKey', e.target.value)}
                    placeholder={selectedProvider === 'ollama' ? 'ollama' : 'sk-...'}
                    className="w-full px-3 py-2 rounded-lg bg-[#111114] border border-white/[0.08] focus:border-pink-500/60 focus:outline-none text-xs font-mono-code text-zinc-100"
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-zinc-400 mb-1">Base URL</label>
                  <input
                    type="text"
                    value={activeProv.baseUrl}
                    onChange={(e) => updateProviderField('baseUrl', e.target.value)}
                    placeholder="https://api.openai.com/v1"
                    className="w-full px-3 py-2 rounded-lg bg-[#111114] border border-white/[0.08] focus:border-pink-500/60 focus:outline-none text-xs font-mono-code text-zinc-100"
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-zinc-400 mb-1">Default Model</label>
                  <input
                    type="text"
                    value={activeProv.defaultModel}
                    onChange={(e) => updateProviderField('defaultModel', e.target.value)}
                    placeholder="gpt-4.1"
                    className="w-full px-3 py-2 rounded-lg bg-[#111114] border border-white/[0.08] focus:border-pink-500/60 focus:outline-none text-xs font-mono-code text-zinc-100"
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-zinc-400 mb-1">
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
                    className="w-full px-3 py-2 rounded-lg bg-[#111114] border border-white/[0.08] focus:border-pink-500/60 focus:outline-none text-xs font-mono-code text-zinc-100"
                  />
                </div>

                <div className="pt-2 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleSaveByok(false)}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-white/[0.06] hover:bg-white/[0.1] text-zinc-200 transition-colors"
                  >
                    <Save className="w-3.5 h-3.5" />
                    Save config.toml
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveByok(true)}
                    className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium text-white bg-gradient-to-r from-pink-500 to-purple-500 hover:from-pink-400 hover:to-purple-400 transition-all"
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
                <form
                  onSubmit={handleCloudAuth}
                  className="rounded-xl border border-white/[0.08] bg-[#09090B] p-4 space-y-3"
                >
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
                            ? 'bg-pink-500/20 text-pink-200 border border-pink-500/40'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  {authMode === 'quick' ? (
                    <div>
                      <label className="block text-[11px] text-zinc-400 mb-1">
                        8-Character Quick Login Code (from openmi.space/dashboard)
                      </label>
                      <input
                        type="text"
                        required
                        value={quickCode}
                        onChange={(e) => setQuickCode(e.target.value)}
                        placeholder="ABCD-1234"
                        className="w-full px-3 py-2 rounded-lg bg-[#111114] border border-white/[0.08] focus:border-pink-500/60 focus:outline-none text-xs font-mono-code uppercase text-zinc-100"
                      />
                    </div>
                  ) : (
                    <>
                      <div>
                        <label className="block text-[11px] text-zinc-400 mb-1">Email</label>
                        <input
                          type="email"
                          required
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="you@example.com"
                          className="w-full px-3 py-2 rounded-lg bg-[#111114] border border-white/[0.08] focus:border-pink-500/60 focus:outline-none text-xs text-zinc-100"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-zinc-400 mb-1">Password</label>
                        <input
                          type="password"
                          required
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="••••••••"
                          className="w-full px-3 py-2 rounded-lg bg-[#111114] border border-white/[0.08] focus:border-pink-500/60 focus:outline-none text-xs text-zinc-100"
                        />
                      </div>
                    </>
                  )}

                  {authError && (
                    <div className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
                      {authError}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={authBusy}
                    className="w-full py-2 rounded-lg text-xs font-medium text-white bg-gradient-to-r from-pink-500 to-purple-500 hover:from-pink-400 hover:to-purple-400 disabled:opacity-50"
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
              ) : (
                <>
                  {/* Signed-In Account & Token Wallet */}
                  <div className="rounded-xl border border-white/[0.08] bg-[#09090B] p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="text-xs font-medium text-zinc-100">{cloudAuth.email}</div>
                        <div className="text-[11px] text-zinc-500 mt-0.5 uppercase tracking-wider">
                          Plan: <span className="text-pink-300">{cloudCredits?.plan ?? 'free'}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void onRefreshCloud()}
                          title="Refresh balance"
                          className="p-1.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-zinc-300"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleSignOut()}
                          title="Sign out"
                          className="p-1.5 rounded-lg bg-white/[0.05] hover:bg-rose-500/20 text-zinc-300 hover:text-rose-200"
                        >
                          <LogOut className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {cloudCredits && (
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <div className="p-2.5 rounded-lg bg-[#111114] border border-white/[0.06]">
                          <div className="text-[10px] uppercase text-zinc-500">Spendable Quota</div>
                          <div className="text-sm font-semibold text-zinc-100 mt-0.5">
                            {formatUnits(cloudCredits.spendableUnits)}
                          </div>
                        </div>
                        <div className="p-2.5 rounded-lg bg-[#111114] border border-white/[0.06]">
                          <div className="text-[10px] uppercase text-zinc-500">Wallet Coins</div>
                          <div className="text-sm font-semibold text-purple-300 mt-0.5">
                            {cloudCredits.walletCredit}
                          </div>
                        </div>
                      </div>
                    )}

                    {freePoolPct !== null && (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-zinc-400">Free Pool Availability</span>
                          <span className="font-mono-code text-pink-300">{freePoolPct}%</span>
                        </div>
                        <div className="h-1.5 rounded-full bg-white/[0.06] overflow-hidden">
                          <div
                            className="h-full bg-gradient-to-r from-pink-500 to-purple-500"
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
                      className="w-full flex items-center justify-center gap-1.5 py-2 rounded-lg text-xs font-medium bg-white/[0.06] hover:bg-white/[0.1] text-zinc-200 transition-colors"
                    >
                      Top Up / Manage Plan on openmi.space
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Cloud-Synced BYOK Providers */}
                  <div className="rounded-xl border border-white/[0.08] bg-[#09090B] p-4 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-zinc-200">
                        Cloud-Synced BYOK Providers
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          void window.openmi.openExternal('https://www.openmi.space/provider')
                        }
                        className="text-[11px] text-pink-300 hover:underline flex items-center gap-1"
                      >
                        Manage on Web <ExternalLink className="w-3 h-3" />
                      </button>
                    </div>
                    {cloudProviders.length === 0 ? (
                      <div className="text-xs text-zinc-500">
                        No cloud-synced BYOK providers yet.
                      </div>
                    ) : (
                      cloudProviders.map((cp) => (
                        <div
                          key={cp.id}
                          className="flex items-center justify-between px-3 py-2 rounded-lg bg-[#111114] border border-white/[0.06]"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-zinc-200 truncate">
                              {cp.name}
                            </div>
                            <div className="text-[10px] font-mono-code text-zinc-500 truncate">
                              {cp.apiKeyHint || cp.baseUrl}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={async () => {
                              await window.openmi.cloudDeleteProvider(cp.id);
                              await onRefreshCloud();
                            }}
                            className="p-1 rounded text-zinc-500 hover:text-rose-300 hover:bg-rose-500/15"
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
              <div className="rounded-xl border border-white/[0.08] bg-[#09090B] p-4 space-y-2.5">
                <div className="text-xs font-medium text-zinc-200">Add MCP Server</div>
                <input
                  type="text"
                  value={mcpName}
                  onChange={(e) => setMcpName(e.target.value)}
                  placeholder="Server name (e.g. filesystem)"
                  className="w-full px-3 py-2 rounded-lg bg-[#111114] border border-white/[0.08] focus:border-pink-500/60 focus:outline-none text-xs text-zinc-100"
                />
                <input
                  type="text"
                  value={mcpCommand}
                  onChange={(e) => setMcpCommand(e.target.value)}
                  placeholder="Command (e.g. npx)"
                  className="w-full px-3 py-2 rounded-lg bg-[#111114] border border-white/[0.08] focus:border-pink-500/60 focus:outline-none text-xs font-mono-code text-zinc-100"
                />
                <input
                  type="text"
                  value={mcpArgs}
                  onChange={(e) => setMcpArgs(e.target.value)}
                  placeholder="Args (e.g. -y @modelcontextprotocol/server-github)"
                  className="w-full px-3 py-2 rounded-lg bg-[#111114] border border-white/[0.08] focus:border-pink-500/60 focus:outline-none text-xs font-mono-code text-zinc-100"
                />
                <button
                  type="button"
                  onClick={() => void handleAddMcp()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-white bg-gradient-to-r from-pink-500 to-purple-500"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Server
                </button>
              </div>

              <div className="space-y-2">
                {draft.mcpServers.length === 0 ? (
                  <div className="text-xs text-zinc-500 px-1">
                    No MCP servers configured in ~/.openmi/config.toml.
                  </div>
                ) : (
                  draft.mcpServers.map((srv) => (
                    <div
                      key={srv.id}
                      className="flex items-center justify-between px-3 py-2.5 rounded-xl bg-[#09090B] border border-white/[0.08]"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-zinc-200">{srv.name}</div>
                        <div className="text-[11px] font-mono-code text-zinc-500 truncate">
                          {srv.command} {srv.args.join(' ')}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleDeleteMcp(srv.id)}
                        className="p-1.5 rounded-lg text-zinc-500 hover:text-rose-300 hover:bg-rose-500/15"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
