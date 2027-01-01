import crypto from 'node:crypto';
import {
  streamLlmStep,
  type LlmContentPart,
  type MultimodalLlmMessage,
  type StreamTurnResult,
} from '../agent/llm';
import type { ByokProviderConfig } from '../agent/types';
import type { OpenmiCloudClient } from '../cloud';
import { BrowserDriver } from './drivers/browser';
import { NativeOSDriver } from './drivers/os';
import { AiCursorOverlay, NoopCursorOverlay, type CursorOverlayController } from './overlay';
import {
  routeComputerUseModel,
  type ComputerUseModelId,
  type ModelRouteDecision,
} from './router';
import {
  classifyActionSensitivity,
  clampNormalized,
  COMPUTER_USE_DONE_TOOL,
  COMPUTER_USE_TOOLS,
  formatActionTarget,
  fromCloudWireToolName,
  toCloudWireToolName,
  toCloudWireTools,
} from './tools';
import {
  DEFAULT_COMPUTER_USE_CONFIG,
  type ComputerUseActionEvent,
  type ComputerUseActionName,
  type ComputerUseApprovalMode,
  type ComputerUseConfig,
  type ComputerUseDriverKind,
  type ComputerUseState,
  type ComputerUseStateMode,
  type DriverActionResult,
  type ExecutionDriver,
  type NormalizedCoords,
  type UiElementInfo,
} from './types';

export interface ComputerUseApprovalRequest {
  action: ComputerUseActionName;
  target: string;
  reason: string;
  coords?: NormalizedCoords;
  sensitive: boolean;
}

export interface ComputerUseLlmCallerParams {
  model: string;
  messages: MultimodalLlmMessage[];
  parallelToolCalls: boolean;
  reasoningEffort: 'auto' | 'low' | 'medium' | 'high';
  signal: AbortSignal;
}

export type ComputerUseLlmCaller = (
  params: ComputerUseLlmCallerParams
) => Promise<StreamTurnResult>;

export interface ComputerUseRunOptions {
  goal: string;
  driverKind?: ComputerUseDriverKind;
  initialUrl?: string;
  preferStructuredDom?: boolean;
  requestedModel?: ComputerUseModelId;
  /** Live model catalog IDs from Openmi Cloud or BYOK provider. */
  availableModels?: string[];
  /** Fallback model ID (e.g. active PromptBar model) if a locked model isn't in the catalog. */
  fallbackModel?: string;
  config?: Partial<ComputerUseConfig>;
  signal: AbortSignal;
  /** Optional injected driver (used in tests or custom driver setups). */
  driver?: ExecutionDriver;
  /** Optional injected overlay (defaults to AiCursorOverlay). */
  overlay?: CursorOverlayController;
  /** Optional custom LLM caller (defaults to Openmi Cloud/BYOK proxy via streamLlmStep). */
  llmCaller?: ComputerUseLlmCaller;
  cloudClient?: OpenmiCloudClient;
  source?: 'cloud' | 'byok';
  provider?: ByokProviderConfig;
  onActionEvent?: (event: ComputerUseActionEvent) => void;
  onStatus?: (message: string | null, queueWait?: import('../agent/types').QueueWaitInfo | null) => void;
  requestApproval: (req: ComputerUseApprovalRequest) => Promise<'approve' | 'reject'>;
}

export interface ComputerUseRunResult {
  ok: boolean;
  status: 'completed' | 'needs_input' | 'blocked' | 'aborted' | 'max_steps' | 'error';
  summary: string;
  steps: number;
  actionsExecuted: number;
  driver: ComputerUseDriverKind;
  model: string;
  events: ComputerUseActionEvent[];
}

interface ScreenshotHistoryMeta {
  messageIndex: number;
  summary: string;
}

const COMPUTER_USE_SYSTEM_PROMPT = `You are Openmi Computer-Use, a precise, local-first desktop and browser automation agent.
You interact with the UI strictly through the provided OS-agnostic JSON tools (which may carry an \`mcp__cu__\` prefix on Openmi Cloud — always call the exact tool names exposed in your tool list):
- get_state(mode: "dom" | "screen")
- click_element(id, button?, double?) — OS driver: click a numbered interactive UI element from the latest get_state element list (re-verifies before clicking); prefer this over click(x, y) when an element ID is available.
- click(x, y, button?, double?, target_label?) — fallback coordinate click; coordinates are NORMALIZED 0 to 1000 on both X and Y axes.
- type_text(text, target_label?)
- press_key(keys)
- scroll(x, y, direction, amount)
- fill_dom_element(selector, value) — browser driver only; prefer this over pixel guessing for web forms.
- click_dom_element(selector) — browser driver only; prefer this over pixel clicking for web buttons/links.
- computer_use_done(summary, status) — call when the task is complete, blocked, or needs user input.

Rules:
1. Always provide a concise target_label on click and type_text calls so the user and safety system know what element is targeted.
2. On desktop (OS driver), prefer click_element(id) from the numbered interactive elements list. If click_element reports a stale element error, call get_state to refresh before retrying.
3. You may batch safe sequential UI actions in parallel tool calls (e.g., click input -> type_text -> press_key ["tab"]), EXCEPT never batch sensitive actions (Submit, Pay, Confirm, Delete, Login).
4. After each action batch, you will automatically receive a fresh verified state/screenshot (~500ms later). Inspect it to confirm the UI actually changed before continuing.
5. Call computer_use_done as soon as the user's goal is achieved or if you hit a CAPTCHA/blocker.`;

/**
 * Prunes older screenshots from multimodal message history so only the latest
 * `maxScreenshots` (1-2) image blocks remain. Older image blocks are replaced with
 * a one-line text summary (e.g. `[Previous screenshot omitted: clicked Submit at (500, 820)]`).
 */
export function pruneScreenshotHistory(
  messages: MultimodalLlmMessage[],
  maxScreenshots: number = 2,
  actionSummariesByMsgIndex?: Map<number, string>
): MultimodalLlmMessage[] {
  const keepCount = Math.max(1, Math.min(2, maxScreenshots));
  const imageMsgIndices: number[] = [];

  for (let i = 0; i < messages.length; i++) {
    const content = messages[i].content;
    if (Array.isArray(content) && content.some((p) => p.type === 'image_url')) {
      imageMsgIndices.push(i);
    }
  }

  if (imageMsgIndices.length <= keepCount) {
    return messages;
  }

  const pruneSet = new Set<number>(imageMsgIndices.slice(0, imageMsgIndices.length - keepCount));

  return messages.map((msg, idx) => {
    if (!pruneSet.has(idx) || !Array.isArray(msg.content)) {
      return msg;
    }

    const summary = actionSummariesByMsgIndex?.get(idx) ?? 'earlier state observation';
    const nextParts: LlmContentPart[] = msg.content.map((part) => {
      if (part.type === 'image_url') {
        return {
          type: 'text',
          text: `[Previous screenshot omitted: ${summary}]`,
        };
      }
      return part;
    });

    return {
      ...msg,
      content: nextParts,
    };
  });
}

/**
 * Estimates token count (~4 chars/token + ~1200 tokens per retained screenshot) and
 * trims oldest middle turns when exceeding `maxContextTokens` (e.g. <100K for claude-haiku-5-5).
 */
export function trimMessagesToTokenBudget(
  messages: MultimodalLlmMessage[],
  maxContextTokens: number
): MultimodalLlmMessage[] {
  const estimateTokens = (msgs: MultimodalLlmMessage[]): number => {
    let total = 0;
    for (const m of msgs) {
      if (typeof m.content === 'string') {
        total += Math.ceil(m.content.length / 4);
      } else {
        for (const p of m.content) {
          total += p.type === 'image_url' ? 1_200 : Math.ceil(p.text.length / 4);
        }
      }
      if (m.tool_calls) {
        total += Math.ceil(JSON.stringify(m.tool_calls).length / 4);
      }
    }
    return total;
  };

  if (estimateTokens(messages) <= maxContextTokens || messages.length <= 4) {
    return messages;
  }

  // Always preserve system prompt (index 0) and initial user goal (index 1)
  const head = messages.slice(0, 2);
  const tail = messages.slice(2);

  while (tail.length > 2 && estimateTokens([...head, ...tail]) > maxContextTokens) {
    tail.shift();
    // Avoid leaving an orphaned tool message at the start of tail
    while (tail.length > 2 && tail[0].role === 'tool') {
      tail.shift();
    }
  }

  return [...head, ...tail];
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function formatUiElementsList(elements: UiElementInfo[], windowTitle?: string): string {
  const header = windowTitle
    ? `Interactive UI Elements in foreground window "${windowTitle}" (${elements.length} shown):`
    : `Interactive UI Elements (${elements.length} shown):`;
  const lines = elements.map((el) => {
    const b = el.bounds;
    const namePart = el.name ? ` "${el.name}"` : '';
    return `[${el.id}] ${el.role}${namePart} bounds=(${b.x},${b.y},${b.width},${b.height})`;
  });
  return `${header}\n${lines.join('\n')}`;
}

function stateToUserMessage(state: ComputerUseState, preamble: string): MultimodalLlmMessage {
  const headerLines = [
    preamble,
    `Driver: ${state.driver} | Mode: ${state.mode} | Captured: ${state.timestamp}`,
    state.url ? `URL: ${state.url}` : '',
    state.title ? `Title: ${state.title}` : '',
    state.width && state.height ? `Viewport/Capture: ${state.width}x${state.height} (use 0-1000 normalized coords)` : '',
  ].filter(Boolean);

  if (state.screenshotBase64) {
    const mime = state.mimeType ?? 'image/jpeg';
    const parts: LlmContentPart[] = [
      { type: 'text', text: headerLines.join('\n') },
      {
        type: 'image_url',
        image_url: {
          url: `data:${mime};base64,${state.screenshotBase64}`,
          detail: 'auto',
        },
      },
    ];
    if (state.uiElements && state.uiElements.length > 0) {
      parts.push({
        type: 'text',
        text: `\n${formatUiElementsList(state.uiElements, state.title)}`,
      });
    }
    if (state.domTree) {
      parts.push({ type: 'text', text: `\nDOM Tree:\n${state.domTree}` });
    }
    return { role: 'user', content: parts };
  }

  const fallbackBody = state.domTree
    ? state.domTree
    : state.uiElements && state.uiElements.length > 0
      ? formatUiElementsList(state.uiElements, state.title)
      : '(no DOM tree available)';

  return {
    role: 'user',
    content: `${headerLines.join('\n')}\n\n${fallbackBody}`,
  };
}

/**
 * Layer 1: Agent Harness & Orchestrator.
 * Runs the decoupled Capture -> Reason -> Approve -> Act -> Verify loop with:
 * - Locked 3-model routing via ModelRouter
 * - Context pruning (retains only latest 1-2 screenshots)
 * - Autonomous AI cursor gliding via transparent overlay
 * - Approval modes (suggest, auto with sensitive-action pause, full-auto)
 * - Global emergency kill-switch support
 */
export class ComputerUseHarness {
  private activeDriver: ExecutionDriver | null = null;
  private activeOverlay: CursorOverlayController | null = null;
  private activeAbort: AbortController | null = null;

  async emergencyStop(): Promise<void> {
    this.activeAbort?.abort();
    await this.activeDriver?.releaseAllInputs().catch(() => {});
    await this.activeOverlay?.hide().catch(() => {});
  }

  async run(options: ComputerUseRunOptions): Promise<ComputerUseRunResult> {
    const cfg: ComputerUseConfig = {
      ...DEFAULT_COMPUTER_USE_CONFIG,
      ...(options.config ?? {}),
    };

    const driverKind: ComputerUseDriverKind =
      options.driver?.kind ??
      options.driverKind ??
      (options.initialUrl ? 'browser' : 'os');

    const ownDriver = !options.driver;
    const driver: ExecutionDriver =
      options.driver ??
      (driverKind === 'browser'
        ? new BrowserDriver({
            cdpEndpoint: cfg.cdpEndpoint || undefined,
            initialUrl: options.initialUrl,
          })
        : new NativeOSDriver());

    const ownOverlay = !options.overlay;
    const overlay: CursorOverlayController =
      options.overlay ??
      (driverKind === 'os' ? new AiCursorOverlay() : new NoopCursorOverlay());

    const internalAbort = new AbortController();
    const onExternalAbort = () => {
      internalAbort.abort();
      void driver.releaseAllInputs().catch(() => {});
      void overlay.hide().catch(() => {});
    };
    if (options.signal.aborted) {
      onExternalAbort();
    } else {
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    this.activeDriver = driver;
    this.activeOverlay = overlay;
    this.activeAbort = internalAbort;

    const events: ComputerUseActionEvent[] = [];
    const emitAction = (ev: ComputerUseActionEvent) => {
      events.push(ev);
      options.onActionEvent?.(ev);
    };

    const initialStateMode: ComputerUseStateMode =
      driver.kind === 'browser' && options.preferStructuredDom !== false ? 'dom' : 'screen';

    let currentStateMode: ComputerUseStateMode = initialStateMode;
    let route: ModelRouteDecision = routeComputerUseModel({
      driver: driver.kind,
      stateMode: currentStateMode,
      hasScreenshot: currentStateMode === 'screen',
      isStructuredDomTask: driver.kind === 'browser' && Boolean(options.preferStructuredDom),
      requestedModel: options.requestedModel,
      availableModels: options.availableModels,
      fallbackModel: options.fallbackModel,
    });

    const screenshotMeta = new Map<number, string>();
    const messages: MultimodalLlmMessage[] = [
      { role: 'system', content: COMPUTER_USE_SYSTEM_PROMPT },
      {
        role: 'user',
        content: `Goal: ${options.goal}\nDriver: ${driver.kind}\nApproval mode: ${cfg.approvalMode}`,
      },
    ];

    let steps = 0;
    let actionsExecuted = 0;
    let lastState: ComputerUseState | null = null;
    let lastActionSummary = 'initial screen capture';

    try {
      // Initial Capture step
      options.onStatus?.(`Computer-Use (${route.model}): Capturing initial ${currentStateMode} state…`);
      lastState = await driver.getState(currentStateMode);
      const initialIdx = messages.length;
      messages.push(stateToUserMessage(lastState, 'Initial observed state:'));
      if (lastState.screenshotBase64) {
        screenshotMeta.set(initialIdx, lastActionSummary);
      }

      while (steps < cfg.maxSteps) {
        if (internalAbort.signal.aborted) {
          return this.makeResult('aborted', 'Emergency stop or cancellation triggered.', {
            steps,
            actionsExecuted,
            driver: driver.kind,
            model: route.model,
            events,
          });
        }

        steps++;

        // Re-evaluate model route based on current state mode & vision presence
        route = routeComputerUseModel({
          driver: driver.kind,
          stateMode: currentStateMode,
          hasScreenshot: Boolean(lastState?.screenshotBase64),
          isStructuredDomTask:
            driver.kind === 'browser' &&
            currentStateMode === 'dom' &&
            Boolean(options.preferStructuredDom),
          requestedModel: options.requestedModel,
          availableModels: options.availableModels,
          fallbackModel: options.fallbackModel,
        });

        // Prune older screenshots (keep latest 1-2) and enforce model token budget (<100K for Haiku)
        const pruned = pruneScreenshotHistory(
          messages,
          route.maxRetainedScreenshots,
          screenshotMeta
        );
        const wireMessages = trimMessagesToTokenBudget(pruned, route.maxContextTokens);

        // Reason step
        options.onStatus?.(`Computer-Use (${route.model}): Reasoning step ${steps}/${cfg.maxSteps}…`);
        const llmResult = await this.callLlm(options, {
          model: route.model,
          messages: wireMessages,
          parallelToolCalls: route.parallelToolCalls,
          reasoningEffort: route.reasoningEffort,
          signal: internalAbort.signal,
        });

        if (internalAbort.signal.aborted) {
          return this.makeResult('aborted', 'Stopped during model reasoning.', {
            steps,
            actionsExecuted,
            driver: driver.kind,
            model: route.model,
            events,
          });
        }

        messages.push({
          role: 'assistant',
          content: llmResult.text || '',
          ...(llmResult.toolCalls.length > 0
            ? {
                tool_calls: llmResult.toolCalls.map((tc) => ({
                  id: tc.id,
                  type: 'function' as const,
                  function: {
                    name: tc.name,
                    arguments: JSON.stringify(tc.arguments),
                  },
                })),
              }
            : {}),
        });

        if (llmResult.toolCalls.length === 0) {
          return this.makeResult(
            'completed',
            llmResult.text.trim() || 'Computer-Use completed without further actions.',
            {
              steps,
              actionsExecuted,
              driver: driver.kind,
              model: route.model,
              events,
            }
          );
        }

        let mutatedUiInBatch = false;
        const batchSummaries: string[] = [];
        let batchWindowHandle: string | null = null;
        if (llmResult.toolCalls.length > 1) {
          batchWindowHandle =
            (await driver.getForegroundWindowHandle?.().catch(() => null)) ??
            lastState?.windowHandle ??
            null;
        }

        for (let tcIdx = 0; tcIdx < llmResult.toolCalls.length; tcIdx++) {
          const tc = llmResult.toolCalls[tcIdx];
          if (internalAbort.signal.aborted) {
            return this.makeResult('aborted', 'Emergency stop triggered mid-batch.', {
              steps,
              actionsExecuted,
              driver: driver.kind,
              model: route.model,
              events,
            });
          }

          const actionName = fromCloudWireToolName(tc.name) as ComputerUseActionName;
          const args = tc.arguments ?? {};

          if (actionName === COMPUTER_USE_DONE_TOOL) {
            const summary = String(args.summary ?? 'Completed computer-use task.');
            const doneStatus =
              args.status === 'needs_input' || args.status === 'blocked'
                ? args.status
                : 'completed';
            emitAction({
              id: `cu_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
              action: COMPUTER_USE_DONE_TOOL,
              target: summary,
              status: 'done',
              timestamp: new Date().toISOString(),
              driver: driver.kind,
              model: route.model,
            });
            return this.makeResult(doneStatus, summary, {
              steps,
              actionsExecuted,
              driver: driver.kind,
              model: route.model,
              events,
            });
          }

          const actionId = `cu_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
          let coords: NormalizedCoords | undefined =
            typeof args.x === 'number' && typeof args.y === 'number'
              ? { x: clampNormalized(args.x), y: clampNormalized(args.y) }
              : undefined;

          // Resolve real UI element metadata for safety checks (never rely solely on model target_label)
          let resolvedElement: UiElementInfo | null = null;
          let unidentifiedClick = false;
          if (actionName === 'click_element') {
            const elId = Math.floor(Number(args.id ?? 0));
            resolvedElement = driver.getUiElementById?.(elId) ?? null;
            if (resolvedElement && resolvedElement.bounds.width > 0 && resolvedElement.bounds.height > 0) {
              coords = {
                x: clampNormalized(resolvedElement.bounds.x + resolvedElement.bounds.width / 2),
                y: clampNormalized(resolvedElement.bounds.y + resolvedElement.bounds.height / 2),
              };
            }
          } else if (actionName === 'click' && coords && driver.getElementAtPoint) {
            resolvedElement = await driver.getElementAtPoint(coords).catch(() => null);
            const identifiable = Boolean(resolvedElement && resolvedElement.name.trim().length > 0);
            if (!identifiable) {
              unidentifiedClick = true;
            }
          }

          const target = formatActionTarget(actionName, args, resolvedElement);

          const sensitivity = classifyActionSensitivity({
            action: actionName,
            args,
            contextUrl: lastState?.url,
            contextTitle: lastState?.title,
            element: resolvedElement,
          });

          const requiresApprovalForUnidentified =
            unidentifiedClick && cfg.approvalMode === 'auto';
          const needsApproval =
            this.shouldRequestApproval(cfg.approvalMode, actionName, sensitivity.sensitive) ||
            requiresApprovalForUnidentified;
          const approvalReason =
            sensitivity.reason ??
            (requiresApprovalForUnidentified
              ? `Unidentified UI element at (${coords?.x ?? 0}, ${coords?.y ?? 0}) — approval required in auto mode`
              : `Approve ${target} (${cfg.approvalMode} mode)`);

          const screenCoords = coords ? driver.resolveScreenCoords?.(coords) ?? null : null;

          // Approve step (suggest mode: every action; auto mode: sensitive + unidentified click; full-auto: never)
          if (needsApproval) {
            emitAction({
              id: actionId,
              action: actionName,
              target,
              coords,
              status: 'awaiting_approval',
              timestamp: new Date().toISOString(),
              driver: driver.kind,
              model: route.model,
              sensitive: sensitivity.sensitive || requiresApprovalForUnidentified,
              detail: approvalReason,
            });

            if (screenCoords) {
              await overlay.showApprovalTarget(screenCoords, target);
            }

            const decision = await options.requestApproval({
              action: actionName,
              target,
              reason: approvalReason,
              coords,
              sensitive: sensitivity.sensitive || requiresApprovalForUnidentified,
            });

            if (decision !== 'approve' || internalAbort.signal.aborted) {
              emitAction({
                id: actionId,
                action: actionName,
                target,
                coords,
                status: 'rejected',
                timestamp: new Date().toISOString(),
                driver: driver.kind,
                model: route.model,
                sensitive: sensitivity.sensitive || requiresApprovalForUnidentified,
              });
              messages.push({
                role: 'tool',
                tool_call_id: tc.id,
                name: tc.name,
                content: `User rejected action: ${target}. Choose a different approach or call computer_use_done with status="needs_input".`,
              });
              continue;
            }
          }

          // Act step (with autonomous smooth AI cursor glide before pointer actions)
          emitAction({
            id: actionId,
            action: actionName,
            target,
            coords,
            status: 'running',
            timestamp: new Date().toISOString(),
            driver: driver.kind,
            model: route.model,
            sensitive: sensitivity.sensitive,
          });

          if (
            screenCoords &&
            (actionName === 'click' || actionName === 'click_element' || actionName === 'scroll')
          ) {
            await overlay.glideTo(screenCoords, target);
            if (actionName === 'click' || actionName === 'click_element') {
              await overlay.pulseClick(screenCoords, target, Boolean(args.double));
            }
          }

          let actionResult: DriverActionResult;
          try {
            actionResult = await this.executeDriverAction(driver, actionName, args);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            actionResult = { ok: false, summary: `Failed: ${msg}` };
          }

          actionsExecuted++;
          if (actionName !== 'get_state' && actionResult.ok) {
            mutatedUiInBatch = true;
            batchSummaries.push(target);
          }

          emitAction({
            id: actionId,
            action: actionName,
            target,
            coords,
            status: actionResult.ok ? 'done' : 'error',
            timestamp: new Date().toISOString(),
            driver: driver.kind,
            model: route.model,
            detail: actionResult.summary,
            sensitive: sensitivity.sensitive,
          });

          messages.push({
            role: 'tool',
            tool_call_id: tc.id,
            name: tc.name,
            content: actionResult.ok
              ? `OK: ${actionResult.summary}`
              : `ERROR: ${actionResult.summary}`,
          });

          if (actionName === 'get_state') {
            const requestedMode: ComputerUseStateMode =
              args.mode === 'dom' && driver.kind === 'browser' ? 'dom' : 'screen';
            currentStateMode = requestedMode;
            lastState = await driver.getState(requestedMode);
            if (lastState.windowHandle) {
              batchWindowHandle = lastState.windowHandle;
            }
            const idx = messages.length;
            messages.push(stateToUserMessage(lastState, `Captured ${requestedMode} state:`));
            if (lastState.screenshotBase64) {
              screenshotMeta.set(idx, `get_state(${requestedMode})`);
            }
          }

          // Guard parallel batches: stop remaining actions if the foreground window changed unexpectedly
          if (
            llmResult.toolCalls.length > 1 &&
            tcIdx < llmResult.toolCalls.length - 1 &&
            actionName !== 'get_state' &&
            actionResult.ok &&
            batchWindowHandle &&
            driver.getForegroundWindowHandle
          ) {
            const currentWindowHandle = await driver
              .getForegroundWindowHandle()
              .catch(() => null);
            if (currentWindowHandle && currentWindowHandle !== batchWindowHandle) {
              for (let remIdx = tcIdx + 1; remIdx < llmResult.toolCalls.length; remIdx++) {
                const rem = llmResult.toolCalls[remIdx];
                const remAction = fromCloudWireToolName(rem.name) as ComputerUseActionName;
                const remTarget = formatActionTarget(remAction, rem.arguments ?? {});
                emitAction({
                  id: `cu_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
                  action: remAction,
                  target: remTarget,
                  status: 'aborted',
                  timestamp: new Date().toISOString(),
                  driver: driver.kind,
                  model: route.model,
                  detail: 'Stopped parallel batch: foreground window changed unexpectedly.',
                });
                messages.push({
                  role: 'tool',
                  tool_call_id: rem.id,
                  name: rem.name,
                  content:
                    'BATCH STOPPED: Foreground window changed unexpectedly after the previous action. Re-inspect the updated state before continuing.',
                });
              }
              break;
            }
          }
        }

        // Verify step: after every mutating action / parallel batch, wait ~500ms & capture updated state
        if (mutatedUiInBatch && !internalAbort.signal.aborted) {
          options.onStatus?.(`Computer-Use (${route.model}): Verifying UI change…`);
          await sleepAbortable(cfg.verifyDelayMs, internalAbort.signal);
          lastState = await driver.getState(currentStateMode);
          lastActionSummary = batchSummaries.join('; ') || 'executed UI action';
          const verifyIdx = messages.length;
          messages.push(
            stateToUserMessage(
              lastState,
              `Verification state after [${lastActionSummary}] (${cfg.verifyDelayMs}ms settle):`
            )
          );
          if (lastState.screenshotBase64) {
            screenshotMeta.set(verifyIdx, lastActionSummary);
          }
        }
      }

      return this.makeResult(
        'max_steps',
        `Reached maximum computer-use steps (${cfg.maxSteps}).`,
        {
          steps,
          actionsExecuted,
          driver: driver.kind,
          model: route.model,
          events,
        }
      );
    } catch (err) {
      if (internalAbort.signal.aborted) {
        return this.makeResult('aborted', 'Computer-Use stopped by emergency kill-switch or user.', {
          steps,
          actionsExecuted,
          driver: driver.kind,
          model: route.model,
          events,
        });
      }
      const message = err instanceof Error ? err.message : String(err);
      return this.makeResult('error', `Computer-Use error: ${message}`, {
        steps,
        actionsExecuted,
        driver: driver.kind,
        model: route.model,
        events,
      });
    } finally {
      options.signal.removeEventListener('abort', onExternalAbort);
      await driver.releaseAllInputs().catch(() => {});
      await overlay.hide().catch(() => {});
      if (ownOverlay) overlay.dispose();
      if (ownDriver) await driver.dispose().catch(() => {});
      if (this.activeDriver === driver) this.activeDriver = null;
      if (this.activeOverlay === overlay) this.activeOverlay = null;
      if (this.activeAbort === internalAbort) this.activeAbort = null;
      options.onStatus?.(null);
    }
  }

  private shouldRequestApproval(
    mode: ComputerUseApprovalMode,
    action: ComputerUseActionName,
    isSensitive: boolean
  ): boolean {
    if (action === 'get_state' || action === COMPUTER_USE_DONE_TOOL) return false;
    if (mode === 'full-auto') return false;
    if (mode === 'suggest') return true;
    // 'auto' mode: execute safe actions autonomously, ALWAYS pause for sensitive actions
    return isSensitive;
  }

  private async executeDriverAction(
    driver: ExecutionDriver,
    action: ComputerUseActionName,
    args: Record<string, unknown>
  ): Promise<DriverActionResult> {
    switch (action) {
      case 'get_state':
        return { ok: true, summary: `Requested ${String(args.mode ?? 'screen')} state` };
      case 'click':
        return driver.click({
          x: Number(args.x ?? 0),
          y: Number(args.y ?? 0),
          button: args.button === 'right' ? 'right' : 'left',
          double: Boolean(args.double),
        });
      case 'click_element':
        if (!driver.clickElement) {
          return {
            ok: false,
            summary: 'click_element is only supported by NativeOSDriver',
          };
        }
        return driver.clickElement({
          id: Number(args.id ?? 0),
          button: args.button === 'right' ? 'right' : 'left',
          double: Boolean(args.double),
        });
      case 'type_text':
        return driver.typeText(String(args.text ?? ''));
      case 'press_key':
        return driver.pressKey(Array.isArray(args.keys) ? args.keys.map(String) : []);
      case 'scroll':
        return driver.scroll({
          x: Number(args.x ?? 500),
          y: Number(args.y ?? 500),
          direction:
            args.direction === 'up' ||
            args.direction === 'down' ||
            args.direction === 'left' ||
            args.direction === 'right'
              ? args.direction
              : 'down',
          amount: Number(args.amount ?? 3),
        });
      case 'fill_dom_element':
        if (!driver.fillDomElement) {
          return {
            ok: false,
            summary: 'fill_dom_element is only supported by BrowserDriver',
          };
        }
        return driver.fillDomElement(String(args.selector ?? ''), String(args.value ?? ''));
      case 'click_dom_element':
        if (!driver.clickDomElement) {
          return {
            ok: false,
            summary: 'click_dom_element is only supported by BrowserDriver',
          };
        }
        return driver.clickDomElement(String(args.selector ?? ''));
      case COMPUTER_USE_DONE_TOOL:
        return { ok: true, summary: String(args.summary ?? 'Done') };
    }
  }

  private async callLlm(
    options: ComputerUseRunOptions,
    params: ComputerUseLlmCallerParams
  ): Promise<StreamTurnResult> {
    if (options.llmCaller) {
      return options.llmCaller(params);
    }
    if (!options.cloudClient) {
      throw new Error('ComputerUseHarness requires either cloudClient or a custom llmCaller.');
    }

    const source = options.source ?? 'cloud';
    const isCloud = source === 'cloud';

    const wireTools = isCloud ? toCloudWireTools(COMPUTER_USE_TOOLS) : COMPUTER_USE_TOOLS;
    const wireMessages: MultimodalLlmMessage[] = isCloud
      ? params.messages.map((m) => ({
          ...m,
          ...(m.name ? { name: toCloudWireToolName(m.name) } : {}),
          ...(m.tool_calls
            ? {
                tool_calls: m.tool_calls.map((tc) => ({
                  ...tc,
                  function: {
                    ...tc.function,
                    name: toCloudWireToolName(tc.function.name),
                  },
                })),
              }
            : {}),
        }))
      : params.messages;

    const invoke = (targetModel: string) =>
      streamLlmStep({
        source,
        model: targetModel,
        provider: options.provider,
        cloudClient: options.cloudClient!,
        messages: wireMessages,
        reasoningEffort: params.reasoningEffort,
        toolsOverride: wireTools,
        ...(isCloud ? { allowedTools: [] } : {}),
        parallelToolCalls: params.parallelToolCalls,
        persistentRetry: true,
        callbacks: {
          onThinkingDelta: () => {},
          onTextDelta: () => {},
          onStatus: options.onStatus,
          signal: params.signal,
        },
      });

    let result: StreamTurnResult;
    try {
      result = await invoke(params.model);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isCatalogMiss =
        /not in the configured model catalog|model.*not found|unknown model/i.test(msg);
      if (isCatalogMiss && options.fallbackModel && options.fallbackModel !== params.model) {
        options.onStatus?.(
          `Computer-Use: ${params.model} unavailable on proxy — falling back to ${options.fallbackModel}…`
        );
        result = await invoke(options.fallbackModel);
      } else {
        throw err;
      }
    }

    if (!isCloud) return result;
    return {
      ...result,
      toolCalls: result.toolCalls.map((tc) => ({
        ...tc,
        name: fromCloudWireToolName(tc.name),
      })),
    };
  }

  private makeResult(
    status: ComputerUseRunResult['status'],
    summary: string,
    meta: {
      steps: number;
      actionsExecuted: number;
      driver: ComputerUseDriverKind;
      model: string;
      events: ComputerUseActionEvent[];
    }
  ): ComputerUseRunResult {
    return {
      ok: status === 'completed',
      status,
      summary,
      ...meta,
    };
  }
}
