import fs from 'node:fs';
import path from 'node:path';
import type { CatalogModel, CatalogProvider } from './types';

export const MODELS_DEV_API_URL = 'https://models.dev/api.json';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

interface CachedCatalogFile {
  fetchedAt: number;
  providers: CatalogProvider[];
}

/**
 * Known context windows & max output tokens for offline/instant resolution
 * before models.dev finishes loading or when offline.
 */
const BUILTIN_MODEL_SPECS: Array<{ match: RegExp; contextWindow: number; maxOutput: number; vision?: boolean }> = [
  { match: /^gemini-2\.5|^gemini-3\./i, contextWindow: 1_048_576, maxOutput: 65_536, vision: true },
  { match: /^gemini-2\.0|^gemini-1\.5/i, contextWindow: 1_048_576, maxOutput: 8_192, vision: true },
  { match: /^claude-4|^claude-(?:sonnet|opus|haiku)-4/i, contextWindow: 200_000, maxOutput: 64_000, vision: true },
  { match: /^claude-3-[57]-/i, contextWindow: 200_000, maxOutput: 8_192, vision: true },
  { match: /^gpt-5|^o3|^o4/i, contextWindow: 400_000, maxOutput: 128_000, vision: true },
  { match: /^gpt-4\.1/i, contextWindow: 1_047_576, maxOutput: 32_768, vision: true },
  { match: /^gpt-4o/i, contextWindow: 128_000, maxOutput: 16_384, vision: true },
  { match: /^o1/i, contextWindow: 200_000, maxOutput: 100_000, vision: true },
  { match: /^deepseek-(?:chat|reasoner|v3|v4|r1)/i, contextWindow: 128_000, maxOutput: 16_384 },
  { match: /^qwen3|^qwen-?2\.5-coder/i, contextWindow: 131_072, maxOutput: 16_384 },
  { match: /^llama-?3\.[123]|^llama-?4/i, contextWindow: 128_000, maxOutput: 16_384 },
  { match: /^grok-[34]/i, contextWindow: 256_000, maxOutput: 32_768, vision: true },
  { match: /^mistral-large|^codestral/i, contextWindow: 128_000, maxOutput: 16_384 },
  { match: /gpt-oss-120b|gpt-oss-20b/i, contextWindow: 131_072, maxOutput: 32_768 },
  // Small local Ollama / GGUF models
  { match: /:(?:1\.5b|3b|4b|7b|8b)\b/i, contextWindow: 32_768, maxOutput: 8_192 },
];

export function lookupBuiltinModelSpec(modelId: string): { contextWindow: number; maxOutput: number } | null {
  const cleaned = modelId.includes('/') ? modelId.split('/').pop() ?? modelId : modelId;
  for (const spec of BUILTIN_MODEL_SPECS) {
    if (spec.match.test(modelId) || spec.match.test(cleaned)) {
      return { contextWindow: spec.contextWindow, maxOutput: spec.maxOutput };
    }
  }
  return null;
}

function parseModelsDevPayload(raw: unknown): CatalogProvider[] {
  if (!raw || typeof raw !== 'object') return [];
  const providers: CatalogProvider[] = [];

  for (const [providerId, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : providerId;
    const apiUrl = typeof obj.api === 'string' ? obj.api.trim() : '';
    const npmPkg = typeof obj.npm === 'string' ? obj.npm : '';
    const apiFormat: 'openai' | 'anthropic' =
      providerId === 'anthropic' || npmPkg.includes('anthropic') || apiUrl.includes('anthropic.com')
        ? 'anthropic'
        : 'openai';
    const envVars = Array.isArray(obj.env)
      ? obj.env.filter((e): e is string => typeof e === 'string')
      : [];

    const modelsMap = obj.models && typeof obj.models === 'object' ? (obj.models as Record<string, unknown>) : {};
    const models: CatalogModel[] = [];
    for (const [modelId, mRaw] of Object.entries(modelsMap)) {
      if (!mRaw || typeof mRaw !== 'object') continue;
      const m = mRaw as Record<string, unknown>;
      const limit = m.limit && typeof m.limit === 'object' ? (m.limit as Record<string, unknown>) : {};
      const ctxWin = Number(limit.context);
      const maxOut = Number(limit.output);
      const modalities = m.modalities && typeof m.modalities === 'object' ? (m.modalities as Record<string, unknown>) : {};
      const inputMods = Array.isArray(modalities.input) ? modalities.input : [];

      models.push({
        id: typeof m.id === 'string' && m.id.trim() ? m.id.trim() : modelId,
        name: typeof m.name === 'string' && m.name.trim() ? m.name.trim() : modelId,
        providerId,
        contextWindow: Number.isFinite(ctxWin) && ctxWin > 0 ? ctxWin : 128_000,
        maxOutput: Number.isFinite(maxOut) && maxOut > 0 ? maxOut : 16_384,
        reasoning: Boolean(m.reasoning),
        toolCall: m.tool_call !== false,
        vision: inputMods.includes('image'),
      });
    }

    if (models.length > 0) {
      models.sort((a, b) => a.name.localeCompare(b.name));
      providers.push({ id: providerId, name, apiUrl, apiFormat, envVars, models });
    }
  }

  providers.sort((a, b) => a.name.localeCompare(b.name));
  return providers;
}

export class ModelCatalogService {
  private readonly cachePath: string;
  private memoryCache: CachedCatalogFile | null = null;
  private inflightFetch: Promise<CatalogProvider[]> | null = null;
  private readonly ollamaContextCache = new Map<string, number>();

  constructor(userDataDir: string) {
    this.cachePath = path.join(userDataDir, 'models-dev-cache.json');
  }

  loadCached(): CatalogProvider[] {
    if (this.memoryCache) return this.memoryCache.providers;
    if (!fs.existsSync(this.cachePath)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(this.cachePath, 'utf8')) as CachedCatalogFile;
      if (Array.isArray(parsed?.providers)) {
        this.memoryCache = parsed;
        return parsed.providers;
      }
    } catch {
      // Ignore corrupt cache
    }
    return [];
  }

  async getProviders(forceRefresh = false): Promise<CatalogProvider[]> {
    const cached = this.loadCached();
    const isFresh =
      !forceRefresh &&
      this.memoryCache != null &&
      Date.now() - this.memoryCache.fetchedAt < CACHE_TTL_MS &&
      cached.length > 0;
    if (isFresh) return cached;

    if (!this.inflightFetch) {
      this.inflightFetch = this.fetchFromModelsDev()
        .catch(() => cached)
        .finally(() => {
          this.inflightFetch = null;
        });
    }
    return this.inflightFetch;
  }

  private async fetchFromModelsDev(): Promise<CatalogProvider[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const res = await fetch(MODELS_DEV_API_URL, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const providers = parseModelsDevPayload(json);
      if (providers.length > 0) {
        this.memoryCache = { fetchedAt: Date.now(), providers };
        try {
          fs.mkdirSync(path.dirname(this.cachePath), { recursive: true });
          fs.writeFileSync(this.cachePath, JSON.stringify(this.memoryCache), 'utf8');
        } catch {
          // Non-fatal cache write error
        }
      }
      return providers;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Resolves accurate contextWindow & maxOutput for any model ID using:
   * 1. Cached models.dev catalog (exact provider+model or suffix match)
   * 2. Local Ollama /api/show inspection for Ollama models
   * 3. Built-in modern model spec table
   */
  async resolveModelLimits(
    providerId: string,
    modelId: string,
    ollamaBaseUrl?: string
  ): Promise<{ contextWindow: number; maxOutput: number } | null> {
    const cached = this.loadCached();
    const normProvider = providerId.toLowerCase();
    const normModel = modelId.toLowerCase();

    // 1. Check cached models.dev
    const exactProvider = cached.find((p) => p.id.toLowerCase() === normProvider);
    if (exactProvider) {
      const exactModel = exactProvider.models.find((m) => m.id.toLowerCase() === normModel);
      if (exactModel) {
        return { contextWindow: exactModel.contextWindow, maxOutput: exactModel.maxOutput };
      }
    }
    for (const p of cached) {
      const m = p.models.find(
        (cand) => cand.id.toLowerCase() === normModel || `${p.id}/${cand.id}`.toLowerCase() === normModel
      );
      if (m) {
        return { contextWindow: m.contextWindow, maxOutput: m.maxOutput };
      }
    }

    // 2. Query local Ollama /api/show if applicable
    if (normProvider === 'ollama' && ollamaBaseUrl) {
      const cacheKey = `${ollamaBaseUrl}|${modelId}`;
      const hit = this.ollamaContextCache.get(cacheKey);
      if (hit) return { contextWindow: hit, maxOutput: Math.min(16_384, Math.floor(hit / 4)) };
      try {
        const apiRoot = ollamaBaseUrl.replace(/\/v1\/?$/, '');
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 2_500);
        try {
          const res = await fetch(`${apiRoot}/api/show`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: modelId }),
            signal: controller.signal,
          });
          if (res.ok) {
            const data = (await res.json()) as { model_info?: Record<string, unknown> };
            if (data.model_info) {
              for (const [k, v] of Object.entries(data.model_info)) {
                if (k.endsWith('.context_length') && typeof v === 'number' && v > 0) {
                  this.ollamaContextCache.set(cacheKey, v);
                  return { contextWindow: v, maxOutput: Math.min(16_384, Math.floor(v / 4)) };
                }
              }
            }
          }
        } finally {
          clearTimeout(timer);
        }
      } catch {
        // Ignore Ollama inspection failures
      }
    }

    // 3. Built-in modern model spec table
    return lookupBuiltinModelSpec(modelId);
  }
}
