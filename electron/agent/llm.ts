import type { ByokProviderConfig } from './types';
import {
  OPENMI_APP_VERSION,
  OPENMI_PUBLISHABLE_KEY,
  OPENMI_SUPABASE_URL,
  OpenmiCloudClient,
} from '../cloud';
import { AGENT_TOOLS, type ToolDefinition } from './tools';

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_call_id?: string;
  name?: string;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
}

export interface LlmToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export class LlmApiError extends Error {
  constructor(
    message: string,
    public readonly statusCode?: number,
    public readonly errorCode?: string
  ) {
    super(message);
    this.name = 'LlmApiError';
  }
}

export interface StreamTurnResult {
  text: string;
  thinking: string;
  toolCalls: LlmToolCall[];
  finishReason: string;
  hadThinking: boolean;
  promptTokens?: number;
  completionTokens?: number;
}

export interface StreamCallbacks {
  onThinkingDelta: (chunk: string) => void;
  onTextDelta: (chunk: string) => void;
  signal: AbortSignal;
}

export async function streamLlmStep(options: {
  source: 'cloud' | 'byok';
  model: string;
  provider?: ByokProviderConfig;
  cloudClient: OpenmiCloudClient;
  messages: LlmMessage[];
  extraTools?: ToolDefinition[];
  includeTools?: boolean;
  callbacks: StreamCallbacks;
}): Promise<StreamTurnResult> {
  const allTools: ToolDefinition[] =
    options.includeTools === false ? [] : [...AGENT_TOOLS, ...(options.extraTools ?? [])];

  if (options.source === 'cloud') {
    return streamOpenmiCloud(
      options.cloudClient,
      options.model,
      options.messages,
      allTools,
      options.callbacks
    );
  }

  const provider = options.provider;
  if (!provider) {
    throw new Error('No local BYOK provider selected. Configure one in Settings.');
  }
  if (!provider.baseUrl) {
    throw new Error(`Provider "${provider.name}" is missing a Base URL.`);
  }
  if (provider.id !== 'ollama' && !provider.apiKey.trim()) {
    throw new Error(`Provider "${provider.name}" is missing an API key. Add it in Settings (~/.openmi/config.toml).`);
  }

  if (provider.id === 'anthropic' && provider.baseUrl.includes('anthropic.com')) {
    return streamAnthropic(provider, options.model, options.messages, allTools, options.callbacks);
  }
  return streamOpenAiCompatible(provider, options.model, options.messages, allTools, options.callbacks);
}

/**
 * Streams from Openmi Cloud (/functions/v1/chat) using the exact SSE event
 * protocol from Openmi-Android (thinking_delta, text_delta, tool_call, queue_handoff, done, error).
 */
async function streamOpenmiCloud(
  cloudClient: OpenmiCloudClient,
  model: string,
  messages: LlmMessage[],
  tools: ToolDefinition[],
  callbacks: StreamCallbacks
): Promise<StreamTurnResult> {
  const session = await cloudClient.ensureValidSession();
  if (!session) {
    throw new Error('Not signed in to Openmi Cloud. Sign in or switch to a Local BYOK provider in Settings.');
  }

  let queueTicket: string | undefined;
  let handoffs = 0;

  while (handoffs <= 16) {
    const headers: Record<string, string> = {
      apikey: OPENMI_PUBLISHABLE_KEY,
      Authorization: `Bearer ${session.accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      'X-Openmi-Client': 'desktop',
      'X-Openmi-Version': OPENMI_APP_VERSION,
    };
    if (queueTicket) {
      headers['X-Openmi-Queue-Ticket'] = queueTicket;
    }

    const res = await fetch(`${OPENMI_SUPABASE_URL}/functions/v1/chat`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages,
        ...(tools.length > 0 ? { tools } : {}),
      }),
      signal: callbacks.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new LlmApiError(
        `Openmi Cloud error (HTTP ${res.status}): ${errText.slice(0, 300)}`,
        res.status,
        extractErrorCode(errText)
      );
    }

    let text = '';
    let thinking = '';
    let finishReason = 'stop';
    let promptTokens: number | undefined;
    let completionTokens: number | undefined;
    const toolCalls: LlmToolCall[] = [];
    let handoffNext: string | null = null;

    const thinkParser = new ThinkTagStreamParser(
      (chunk) => {
        thinking += chunk;
        callbacks.onThinkingDelta(chunk);
      },
      (chunk) => {
        text += chunk;
        callbacks.onTextDelta(chunk);
      }
    );

    await consumeSseLines(res, callbacks.signal, (dataLine) => {
      if (dataLine === '[DONE]') return;
      let ev: Record<string, unknown>;
      try {
        ev = JSON.parse(dataLine) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = String(ev.type ?? '');
      if (type === 'thinking_delta' && typeof ev.text === 'string') {
        thinking += ev.text;
        callbacks.onThinkingDelta(ev.text);
      } else if (type === 'text_delta' && typeof ev.text === 'string') {
        thinkParser.push(ev.text);
      } else if (type === 'tool_call') {
        const id = String(ev.call_id ?? ev.id ?? `call_${Date.now()}_${toolCalls.length}`);
        const name = String(ev.tool_name ?? ev.name ?? '');
        const rawArgs = ev.arguments;
        const parsedArgs =
          typeof rawArgs === 'string'
            ? safeJsonObject(rawArgs)
            : rawArgs && typeof rawArgs === 'object'
              ? (rawArgs as Record<string, unknown>)
              : {};
        if (name) toolCalls.push({ id, name, arguments: parsedArgs });
      } else if (type === 'queue_handoff' && typeof ev.ticket_id === 'string') {
        handoffNext = ev.ticket_id;
      } else if (type === 'done') {
        if (typeof ev.finish_reason === 'string' && ev.finish_reason.trim()) {
          finishReason = ev.finish_reason.trim();
        }
        if (typeof ev.prompt_tokens === 'number') promptTokens = ev.prompt_tokens;
        if (typeof ev.completion_tokens === 'number') completionTokens = ev.completion_tokens;
        const usage = ev.usage as Record<string, unknown> | undefined;
        if (usage) {
          if (typeof usage.prompt_tokens === 'number') promptTokens = usage.prompt_tokens;
          if (typeof usage.completion_tokens === 'number') completionTokens = usage.completion_tokens;
        }
      } else if (type === 'error') {
        throw new LlmApiError(
          String(ev.message ?? ev.code ?? 'Openmi Cloud stream error'),
          typeof ev.status === 'number' ? ev.status : undefined,
          typeof ev.code === 'string' ? ev.code : undefined
        );
      }
    });

    thinkParser.flush();

    if (handoffNext) {
      queueTicket = handoffNext;
      handoffs++;
      continue;
    }

    return {
      text,
      thinking,
      toolCalls,
      finishReason,
      hadThinking: thinking.length > 0,
      promptTokens,
      completionTokens,
    };
  }

  throw new Error('Openmi Cloud queue handoff limit exceeded. Please retry.');
}

async function streamOpenAiCompatible(
  provider: ByokProviderConfig,
  model: string,
  messages: LlmMessage[],
  tools: ToolDefinition[],
  callbacks: StreamCallbacks
): Promise<StreamTurnResult> {
  const endpoint = `${provider.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (provider.apiKey.trim()) {
    headers.Authorization = `Bearer ${provider.apiKey.trim()}`;
  }
  if (provider.id === 'openrouter') {
    headers['HTTP-Referer'] = 'https://www.openmi.space';
    headers['X-Title'] = 'Openmi Desktop';
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      messages,
      ...(tools.length > 0 ? { tools } : {}),
      stream: true,
    }),
    signal: callbacks.signal,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new LlmApiError(
      `${provider.name} error (HTTP ${res.status}): ${errText.slice(0, 300)}`,
      res.status,
      extractErrorCode(errText)
    );
  }

  let text = '';
  let thinking = '';
  let finishReason = 'stop';
  let promptTokens: number | undefined;
  let completionTokens: number | undefined;
  const pendingCalls = new Map<number, { id: string; name: string; argsText: string }>();

  const thinkParser = new ThinkTagStreamParser(
    (chunk) => {
      thinking += chunk;
      callbacks.onThinkingDelta(chunk);
    },
    (chunk) => {
      text += chunk;
      callbacks.onTextDelta(chunk);
    }
  );

  await consumeSseLines(res, callbacks.signal, (dataLine) => {
    if (dataLine === '[DONE]') return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(dataLine) as Record<string, unknown>;
    } catch {
      return;
    }

    const usage = parsed.usage as Record<string, unknown> | undefined;
    if (usage) {
      if (typeof usage.prompt_tokens === 'number') promptTokens = usage.prompt_tokens;
      if (typeof usage.completion_tokens === 'number') completionTokens = usage.completion_tokens;
    }

    const choices = Array.isArray(parsed.choices) ? (parsed.choices as Array<Record<string, unknown>>) : [];
    const choice0 = choices[0];
    if (typeof choice0?.finish_reason === 'string' && choice0.finish_reason.trim()) {
      finishReason = choice0.finish_reason.trim();
    }
    const delta = (choice0?.delta ?? {}) as Record<string, unknown>;

    const reasoningChunk =
      typeof delta.reasoning_content === 'string' && delta.reasoning_content
        ? delta.reasoning_content
        : typeof delta.reasoning === 'string' && delta.reasoning
          ? delta.reasoning
          : null;
    if (reasoningChunk) {
      thinking += reasoningChunk;
      callbacks.onThinkingDelta(reasoningChunk);
    }
    if (typeof delta.content === 'string' && delta.content) {
      thinkParser.push(delta.content);
    }

    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls as Array<Record<string, unknown>>) {
        const idx = Number(tc.index ?? 0);
        const existing = pendingCalls.get(idx) ?? {
          id: `call_${Date.now()}_${idx}`,
          name: '',
          argsText: '',
        };
        if (typeof tc.id === 'string' && tc.id) existing.id = tc.id;
        const fn = (tc.function ?? {}) as Record<string, unknown>;
        if (typeof fn.name === 'string' && fn.name) existing.name += fn.name;
        if (typeof fn.arguments === 'string' && fn.arguments) existing.argsText += fn.arguments;
        pendingCalls.set(idx, existing);
      }
    }
  });

  thinkParser.flush();

  const toolCalls: LlmToolCall[] = Array.from(pendingCalls.values())
    .filter((tc) => tc.name)
    .map((tc) => ({
      id: tc.id,
      name: tc.name,
      arguments: safeJsonObject(tc.argsText),
    }));

  return {
    text,
    thinking,
    toolCalls,
    finishReason,
    hadThinking: thinking.length > 0,
    promptTokens,
    completionTokens,
  };
}

async function streamAnthropic(
  provider: ByokProviderConfig,
  model: string,
  messages: LlmMessage[],
  tools: ToolDefinition[],
  callbacks: StreamCallbacks
): Promise<StreamTurnResult> {
  const endpoint = `${provider.baseUrl.replace(/\/+$/, '')}/messages`;
  const systemMsg = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');

  const anthropicMessages: Array<Record<string, unknown>> = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'tool') {
      anthropicMessages.push({
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: m.tool_call_id ?? 'tool_0',
            content: m.content,
          },
        ],
      });
    } else if (m.role === 'assistant' && m.tool_calls?.length) {
      const blocks: Array<Record<string, unknown>> = [];
      if (m.content) blocks.push({ type: 'text', text: m.content });
      for (const tc of m.tool_calls) {
        blocks.push({
          type: 'tool_use',
          id: tc.id,
          name: tc.function.name,
          input: safeJsonObject(tc.function.arguments),
        });
      }
      anthropicMessages.push({ role: 'assistant', content: blocks });
    } else {
      anthropicMessages.push({ role: m.role, content: m.content });
    }
  }

  const anthropicTools = tools.map((t: ToolDefinition) => ({
    name: t.function.name,
    description: t.function.description,
    input_schema: t.function.parameters,
  }));

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': provider.apiKey.trim(),
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: 8192,
      system: systemMsg || undefined,
      messages: anthropicMessages,
      ...(anthropicTools.length > 0 ? { tools: anthropicTools } : {}),
      stream: true,
    }),
    signal: callbacks.signal,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new LlmApiError(
      `Anthropic error (HTTP ${res.status}): ${errText.slice(0, 300)}`,
      res.status,
      extractErrorCode(errText)
    );
  }

  let text = '';
  let thinking = '';
  let finishReason = 'stop';
  let promptTokens: number | undefined;
  let completionTokens: number | undefined;
  const blocks = new Map<number, { type: string; id: string; name: string; argsText: string }>();

  await consumeSseLines(res, callbacks.signal, (dataLine) => {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(dataLine) as Record<string, unknown>;
    } catch {
      return;
    }

    const type = String(parsed.type ?? '');
    if (type === 'message_start') {
      const message = parsed.message as Record<string, unknown> | undefined;
      const usage = message?.usage as Record<string, unknown> | undefined;
      if (typeof usage?.input_tokens === 'number') promptTokens = usage.input_tokens;
    } else if (type === 'message_delta') {
      const delta = (parsed.delta ?? {}) as Record<string, unknown>;
      if (delta.stop_reason === 'max_tokens') {
        finishReason = 'length';
      } else if (typeof delta.stop_reason === 'string' && delta.stop_reason.trim()) {
        finishReason = delta.stop_reason.trim();
      }
      const usage = parsed.usage as Record<string, unknown> | undefined;
      if (typeof usage?.output_tokens === 'number') completionTokens = usage.output_tokens;
    } else if (type === 'content_block_start') {
      const idx = Number(parsed.index ?? 0);
      const cb = (parsed.content_block ?? {}) as Record<string, unknown>;
      blocks.set(idx, {
        type: String(cb.type ?? ''),
        id: String(cb.id ?? `call_${Date.now()}_${idx}`),
        name: String(cb.name ?? ''),
        argsText: '',
      });
    } else if (type === 'content_block_delta') {
      const idx = Number(parsed.index ?? 0);
      const delta = (parsed.delta ?? {}) as Record<string, unknown>;
      const dt = String(delta.type ?? '');
      if (dt === 'thinking_delta' && typeof delta.thinking === 'string') {
        thinking += delta.thinking;
        callbacks.onThinkingDelta(delta.thinking);
      } else if (dt === 'text_delta' && typeof delta.text === 'string') {
        text += delta.text;
        callbacks.onTextDelta(delta.text);
      } else if (dt === 'input_json_delta' && typeof delta.partial_json === 'string') {
        const block = blocks.get(idx);
        if (block) block.argsText += delta.partial_json;
      }
    }
  });

  const toolCalls: LlmToolCall[] = Array.from(blocks.values())
    .filter((b) => b.type === 'tool_use' && b.name)
    .map((b) => ({
      id: b.id,
      name: b.name,
      arguments: safeJsonObject(b.argsText),
    }));

  return {
    text,
    thinking,
    toolCalls,
    finishReason,
    hadThinking: thinking.length > 0,
    promptTokens,
    completionTokens,
  };
}

async function consumeSseLines(
  res: Response,
  signal: AbortSignal,
  onData: (data: string) => void
): Promise<void> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const processLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(':')) return;
    if (trimmed.startsWith('data:')) {
      const payload = trimmed.slice(5).trim();
      if (payload) onData(payload);
    }
  };

  try {
    while (true) {
      if (signal.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        processLine(line);
      }
    }
    if (!signal.aborted) {
      buffer += decoder.decode();
      if (buffer.trim()) {
        for (const line of buffer.split(/\r?\n/)) {
          processLine(line);
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * Streaming parser that splits inline <think>...</think> or <thinking>...</thinking>
 * tags out of text deltas and routes them to the thinking callback, even when tags
 * span multiple SSE chunk boundaries.
 */
class ThinkTagStreamParser {
  private inThink = false;
  private closeTag = '</think>';
  private pending = '';
  private trimLeadingNewlines = false;

  constructor(
    private readonly onThink: (chunk: string) => void,
    private readonly onText: (chunk: string) => void
  ) {}

  push(chunk: string): void {
    if (!chunk) return;
    this.pending += chunk;
    this.drain(false);
  }

  flush(): void {
    this.drain(true);
  }

  private emitText(chunk: string): void {
    if (!chunk) return;
    if (this.trimLeadingNewlines) {
      const stripped = chunk.replace(/^\s*\n+/, '');
      if (!stripped) return;
      this.trimLeadingNewlines = false;
      this.onText(stripped);
      return;
    }
    this.onText(chunk);
  }

  private drain(isFinal: boolean): void {
    const openTags = ['<think>', '<thinking>'];
    const maxOpenLen = 10; // '<thinking>'.length

    while (this.pending.length > 0) {
      if (!this.inThink) {
        let bestIdx = -1;
        let matchedTag = '';
        for (const tag of openTags) {
          const idx = this.pending.indexOf(tag);
          if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) {
            bestIdx = idx;
            matchedTag = tag;
          }
        }

        if (bestIdx !== -1) {
          if (bestIdx > 0) {
            this.emitText(this.pending.slice(0, bestIdx));
          }
          this.pending = this.pending.slice(bestIdx + matchedTag.length);
          this.inThink = true;
          this.closeTag = matchedTag === '<thinking>' ? '</thinking>' : '</think>';
          continue;
        }

        if (isFinal) {
          this.emitText(this.pending);
          this.pending = '';
          return;
        }

        const safeLen = Math.max(0, this.pending.length - (maxOpenLen - 1));
        if (safeLen > 0) {
          const lastLt = this.pending.indexOf('<', safeLen);
          const emitLen = lastLt === -1 ? this.pending.length : lastLt;
          if (emitLen > 0) {
            this.emitText(this.pending.slice(0, emitLen));
            this.pending = this.pending.slice(emitLen);
          }
        }
        return;
      } else {
        const closeIdx = this.pending.indexOf(this.closeTag);
        if (closeIdx !== -1) {
          if (closeIdx > 0) {
            this.onThink(this.pending.slice(0, closeIdx));
          }
          this.pending = this.pending.slice(closeIdx + this.closeTag.length);
          this.inThink = false;
          this.trimLeadingNewlines = true;
          continue;
        }

        if (isFinal) {
          this.onThink(this.pending);
          this.pending = '';
          return;
        }

        const holdLen = this.closeTag.length - 1;
        if (this.pending.length > holdLen) {
          const emitLen = this.pending.length - holdLen;
          this.onThink(this.pending.slice(0, emitLen));
          this.pending = this.pending.slice(emitLen);
        }
        return;
      }
    }
  }
}

function safeJsonObject(text: string): Record<string, unknown> {
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function extractErrorCode(errText: string): string | undefined {
  if (!errText.trim()) return undefined;
  try {
    const parsed = JSON.parse(errText) as Record<string, unknown>;
    const errObj = parsed.error as Record<string, unknown> | undefined;
    if (typeof errObj?.code === 'string') return errObj.code;
    if (typeof errObj?.type === 'string') return errObj.type;
    if (typeof parsed.code === 'string') return parsed.code;
  } catch {
    // Not JSON
  }
  return undefined;
}

