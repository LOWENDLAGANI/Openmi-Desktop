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
}

export interface ModelRouteDecision {
  model: ComputerUseModelId;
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

/**
 * Select one of the 3 locked Computer-Use models and its runtime inference settings.
 */
export function routeComputerUseModel(ctx: ModelRouteContext): ModelRouteDecision {
  if (ctx.requestedModel && isLockedComputerUseModel(ctx.requestedModel)) {
    return buildDecisionForModel(ctx.requestedModel, 'Explicitly selected locked computer-use model');
  }

  // 1. Native desktop / canvas / vision-first screen tasks -> DeepSeek-V4.1-Flash-1214
  if (ctx.driver === 'os' || (ctx.stateMode === 'screen' && ctx.hasScreenshot && !ctx.preferFastBrowser)) {
    return buildDecisionForModel(
      COMPUTER_USE_MODELS.DESKTOP_VISION,
      'Desktop / vision-driven task with parallel tool batching'
    );
  }

  // 2. Budget DOM / text-only structured extraction & form-filling -> gpt-6-luna
  if (ctx.driver === 'browser' && ctx.stateMode === 'dom' && !ctx.hasScreenshot && ctx.isStructuredDomTask) {
    return buildDecisionForModel(
      COMPUTER_USE_MODELS.BUDGET_DOM,
      'Structured DOM form-filling / text-only extraction'
    );
  }

  // 3. Fast browser / interactive form tasks -> claude-haiku-5-5
  if (ctx.driver === 'browser') {
    return buildDecisionForModel(
      COMPUTER_USE_MODELS.FAST_BROWSER,
      'Fast interactive browser & form driving (low effort, <100K context)'
    );
  }

  return buildDecisionForModel(
    COMPUTER_USE_MODELS.DESKTOP_VISION,
    'Default desktop / vision driver'
  );
}

function buildDecisionForModel(model: ComputerUseModelId, reason: string): ModelRouteDecision {
  switch (model) {
    case COMPUTER_USE_MODELS.DESKTOP_VISION:
      return {
        model,
        parallelToolCalls: true,
        reasoningEffort: 'auto',
        maxContextTokens: 120_000,
        maxRetainedScreenshots: 2,
        reason,
      };
    case COMPUTER_USE_MODELS.FAST_BROWSER:
      return {
        model,
        parallelToolCalls: true,
        reasoningEffort: 'low',
        maxContextTokens: 96_000, // strictly under 100K tokens
        maxRetainedScreenshots: 2,
        reason,
      };
    case COMPUTER_USE_MODELS.BUDGET_DOM:
      return {
        model,
        parallelToolCalls: true,
        reasoningEffort: 'low',
        maxContextTokens: 64_000,
        maxRetainedScreenshots: 1,
        reason,
      };
  }
}
