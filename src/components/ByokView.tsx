import React, { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, KeyRound, Plus, Power, RefreshCw, RotateCcw, Trash2, Zap } from "lucide-react";
import { ipc } from "../lib/ipc";

const BYOK_PRESETS: { id: string; label: string; baseUrl: string }[] = [
  { id: "gemini", label: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai" },
  { id: "groq", label: "Groq", baseUrl: "https://api.groq.com/openai/v1" },
  { id: "openrouter", label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1" },
  { id: "mistral", label: "Mistral", baseUrl: "https://api.mistral.ai/v1" },
  { id: "cerebras", label: "Cerebras", baseUrl: "https://api.cerebras.ai/v1" },
  { id: "sambanova", label: "SambaNova", baseUrl: "https://api.sambanova.ai/v1" },
  { id: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1" },
  { id: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1" },
  { id: "custom", label: "Custom OpenAI-Compatible", baseUrl: "" },
];

interface FreeApiPreset {
  id: string;
  label: string;
  base_url: string;
  default_model: string;
  context_window: number;
  key_url?: string;
  hint?: string;
}

const DEFAULT_FREE_API_PRESETS: FreeApiPreset[] = [
  { id: "gemini", label: "Google Gemini", base_url: "https://generativelanguage.googleapis.com/v1beta/openai", default_model: "gemini-2.5-flash", context_window: 1_000_000, key_url: "https://aistudio.google.com/apikey", hint: "Free tier via Google AI Studio (1M context)" },
  { id: "groq", label: "Groq", base_url: "https://api.groq.com/openai/v1", default_model: "llama-3.3-70b-versatile", context_window: 32_768, key_url: "https://console.groq.com/keys", hint: "Ultra-fast free tier (Llama 3.3 70B)" },
  { id: "openrouter", label: "OpenRouter", base_url: "https://openrouter.ai/api/v1", default_model: "openrouter/free", context_window: 128_000, key_url: "https://openrouter.ai/keys", hint: "Free community models router" },
  { id: "mistral", label: "Mistral", base_url: "https://api.mistral.ai/v1", default_model: "mistral-small-latest", context_window: 32_768, key_url: "https://console.mistral.ai/api-keys", hint: "Free La Plateforme experiment tier" },
  { id: "cerebras", label: "Cerebras", base_url: "https://api.cerebras.ai/v1", default_model: "llama-3.3-70b", context_window: 65_536, key_url: "https://cloud.cerebras.ai", hint: "High-speed free inference tier" },
  { id: "sambanova", label: "SambaNova", base_url: "https://api.sambanova.ai/v1", default_model: "Meta-Llama-3.3-70B-Instruct", context_window: 16_384, key_url: "https://cloud.sambanova.ai/apis", hint: "Free developer tier (Llama 3.3 70B)" },
];

interface SavedProvider {
  id?: string;
  name: string;
  preset?: string;
  base_url: string;
  api_key_hint?: string;
  models?: Array<string | { id: string; display_name?: string; context_window?: number }>;
  is_free_api?: boolean;
  free_api_enabled?: boolean;
  free_api_priority?: number;
  free_api_model?: string | null;
  free_api_context_window?: number;
  cooldown_remaining_secs?: number;
  last_error?: string | null;
}

function firstModelId(p: SavedProvider): string {
  if (p.free_api_model) return p.free_api_model;
  const first = p.models?.[0];
  if (!first) return "";
  return typeof first === "string" ? first : first.id || "";
}

export const ByokView: React.FC = () => {
  const [tab, setTab] = useState<"byok" | "free-api">("byok");
  const [providers, setProviders] = useState<SavedProvider[]>([]);
  const [freePresets, setFreePresets] = useState<FreeApiPreset[]>(DEFAULT_FREE_API_PRESETS);

  // Standard BYOK form state
  const [presetId, setPresetId] = useState("openrouter");
  const [name, setName] = useState("OpenRouter");
  const [baseUrl, setBaseUrl] = useState("https://openrouter.ai/api/v1");
  const [apiKey, setApiKey] = useState("");
  const [probedModels, setProbedModels] = useState<string[]>([]);
  const [selectedModels, setSelectedModels] = useState<string[]>([]);

  // Free API quick-add form state
  const [quickPreset, setQuickPreset] = useState<FreeApiPreset | null>(null);
  const [freeName, setFreeName] = useState("");
  const [freeBaseUrl, setFreeBaseUrl] = useState("");
  const [freeModel, setFreeModel] = useState("");
  const [freeCtx, setFreeCtx] = useState("32768");
  const [freeKey, setFreeKey] = useState("");

  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const loadProviders = async () => {
    try {
      const res = await ipc.cloudFunctionCall<{
        providers?: SavedProvider[];
        free_api_presets?: FreeApiPreset[];
      }>("providers", "GET");
      if (Array.isArray(res?.providers)) setProviders(res.providers);
      if (Array.isArray(res?.free_api_presets) && res.free_api_presets.length > 0) {
        setFreePresets(res.free_api_presets);
      }
    } catch {
      // ignore if offline
    }
  };

  useEffect(() => {
    loadProviders();
  }, []);

  const freeChain = providers
    .filter((p) => Boolean(p.is_free_api))
    .sort((a, b) => (a.free_api_priority ?? 100) - (b.free_api_priority ?? 100));
  const enabledFreeCount = freeChain.filter((p) => p.free_api_enabled !== false).length;
  const nonFreeProviders = providers.filter((p) => !p.is_free_api);

  const probeModels = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const ids = await ipc.cloudByokProbeModels(baseUrl, apiKey);
      setProbedModels(ids);
      setSelectedModels(ids.slice(0, 5));
      setNotice(`Found ${ids.length} models from ${baseUrl}/models`);
    } catch (e) {
      setNotice(String(e));
    } finally {
      setBusy(false);
    }
  };

  const saveProvider = async () => {
    if (!name.trim() || !baseUrl.trim() || !apiKey.trim()) {
      setNotice("Name, Base URL, and API Key are required.");
      return;
    }
    setBusy(true);
    try {
      await ipc.cloudFunctionCall("providers", "POST", {
        preset: presetId,
        name: name.trim(),
        base_url: baseUrl.trim(),
        api_key: apiKey.trim(),
        models: selectedModels,
      });
      setApiKey("");
      setNotice(`Saved BYOK provider "${name.trim()}".`);
      await loadProviders();
    } catch (e) {
      setNotice(String(e));
    } finally {
      setBusy(false);
    }
  };

  const deleteProvider = async (id?: string) => {
    if (!id) return;
    try {
      await ipc.cloudFunctionCall(`providers?id=${encodeURIComponent(id)}`, "DELETE");
      await loadProviders();
    } catch (e) {
      setNotice(String(e));
    }
  };

  const openFreePresetForm = (preset: FreeApiPreset) => {
    setQuickPreset(preset);
    setFreeName(preset.label);
    setFreeBaseUrl(preset.base_url);
    setFreeModel(preset.default_model);
    setFreeCtx(String(preset.context_window || 32768));
    setFreeKey("");
    setNotice(null);
  };

  const saveFreeApiPreset = async () => {
    if (!freeName.trim() || !freeBaseUrl.trim() || !freeModel.trim() || !freeKey.trim()) {
      setNotice("Name, Base URL, Free Model ID, and API Key are all required.");
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const parsedCtx = Math.max(4096, parseInt(freeCtx, 10) || 32768);
      await ipc.cloudFunctionCall("providers", "POST", {
        preset: quickPreset?.id || "custom",
        name: freeName.trim(),
        base_url: freeBaseUrl.trim(),
        api_key: freeKey.trim(),
        models: [{ id: freeModel.trim(), context_window: parsedCtx }],
        is_free_api: true,
        free_api_enabled: true,
        free_api_priority: freeChain.length + 1,
        free_api_model: freeModel.trim(),
        free_api_context_window: parsedCtx,
      });
      setQuickPreset(null);
      setFreeKey("");
      setNotice(`Added ${freeName.trim()} to Free API! Select "Free API (Auto)" in the model picker.`);
      await loadProviders();
    } catch (e) {
      setNotice(String(e));
    } finally {
      setBusy(false);
    }
  };

  const patchProvider = async (payload: Record<string, unknown>, msg?: string) => {
    setBusy(true);
    try {
      await ipc.cloudFunctionCall("providers", "PATCH", payload);
      if (msg) setNotice(msg);
      await loadProviders();
    } catch (e) {
      setNotice(String(e));
    } finally {
      setBusy(false);
    }
  };

  const moveFreeProvider = async (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= freeChain.length) return;
    const ids = freeChain.map((p) => p.id).filter((id): id is string => Boolean(id));
    if (ids.length !== freeChain.length) return;
    [ids[idx], ids[target]] = [ids[target], ids[idx]];
    await patchProvider({ reorder_free_api: ids });
  };

  return (
    <div className="h-full overflow-y-auto bg-[var(--bg)] p-6">
      <div className="mx-auto max-w-4xl space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold tracking-tight flex items-center gap-2 text-[var(--text)]">
              <KeyRound className="h-4 w-4 text-[var(--text-muted)]" /> Bring Your Own Key (BYOK)
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              Connect OpenAI-compatible keys or build a Free API auto-failover team. BYOK turns use
              0.0x Openmi quota.
            </p>
          </div>

          {/* BYOK / Free API button switcher */}
          <div className="inline-flex items-center rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1 text-xs">
            <button
              type="button"
              onClick={() => setTab("byok")}
              className={`rounded-md px-3 py-1.5 font-medium transition cursor-pointer ${
                tab === "byok"
                  ? "bg-[var(--surface-elevated)] text-[var(--text)] shadow-sm"
                  : "text-[var(--text-muted)] hover:text-[var(--text)]"
              }`}
            >
              BYOK Providers
            </button>
            <button
              type="button"
              onClick={() => setTab("free-api")}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition cursor-pointer ${
                tab === "free-api"
                  ? "bg-[var(--accent)]/15 text-[var(--accent)] shadow-sm"
                  : "text-[var(--text-muted)] hover:text-[var(--text)]"
              }`}
            >
              <Zap className="h-3.5 w-3.5" />
              Free API
              <span className="rounded-full bg-[var(--bg)] px-1.5 py-0.5 text-[10px] font-mono">
                {enabledFreeCount}
              </span>
            </button>
          </div>
        </div>

        {notice && (
          <div className="rounded-md border border-[var(--accent)]/35 bg-[var(--accent)]/10 px-3.5 py-2 text-xs text-[var(--text)]">
            {notice}
          </div>
        )}

        {tab === "free-api" ? (
          <div className="space-y-5">
            {/* Priority Failover Chain */}
            <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3 text-xs">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-[var(--text)] flex items-center gap-1.5">
                    <Zap className="h-4 w-4 text-amber-400" /> Free API Auto-Failover Chain
                  </h3>
                  <p className="mt-1 text-[11.5px] text-[var(--text-muted)] leading-relaxed">
                    Openmi tries #1 first. If it hits a rate limit or fails, it gets a 1-minute
                    timeout, older middle messages are trimmed if needed for a backup&apos;s smaller
                    context window, and your message instantly swaps to #2 — then quietly returns to
                    #1 once the timeout ends. Select{" "}
                    <span className="font-mono text-[var(--text)]">Free API (Auto)</span> in the
                    model picker.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={loadProviders}
                  className="rounded-md border border-[var(--border)] p-1.5 text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
                  title="Refresh cooldown status"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
              </div>

              {freeChain.length === 0 ? (
                <div className="rounded-md border border-dashed border-[var(--border)] bg-[var(--bg)]/50 p-5 text-center text-[var(--text-subtle)]">
                  No Free API keys in your failover chain yet. Pick a preset below to add your #1
                  choice (like Google Gemini, Groq, or OpenRouter).
                </div>
              ) : (
                <div className="space-y-2">
                  {freeChain.map((p, idx) => {
                    const enabled = p.free_api_enabled !== false;
                    const cd = p.cooldown_remaining_secs || 0;
                    const modelLabel = firstModelId(p) || "default";
                    const ctxK = Math.round((p.free_api_context_window || 32768) / 1000);
                    return (
                      <div
                        key={p.id || idx}
                        className={`flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 ${
                          enabled ? "" : "opacity-60"
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[var(--accent)]/40 bg-[var(--accent)]/15 text-[11px] font-bold text-[var(--accent)]">
                            #{idx + 1}
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="font-medium text-[var(--text)] truncate">{p.name}</span>
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                  !enabled
                                    ? "bg-[var(--surface)] text-[var(--text-subtle)]"
                                    : cd > 0
                                      ? "bg-amber-500/15 text-amber-300 border border-amber-500/30"
                                      : "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                                }`}
                              >
                                {!enabled ? "Paused" : cd > 0 ? `Cooldown · ${cd}s` : "Ready"}
                              </span>
                            </div>
                            <div className="font-mono text-[11px] text-[var(--text-muted)] truncate">
                              {modelLabel} · {ctxK}k ctx {p.api_key_hint ? `· ${p.api_key_hint}` : ""}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={busy || idx === 0}
                            onClick={() => moveFreeProvider(idx, -1)}
                            className="rounded border border-[var(--border)] p-1 text-[var(--text-muted)] hover:text-[var(--text)] disabled:opacity-35 cursor-pointer"
                            title="Move priority up"
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={busy || idx === freeChain.length - 1}
                            onClick={() => moveFreeProvider(idx, 1)}
                            className="rounded border border-[var(--border)] p-1 text-[var(--text-muted)] hover:text-[var(--text)] disabled:opacity-35 cursor-pointer"
                            title="Move priority down"
                          >
                            <ArrowDown className="h-3.5 w-3.5" />
                          </button>
                          {cd > 0 && p.id && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                patchProvider(
                                  { id: p.id, clear_cooldown: true },
                                  `Cleared timeout for ${p.name}.`,
                                )
                              }
                              className="rounded border border-amber-500/30 px-2 py-1 text-[11px] text-amber-300 hover:bg-amber-500/10 cursor-pointer inline-flex items-center gap-1"
                              title="Clear 1-minute cooldown"
                            >
                              <RotateCcw className="h-3 w-3" /> Reset
                            </button>
                          )}
                          {p.id && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                patchProvider({ id: p.id, free_api_enabled: !enabled })
                              }
                              className="rounded border border-[var(--border)] p-1 text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
                              title={enabled ? "Disable in failover chain" : "Enable in failover chain"}
                            >
                              <Power className={`h-3.5 w-3.5 ${enabled ? "text-emerald-400" : ""}`} />
                            </button>
                          )}
                          {p.id && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                patchProvider(
                                  { id: p.id, is_free_api: false },
                                  `Removed ${p.name} from Free API chain.`,
                                )
                              }
                              className="rounded p-1 text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
                              title="Remove from Free API chain"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Built-in Free API Presets */}
            <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3 text-xs">
              <h3 className="font-medium text-[var(--text)]">Quick-Add Free API Presets</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
                {freePresets.map((preset) => {
                  const inChain = freeChain.some((p) => p.preset === preset.id);
                  return (
                    <div
                      key={preset.id}
                      className="rounded-md border border-[var(--border)] bg-[var(--bg)] p-3 flex flex-col justify-between gap-2"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="font-semibold text-[var(--text)]">{preset.label}</span>
                          {inChain && (
                            <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                              In chain
                            </span>
                          )}
                        </div>
                        {preset.hint && (
                          <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">{preset.hint}</p>
                        )}
                        <div className="mt-1 font-mono text-[10.5px] text-[var(--text-subtle)] truncate">
                          {preset.default_model} · {Math.round(preset.context_window / 1000)}k ctx
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => openFreePresetForm(preset)}
                        className="inline-flex items-center justify-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--text)] hover:bg-[var(--surface-hover)] cursor-pointer"
                      >
                        <Plus className="h-3 w-3" /> {inChain ? "Add another key" : "Add key"}
                      </button>
                    </div>
                  );
                })}
              </div>

              {quickPreset && (
                <div className="mt-3 rounded-md border border-[var(--accent)]/40 bg-[var(--bg)] p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[var(--text)]">
                      Add {quickPreset.label} to Free API
                    </span>
                    <button
                      type="button"
                      onClick={() => setQuickPreset(null)}
                      className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text)] cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    <input
                      value={freeName}
                      onChange={(e) => setFreeName(e.target.value)}
                      placeholder="Display Name"
                      className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[var(--text)] outline-none"
                    />
                    <input
                      value={freeModel}
                      onChange={(e) => setFreeModel(e.target.value)}
                      placeholder="Free Model ID"
                      className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-mono text-[var(--text)] outline-none"
                    />
                    <input
                      value={freeBaseUrl}
                      onChange={(e) => setFreeBaseUrl(e.target.value)}
                      placeholder="Base URL"
                      className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-mono text-[var(--text)] outline-none"
                    />
                    <input
                      value={freeCtx}
                      onChange={(e) => setFreeCtx(e.target.value)}
                      placeholder="Context window (e.g. 32768)"
                      className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-mono text-[var(--text)] outline-none"
                    />
                  </div>
                  <input
                    type="password"
                    value={freeKey}
                    onChange={(e) => setFreeKey(e.target.value)}
                    placeholder="Paste your free API key..."
                    className="w-full rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-mono text-[var(--text)] outline-none"
                  />
                  <div className="flex items-center justify-between gap-2">
                    {quickPreset.key_url ? (
                      <a
                        href={quickPreset.key_url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[11px] text-[var(--accent)] hover:underline"
                      >
                        Get a free {quickPreset.label} API key &rarr;
                      </a>
                    ) : (
                      <span />
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={saveFreeApiPreset}
                      className="inline-flex items-center gap-1.5 rounded-md bg-[var(--primary)] px-3 py-1.5 font-medium text-[var(--primary-fg)] hover:opacity-90 cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" /> Add to Free API Chain
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Include Existing Saved BYOK Providers */}
            {nonFreeProviders.length > 0 && (
              <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 space-y-2 text-xs">
                <h3 className="font-medium text-[var(--text)]">Include Saved BYOK Providers</h3>
                {nonFreeProviders.map((p, idx) => (
                  <div
                    key={p.id || idx}
                    className="flex items-center justify-between rounded-md border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5"
                  >
                    <div>
                      <div className="font-medium text-[var(--text)]">{p.name}</div>
                      <div className="font-mono text-[11px] text-[var(--text-muted)]">
                        {firstModelId(p) || p.base_url}
                      </div>
                    </div>
                    {p.id && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          patchProvider(
                            {
                              id: p.id,
                              is_free_api: true,
                              free_api_enabled: true,
                              free_api_priority: freeChain.length + 1,
                              free_api_model: firstModelId(p),
                            },
                            `Added ${p.name} to your Free API failover chain.`,
                          )
                        }
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] px-2.5 py-1 text-[11px] font-medium text-[var(--text)] hover:bg-[var(--surface-hover)] cursor-pointer"
                      >
                        <Plus className="h-3 w-3" /> Add to Free API
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <>
            {/* Presets */}
            <div className="flex flex-wrap gap-1.5">
              {BYOK_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setPresetId(preset.id);
                    setName(preset.label);
                    setBaseUrl(preset.baseUrl);
                  }}
                  className={`rounded-md border px-2.5 py-1.5 text-xs transition cursor-pointer ${
                    name === preset.label
                      ? "border-[var(--border-strong)] bg-[var(--surface-elevated)] text-[var(--text)] font-medium"
                      : "border-[var(--border)] bg-[var(--surface)] text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text)]"
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            {/* Add / Probe Form */}
            <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3 text-xs">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Provider Name"
                  className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[var(--text)] placeholder:text-[var(--text-subtle)] outline-none focus:border-[var(--border-strong)]"
                />
                <input
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://api.openai.com/v1"
                  className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2 font-mono text-[var(--text)] placeholder:text-[var(--text-subtle)] outline-none focus:border-[var(--border-strong)]"
                />
                <input
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="API Key (sk-...)"
                  className="rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-2 font-mono text-[var(--text)] placeholder:text-[var(--text-subtle)] outline-none focus:border-[var(--border-strong)]"
                />
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={probeModels}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg)] px-3 py-1.5 font-medium text-[var(--text)] hover:bg-[var(--surface-hover)] transition cursor-pointer"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} /> Probe /models
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={saveProvider}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[var(--primary)] px-3 py-1.5 font-medium text-[var(--primary-fg)] hover:opacity-90 transition cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" /> Save Provider
                </button>
              </div>

              {probedModels.length > 0 && (
                <div className="max-h-40 overflow-y-auto rounded-md border border-[var(--border)] bg-[var(--bg)] p-2 flex flex-wrap gap-1.5">
                  {probedModels.slice(0, 60).map((m) => {
                    const active = selectedModels.includes(m);
                    return (
                      <button
                        key={m}
                        type="button"
                        onClick={() =>
                          setSelectedModels((prev) =>
                            active ? prev.filter((x) => x !== m) : [...prev, m],
                          )
                        }
                        className={`rounded px-2 py-0.5 font-mono text-[11px] border transition cursor-pointer ${
                          active
                            ? "border-[var(--accent)]/50 bg-[var(--accent)]/15 text-[var(--accent)]"
                            : "border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)]"
                        }`}
                      >
                        {m}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Saved Providers */}
            <div className="space-y-2 text-xs">
              <h3 className="font-medium text-[var(--text-muted)]">
                Configured Providers ({providers.length})
              </h3>
              {providers.length === 0 ? (
                <div className="rounded-lg border border-dashed border-[var(--border)] bg-[var(--surface)]/50 p-6 text-center text-[var(--text-subtle)]">
                  No BYOK providers saved yet.
                </div>
              ) : (
                providers.map((p, idx) => (
                  <div
                    key={p.id || idx}
                    className="flex items-center justify-between rounded-md border border-[var(--border)] bg-[var(--surface)] px-4 py-3"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-[var(--text)]">{p.name}</span>
                        {p.is_free_api && (
                          <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                            ⚡ Free API
                          </span>
                        )}
                      </div>
                      <div className="font-mono text-[11px] text-[var(--text-muted)]">{p.base_url}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => deleteProvider(p.id)}
                      className="rounded p-1.5 text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
