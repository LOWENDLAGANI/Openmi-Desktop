import type { LlmMessage, MultimodalLlmMessage } from './llm';
import type { TodoItem } from './types';

export const CHARS_PER_TOKEN = 3.5;
export const FALLBACK_CONTEXT_LIMIT = 128_000;
export const MIN_BUFFER_TOKENS = 16_000;
export const BUFFER_FRACTION = 0.15;
export const RECENT_TAIL_TOKEN_BUDGET = 24_000;
export const RECENT_TAIL_CHARS = 84_000;
export const MIN_RECENT_MESSAGES = 4;
export const PRUNED_TOOL_OUTPUT = '[Old tool output pruned - re-read file if needed]';
export const MIN_TOOL_OUTPUT_PRUNE_CHARS = 300;
export const COMPACTED_SUMMARY_PREFIX = '[Compacted summary of';

export const CURRENT_TURN_TOOL_RESULT_CAP = 48_000;
export const RECENT_PRIOR_TOOL_BUDGET = 24_000;
export const OLDER_PRIOR_TOOL_BUDGET = 6_000;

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

export interface AdaptiveToolBudgets {
  currentTurnCap: number;
  recentPriorBudget: number;
  olderPriorBudget: number;
  recentTailTokens: number;
}

/**
 * Scales tool output retention budgets proportionally to the model's real context window
 * so 200K-1M models retain rich context while smaller 8K-32K models never overflow.
 */
export function computeAdaptiveBudgets(contextLimit?: number | null): AdaptiveToolBudgets {
  const limit = normalizeContextLimit(contextLimit);
  if (limit <= 16_000) {
    return {
      currentTurnCap: 8_000,
      recentPriorBudget: 4_000,
      olderPriorBudget: 1_200,
      recentTailTokens: 4_000,
    };
  }
  if (limit <= 32_000) {
    return {
      currentTurnCap: 16_000,
      recentPriorBudget: 8_000,
      olderPriorBudget: 2_000,
      recentTailTokens: 8_000,
    };
  }
  if (limit < 180_000) {
    return {
      currentTurnCap: 36_000,
      recentPriorBudget: 16_000,
      olderPriorBudget: 4_000,
      recentTailTokens: 24_000,
    };
  }
  return {
    currentTurnCap: 64_000,
    recentPriorBudget: 32_000,
    olderPriorBudget: 8_000,
    recentTailTokens: Math.min(64_000, Math.floor(limit * 0.25)),
  };
}

/**
 * Code-aware token estimator: counts prose words (~0.75 words/token) vs code punctuation,
 * digits, JSON syntax, and indentation (~2.8-3.1 chars/token) rather than a flat chars/3.5 guess.
 */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let symbolsAndDigits = 0;
  let nonAscii = 0;
  const len = text.length;
  // Fast sampled scan for huge strings (> 16 KB) to stay O(1) on main thread
  const step = len > 16_384 ? Math.ceil(len / 8_192) : 1;
  let sampled = 0;
  for (let i = 0; i < len; i += step) {
    const code = text.charCodeAt(i);
    sampled++;
    if (code > 127) {
      nonAscii++;
    } else if (
      (code >= 48 && code <= 57) || // 0-9
      (code >= 33 && code <= 47) || // !"#$%&'()*+,-./
      (code >= 58 && code <= 64) || // :;<=>?@
      (code >= 91 && code <= 96) || // [\]^_`
      (code >= 123 && code <= 126) // {|}~
    ) {
      symbolsAndDigits++;
    }
  }
  const symbolRatio = sampled > 0 ? symbolsAndDigits / sampled : 0;
  const nonAsciiRatio = sampled > 0 ? nonAscii / sampled : 0;
  // Code / JSON has higher symbol density (~2.9 chars/token); prose is ~4.0 chars/token; CJK/non-ASCII ~1.6 chars/token
  const effectiveCharsPerToken = Math.max(
    1.8,
    4.0 - symbolRatio * 2.4 - nonAsciiRatio * 2.2
  );
  return Math.ceil(len / effectiveCharsPerToken);
}

export function estimateTokens(chars: number): number {
  return Math.floor(Math.max(0, chars) / CHARS_PER_TOKEN);
}

export function normalizeContextLimit(contextLimit?: number | null): number {
  return contextLimit != null && contextLimit > 0 ? contextLimit : FALLBACK_CONTEXT_LIMIT;
}

export function bufferTokens(contextLimit?: number | null): number {
  const limit = normalizeContextLimit(contextLimit);
  const minBuf = Math.min(MIN_BUFFER_TOKENS, Math.floor(limit * 0.25));
  return Math.max(Math.floor(limit * BUFFER_FRACTION), minBuf);
}

export function compactionThreshold(contextLimit?: number | null): number {
  const limit = normalizeContextLimit(contextLimit);
  return Math.max(0, limit - bufferTokens(limit));
}

export function wireMessageChars(message: LlmMessage | MultimodalLlmMessage): number {
  const contentChars =
    typeof message.content === 'string'
      ? message.content.length
      : message.content.reduce((sum, part) => sum + (part.type === 'text' ? part.text.length : 1_200), 0);
  const toolCallsChars = (message.tool_calls ?? []).reduce((sum, tc) => {
    return sum + (tc.function.name?.length ?? 0) + (tc.function.arguments?.length ?? 0);
  }, 0);
  return contentChars + toolCallsChars;
}

export function wireMessageTokens(message: LlmMessage | MultimodalLlmMessage): number {
  let tokens = 4; // role/framing overhead
  if (typeof message.content === 'string') {
    tokens += estimateTextTokens(message.content);
  } else {
    for (const part of message.content) {
      tokens += part.type === 'text' ? estimateTextTokens(part.text) : 1_000;
    }
  }
  for (const tc of message.tool_calls ?? []) {
    tokens += 6 + estimateTextTokens(tc.function.name ?? '') + estimateTextTokens(tc.function.arguments ?? '');
  }
  return tokens;
}

export function wireTotalChars(messages: Array<LlmMessage | MultimodalLlmMessage>): number {
  return messages.reduce((sum, m) => sum + wireMessageChars(m), 0);
}

export function estimateWireTokens(messages: Array<LlmMessage | MultimodalLlmMessage>): number {
  return messages.reduce((sum, m) => sum + wireMessageTokens(m), 0);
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

export function findWireRecentTailStart(messages: LlmMessage[], contextLimit?: number | null): number {
  if (messages.length === 0) return 0;
  const budgets = computeAdaptiveBudgets(contextLimit);
  const firstNonSystem = firstNonSystemIndex(messages);
  let idx = messages.length;
  let tokens = 0;
  let count = 0;
  while (idx > firstNonSystem) {
    tokens += wireMessageTokens(messages[idx - 1]);
    count++;
    idx--;
    if (count >= MIN_RECENT_MESSAGES && tokens >= budgets.recentTailTokens) break;
  }
  return alignWireCutPoint(messages, idx);
}

function buildPrunedPlaceholder(message: LlmMessage): string {
  const toolLabel = message.name || 'tool';
  const firstLine = message.content
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length > 0)
    ?.slice(0, 120);
  if (!firstLine) return PRUNED_TOOL_OUTPUT;
  return `[Pruned ${toolLabel} output (${message.content.length} chars; preview: "${firstLine}") — re-read if needed]`;
}

export function pruneWireToolOutputs(messages: LlmMessage[], tailStart: number): WirePruneResult {
  let prunedCount = 0;
  let savedChars = 0;
  const out = messages.map((message, idx) => {
    if (idx >= tailStart || message.role !== 'tool') return message;
    const content = message.content;
    if (
      content.length > MIN_TOOL_OUTPUT_PRUNE_CHARS &&
      content !== PRUNED_TOOL_OUTPUT &&
      !content.startsWith('[Pruned ')
    ) {
      const replacement = buildPrunedPlaceholder(message);
      const delta = content.length - replacement.length;
      if (delta > 0) {
        prunedCount++;
        savedChars += delta;
        return { ...message, content: replacement };
      }
    }
    return message;
  });
  return { messages: out, prunedCount, savedChars };
}

/**
 * Applies context-window-scaled prior-turn tool output budgets before adding a new user turn.
 */
export function applyPriorTurnToolBudgets(
  messages: LlmMessage[],
  contextLimit?: number | null
): LlmMessage[] {
  const budgets = computeAdaptiveBudgets(contextLimit);
  const userIndices: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    if (messages[i].role === 'user') userIndices.push(i);
  }
  if (userIndices.length === 0) return messages;
  const recentTurnStart = userIndices[userIndices.length - 1];

  return messages.map((msg, idx) => {
    if (msg.role !== 'tool') return msg;
    const budget = idx >= recentTurnStart ? budgets.recentPriorBudget : budgets.olderPriorBudget;
    if (msg.content.length <= budget || msg.content === PRUNED_TOOL_OUTPUT || msg.content.startsWith('[Pruned ')) {
      return msg;
    }
    const headLen = Math.floor(budget * 0.45);
    const tailLen = Math.floor(budget * 0.5);
    return {
      ...msg,
      content: `${msg.content.slice(0, headLen)}\n…[truncated prior tool output to ${budget} chars]…\n${msg.content.slice(-tailLen)}`,
    };
  });
}

/**
 * Two-stage preflight compaction with code-aware token estimation, metadata-preserving
 * Stage 1 pruning, and todo-preserving Stage 2 handoff summary.
 */
export async function compactWireMessages(options: {
  messages: LlmMessage[];
  contextLimit?: number | null;
  lastPromptTokens?: number | null;
  lastPromptChars?: number | null;
  forceSummary?: boolean;
  focus?: string;
  todos?: TodoItem[];
  summarize?: (older: LlmMessage[]) => Promise<string | null>;
}): Promise<WireCompactionResult> {
  const { messages, contextLimit, lastPromptTokens, lastPromptChars, forceSummary = false, focus, todos, summarize } =
    options;

  const totalBefore = wireTotalChars(messages);
  const heuristicTokensBefore = estimateWireTokens(messages);
  const tokensBefore =
    lastPromptTokens != null
      ? Math.max(
          heuristicTokensBefore,
          lastPromptTokens + estimateTokens(Math.max(0, totalBefore - (lastPromptChars ?? 0)))
        )
      : heuristicTokensBefore;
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

  let tailStart = findWireRecentTailStart(messages, contextLimit);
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
  const tokensAfterPrune = Math.max(
    tokensBefore - estimateTokens(prune.savedChars),
    estimateWireTokens(prune.messages)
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
    resolved = buildWireLocalSummary(olderPruned, focus, todos);
  } else if (todos && todos.length > 0 && !resolved.includes('## Active Todo Checklist')) {
    const todoBlock = todos
      .map((t) => `- [${t.status === 'completed' ? 'x' : t.status === 'in_progress' ? '~' : ' '}] ${t.content}`)
      .join('\n');
    resolved = `${resolved}\n\n## Active Todo Checklist\n${todoBlock}`;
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
    text.includes('context window exceeded') ||
    text.includes('prompt is too long');
  if (!phraseMatch) return false;
  if (statusCode != null && statusCode !== 400 && statusCode !== 413) return false;
  return true;
}

export function buildSummaryPrompt(transcript: string): string {
  return [
    'You are compacting an ongoing coding-agent conversation into a handoff checkpoint.',
    'Preserve concrete facts, file paths, symbol names, test results, and decisions needed to continue the task.',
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

export function formatWireForSummary(messages: LlmMessage[], maxChars = 48_000): string {
  let out = '';
  for (const msg of messages) {
    if (out.length >= maxChars) break;
    const label = msg.name ? `${msg.role} ${msg.name}` : msg.role;
    const body = (msg.content || '').replace(/\n/g, ' ').trim().slice(0, 1_500);
    out += `[${label}] ${body}\n`;
  }
  return out.slice(0, maxChars);
}

function buildWireLocalSummary(older: LlmMessage[], focus?: string, todos?: TodoItem[]): string {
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
      msg.content.slice(0, 800),
      ...(msg.tool_calls ?? []).map((tc) => tc.function.arguments.slice(0, 400)),
    ].join(' ');
    const matches = scanText.match(FILE_PATH_REGEX) ?? [];
    for (const m of matches) {
      const cleaned = m.trim().replace(/^\.\//, '');
      if (cleaned && foundFiles.size < 50) foundFiles.add(cleaned);
    }
  }

  lines.push('## Files Modified/Read');
  if (foundFiles.size === 0) {
    lines.push('- (none recorded)');
  } else {
    for (const f of foundFiles) lines.push(`- ${f}`);
  }
  lines.push('');

  if (todos && todos.length > 0) {
    lines.push('## Active Todo Checklist');
    for (const t of todos) {
      lines.push(`- [${t.status === 'completed' ? 'x' : t.status === 'in_progress' ? '~' : ' '}] ${t.content}`);
    }
    lines.push('');
  }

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
  lines.push('Continue the task based on the goal, active checklist, modified files, and recent messages below.');

  return lines.join('\n');
}
