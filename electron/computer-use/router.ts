import type { ReasoningEffort } from '../agent/types';
import type { ComputerUseDriverKind, ComputerUseStateMode } from './types';

/**
 * Layer 2: Model Router locked to the three designated Openmi Computer-Use models
 * routed through the Openmi OpenAI-compatible API proxy.
 */
export const COMPUTER_USE_MODELS = {
  /** Default Desktop / Vision Driver: parallel tool calls enabled for batching click -> type -> tab. */
  DESKTOP_VISION: 'DeepSeek-V4.1-Flash-1214',
  /** Fast Browser / Form Driver: low effort for simple clicks, context trimmed under 100K tokens. */
  FAST_BROWSER: 'claude-haiku-5-5',
  /** Budget DOM / Text Fallback: structured DOM/Playwright form-filling & text-only extraction. */
  BUDGET_DOM: 'gpt-6-luna',
} as const;

export type ComputerUseModelId = (typeof COMPUTER_USE_MODELS)[keyof typeof COMPUTER_USE_MODELS];

export interface ModelRouteContext {
  driver: ComputerUseDriverKind;
  stateMode: ComputerUseStateMode;
  hasScreenshot: boolean;
  /** True when the step is pure structured DOM form-filling or text extraction. */
  isStructuredDomTask?: boolean;
  /** True when the user/caller explicitly prefers fast interactive browser driving. */
  preferFastBrowser?: boolean;
  /** Optional explicit override restricted to the 3 locked computer-use models. */
  requestedModel?: ComputerUseModelId;
  /** Live model IDs from Openmi Cloud (/functions/v1/models) or active BYOK provider. */
  availableModels?: string[];
  /** Guaranteed-valid fallback model (e.g. the user's currently selected PromptBar model). */
  fallbackModel?: string;
}

export interface ModelRouteDecision {
  model: string;
  preferredModel: ComputerUseModelId;
  parallelToolCalls: boolean;
  reasoningEffort: ReasoningEffort;
  maxContextTokens: number;
  maxRetainedScreenshots: number;
  reason: string;
}

const LOCKED_MODEL_SET = new Set<string>(Object.values(COMPUTER_USE_MODELS));

export function isLockedComputerUseModel(model: string): model is ComputerUseModelId {
  return LOCKED_MODEL_SET.has(model);
}

const TIER_CATALOG_PATTERNS: Record<ComputerUseModelId, RegExp[]> = {
  [COMPUTER_USE_MODELS.DESKTOP_VISION]: [
    /^deepseek[-_./]?v4\.?1[-_./]?flash/i,
    /deepseek/i,
    /claude.*sonnet/i,
    /gemini.*flash/i,
    /gpt-5|gpt-4\.1|gpt-4o/i,
  ],
  [COMPUTER_USE_MODELS.FAST_BROWSER]: [
    /^claude[-_./]?haiku[-_./]?5/i,
    /haiku/i,
    /gemini.*flash/i,
    /gpt-.*mini|nano/i,
  ],
  [COMPUTER_USE_MODELS.BUDGET_DOM]: [
    /^gpt[-_./]?6[-_./]?luna/i,
    /luna/i,
    /flash-lite|mini|nano|haiku/i,
  ],
};

/**
 * Resolves a preferred Computer-Use model against the live model catalog so calls
 * never fail with "not in the configured model catalog" when Cloud uses different IDs.
 */
export function resolveModelAgainstCatalog(
  preferred: ComputerUseModelId,
  availableModels?: string[],
  fallbackModel?: string
): { model: string; resolvedFromCatalog: boolean } {
  const catalog = (availableModels ?? []).map((m) => m.trim()).filter(Boolean);
  if (catalog.length === 0) {
    return { model: preferred, resolvedFromCatalog: false };
  }

  // 1. Exact or case-insensitive match for the locked model ID
  const exact = catalog.find((id) => id.toLowerCase() === preferred.toLowerCase());
  if (exact) return { model: exact, resolvedFromCatalog: false };

  // 2. If user's currently selected PromptBar model is in the catalog, prefer it for reliability
  if (fallbackModel) {
    const exactFallback = catalog.find((id) => id.toLowerCase() === fallbackModel.toLowerCase());
    if (exactFallback) {
      // Still prefer a tier-matched catalog model if it closely matches the preferred family
      const tierPatterns = TIER_CATALOG_PATTERNS[preferred] ?? [];
      for (const re of tierPatterns.slice(0, 2)) {
        const hit = catalog.find((id) => re.test(id));
        if (hit) return { model: hit, resolvedFromCatalog: true };
      }
      return { model: exactFallback, resolvedFromCatalog: true };
    }
  }

  // 3. Broad tier-equivalent match in the live catalog
  for (const re of TIER_CATALOG_PATTERNS[preferred] ?? []) {
    const hit = catalog.find((id) => re.test(id));
    if (hit) return { model: hit, resolvedFromCatalog: true };
  }

  return { model: fallbackModel || catalog[0], resolvedFromCatalog: true };
}

/**
 * Select one of the 3 locked Computer-Use models (resolving against live catalog if provided)
 * and its runtime inference settings.
 */
export function routeComputerUseModel(ctx: ModelRouteContext): ModelRouteDecision {
  if (ctx.requestedModel && isLockedComputerUseModel(ctx.requestedModel)) {
    return buildDecisionForModel(
      ctx.requestedModel,
      'Explicitly selected locked computer-use model',
      ctx.availableModels,
      ctx.fallbackModel
    );
  }

  // 1. Native desktop / canvas / vision-first screen tasks -> DeepSeek-V4.1-Flash-1214
  if (ctx.driver === 'os' || (ctx.stateMode === 'screen' && ctx.hasScreenshot && !ctx.preferFastBrowser)) {
    return buildDecisionForModel(
      COMPUTER_USE_MODELS.DESKTOP_VISION,
      'Desktop / vision-driven task with parallel tool batching',
      ctx.availableModels,
      ctx.fallbackModel
    );
  }

  // 2. Budget DOM / text-only structured extraction & form-filling -> gpt-6-luna
  if (ctx.driver === 'browser' && ctx.stateMode === 'dom' && !ctx.hasScreenshot && ctx.isStructuredDomTask) {
    return buildDecisionForModel(
      COMPUTER_USE_MODELS.BUDGET_DOM,
      'Structured DOM form-filling / text-only extraction',
      ctx.availableModels,
      ctx.fallbackModel
    );
  }

  // 3. Fast browser / interactive form tasks -> claude-haiku-5-5
  if (ctx.driver === 'browser') {
    return buildDecisionForModel(
      COMPUTER_USE_MODELS.FAST_BROWSER,
      'Fast interactive browser & form driving (low effort, <100K context)',
      ctx.availableModels,
      ctx.fallbackModel
    );
  }

  return buildDecisionForModel(
    COMPUTER_USE_MODELS.DESKTOP_VISION,
    'Default desktop / vision driver',
    ctx.availableModels,
    ctx.fallbackModel
  );
}

function buildDecisionForModel(
  preferred: ComputerUseModelId,
  reason: string,
  availableModels?: string[],
  fallbackModel?: string
): ModelRouteDecision {
  const { model, resolvedFromCatalog } = resolveModelAgainstCatalog(
    preferred,
    availableModels,
    fallbackModel
  );
  const effectiveReason = resolvedFromCatalog
    ? `${reason} (resolved ${preferred} → ${model} from catalog)`
    : reason;

  switch (preferred) {
    case COMPUTER_USE_MODELS.DESKTOP_VISION:
      return {
        model,
        preferredModel: preferred,
        parallelToolCalls: true,
        reasoningEffort: 'auto',
        maxContextTokens: 120_000,
        maxRetainedScreenshots: 2,
        reason: effectiveReason,
      };
    case COMPUTER_USE_MODELS.FAST_BROWSER:
      return {
        model,
        preferredModel: preferred,
        parallelToolCalls: true,
        reasoningEffort: 'low',
        maxContextTokens: 96_000, // strictly under 100K tokens
        maxRetainedScreenshots: 2,
        reason: effectiveReason,
      };
    case COMPUTER_USE_MODELS.BUDGET_DOM:
      return {
        model,
        preferredModel: preferred,
        parallelToolCalls: true,
        reasoningEffort: 'low',
        maxContextTokens: 64_000,
        maxRetainedScreenshots: 1,
        reason: effectiveReason,
      };
  }
}
