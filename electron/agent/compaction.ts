import type { LlmMessage } from './llm';

export const CHARS_PER_TOKEN = 3.5;
export const FALLBACK_CONTEXT_LIMIT = 128_000;
export const MIN_BUFFER_TOKENS = 16_000;
export const BUFFER_FRACTION = 0.15;
export const RECENT_TAIL_TOKEN_BUDGET = 15_000;
export const RECENT_TAIL_CHARS = 52_500; // 15_000 * 3.5
export const MIN_RECENT_MESSAGES = 4;
export const PRUNED_TOOL_OUTPUT = '[Old tool output pruned - re-read file if needed]';
export const MIN_TOOL_OUTPUT_PRUNE_CHARS = 200;
export const COMPACTED_SUMMARY_PREFIX = '[Compacted summary of';

export const CURRENT_TURN_TOOL_RESULT_CAP = 16_000;
export const RECENT_PRIOR_TOOL_BUDGET = 8_000;
export const OLDER_PRIOR_TOOL_BUDGET = 1_500;

const FILE_PATH_REGEX =
  /[A-Za-z0-9_./\\-]+\.(?:kt|kts|java|xml|json|md|gradle|py|js|ts|tsx|jsx|txt|sh|yaml|yml|toml|properties|c|h|cpp|cc|cs|go|rs|sql|html|css)\b/g;

export interface WirePruneResult {
  messages: LlmMessage[];
  prunedCount: number;
  savedChars: number;
}

export interface WireCompactionResult {
  messages: LlmMessage[];
  changed: boolean;
  prunedToolOutputs: number;
  summarizedMessages: number;
  usedSummary: boolean;
  summaryBody?: string;
  estimatedTokensBefore: number;
  estimatedTokensAfter: number;
}

export function estimateTokens(chars: number): number {
  return Math.floor(Math.max(0, chars) / CHARS_PER_TOKEN);
}

export function normalizeContextLimit(contextLimit?: number | null): number {
  return contextLimit != null && contextLimit > 0 ? contextLimit : FALLBACK_CONTEXT_LIMIT;
}

export function bufferTokens(contextLimit?: number | null): number {
  const limit = normalizeContextLimit(contextLimit);
  return Math.max(Math.floor(limit * BUFFER_FRACTION), MIN_BUFFER_TOKENS);
}

export function compactionThreshold(contextLimit?: number | null): number {
  const limit = normalizeContextLimit(contextLimit);
  return Math.max(0, limit - bufferTokens(limit));
}

export function wireMessageChars(message: LlmMessage): number {
  const contentChars = typeof message.content === 'string' ? message.content.length : 0;
  const toolCallsChars = (message.tool_calls ?? []).reduce((sum, tc) => {
    return sum + (tc.function.name?.length ?? 0) + (tc.function.arguments?.length ?? 0);
  }, 0);
  return contentChars + toolCallsChars;
}

export function wireTotalChars(messages: LlmMessage[]): number {
  return messages.reduce((sum, m) => sum + wireMessageChars(m), 0);
}

export function estimateWireTokens(messages: LlmMessage[]): number {
  return estimateTokens(wireTotalChars(messages));
}

export function firstNonSystemIndex(messages: LlmMessage[]): number {
  let idx = 0;
  while (idx < messages.length && messages[idx].role === 'system') idx++;
  return idx;
}

export function isCleanWireBoundary(message: LlmMessage): boolean {
  if (message.role === 'user') return true;
  if (message.role !== 'assistant') return false;
  return !message.tool_calls || message.tool_calls.length === 0;
}

export function alignWireCutPoint(messages: LlmMessage[], rawCut: number): number {
  if (messages.length === 0) return 0;
  const firstNonSystem = firstNonSystemIndex(messages);
  if (firstNonSystem >= messages.length) return firstNonSystem;
  const capped = Math.min(messages.length, Math.max(firstNonSystem, rawCut));
  if (capped <= firstNonSystem) return firstNonSystem;
  let idx = Math.min(capped, messages.length - 1);
  while (idx > firstNonSystem) {
    if (isCleanWireBoundary(messages[idx])) return idx;
    idx--;
  }
  if (isCleanWireBoundary(messages[firstNonSystem]) || messages[firstNonSystem].role !== 'tool') {
    return firstNonSystem;
  }
  return messages.length;
}

export function findWireRecentTailStart(messages: LlmMessage[]): number {
  if (messages.length === 0) return 0;
  const firstNonSystem = firstNonSystemIndex(messages);
  let idx = messages.length;
  let chars = 0;
  let count = 0;
  while (idx > firstNonSystem) {
    chars += wireMessageChars(messages[idx - 1]);
    count++;
    idx--;
    if (count >= MIN_RECENT_MESSAGES && chars >= RECENT_TAIL_CHARS) break;
  }
  return alignWireCutPoint(messages, idx);
}

export function pruneWireToolOutputs(messages: LlmMessage[], tailStart: number): WirePruneResult {
  let prunedCount = 0;
  let savedChars = 0;
  const out = messages.map((message, idx) => {
    if (idx >= tailStart || message.role !== 'tool') return message;
    const content = message.content;
    if (content.length > MIN_TOOL_OUTPUT_PRUNE_CHARS && content !== PRUNED_TOOL_OUTPUT) {
      const delta = content.length - PRUNED_TOOL_OUTPUT.length;
      if (delta > 0) {
        prunedCount++;
        savedChars += delta;
        return { ...message, content: PRUNED_TOOL_OUTPUT };
      }
    }
    return message;
  });
  return { messages: out, prunedCount, savedChars };
}

/**
 * Applies Android-style prior-turn tool output budgets before adding a new user turn:
 * keeps the most recent prior turn's tool outputs up to 8,000 chars and older turns up to 1,500 chars.
 */
export function applyPriorTurnToolBudgets(messages: LlmMessage[]): LlmMessage[] {
  const userIndices: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    if (messages[i].role === 'user') userIndices.push(i);
  }
  if (userIndices.length === 0) return messages;
  const recentTurnStart = userIndices[userIndices.length - 1];

  return messages.map((msg, idx) => {
    if (msg.role !== 'tool') return msg;
    const budget = idx >= recentTurnStart ? RECENT_PRIOR_TOOL_BUDGET : OLDER_PRIOR_TOOL_BUDGET;
    if (msg.content.length <= budget || msg.content === PRUNED_TOOL_OUTPUT) return msg;
    return {
      ...msg,
      content: `${msg.content.slice(0, budget)}\n…(truncated to ${budget} chars from prior turn)`,
    };
  });
}

/**
 * Two-stage preflight compaction matching Openmi-Android's ChatCompactionAndExport.compactWireMessages:
 * Stage 1 prunes bulky tool outputs older than the protected recent tail.
 * Stage 2 folds the older prefix into a single structured handoff checkpoint when Stage 1 is insufficient
 * or when `forceSummary` is set (e.g. after a provider context-overflow error).
 */
export async function compactWireMessages(options: {
  messages: LlmMessage[];
  contextLimit?: number | null;
  lastPromptTokens?: number | null;
  lastPromptChars?: number | null;
  forceSummary?: boolean;
  focus?: string;
  summarize?: (older: LlmMessage[]) => Promise<string | null>;
}): Promise<WireCompactionResult> {
  const { messages, contextLimit, lastPromptTokens, lastPromptChars, forceSummary = false, focus, summarize } =
    options;

  const totalBefore = wireTotalChars(messages);
  const tokensBefore =
    lastPromptTokens != null
      ? lastPromptTokens + estimateTokens(Math.max(0, totalBefore - (lastPromptChars ?? 0)))
      : estimateTokens(totalBefore);
  const threshold = compactionThreshold(contextLimit);
  const firstNonSystem = firstNonSystemIndex(messages);
  const triggered = forceSummary || tokensBefore >= threshold;

  if (!triggered || messages.length === 0) {
    return {
      messages,
      changed: false,
      prunedToolOutputs: 0,
      summarizedMessages: 0,
      usedSummary: false,
      estimatedTokensBefore: tokensBefore,
      estimatedTokensAfter: tokensBefore,
    };
  }

  let tailStart = findWireRecentTailStart(messages);
  if (tailStart <= firstNonSystem && forceSummary && firstNonSystem < messages.length) {
    tailStart = messages.length;
  }
  if (tailStart <= firstNonSystem) {
    return {
      messages,
      changed: false,
      prunedToolOutputs: 0,
      summarizedMessages: 0,
      usedSummary: false,
      estimatedTokensBefore: tokensBefore,
      estimatedTokensAfter: tokensBefore,
    };
  }

  const prune = pruneWireToolOutputs(messages, tailStart);
  const totalAfterPrune = wireTotalChars(prune.messages);
  const tokensAfterPrune = Math.max(
    tokensBefore - estimateTokens(prune.savedChars),
    estimateTokens(totalAfterPrune)
  );
  const needsSummary = forceSummary || tokensAfterPrune >= threshold;

  if (!needsSummary) {
    return {
      messages: prune.messages,
      changed: prune.prunedCount > 0,
      prunedToolOutputs: prune.prunedCount,
      summarizedMessages: 0,
      usedSummary: false,
      estimatedTokensBefore: tokensBefore,
      estimatedTokensAfter: tokensAfterPrune,
    };
  }

  const olderPruned = prune.messages.slice(firstNonSystem, tailStart);
  const recent = prune.messages.slice(tailStart);
  const leadingSystem = messages.slice(0, firstNonSystem);

  if (olderPruned.length === 0) {
    return {
      messages: prune.messages,
      changed: prune.prunedCount > 0,
      prunedToolOutputs: prune.prunedCount,
      summarizedMessages: 0,
      usedSummary: false,
      estimatedTokensBefore: tokensBefore,
      estimatedTokensAfter: tokensAfterPrune,
    };
  }

  let resolved: string | null = null;
  if (summarize) {
    try {
      const candidate = await summarize(olderPruned);
      if (candidate && candidate.trim()) resolved = candidate.trim();
    } catch {
      resolved = null;
    }
  }
  if (!resolved) {
    resolved = buildWireLocalSummary(olderPruned, focus);
  }

  const content = resolved.startsWith(COMPACTED_SUMMARY_PREFIX)
    ? resolved
    : `${COMPACTED_SUMMARY_PREFIX} ${olderPruned.length} earlier messages]\n\n${resolved}`;

  const checkpoint: LlmMessage = {
    role: 'system',
    content,
  };
  const newMessages = [...leadingSystem, checkpoint, ...recent];
  const tokensAfter = estimateWireTokens(newMessages);

  return {
    messages: newMessages,
    changed: true,
    prunedToolOutputs: prune.prunedCount,
    summarizedMessages: olderPruned.length,
    usedSummary: true,
    summaryBody: resolved,
    estimatedTokensBefore: tokensBefore,
    estimatedTokensAfter: tokensAfter,
  };
}

export function isContextOverflowError(
  message?: string | null,
  errorCode?: string | null,
  statusCode?: number | null
): boolean {
  const text = `${errorCode ?? ''} ${message ?? ''}`.toLowerCase();
  const phraseMatch =
    text.includes('context_length_exceeded') ||
    text.includes('maximum context length') ||
    text.includes('too many tokens') ||
    text.includes('context length exceeded') ||
    text.includes('context window exceeded');
  if (!phraseMatch) return false;
  if (statusCode != null && statusCode !== 400 && statusCode !== 413) return false;
  return true;
}

export function buildSummaryPrompt(transcript: string): string {
  return [
    'You are compacting an ongoing coding-agent conversation into a handoff checkpoint.',
    'Preserve concrete facts, file paths and decisions needed to continue the task.',
    'Return concise Markdown with exactly these sections:',
    '',
    '## User Goal',
    '## Files Modified/Read',
    '## Key Decisions & State',
    '## Next Step',
    '',
    'Conversation transcript:',
    transcript,
  ].join('\n');
}

export function formatWireForSummary(messages: LlmMessage[], maxChars = 40_000): string {
  let out = '';
  for (const msg of messages) {
    if (out.length >= maxChars) break;
    const label = msg.name ? `${msg.role} ${msg.name}` : msg.role;
    const body = (msg.content || '').replace(/\n/g, ' ').trim().slice(0, 1_200);
    out += `[${label}] ${body}\n`;
  }
  return out.slice(0, maxChars);
}

function buildWireLocalSummary(older: LlmMessage[], focus?: string): string {
  const lines: string[] = [];
  if (focus && focus.trim()) {
    lines.push(`Focus: ${focus.trim()}`, '');
  }

  const initialUser = older.find((m) => m.role === 'user' && m.content.trim());
  lines.push('## User Goal');
  if (initialUser) {
    lines.push(initialUser.content.trim().slice(0, 4_000));
  } else {
    lines.push('(No explicit user goal recorded)');
  }
  for (const msg of older) {
    if (msg.role === 'user' && msg !== initialUser && msg.content.trim()) {
      lines.push(`- Follow-up: ${msg.content.replace(/\n/g, ' ').trim().slice(0, 400)}`);
    }
  }
  lines.push('');

  const foundFiles = new Set<string>();
  for (const msg of older) {
    const scanText = [
      msg.content.slice(0, 600),
      ...(msg.tool_calls ?? []).map((tc) => tc.function.arguments.slice(0, 400)),
    ].join(' ');
    const matches = scanText.match(FILE_PATH_REGEX) ?? [];
    for (const m of matches) {
      const cleaned = m.trim().replace(/^\.\//, '');
      if (cleaned && foundFiles.size < 40) foundFiles.add(cleaned);
    }
  }

  lines.push('## Files Modified/Read');
  if (foundFiles.size === 0) {
    lines.push('- (none recorded)');
  } else {
    for (const f of foundFiles) lines.push(`- ${f}`);
  }
  lines.push('');

  lines.push('## Key Decisions & State');
  const priorSummaries = older.filter((m) => m.content.startsWith(COMPACTED_SUMMARY_PREFIX));
  for (const s of priorSummaries) {
    lines.push(s.content.trim(), '');
  }
  const assistantSnippets = older
    .filter((m) => m.role === 'assistant' && m.content.trim() && !m.content.startsWith(COMPACTED_SUMMARY_PREFIX))
    .slice(-6);
  if (assistantSnippets.length === 0 && priorSummaries.length === 0) {
    lines.push('- (No assistant decisions recorded yet)');
  } else {
    for (const m of assistantSnippets) {
      lines.push(`- ${m.content.replace(/\n/g, ' ').trim().slice(0, 400)}`);
    }
  }
  lines.push('');

  lines.push('## Next Step');
  lines.push('Continue the task based on the goal, modified files, and recent messages below.');

  return lines.join('\n');
}
