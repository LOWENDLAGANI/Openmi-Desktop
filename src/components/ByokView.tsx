import React, { useEffect, useState } from "react";
import { KeyRound, Plus, RefreshCw, Trash2 } from "lucide-react";
import { ipc } from "../lib/ipc";

const BYOK_PRESETS: { label: string; baseUrl: string }[] = [
  { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1" },
  { label: "OpenAI", baseUrl: "https://api.openai.com/api/v1" },
  { label: "Google Gemini (OpenAI compat)", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai" },
  { label: "Anthropic (OpenAI compat)", baseUrl: "https://api.anthropic.com/v1" },
  { label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1" },
  { label: "Groq", baseUrl: "https://api.groq.com/openai/v1" },
  { label: "Together AI", baseUrl: "https://api.together.xyz/v1" },
  { label: "Custom OpenAI-Compatible", baseUrl: "" },
];

interface SavedProvider {
  id?: string;
  name: string;
  base_url: string;
  models?: string[];
}

export const ByokView: React.FC = () => {
  const [providers, setProviders] = useState<SavedProvider[]>([]);
  const [name, setName] = useState("OpenRouter");
  const [baseUrl, setBaseUrl] = useState("https://openrouter.ai/api/v1");
  const [apiKey, setApiKey] = useState("");
  const [probedModels, setProbedModels] = useState<string[]>([]);
  const [selectedModels, setSelectedModels] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const loadProviders = async () => {
    try {
      const res = await ipc.cloudFunctionCall<{ providers?: SavedProvider[] }>("providers", "GET");
      if (Array.isArray(res?.providers)) setProviders(res.providers);
    } catch {
      // ignore if offline
    }
  };

  useEffect(() => {
    loadProviders();
  }, []);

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

  return (
    <div className="h-full overflow-y-auto bg-[var(--bg)] p-6">
      <div className="mx-auto max-w-4xl space-y-5">
        <div>
          <h2 className="text-base font-semibold tracking-tight flex items-center gap-2 text-[var(--text)]">
            <KeyRound className="h-4 w-4 text-[var(--text-muted)]" /> Bring Your Own Key (BYOK)
          </h2>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            Connect any of the 8 OpenAI-compatible presets with live{" "}
            <span className="font-mono text-[var(--text)]">/models</span> discovery. BYOK turns use
            0.0x Openmi quota.
          </p>
        </div>

        {notice && (
          <div className="rounded-md border border-[var(--accent)]/35 bg-[var(--accent)]/10 px-3.5 py-2 text-xs text-[var(--text)]">
            {notice}
          </div>
        )}

        {/* 8 Presets */}
        <div className="flex flex-wrap gap-1.5">
          {BYOK_PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              onClick={() => {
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
              placeholder="https://api.openai.com/api/v1"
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
                  <div className="font-medium text-[var(--text)]">{p.name}</div>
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
      </div>
    </div>
  );
};
