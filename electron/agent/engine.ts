import crypto from 'node:crypto';
import path from 'node:path';
import {
  normalizeReasoningEffort,
  type AgentEvent,
  type ApprovalRequestEvent,
  type ByokProviderId,
  type CheckpointRecord,
  type PermissionMode,
  type ReasoningEffort,
  type SessionRecord,
  type TaskCompletionStatus,
  type TurnStopInfo,
  type WorkspaceInfo,
} from './types';
import { CheckpointManager } from './checkpoints';
import {
  applyPriorTurnToolBudgets,
  buildSummaryPrompt,
  compactWireMessages,
  CURRENT_TURN_TOOL_RESULT_CAP,
  FALLBACK_CONTEXT_LIMIT,
  formatWireForSummary,
  isContextOverflowError,
  wireTotalChars,
} from './compaction';
import { OpenmiCloudClient } from '../cloud';
import { ConfigStore } from '../config';
import { sanitizeDesktopErrorMessage } from '../errorMessages';
import { SessionStore } from '../sessions';
import { LlmApiError, streamLlmStep, type LlmMessage } from './llm';
import { McpManager } from './mcp';
import { PathGuard } from './pathGuard';
import {
  AGENT_TOOLS,
  capOutput,
  COMPUTER_USE_TOOL_ALIASES,
  COMPUTER_USE_TOOL_NAME,
  executeTool,
  mapToolToActionType,
  parseRequestedCommandTimeoutMs,
  TASK_COMPLETE_TOOL_ALIASES,
  TASK_COMPLETE_TOOL_NAME,
} from './tools';
import {
  ComputerUseHarness,
  DEFAULT_COMPUTER_USE_CONFIG,
  GlobalKillSwitch,
  type ComputerUseActionEvent,
  type ComputerUseConfig,
  type ComputerUseDriverKind,
  type ComputerUseStatus,
} from '../computer-use';

const MAX_CONTINUATIONS = 12;
const MAX_EMPTY_RETRIES = 5;
const MAX_COMPLETION_NUDGES = 2;
const LOOP_DETECTION_THRESHOLD = 3;

interface ActiveTurnState {
  sessionId: string;
  turnId: string;
  abortController: AbortController;
  paused: boolean;
  finished: boolean;
  pauseWaiters: Array<(instruction?: string) => void>;
}

interface SessionTokenState {
  promptTokens: number | null;
  promptChars: number | null;
}

/**
 * Self-contained Codex-style Agent Engine running inside Electron's main process.
 * Zero external CLI dependencies: manages PathGuard, exact-byte checkpoints,
 * MCP stdio servers, streaming LLM calls, live tool execution, pause/takeover, approvals,
 * two-stage context compaction, auto-continuation, and loop detection (parity with Openmi-Android).
 */
export class OpenmiAgentEngine {
  private guard: PathGuard | null = null;
  private activeTurn: ActiveTurnState | null = null;
  private readonly sessionMessages = new Map<string, LlmMessage[]>();
  private readonly sessionTokens = new Map<string, SessionTokenState>();
  private readonly modelContextCache = new Map<string, number>();
  private readonly modelMainAgentOnlyCache = new Map<string, boolean>();
  private readonly pendingApprovals = new Map<
    string,
    { request: ApprovalRequestEvent; resolve: (decision: 'approve' | 'reject') => void }
  >();
  private readonly computerUseHarness = new ComputerUseHarness();
  private readonly killSwitch = new GlobalKillSwitch();
  private computerUseRunning = false;
  private computerUseDriver: ComputerUseDriverKind | null = null;
  private computerUseModel: string | null = null;
  private computerUseLastError: string | undefined;

  constructor(
    private readonly configStore: ConfigStore,
    private readonly cloudClient: OpenmiCloudClient,
    private readonly sessionStore: SessionStore,
    private readonly checkpoints: CheckpointManager,
    private readonly mcpManager: McpManager,
    private readonly emitEvent: (event: AgentEvent) => void,
    private readonly computerUseCallbacks?: {
      onActionEvent?: (event: ComputerUseActionEvent) => void;
      onStatusChanged?: (status: ComputerUseStatus) => void;
    }
  ) {}

  registerComputerUseKillSwitch(): ComputerUseStatus {
    const cfg = this.getComputerUseConfig();
    this.killSwitch.register(cfg.killSwitchAccelerator, () => {
      void this.emergencyStopComputerUse();
    });
    const status = this.getComputerUseStatus();
    this.computerUseCallbacks?.onStatusChanged?.(status);
    return status;
  }

  unregisterComputerUseKillSwitch(): void {
    this.killSwitch.unregister();
  }

  getComputerUseConfig(): ComputerUseConfig {
    const cfg = this.configStore.load();
    return { ...DEFAULT_COMPUTER_USE_CONFIG, ...(cfg.computerUse ?? {}) };
  }

  getComputerUseStatus(): ComputerUseStatus {
    const cfg = this.getComputerUseConfig();
    const ks = this.killSwitch.getStatus();
    return {
      enabled: cfg.enabled,
      running: this.computerUseRunning,
      approvalMode: cfg.approvalMode,
      activeDriver: this.computerUseDriver,
      activeModel: this.computerUseModel,
      killSwitchAccelerator: ks.accelerator,
      killSwitchRegistered: ks.registered,
      ...(this.computerUseLastError ? { lastError: this.computerUseLastError } : {}),
    };
  }

  updateComputerUseConfig(patch: Partial<ComputerUseConfig>): ComputerUseStatus {
    const cfg = this.configStore.load();
    const prev = { ...DEFAULT_COMPUTER_USE_CONFIG, ...(cfg.computerUse ?? {}) };
    const next: ComputerUseConfig = { ...prev, ...patch };
    cfg.computerUse = next;
    this.configStore.save(cfg);

    if (patch.killSwitchAccelerator && patch.killSwitchAccelerator !== prev.killSwitchAccelerator) {
      this.killSwitch.register(next.killSwitchAccelerator, () => {
        void this.emergencyStopComputerUse();
      });
    }

    const status = this.getComputerUseStatus();
    this.computerUseCallbacks?.onStatusChanged?.(status);
    return status;
  }

  async emergencyStopComputerUse(): Promise<ComputerUseStatus> {
    await this.computerUseHarness.emergencyStop();
    if (this.activeTurn && !this.activeTurn.finished) {
      this.cancelTurn(this.activeTurn.sessionId);
    }
    this.computerUseRunning = false;
    this.computerUseDriver = null;
    this.computerUseModel = null;
    this.computerUseCallbacks?.onActionEvent?.({
      id: `cu_stop_${Date.now()}`,
      action: 'emergency_stop',
      target: 'Global Emergency Stop triggered — loop aborted and inputs released',
      status: 'aborted',
      timestamp: new Date().toISOString(),
    });
    const status = this.getComputerUseStatus();
    this.computerUseCallbacks?.onStatusChanged?.(status);
    return status;
  }

  private emit(event: AgentEvent): void {
    this.sessionStore.appendEvent(event.sessionId, event);
    this.emitEvent(event);
  }

  private emitForTurn(turn: ActiveTurnState, event: AgentEvent): void {
    if (turn.finished) return;
    this.emit(event);
  }

  openWorkspace(workspacePath: string, permissionMode?: PermissionMode): WorkspaceInfo {
    const resolvedTarget = path.resolve(workspacePath);
    if (this.activeTurn && (!this.guard || resolvedTarget !== this.guard.root)) {
      throw new Error('Cannot switch workspace while an agent turn is running. Pause or cancel it first.');
    }
    const cfg = this.configStore.load();
    const mode = permissionMode ?? cfg.defaultPermissionMode ?? 'ask';
    this.guard = new PathGuard(workspacePath, mode);
    this.configStore.addRecentWorkspace(this.guard.root);
    return this.guard.getWorkspaceInfo();
  }

  getWorkspace(): WorkspaceInfo | null {
    return this.guard ? this.guard.getWorkspaceInfo() : null;
  }

  setPermissionMode(mode: PermissionMode): WorkspaceInfo | null {
    const cfg = this.configStore.load();
    cfg.defaultPermissionMode = mode;
    this.configStore.save(cfg);
    if (this.guard) {
      this.guard.permissionMode = mode;
    }
    if (mode === 'trusted' || mode === 'read-only') {
      const decision: 'approve' | 'reject' = mode === 'trusted' ? 'approve' : 'reject';
      for (const reqId of Array.from(this.pendingApprovals.keys())) {
        this.respondApproval(reqId, decision);
      }
    }
    return this.guard ? this.guard.getWorkspaceInfo() : null;
  }

  async startTurn(params: {
    sessionId: string;
    prompt: string;
    model?: string;
    source?: 'cloud' | 'byok';
    providerId?: ByokProviderId;
    reasoningEffort?: ReasoningEffort;
    maxIterations?: number | null;
  }): Promise<{ turnId: string }> {
    if (!this.guard) {
      throw new Error('Select a workspace folder before starting a run.');
    }
    if (this.activeTurn) {
      throw new Error('An agent turn is already running. Pause or cancel it first.');
    }

    const cfg = this.configStore.load();
    const source = params.source ?? cfg.activeSource;
    const providerId = params.providerId ?? cfg.activeProvider;
    const model = params.model?.trim() || cfg.activeModel || 'openmi-default';
    const reasoningEffort = normalizeReasoningEffort(params.reasoningEffort ?? cfg.reasoningEffort);
    const turnId = `turn_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const abortController = new AbortController();

    this.sessionStore.ensureSession(
      params.sessionId,
      this.guard.root,
      params.prompt.trim().slice(0, 64) || 'New Session'
    );

    const turnState: ActiveTurnState = {
      sessionId: params.sessionId,
      turnId,
      abortController,
      paused: false,
      finished: false,
      pauseWaiters: [],
    };
    this.activeTurn = turnState;

    this.emit({
      type: 'turn/started',
      sessionId: params.sessionId,
      turnId,
      prompt: params.prompt,
      model,
      timestamp: new Date().toISOString(),
    });

    // Run agent loop asynchronously so invoke returns turnId immediately
    void this.runAgentLoop(
      turnState,
      params.prompt,
      source,
      providerId,
      model,
      reasoningEffort,
      params.maxIterations ?? null
    );

    return { turnId };
  }

  pauseTurn(sessionId: string): boolean {
    if (!this.activeTurn || this.activeTurn.sessionId !== sessionId || this.activeTurn.finished) return false;
    if (this.activeTurn.paused) return true;
    this.activeTurn.paused = true;
    this.emitForTurn(this.activeTurn, {
      type: 'turn/paused',
      sessionId,
      turnId: this.activeTurn.turnId,
      reason: 'Paused by user for takeover',
    });
    return true;
  }

  resumeTurn(sessionId: string, instruction?: string): boolean {
    if (!this.activeTurn || this.activeTurn.sessionId !== sessionId || this.activeTurn.finished) return false;
    if (!this.activeTurn.paused) return false;
    this.activeTurn.paused = false;
    this.emitForTurn(this.activeTurn, {
      type: 'turn/resumed',
      sessionId,
      turnId: this.activeTurn.turnId,
      instruction: instruction?.trim() || undefined,
    });
    const waiters = this.activeTurn.pauseWaiters.splice(0);
    for (const resolve of waiters) {
      resolve(instruction?.trim() || undefined);
    }
    return true;
  }

  cancelTurn(sessionId?: string): boolean {
    const turn = this.activeTurn;
    if (!turn) return false;
    if (sessionId && turn.sessionId !== sessionId) return false;

    turn.paused = false;
    turn.abortController.abort();
    // Release any paused waiters or pending approvals cleanly
    const waiters = turn.pauseWaiters.splice(0);
    for (const resolve of waiters) resolve(undefined);
    for (const [reqId, pending] of this.pendingApprovals.entries()) {
      if (pending.request.sessionId === turn.sessionId) {
        this.pendingApprovals.delete(reqId);
        pending.resolve('reject');
        this.emitEvent({
          type: 'approval/resolved',
          sessionId: pending.request.sessionId,
          requestId: reqId,
          decision: 'reject',
        });
      }
    }
    // Complete immediately so the UI never hangs waiting on a slow network socket or child process cleanup
    this.finishTurn(turn, 'cancelled');
    return true;
  }

  respondApproval(requestId: string, decision: 'approve' | 'reject'): boolean {
    const pending = this.pendingApprovals.get(requestId);
    if (!pending) return false;
    this.pendingApprovals.delete(requestId);
    pending.resolve(decision);
    this.emitEvent({
      type: 'approval/resolved',
      sessionId: pending.request.sessionId,
      requestId,
      decision,
    });
    return true;
  }

  getActiveTurn(): { sessionId: string; turnId: string; paused: boolean } | null {
    if (!this.activeTurn) return null;
    return {
      sessionId: this.activeTurn.sessionId,
      turnId: this.activeTurn.turnId,
      paused: this.activeTurn.paused,
    };
  }

  getPendingApprovals(): ApprovalRequestEvent[] {
    return Array.from(this.pendingApprovals.values()).map((entry) => entry.request);
  }

  listCheckpoints(sessionId: string): CheckpointRecord[] {
    return this.checkpoints.list(sessionId);
  }

  undoCheckpoint(sessionId: string, checkpointId: string): { restoredFiles: string[] } {
    if (!this.guard) {
      throw new Error('Open a workspace before restoring a checkpoint.');
    }
    if (this.activeTurn && !this.activeTurn.paused) {
      throw new Error('Cannot undo while the AI is actively running. Pause or stop the current run first.');
    }
    const result = this.checkpoints.undo(sessionId, checkpointId, this.guard);
    this.emit({
      type: 'checkpoint/restored',
      sessionId,
      checkpointId,
      restoredFiles: result.restoredFiles,
      timestamp: new Date().toISOString(),
    });
    return result;
  }

  private async waitIfPaused(turn: ActiveTurnState, messages: LlmMessage[]): Promise<void> {
    if (!turn.paused || turn.abortController.signal.aborted) return;
    const redirectInstruction = await new Promise<string | undefined>((resolve) => {
      turn.pauseWaiters.push(resolve);
    });
    if (redirectInstruction) {
      messages.push({
        role: 'user',
        content: `[User takeover instruction]: ${redirectInstruction}`,
      });
    }
  }

  private buildSystemPrompt(guard: PathGuard, mainAgentOnly = false): string {
    const instructions = guard.loadProjectInstructions();
    const cuCfg = this.getComputerUseConfig();
    const computerUseHint =
      cuCfg.enabled && !mainAgentOnly
        ? `You also have the \`${COMPUTER_USE_TOOL_NAME}\` tool for controlling the Windows desktop GUI or a web browser (driver: "os" or "browser", optional url). Use \`${COMPUTER_USE_TOOL_NAME}\` whenever the user asks to click, type, open apps, inspect the screen, or interact with web pages.`
        : '';
    const mainAgentOnlyHint = mainAgentOnly
      ? `Main Agent Only mode is enabled for this model: Swarm, Subagents, and Computer-Use auxiliary agents are disabled. Complete the task directly as the main agent using your core workspace tools.`
      : '';
    const toolList = mainAgentOnly
      ? `list_dir, read_file, search_files, write_file, edit_file, delete_file, run_command, read_task_output, stop_task, web_fetch, ${TASK_COMPLETE_TOOL_NAME}`
      : `list_dir, read_file, search_files, write_file, edit_file, delete_file, run_command, read_task_output, stop_task, web_fetch, ${COMPUTER_USE_TOOL_NAME}, ${TASK_COMPLETE_TOOL_NAME}`;
    return [
      `You are Openmi, a precise local-first Windows desktop AI coding agent.`,
      `Workspace root: ${guard.root}`,
      `Current PathGuard permission mode: ${guard.permissionMode}`,
      `Use the provided tools (${toolList}) to inspect and modify files directly inside the workspace.`,
      computerUseHint,
      mainAgentOnlyHint,
      `For run_command: always choose timeout_ms (2000-600000, default 30000) to match expected runtime (e.g. 15000 for quick checks, 120000-300000 for installs/tests/builds, up to 600000 for large builds). Use run_in_background=true for servers and watchers, then inspect with read_task_output or terminate with stop_task.`,
      `Always read files before editing them. Keep edits minimal and accurate. Never attempt to access files outside the workspace root.`,
      `Keep working autonomously until the entire user request is fully completed and verified. Do not stop mid-task after announcing what you plan to do next—invoke the next tool directly. Once all requested work is finished (or if you are blocked or need user input), provide your concise final response and call ${TASK_COMPLETE_TOOL_NAME}.`,
      `Format responses in clean GitHub-Flavored Markdown. Always include the language identifier on fenced code blocks (e.g. \`\`\`ts, \`\`\`bash, \`\`\`json) and use concise headings, bullet lists, and tables when presenting structured information.`,
      instructions,
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  private async resolveModelContextLimit(
    source: 'cloud' | 'byok',
    model: string,
    signal: AbortSignal
  ): Promise<number> {
    const cached = this.modelContextCache.get(model);
    if (cached && cached > 0 && (source !== 'cloud' || this.modelMainAgentOnlyCache.has(model))) {
      return cached;
    }
    if (source === 'cloud' && !signal.aborted) {
      try {
        const res = await new Promise<Awaited<ReturnType<OpenmiCloudClient['getModels']>> | null>(
          (resolve) => {
            let settled = false;
            const done = (val: Awaited<ReturnType<OpenmiCloudClient['getModels']>> | null) => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              signal.removeEventListener('abort', onAbort);
              resolve(val);
            };
            const onAbort = () => done(null);
            const timer = setTimeout(() => done(null), 4_000);
            signal.addEventListener('abort', onAbort, { once: true });
            this.cloudClient.getModels().then(done, () => done(null));
          }
        );
        if (res) {
          for (const m of res.models) {
            if (m.contextWindow > 0) {
              this.modelContextCache.set(m.id, m.contextWindow);
            }
            this.modelMainAgentOnlyCache.set(m.id, Boolean(m.mainAgentOnly));
          }
          const matched = this.modelContextCache.get(model);
          if (matched && matched > 0) return matched;
        }
      } catch {
        // Fall back to default context window
      }
    }
    return FALLBACK_CONTEXT_LIMIT;
  }

  private async runAgentLoop(
    turn: ActiveTurnState,
    prompt: string,
    source: 'cloud' | 'byok',
    providerId: ByokProviderId,
    model: string,
    reasoningEffort: ReasoningEffort,
    maxIterations: number | null
  ): Promise<void> {
    const guard = this.guard!;
    const cfg = this.configStore.load();
    const provider = cfg.providers[providerId];
    const systemPrompt = this.buildSystemPrompt(guard);

    let history = this.sessionMessages.get(turn.sessionId);
    if (!history) {
      const saved = this.sessionStore.loadSession(turn.sessionId);
      history = saved
        ? reconstructMessagesFromSession(saved, systemPrompt, turn.turnId)
        : [{ role: 'system', content: systemPrompt }];
    }
    // Refresh system prompt in case permission mode or OPENMI.md changed
    history[0] = { role: 'system', content: systemPrompt };
    // Apply Android-style prior-turn tool output budgets (8k recent prior, 1.5k older prior)
    if (history.length > 1) {
      history = applyPriorTurnToolBudgets(history);
    }
    history.push({ role: 'user', content: prompt });
    this.sessionMessages.set(turn.sessionId, history);

    const tokenState = this.sessionTokens.get(turn.sessionId) ?? {
      promptTokens: null,
      promptChars: null,
    };
    this.sessionTokens.set(turn.sessionId, tokenState);

    const contextLimit = await this.resolveModelContextLimit(
      source,
      model,
      turn.abortController.signal
    );
    const mainAgentOnly = source === 'cloud' && this.modelMainAgentOnlyCache.get(model) === true;
    const mainAgentTools = mainAgentOnly
      ? AGENT_TOOLS.filter((t) => !COMPUTER_USE_TOOL_ALIASES.has(t.function.name))
      : null;
    const mainAgentAllowedTools = mainAgentOnly
      ? mainAgentTools!.map((t) => t.function.name)
      : undefined;
    if (turn.abortController.signal.aborted || turn.finished) {
      this.finishTurn(turn, 'cancelled');
      return;
    }

    const summarizeOlder = async (older: LlmMessage[]): Promise<string | null> => {
      if (turn.abortController.signal.aborted || turn.finished) return null;
      const transcript = formatWireForSummary(older);
      if (!transcript.trim()) return null;
      try {
        const summaryRes = await streamLlmStep({
          source,
          model,
          provider,
          cloudClient: this.cloudClient,
          messages: [{ role: 'user', content: buildSummaryPrompt(transcript) }],
          includeTools: false,
          callbacks: {
            signal: turn.abortController.signal,
            onThinkingDelta: () => {},
            onTextDelta: () => {},
          },
        });
        return summaryRes.text.trim() || null;
      } catch {
        return null;
      }
    };

    let iteration = 0;
    let continuations = 0;
    let emptyRetries = 0;
    let completionNudges = 0;
    let totalToolCalls = 0;
    let totalContinuations = 0;
    let totalEmptyRetries = 0;
    let totalCompletionNudges = 0;
    let totalTokens = 0;
    let ranAnyTool = false;
    let lastStepHadAssistantText = false;
    let lastFailSignature: string | null = null;
    let consecutiveFailCount = 0;
    let overflowRetried = false;
    const providerLabel = source === 'cloud' ? 'Openmi Cloud' : provider?.name || providerId;

    const buildStopInfo = (
      overrides: Partial<TurnStopInfo> & Pick<TurnStopInfo, 'reason'>
    ): TurnStopInfo => ({
      steps: iteration,
      toolCalls: totalToolCalls,
      continuations: totalContinuations,
      emptyRetries: totalEmptyRetries,
      ...(totalCompletionNudges > 0 ? { completionNudges: totalCompletionNudges } : {}),
      ...(totalTokens > 0 ? { tokensTotal: totalTokens } : {}),
      provider: providerLabel,
      ...overrides,
    });

    try {
      while (true) {
        if (maxIterations != null && iteration >= maxIterations) {
          this.finishTurn(
            turn,
            'error',
            `Agent reached the iteration limit (${maxIterations}).`,
            buildStopInfo({
              reason: 'max_iterations',
              detail: `Reached iteration limit (${maxIterations})`,
            })
          );
          return;
        }
        iteration++;

        if (turn.abortController.signal.aborted || turn.finished) {
          this.finishTurn(turn, 'cancelled', undefined, buildStopInfo({ reason: 'cancelled' }));
          return;
        }
        await this.waitIfPaused(turn, history);
        if (turn.abortController.signal.aborted || turn.finished) {
          this.finishTurn(turn, 'cancelled', undefined, buildStopInfo({ reason: 'cancelled' }));
          return;
        }

        // Refresh system prompt so live permission mode or OPENMI.md changes take effect mid-turn
        history[0] = { role: 'system', content: this.buildSystemPrompt(guard, mainAgentOnly) };
        history = sanitizeToolCallHistory(history);
        this.sessionMessages.set(turn.sessionId, history);

        // Token-budget two-stage preflight compaction before every LLM step
        const preflight = await compactWireMessages({
          messages: history,
          contextLimit,
          lastPromptTokens: tokenState.promptTokens,
          lastPromptChars: tokenState.promptChars,
          summarize: summarizeOlder,
        });
        if (preflight.changed) {
          history = preflight.messages;
          this.sessionMessages.set(turn.sessionId, history);
          if (preflight.usedSummary) {
            tokenState.promptTokens = null;
            tokenState.promptChars = null;
          } else {
            tokenState.promptTokens = preflight.estimatedTokensAfter;
            tokenState.promptChars = wireTotalChars(history);
          }
        }

        const requestBaseChars = wireTotalChars(history);
        let thoughtItemId: string | null = null;
        let assistantItemId: string | null = null;

        let stepResult;
        try {
          const mcpTools = this.mcpManager.getToolDefinitions();
          stepResult = await streamLlmStep({
            source,
            model,
            provider,
            cloudClient: this.cloudClient,
            messages: history,
            reasoningEffort,
            ...(mainAgentTools
              ? {
                  toolsOverride: [...mainAgentTools, ...mcpTools],
                  allowedTools: mainAgentAllowedTools,
                }
              : {
                  extraTools: mcpTools,
                }),
            persistentRetry: true,
            callbacks: {
              signal: turn.abortController.signal,
              onStatus: (message, queueWait) => {
                this.emitForTurn(turn, {
                  type: 'turn/status',
                  sessionId: turn.sessionId,
                  turnId: turn.turnId,
                  message,
                  queueWait: queueWait ?? null,
                });
              },
              onThinkingDelta: (chunk) => {
                if (turn.finished) return;
                if (!thoughtItemId) {
                  thoughtItemId = `item_thought_${Date.now()}_${iteration}`;
                  this.emitForTurn(turn, {
                    type: 'item/started',
                    sessionId: turn.sessionId,
                    turnId: turn.turnId,
                    itemId: thoughtItemId,
                    itemType: 'thought',
                    label: 'Reasoning',
                    timestamp: new Date().toISOString(),
                  });
                }
                this.emitForTurn(turn, {
                  type: 'item/delta',
                  sessionId: turn.sessionId,
                  turnId: turn.turnId,
                  itemId: thoughtItemId,
                  chunk,
                });
              },
              onTextDelta: (chunk) => {
                if (turn.finished) return;
                if (thoughtItemId) {
                  this.emitForTurn(turn, {
                    type: 'item/completed',
                    sessionId: turn.sessionId,
                    turnId: turn.turnId,
                    itemId: thoughtItemId,
                    status: 'done',
                  });
                  thoughtItemId = null;
                }
                if (!assistantItemId) {
                  assistantItemId = `item_msg_${Date.now()}_${iteration}`;
                  this.emitForTurn(turn, {
                    type: 'item/started',
                    sessionId: turn.sessionId,
                    turnId: turn.turnId,
                    itemId: assistantItemId,
                    itemType: 'assistant',
                    label: 'Openmi',
                    timestamp: new Date().toISOString(),
                  });
                }
                this.emitForTurn(turn, {
                  type: 'item/delta',
                  sessionId: turn.sessionId,
                  turnId: turn.turnId,
                  itemId: assistantItemId,
                  chunk,
                });
              },
            },
          });
        } catch (err) {
          if (turn.abortController.signal.aborted || turn.finished) {
            this.finishTurn(turn, 'cancelled');
            return;
          }
          const message = err instanceof Error ? err.message : String(err);
          const apiErr = err instanceof LlmApiError ? err : null;
          if (
            !overflowRetried &&
            isContextOverflowError(message, apiErr?.errorCode, apiErr?.statusCode)
          ) {
            overflowRetried = true;
            const forced = await compactWireMessages({
              messages: history,
              contextLimit,
              lastPromptTokens: tokenState.promptTokens,
              lastPromptChars: tokenState.promptChars,
              forceSummary: true,
              summarize: summarizeOlder,
            });
            if (forced.changed) {
              history = forced.messages;
              this.sessionMessages.set(turn.sessionId, history);
              if (forced.usedSummary) {
                tokenState.promptTokens = null;
                tokenState.promptChars = null;
              }
              continue;
            }
          }
          throw err;
        } finally {
          if (thoughtItemId) {
            this.emitForTurn(turn, {
              type: 'item/completed',
              sessionId: turn.sessionId,
              turnId: turn.turnId,
              itemId: thoughtItemId,
              status: 'done',
            });
            thoughtItemId = null;
          }
          if (assistantItemId) {
            this.emitForTurn(turn, {
              type: 'item/completed',
              sessionId: turn.sessionId,
              turnId: turn.turnId,
              itemId: assistantItemId,
              status: 'done',
            });
            assistantItemId = null;
          }
        }

        overflowRetried = false;
        if (stepResult.promptTokens != null || stepResult.completionTokens != null) {
          totalTokens += (stepResult.promptTokens ?? 0) + (stepResult.completionTokens ?? 0);
        }
        if (stepResult.promptTokens != null) {
          tokenState.promptTokens = stepResult.promptTokens;
          tokenState.promptChars = requestBaseChars;
        }

        // Record assistant step in conversation history
        if (stepResult.toolCalls.length > 0) {
          history.push({
            role: 'assistant',
            content: stepResult.text,
            tool_calls: stepResult.toolCalls.map((tc) => ({
              id: tc.id,
              type: 'function' as const,
              function: {
                name: tc.name,
                arguments: JSON.stringify(tc.arguments),
              },
            })),
          });
        } else if (stepResult.text.length > 0) {
          history.push({
            role: 'assistant',
            content: stepResult.text,
          });
        }

        // No tool calls -> check auto-continuation / empty-response retry before completing
        if (stepResult.toolCalls.length === 0) {
          const reason = stepResult.finishReason.toLowerCase();
          const isLengthCutoff =
            reason === 'length' || reason === 'max_tokens' || reason === 'model_context_window_exceeded';
          const isInterrupted = reason === 'interrupted' || reason === 'pause_turn';
          const isIncompleteToolCall =
            reason === 'tool_calls' ||
            reason === 'tool_use' ||
            reason === 'function_call' ||
            reason === 'malformed_function_call' ||
            reason === 'unexpected_tool_call';
          const isContentFilter =
            reason === 'content_filter' ||
            reason === 'safety' ||
            reason === 'recitation' ||
            reason === 'refusal' ||
            reason === 'blocklist' ||
            reason === 'prohibited_content' ||
            reason === 'spii';
          const isNormalStop =
            reason === 'stop' || reason === 'end_turn' || reason === 'complete' || reason === 'completed';

          if ((isLengthCutoff || isInterrupted || isIncompleteToolCall) && continuations < MAX_CONTINUATIONS) {
            continuations++;
            totalContinuations++;
            const continuePrompt = isLengthCutoff
              ? 'Your previous response or tool call was cut off because it reached the output token limit. Continue right where you left off (split large files into smaller edits if needed) and complete the remaining steps.'
              : isIncompleteToolCall
                ? 'Your previous tool call was incomplete or malformed before its arguments finished streaming. Retry the tool call (split large writes into smaller edits if needed) and continue.'
                : 'Your previous response was interrupted mid-stream. Continue right where you left off and complete the remaining steps.';
            const statusReason = isLengthCutoff
              ? `Hit output limit (${stepResult.finishReason})`
              : isIncompleteToolCall
                ? `Incomplete tool call (${stepResult.finishReason})`
                : stepResult.stopDetail || `Response interrupted (${stepResult.finishReason})`;
            this.emitForTurn(turn, {
              type: 'turn/status',
              sessionId: turn.sessionId,
              turnId: turn.turnId,
              message: `${statusReason} — continuing automatically (${continuations}/${MAX_CONTINUATIONS})…`,
            });
            history.push({ role: 'user', content: continuePrompt });
            continue;
          }

          if (isLengthCutoff || isInterrupted || isIncompleteToolCall) {
            const stopReason = isLengthCutoff
              ? 'length_limit'
              : isIncompleteToolCall
                ? 'incomplete_tool_call'
                : 'interrupted';
            const detail =
              stepResult.stopDetail ||
              `Exhausted ${MAX_CONTINUATIONS} automatic continuations (finish_reason="${stepResult.finishReason}")`;
            this.finishTurn(
              turn,
              'error',
              `Stopped after ${MAX_CONTINUATIONS} automatic continuations (${stepResult.finishReason})${
                stepResult.stopDetail ? `: ${stepResult.stopDetail}` : ''
              }. Send a follow-up message to continue.`,
              buildStopInfo({
                reason: stopReason,
                finishReason: stepResult.finishReason,
                rawFinishReason: stepResult.rawFinishReason,
                sawDone: stepResult.sawDone,
                detail,
                provider: stepResult.providerLabel || providerLabel,
              })
            );
            return;
          }

          if (
            !stepResult.text.trim() &&
            (ranAnyTool || stepResult.hadThinking) &&
            emptyRetries < MAX_EMPTY_RETRIES
          ) {
            emptyRetries++;
            totalEmptyRetries++;
            this.emitForTurn(turn, {
              type: 'turn/status',
              sessionId: turn.sessionId,
              turnId: turn.turnId,
              message: `Empty provider response (${stepResult.finishReason}) — retrying (${emptyRetries}/${MAX_EMPTY_RETRIES})…`,
            });
            history.push({
              role: 'user',
              content:
                'Your previous turn produced no visible response or tool call. Continue executing the next step of the task or provide your final summary.',
            });
            continue;
          }

          if (!stepResult.text.trim() && ranAnyTool) {
            this.finishTurn(
              turn,
              'error',
              `The provider stopped responding after running tools (finish_reason: ${stepResult.finishReason}, ${emptyRetries} empty retries). Send a follow-up message to continue.`,
              buildStopInfo({
                reason: 'empty_response',
                finishReason: stepResult.finishReason,
                rawFinishReason: stepResult.rawFinishReason,
                sawDone: stepResult.sawDone,
                detail:
                  stepResult.stopDetail ||
                  `Empty response after ${emptyRetries} retries (finish_reason="${stepResult.finishReason}")`,
                provider: stepResult.providerLabel || providerLabel,
              })
            );
            return;
          }

          if (isContentFilter) {
            this.finishTurn(
              turn,
              'success',
              undefined,
              buildStopInfo({
                reason: 'content_filter',
                finishReason: stepResult.finishReason,
                rawFinishReason: stepResult.rawFinishReason,
                sawDone: stepResult.sawDone,
                detail:
                  stepResult.stopDetail ||
                  `Provider halted output with finish_reason="${stepResult.finishReason}"`,
                provider: stepResult.providerLabel || providerLabel,
              })
            );
            return;
          }

          if (!isNormalStop) {
            this.finishTurn(
              turn,
              'success',
              undefined,
              buildStopInfo({
                reason: 'unknown',
                finishReason: stepResult.finishReason,
                rawFinishReason: stepResult.rawFinishReason,
                sawDone: stepResult.sawDone,
                detail:
                  stepResult.stopDetail ||
                  `Provider ended step with finish_reason="${stepResult.finishReason}" and no tool calls`,
                provider: stepResult.providerLabel || providerLabel,
              })
            );
            return;
          }

          if (ranAnyTool && completionNudges < MAX_COMPLETION_NUDGES) {
            completionNudges++;
            totalCompletionNudges++;
            lastStepHadAssistantText = stepResult.text.trim().length > 0;
            this.emitForTurn(turn, {
              type: 'turn/status',
              sessionId: turn.sessionId,
              turnId: turn.turnId,
              message: `Model stopped without calling ${TASK_COMPLETE_TOOL_NAME} — checking if work remains (${completionNudges}/${MAX_COMPLETION_NUDGES})…`,
            });
            history.push({
              role: 'user',
              content: `You stopped without calling \`${TASK_COMPLETE_TOOL_NAME}\`. If you still have steps, edits, or verification left to do, invoke the next tool now and keep going. If the task is completely finished (or you need user input / are blocked), call \`${TASK_COMPLETE_TOOL_NAME}\` now without repeating your previous message.`,
            });
            continue;
          }

          const stopDetail = stepResult.stopDetail
            ? stepResult.stopDetail
            : stepResult.rawFinishReason
              ? ranAnyTool
                ? totalCompletionNudges > 0
                  ? `Model ended turn with finish_reason="${stepResult.rawFinishReason}" without calling ${TASK_COMPLETE_TOOL_NAME} after ${totalCompletionNudges} ${totalCompletionNudges === 1 ? 'nudge' : 'nudges'}`
                  : `Model ended turn with finish_reason="${stepResult.rawFinishReason}" and no tool calls`
                : `Model finished with finish_reason="${stepResult.rawFinishReason}"`
              : stepResult.sawDone
                ? 'Provider sent done without finish_reason and no tool calls'
                : 'Stream ended without finish_reason and no tool calls';

          this.finishTurn(
            turn,
            'success',
            undefined,
            buildStopInfo({
              reason: ranAnyTool ? 'no_tool_calls' : 'completed',
              finishReason: stepResult.finishReason,
              rawFinishReason: stepResult.rawFinishReason,
              sawDone: stepResult.sawDone,
              detail: stopDetail,
              provider: stepResult.providerLabel || providerLabel,
            })
          );
          return;
        }

        const regularToolCalls = stepResult.toolCalls.filter((tc) => !TASK_COMPLETE_TOOL_ALIASES.has(tc.name));
        const completionCalls = stepResult.toolCalls.filter((tc) => TASK_COMPLETE_TOOL_ALIASES.has(tc.name));

        continuations = 0;
        emptyRetries = 0;
        if (regularToolCalls.length > 0) {
          completionNudges = 0;
          lastStepHadAssistantText = false;
          ranAnyTool = true;
          totalToolCalls += regularToolCalls.length;
        }

        let anyRegularToolFailed = false;

        // Execute each requested non-completion tool call sequentially
        for (const tc of regularToolCalls) {
          if (turn.abortController.signal.aborted || turn.finished) {
            this.sessionMessages.set(turn.sessionId, sanitizeToolCallHistory(history));
            this.finishTurn(turn, 'cancelled', undefined, buildStopInfo({ reason: 'cancelled' }));
            return;
          }
          await this.waitIfPaused(turn, history);
          if (turn.abortController.signal.aborted || turn.finished) {
            this.sessionMessages.set(turn.sessionId, sanitizeToolCallHistory(history));
            this.finishTurn(turn, 'cancelled', undefined, buildStopInfo({ reason: 'cancelled' }));
            return;
          }

          const itemId = `item_tool_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
          const target = String(
            tc.arguments.path ??
              tc.arguments.file_path ??
              tc.arguments.filePath ??
              tc.arguments.filename ??
              tc.arguments.command ??
              tc.arguments.cmd ??
              tc.arguments.query ??
              tc.arguments.pattern ??
              tc.arguments.url ??
              tc.name
          );
          const timeoutMs =
            tc.name === 'run_command' && !tc.arguments.run_in_background
              ? parseRequestedCommandTimeoutMs(tc.arguments, false)
              : undefined;

          this.emitForTurn(turn, {
            type: 'item/started',
            sessionId: turn.sessionId,
            turnId: turn.turnId,
            itemId,
            itemType: mapToolToActionType(tc.name),
            target,
            label: tc.name,
            timeoutMs,
            timestamp: new Date().toISOString(),
          });

          const requestApproval = (req: {
            action: 'file_edit' | 'file_delete' | 'command' | 'mcp_tool' | 'computer_use';
            target: string;
            reason: string;
            diff?: string;
          }) => {
            if (turn.abortController.signal.aborted || turn.finished) {
              return Promise.resolve<'approve' | 'reject'>('reject');
            }
            const requestId = `apr_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
            const approvalEvent: ApprovalRequestEvent = {
              type: 'approval/request',
              sessionId: turn.sessionId,
              requestId,
              action: req.action,
              target: req.target,
              reason: req.reason,
              diff: req.diff,
            };
            return new Promise<'approve' | 'reject'>((resolve) => {
              this.pendingApprovals.set(requestId, { request: approvalEvent, resolve });
              this.emitForTurn(turn, approvalEvent);
            });
          };

          let toolRes: { ok: boolean; rejected?: boolean; output: string; summary: string };

          if (tc.parseError) {
            toolRes = {
              ok: false,
              output: `Error: Invalid JSON arguments for tool "${tc.name}": ${tc.parseError}. Retry with valid JSON arguments.`,
              summary: `Invalid arguments`,
            };
          } else {
            try {
              const isBlockedAuxiliaryTool =
                mainAgentOnly &&
                (COMPUTER_USE_TOOL_ALIASES.has(tc.name) ||
                  tc.name === 'spawn_agent' ||
                  tc.name.startsWith('swarm_') ||
                  tc.name.startsWith('mcp__openmi__swarm_'));
              if (isBlockedAuxiliaryTool) {
                toolRes = {
                  ok: false,
                  rejected: true,
                  output:
                    'Swarm, subagents, and Computer-Use are disabled for this model (Main Agent only). Complete the task directly as the main agent.',
                  summary: 'Main Agent only',
                };
              } else if (COMPUTER_USE_TOOL_ALIASES.has(tc.name)) {
                const cuCfg = this.getComputerUseConfig();
                if (!cuCfg.enabled) {
                  toolRes = {
                    ok: false,
                    rejected: true,
                    output:
                      'Computer-Use is currently disabled. Ask the user to enable Computer-Use in the Prompt Bar.',
                    summary: 'Computer-Use disabled',
                  };
                } else {
                  const goal = String(tc.arguments.goal ?? '').trim();
                  if (!goal) {
                    toolRes = {
                      ok: false,
                      output: 'Error: computer_use requires a non-empty "goal" string.',
                      summary: 'Missing goal',
                    };
                  } else {
                    const requestedDriver =
                      tc.arguments.driver === 'browser' || tc.arguments.driver === 'os'
                        ? tc.arguments.driver
                        : typeof tc.arguments.url === 'string' && tc.arguments.url.trim()
                          ? 'browser'
                          : 'os';
                    const initialUrl =
                      typeof tc.arguments.url === 'string' && tc.arguments.url.trim()
                        ? tc.arguments.url.trim()
                        : undefined;
                    const preferStructuredDom =
                      typeof tc.arguments.prefer_structured_dom === 'boolean'
                        ? tc.arguments.prefer_structured_dom
                        : requestedDriver === 'browser';

                    this.computerUseRunning = true;
                    this.computerUseDriver = requestedDriver;
                    this.computerUseLastError = undefined;
                    this.computerUseCallbacks?.onStatusChanged?.(this.getComputerUseStatus());

                    try {
                      let availableModels: string[] | undefined;
                      if (source === 'cloud') {
                        const liveCatalog = await this.cloudClient.getModels().catch(() => null);
                        if (liveCatalog?.models?.length) {
                          availableModels = liveCatalog.models.map((m) => m.id);
                        }
                      } else if (cfg.providers[providerId]?.models?.length) {
                        availableModels = cfg.providers[providerId].models;
                      }

                      const cuRes = await this.computerUseHarness.run({
                        goal,
                        driverKind: requestedDriver,
                        initialUrl,
                        preferStructuredDom,
                        availableModels,
                        fallbackModel: model,
                        config: cuCfg,
                        signal: turn.abortController.signal,
                        cloudClient: this.cloudClient,
                        source,
                        provider: source === 'byok' ? cfg.providers[providerId] : undefined,
                        onActionEvent: (ev) => {
                          if (ev.model) this.computerUseModel = ev.model;
                          if (ev.driver) this.computerUseDriver = ev.driver;
                          this.computerUseCallbacks?.onActionEvent?.(ev);
                          this.computerUseCallbacks?.onStatusChanged?.(this.getComputerUseStatus());
                          const coordSuffix = ev.coords ? ` (${ev.coords.x}, ${ev.coords.y})` : '';
                          this.emitForTurn(turn, {
                            type: 'item/delta',
                            sessionId: turn.sessionId,
                            turnId: turn.turnId,
                            itemId,
                            chunk: `[${ev.status}] ${ev.action}: ${ev.target}${coordSuffix}\n`,
                          });
                        },
                        onStatus: (msg, queueWait) => {
                          this.emitForTurn(turn, {
                            type: 'turn/status',
                            sessionId: turn.sessionId,
                            turnId: turn.turnId,
                            message: msg,
                            queueWait: queueWait ?? null,
                          });
                        },
                        requestApproval: async (req) => {
                          return requestApproval({
                            action: 'computer_use',
                            target: req.target,
                            reason: req.reason,
                          });
                        },
                      });

                      if (!cuRes.ok && cuRes.status === 'error') {
                        this.computerUseLastError = cuRes.summary;
                      }

                      toolRes = {
                        ok: cuRes.ok || cuRes.status === 'needs_input',
                        output: [
                          `Computer-Use status: ${cuRes.status}`,
                          `Driver: ${cuRes.driver} | Model: ${cuRes.model}`,
                          `Steps: ${cuRes.steps} | Actions executed: ${cuRes.actionsExecuted}`,
                          `Summary: ${cuRes.summary}`,
                        ].join('\n'),
                        summary: `${cuRes.status} (${cuRes.actionsExecuted} actions via ${cuRes.model})`,
                      };
                    } finally {
                      this.computerUseRunning = false;
                      this.computerUseDriver = null;
                      this.computerUseModel = null;
                      this.computerUseCallbacks?.onStatusChanged?.(this.getComputerUseStatus());
                    }
                  }
                }
              } else if (this.mcpManager.isMcpTool(tc.name)) {
                if (guard.permissionMode === 'read-only') {
                  toolRes = {
                    ok: false,
                    rejected: true,
                    output: `Blocked by PathGuard (read-only mode): cannot invoke MCP tool ${tc.name}. Ask the user to switch PathGuard mode to "ask" or "trusted" in the prompt bar.`,
                    summary: `Blocked MCP tool (read-only)`,
                  };
                } else {
                  let allowed = true;
                  if (guard.permissionMode === 'ask') {
                    const decision = await requestApproval({
                      action: 'mcp_tool',
                      target: `${tc.name}(${JSON.stringify(tc.arguments).slice(0, 120)})`,
                      reason: `Invoke external MCP tool ${tc.name}`,
                    });
                    allowed = decision === 'approve';
                  }

                  if (!allowed) {
                    toolRes = {
                      ok: false,
                      rejected: true,
                      output: `User rejected MCP tool call: ${tc.name}`,
                      summary: `Rejected MCP tool`,
                    };
                  } else {
                    toolRes = await this.mcpManager.executeMcpTool(
                      tc.name,
                      tc.arguments,
                      turn.abortController.signal
                    );
                    if (toolRes.output) {
                      this.emitForTurn(turn, {
                        type: 'item/delta',
                        sessionId: turn.sessionId,
                        turnId: turn.turnId,
                        itemId,
                        chunk: toolRes.output.slice(0, 4000),
                      });
                    }
                  }
                }
              } else {
                toolRes = await executeTool(tc.name, tc.arguments, {
                  sessionId: turn.sessionId,
                  turnId: turn.turnId,
                  itemId,
                  guard,
                  checkpoints: this.checkpoints,
                  signal: turn.abortController.signal,
                  onDelta: (chunk) => {
                    this.emitForTurn(turn, {
                      type: 'item/delta',
                      sessionId: turn.sessionId,
                      turnId: turn.turnId,
                      itemId,
                      chunk,
                    });
                  },
                  onDiffProposed: (payload) => {
                    this.emitForTurn(turn, {
                      type: 'diff/proposed',
                      sessionId: turn.sessionId,
                      turnId: turn.turnId,
                      itemId,
                      ...payload,
                    });
                  },
                  onCheckpointSaved: (checkpointId, timestamp, summary, files) => {
                    this.emitForTurn(turn, {
                      type: 'checkpoint/saved',
                      sessionId: turn.sessionId,
                      checkpointId,
                      timestamp,
                      summary,
                      files,
                    });
                  },
                  requestApproval,
                });
              }
            } catch (toolErr) {
              const msg = toolErr instanceof Error ? toolErr.message : String(toolErr);
              const isPathGuardBlock = msg.startsWith('PathGuard blocked');
              toolRes = {
                ok: false,
                ...(isPathGuardBlock ? { rejected: true } : {}),
                output: `Error executing ${tc.name}: ${msg}`,
                summary: isPathGuardBlock ? `Blocked by PathGuard` : `${tc.name} failed`,
              };
            }
          }

          this.emitForTurn(turn, {
            type: 'item/completed',
            sessionId: turn.sessionId,
            turnId: turn.turnId,
            itemId,
            status: toolRes.rejected ? 'rejected' : toolRes.ok ? 'done' : 'error',
            summary: toolRes.summary,
            output: toolRes.output.slice(0, 4000),
          });

          let toolContent = capOutput(toolRes.output, CURRENT_TURN_TOOL_RESULT_CAP);

          // Loop detection matching Openmi-Android (LOOP_DETECTION_THRESHOLD = 3)
          if (isToolFailure(toolRes)) {
            anyRegularToolFailed = true;
            const sig = buildFailureSignature(tc.name, tc.arguments, toolRes.output);
            if (sig === lastFailSignature) {
              consecutiveFailCount++;
            } else {
              lastFailSignature = sig;
              consecutiveFailCount = 1;
            }
            if (consecutiveFailCount === LOOP_DETECTION_THRESHOLD) {
              toolContent += `\n\n[System notice: '${tc.name}' has failed ${LOOP_DETECTION_THRESHOLD} times in a row with the exact same arguments and error. Stop repeating it — inspect the error details carefully, verify file paths/contents/tools, and change your strategy.]`;
            }
          } else {
            lastFailSignature = null;
            consecutiveFailCount = 0;
          }

          history.push({
            role: 'tool',
            tool_call_id: tc.id,
            name: tc.name,
            content: toolContent,
          });

          if (turn.abortController.signal.aborted || turn.finished) {
            this.sessionMessages.set(turn.sessionId, sanitizeToolCallHistory(history));
            this.finishTurn(turn, 'cancelled', undefined, buildStopInfo({ reason: 'cancelled' }));
            return;
          }
        }

        if (completionCalls.length > 0) {
          const invalidCall = completionCalls.find((tc) => Boolean(tc.parseError));
          if (invalidCall) {
            for (const tc of completionCalls) {
              history.push({
                role: 'tool',
                tool_call_id: tc.id,
                name: tc.name,
                content: tc.parseError
                  ? `Error: Invalid JSON arguments for tool "${tc.name}": ${tc.parseError}. Retry with valid JSON arguments.`
                  : `Deferred because another ${TASK_COMPLETE_TOOL_NAME} call in this step had invalid arguments.`,
              });
            }
            continue;
          }

          if (anyRegularToolFailed) {
            for (const tc of completionCalls) {
              history.push({
                role: 'tool',
                tool_call_id: tc.id,
                name: tc.name,
                content:
                  `Cannot end the turn yet because another tool call in this step failed. Inspect the error, resolve it, and call ${TASK_COMPLETE_TOOL_NAME} once finished.`,
              });
            }
            continue;
          }

          const finalCall = completionCalls[completionCalls.length - 1];
          const rawStatus =
            typeof finalCall.arguments.status === 'string'
              ? finalCall.arguments.status.trim().toLowerCase()
              : 'completed';
          const completionStatus: TaskCompletionStatus =
            rawStatus === 'needs_input' || rawStatus === 'blocked' ? rawStatus : 'completed';
          const summary =
            typeof finalCall.arguments.summary === 'string' ? finalCall.arguments.summary.trim() : '';

          for (const tc of completionCalls) {
            history.push({
              role: 'tool',
              tool_call_id: tc.id,
              name: tc.name,
              content: `Task marked ${completionStatus}.`,
            });
          }
          this.sessionMessages.set(turn.sessionId, sanitizeToolCallHistory(history));

          if (summary && !stepResult.text.trim() && !lastStepHadAssistantText) {
            const summaryItemId = `item_msg_${Date.now()}_${iteration}_complete`;
            this.emitForTurn(turn, {
              type: 'item/started',
              sessionId: turn.sessionId,
              turnId: turn.turnId,
              itemId: summaryItemId,
              itemType: 'assistant',
              label: 'Openmi',
              timestamp: new Date().toISOString(),
            });
            this.emitForTurn(turn, {
              type: 'item/delta',
              sessionId: turn.sessionId,
              turnId: turn.turnId,
              itemId: summaryItemId,
              chunk: summary,
            });
            this.emitForTurn(turn, {
              type: 'item/completed',
              sessionId: turn.sessionId,
              turnId: turn.turnId,
              itemId: summaryItemId,
              status: 'done',
            });
          }

          this.finishTurn(
            turn,
            'success',
            undefined,
            buildStopInfo({
              reason: 'completed',
              completionStatus,
              finishReason: stepResult.finishReason,
              rawFinishReason: stepResult.rawFinishReason,
              sawDone: stepResult.sawDone,
              detail: `Model signaled ${TASK_COMPLETE_TOOL_NAME} (status="${completionStatus}")`,
              provider: stepResult.providerLabel || providerLabel,
            })
          );
          return;
        }
      }
    } catch (err) {
      this.sessionMessages.set(turn.sessionId, sanitizeToolCallHistory(history));
      if (turn.abortController.signal.aborted || turn.finished) {
        this.finishTurn(turn, 'cancelled', undefined, buildStopInfo({ reason: 'cancelled' }));
        return;
      }
      const rawMessage = err instanceof Error ? err.message : String(err);
      const message = sanitizeDesktopErrorMessage(rawMessage);
      this.finishTurn(
        turn,
        'error',
        message,
        buildStopInfo({
          reason: 'error',
          detail: message,
        })
      );
    }
  }

  private finishTurn(
    turn: ActiveTurnState,
    status: 'success' | 'cancelled' | 'error',
    error?: string,
    stopInfo?: TurnStopInfo
  ): void {
    if (turn.finished) return;
    turn.finished = true;
    if (this.activeTurn?.turnId === turn.turnId) {
      this.activeTurn = null;
    }
    this.emit({
      type: 'turn/completed',
      sessionId: turn.sessionId,
      turnId: turn.turnId,
      status,
      error,
      stopInfo,
      timestamp: new Date().toISOString(),
    });
  }
}

/**
 * Ensures conversation wire history never has dangling assistant.tool_calls without matching
 * role='tool' responses (or orphaned role='tool' messages), which would cause strict providers
 * to reject subsequent turns with HTTP 400 after a mid-turn cancel or error.
 */
export function sanitizeToolCallHistory(messages: LlmMessage[]): LlmMessage[] {
  const out: LlmMessage[] = [];
  let i = 0;
  while (i < messages.length) {
    const msg = messages[i];
    if (msg.role === 'assistant' && msg.tool_calls && msg.tool_calls.length > 0) {
      out.push(msg);
      const expected = new Map(msg.tool_calls.map((tc) => [tc.id, tc.function.name]));
      const seen = new Set<string>();
      let j = i + 1;
      while (j < messages.length && messages[j].role === 'tool') {
        const toolMsg = messages[j];
        if (toolMsg.tool_call_id && expected.has(toolMsg.tool_call_id) && !seen.has(toolMsg.tool_call_id)) {
          seen.add(toolMsg.tool_call_id);
          out.push(toolMsg);
        }
        j++;
      }
      for (const [callId, toolName] of expected.entries()) {
        if (!seen.has(callId)) {
          out.push({
            role: 'tool',
            tool_call_id: callId,
            name: toolName,
            content: 'Tool execution was interrupted before completion.',
          });
        }
      }
      i = j;
      continue;
    }
    if (msg.role === 'tool') {
      // Orphaned tool result without a preceding assistant tool_calls block -> drop
      i++;
      continue;
    }
    out.push(msg);
    i++;
  }
  return out;
}

function isToolFailure(out: { ok: boolean; rejected?: boolean; output: string }): boolean {
  if (!out.ok || out.rejected) return true;
  const trimmed = out.output.trimStart();
  return trimmed.startsWith('Error:') || trimmed.startsWith('Blocked ') || trimmed.startsWith('Denied ');
}

function canonicalizeJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalizeJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function buildFailureSignature(toolName: string, args: Record<string, unknown>, errorText: string): string {
  const normalizedArgs = canonicalizeJson(args);
  const errHash = crypto.createHash('sha1').update(errorText.trim().slice(0, 500)).digest('hex');
  return `${toolName}|${normalizedArgs}|${errHash}`;
}

/**
 * Reconstructs prior LLM conversation history from a persisted SessionRecord so reopened
 * chats retain full conversational memory across app restarts and tab switches.
 */
export function reconstructMessagesFromSession(
  record: SessionRecord,
  systemPrompt: string,
  excludeTurnId?: string
): LlmMessage[] {
  const messages: LlmMessage[] = [{ role: 'system', content: systemPrompt }];
  let currentTurnId: string | null = null;
  let skippingTurn = false;
  let assistantTexts: string[] = [];
  let toolSummaries: string[] = [];
  const items = new Map<
    string,
    { itemType: string; label?: string; target?: string; content: string }
  >();

  const flushTurn = () => {
    if (skippingTurn || !currentTurnId) return;
    const parts: string[] = [];
    if (toolSummaries.length > 0) {
      parts.push(`[Actions taken in prior turn:\n${toolSummaries.join('\n')}]`);
    }
    const text = assistantTexts.join('\n\n').trim();
    if (text) {
      parts.push(text);
    }
    if (parts.length > 0) {
      messages.push({ role: 'assistant', content: parts.join('\n\n') });
    }
    assistantTexts = [];
    toolSummaries = [];
    items.clear();
  };

  for (const ev of record.events) {
    if (ev.type === 'turn/started') {
      flushTurn();
      currentTurnId = ev.turnId;
      skippingTurn = Boolean(excludeTurnId && ev.turnId === excludeTurnId);
      if (!skippingTurn && ev.prompt.trim()) {
        messages.push({ role: 'user', content: ev.prompt });
      }
      continue;
    }

    if (skippingTurn || !currentTurnId) continue;

    if (ev.type === 'item/started') {
      items.set(ev.itemId, {
        itemType: ev.itemType,
        label: ev.label,
        target: ev.target,
        content: '',
      });
    } else if (ev.type === 'item/delta') {
      const item = items.get(ev.itemId);
      if (item) item.content += ev.chunk;
    } else if (ev.type === 'item/completed') {
      const item = items.get(ev.itemId);
      if (!item) continue;
      if (item.itemType === 'assistant') {
        const body = (item.content || ev.output || '').trim();
        if (body) assistantTexts.push(body);
      } else if (item.itemType !== 'thought') {
        const detail = (ev.summary || ev.output || '').trim().slice(0, 300);
        toolSummaries.push(
          `- ${item.label || item.itemType}${item.target ? `(${item.target})` : ''}: ${ev.status}${
            detail ? ` — ${detail}` : ''
          }`
        );
      }
    } else if (ev.type === 'turn/completed') {
      flushTurn();
      currentTurnId = null;
      skippingTurn = false;
    }
  }

  flushTurn();
  return messages;
}

