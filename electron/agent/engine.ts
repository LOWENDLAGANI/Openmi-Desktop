import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import {
  normalizeReasoningEffort,
  type AgentEvent,
  type ApprovalRequestEvent,
  type ByokProviderConfig,
  type ByokProviderId,
  type CheckpointRecord,
  type PermissionMode,
  type ReasoningEffort,
  type SessionRecord,
  type TaskCompletionStatus,
  type TodoItem,
  type TurnStopInfo,
  type WorkspaceInfo,
} from './types';
import { CheckpointManager } from './checkpoints';
import {
  applyPriorTurnToolBudgets,
  buildSummaryPrompt,
  compactWireMessages,
  computeAdaptiveBudgets,
  FALLBACK_CONTEXT_LIMIT,
  formatWireForSummary,
  isContextOverflowError,
  wireTotalChars,
} from './compaction';
import { OpenmiCloudClient } from '../cloud';
import { ConfigStore } from '../config';
import { sanitizeDesktopErrorMessage } from '../errorMessages';
import { SessionStore } from '../sessions';
import { LlmApiError, streamLlmStep, type LlmMessage, type LlmToolCall } from './llm';
import { McpManager } from './mcp';
import { ModelCatalogService } from './modelCatalog';
import { PathGuard } from './pathGuard';
import { buildRuntimeContextSnapshot } from './projectContext';
import {
  getSessionShellState,
  resetSessionShellState,
  type BackgroundTaskCompletionNotice,
} from './shellSession';
import { formatSkillsPromptSection, runLifecycleHooks } from './skillsAndHooks';
import {
  AGENT_TOOLS,
  capOutput,
  COMPUTER_USE_TOOL_ALIASES,
  COMPUTER_USE_TOOL_NAME,
  executeTool,
  mapToolToActionType,
  parseRequestedCommandTimeoutMs,
  READ_ONLY_TOOL_NAMES,
  TASK_COMPLETE_TOOL_ALIASES,
  TASK_COMPLETE_TOOL_NAME,
  type ToolDefinition,
  type ToolExecutionResult,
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
const MAX_SUBAGENT_DEPTH = 2;

const SUBAGENT_EXPLORE_TOOLS = new Set([
  'list_dir',
  'read_file',
  'search_files',
  'grep',
  'glob',
  'memory_read',
  'memory_list',
  'load_skill',
]);

const SUBAGENT_RESEARCHER_TOOLS = new Set([
  ...SUBAGENT_EXPLORE_TOOLS,
  'web_fetch',
  'web_search',
]);

const SUBAGENT_PLAN_TOOLS = new Set([
  ...SUBAGENT_RESEARCHER_TOOLS,
  'todo_read',
]);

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

interface ApprovalResolution {
  decision: 'approve' | 'reject';
  answer?: string;
}

/**
 * Self-contained Agent Engine running inside Electron's main process.
 * Manages PathGuard (with outside-workspace approval), exact-byte checkpoints,
 * MCP stdio servers, streaming LLM calls, parallel read-only tool batches,
 * persistent shell state, subagents & swarm, skills & hooks, plan mode, todos,
 * full encrypted wire-history persistence, and adaptive two-stage compaction.
 */
export class OpenmiAgentEngine {
  private guard: PathGuard | null = null;
  private activeTurn: ActiveTurnState | null = null;
  private readonly sessionMessages = new Map<string, LlmMessage[]>();
  private readonly sessionTokens = new Map<string, SessionTokenState>();
  private readonly sessionTodos = new Map<string, TodoItem[]>();
  private readonly pendingBgNotices = new Map<string, BackgroundTaskCompletionNotice[]>();
  private readonly modelContextCache = new Map<string, number>();
  private readonly modelMaxOutputCache = new Map<string, number>();
  private readonly modelMainAgentOnlyCache = new Map<string, boolean>();
  private readonly pendingApprovals = new Map<
    string,
    { request: ApprovalRequestEvent; resolve: (decision: 'approve' | 'reject', answer?: string) => void }
  >();
  private readonly computerUseHarness = new ComputerUseHarness();
  private readonly killSwitch = new GlobalKillSwitch();
  private readonly modelCatalog: ModelCatalogService;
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
    },
    modelCatalog?: ModelCatalogService
  ) {
    this.modelCatalog = modelCatalog ?? new ModelCatalogService(configStore.configDir);
  }

  getModelCatalog(): ModelCatalogService {
    return this.modelCatalog;
  }

  getSessionTodos(sessionId: string): TodoItem[] {
    return this.sessionTodos.get(sessionId) ?? [];
  }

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
    this.guard = new PathGuard(workspacePath, mode, { allowOutsideApproval: true });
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
      for (const [reqId, pending] of Array.from(this.pendingApprovals.entries())) {
        // Never auto-resolve user questions or outside-workspace access when toggling mode
        if (pending.request.action === 'question' || pending.request.action === 'outside_workspace') {
          continue;
        }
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
    this.finishTurn(turn, 'cancelled');
    return true;
  }

  respondApproval(requestId: string, decision: 'approve' | 'reject', answer?: string): boolean {
    const pending = this.pendingApprovals.get(requestId);
    if (!pending) return false;
    this.pendingApprovals.delete(requestId);
    pending.resolve(decision, answer);
    this.emitEvent({
      type: 'approval/resolved',
      sessionId: pending.request.sessionId,
      requestId,
      decision,
      ...(answer !== undefined ? { answer } : {}),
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

  private buildSystemPrompt(guard: PathGuard, sessionId: string, mainAgentOnly = false): string {
    const shellState = getSessionShellState(sessionId, guard.root);
    const runtimeSnapshot = buildRuntimeContextSnapshot(guard.root, shellState.cwd);
    const instructions = guard.loadProjectInstructions();
    const skillsSection = formatSkillsPromptSection(guard.root);
    const todos = this.sessionTodos.get(sessionId) ?? [];
    const todoSection =
      todos.length > 0
        ? `## Active Session Todo Checklist\n${todos
            .map((t) => `- [${t.status === 'completed' ? 'x' : t.status === 'in_progress' ? '~' : ' '}] (${t.id}) ${t.content}`)
            .join('\n')}`
        : '';

    const cuCfg = this.getComputerUseConfig();
    const computerUseHint =
      cuCfg.enabled && !mainAgentOnly
        ? `You also have \`${COMPUTER_USE_TOOL_NAME}\` for controlling desktop GUI or browser pages (driver: "os" or "browser", optional url).`
        : '';
    const planModeHint =
      guard.permissionMode === 'plan'
        ? `## Plan Mode Active\nFile writes, edits, patches, moves, and deletes are blocked. Shell commands require explicit user approval. Focus on inspecting the codebase, asking clarifying questions via \`ask_user\`, and producing a crisp implementation plan before asking the user to switch to "ask" or "trusted" mode.`
        : '';
    const mainAgentOnlyHint = mainAgentOnly
      ? `Main Agent Only mode is active for this cloud model: Computer-Use and auxiliary subagents are disabled. Complete the task directly using your core workspace tools.`
      : '';

    return [
      `You are Openmi, a precise cross-platform desktop AI coding agent.`,
      runtimeSnapshot,
      `Current permission mode: ${guard.permissionMode}`,
      planModeHint,
      `## Tools & Best Practices`,
      `- Search & navigation: prefer \`grep\` / \`search_files\` (supports regex, case sensitivity, include/exclude globs) and \`glob\` over running shell find/grep. Read-only calls run in parallel when issued together.`,
      `- Reading & editing: \`read_file\` reads up to 2000 lines / 50 KB per page and handles UTF-16, images, and PDFs. \`edit_file\` requires a unique match unless \`replace_all=true\`; use \`apply_patch\` for multi-hunk or multi-file edits, \`append_file\` to append, \`move_file\` to rename, and \`delete_file\` (with \`recursive=true\` for folders).`,
      `- Persistent shell: \`run_command\` persists your working directory (\`cd\`) and exported environment variables across calls in this session. Commands exceeding their foreground timeout automatically move to background and notify you when finished; use \`read_task_output\`, \`send_task_input\`, \`list_tasks\`, and \`stop_task\` to manage them.`,
      `- Planning & delegation: use \`todo_write\` / \`todo_read\` on multi-step tasks so your checklist survives context compaction, \`ask_user\` when requirements are ambiguous, \`memory_write\` / \`memory_read\` for durable project notes, and \`spawn_agent\` / \`swarm_run_workers\` for parallel codebase research or sharded work.`,
      `- External paths: if you need to inspect a file outside the workspace root (e.g. a sibling package or global config), call the file tool directly—Openmi will prompt the user for explicit approval.`,
      computerUseHint,
      mainAgentOnlyHint,
      `Always read files before editing them. Keep edits minimal, accurate, and verified with the project's build/test commands before calling \`${TASK_COMPLETE_TOOL_NAME}\`.`,
      `Keep working autonomously until the entire user request is completed and verified. Do not stop mid-task after announcing what you plan to do next—invoke the next tool directly. Once finished (or if blocked / awaiting user input), provide a concise final response and call \`${TASK_COMPLETE_TOOL_NAME}\`.`,
      `Format responses in clean GitHub-Flavored Markdown with language identifiers on fenced code blocks.`,
      todoSection,
      skillsSection,
      instructions,
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  private async resolveModelLimits(
    source: 'cloud' | 'byok',
    providerId: string,
    model: string,
    provider: ByokProviderConfig | undefined,
    signal: AbortSignal
  ): Promise<{ contextWindow: number; maxOutput: number }> {
    const cacheKey = `${source}:${providerId}:${model}`;
    const cachedCtx = this.modelContextCache.get(cacheKey);
    const cachedOut = this.modelMaxOutputCache.get(cacheKey);
    if (
      cachedCtx &&
      cachedCtx > 0 &&
      (source !== 'cloud' || this.modelMainAgentOnlyCache.has(model))
    ) {
      return { contextWindow: cachedCtx, maxOutput: cachedOut ?? 16_384 };
    }

    // 1. Check explicit per-provider saved context window metadata
    if (source === 'byok' && provider?.modelContextWindows?.[model]) {
      const ctxWin = provider.modelContextWindows[model];
      const maxOut = provider.modelMaxOutputs?.[model] ?? 16_384;
      this.modelContextCache.set(cacheKey, ctxWin);
      this.modelMaxOutputCache.set(cacheKey, maxOut);
      return { contextWindow: ctxWin, maxOutput: maxOut };
    }

    // 2. For cloud models, query Openmi Cloud catalog (with 8s timeout)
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
            const timer = setTimeout(() => done(null), 8_000);
            signal.addEventListener('abort', onAbort, { once: true });
            this.cloudClient.getModels().then(done, () => done(null));
          }
        );
        if (res) {
          for (const m of res.models) {
            if (m.contextWindow > 0) {
              this.modelContextCache.set(`cloud:${providerId}:${m.id}`, m.contextWindow);
            }
            this.modelMainAgentOnlyCache.set(m.id, Boolean(m.mainAgentOnly));
          }
          const matched = this.modelContextCache.get(cacheKey);
          if (matched && matched > 0) {
            return { contextWindow: matched, maxOutput: 16_384 };
          }
        }
      } catch {
        // Fall through to models.dev / builtin catalog
      }
    }

    // 3. Resolve from models.dev cache, local Ollama /api/show, or built-in modern spec table
    const fromCatalog = await this.modelCatalog.resolveModelLimits(
      providerId,
      model,
      providerId === 'ollama' ? provider?.baseUrl : undefined
    );
    if (fromCatalog) {
      this.modelContextCache.set(cacheKey, fromCatalog.contextWindow);
      this.modelMaxOutputCache.set(cacheKey, fromCatalog.maxOutput);
      return fromCatalog;
    }

    return { contextWindow: FALLBACK_CONTEXT_LIMIT, maxOutput: 16_384 };
  }

  private isParallelSafeToolCall(tc: LlmToolCall): boolean {
    if (READ_ONLY_TOOL_NAMES.has(tc.name)) return true;
    if (tc.name === 'spawn_agent') {
      const role = String(tc.arguments.role ?? tc.arguments.subagent_type ?? 'explore').toLowerCase();
      return role !== 'worker';
    }
    if (this.mcpManager.isMcpTool(tc.name) && this.mcpManager.isReadOnlyTool(tc.name)) {
      return true;
    }
    return false;
  }

  private async runSubagent(params: {
    turn: ActiveTurnState;
    guard: PathGuard;
    source: 'cloud' | 'byok';
    providerId: ByokProviderId;
    provider: ByokProviderConfig | undefined;
    model: string;
    reasoningEffort: ReasoningEffort;
    contextLimit: number;
    maxOutput: number;
    role: 'explore' | 'researcher' | 'plan' | 'worker';
    prompt: string;
    maxSteps: number;
    depth: number;
    onDelta: (chunk: string) => void;
    requestApproval: (req: {
      action:
        | 'file_edit'
        | 'file_delete'
        | 'command'
        | 'computer_use'
        | 'outside_workspace'
        | 'question'
        | 'plan_approval';
      target: string;
      reason: string;
      diff?: string;
      options?: string[];
      allowFreeform?: boolean;
    }) => Promise<ApprovalResolution>;
  }): Promise<ToolExecutionResult> {
    if (params.depth >= MAX_SUBAGENT_DEPTH) {
      return {
        ok: false,
        output: `Subagent nesting limit reached (max depth ${MAX_SUBAGENT_DEPTH}). Complete this task directly instead of spawning deeper agents.`,
        summary: 'Max subagent depth reached',
      };
    }

    const allowedNames =
      params.role === 'explore'
        ? SUBAGENT_EXPLORE_TOOLS
        : params.role === 'researcher'
          ? SUBAGENT_RESEARCHER_TOOLS
          : params.role === 'plan'
            ? SUBAGENT_PLAN_TOOLS
            : null; // worker gets full workspace tools (minus computer_use & swarm_run_workers)

    const childTools: ToolDefinition[] = AGENT_TOOLS.filter((t) => {
      const name = t.function.name;
      if (TASK_COMPLETE_TOOL_ALIASES.has(name) || COMPUTER_USE_TOOL_ALIASES.has(name)) return false;
      if (name === 'swarm_run_workers' || name === 'ask_user') return false;
      if (name === 'spawn_agent' && params.depth + 1 >= MAX_SUBAGENT_DEPTH) return false;
      if (allowedNames) return allowedNames.has(name);
      return true;
    });

    const childSystem = [
      `You are an Openmi "${params.role}" subagent working inside workspace: ${params.guard.root}.`,
      params.role === 'worker'
        ? 'You may read, edit files, and run commands needed to complete your assigned subtask cleanly and verify it.'
        : 'You are a focused read-only analysis/planning subagent. Inspect the codebase thoroughly and return a concise, concrete report with exact file paths and line numbers.',
      buildRuntimeContextSnapshot(params.guard.root),
    ].join('\n\n');

    const childHistory: LlmMessage[] = [
      { role: 'system', content: childSystem },
      { role: 'user', content: params.prompt },
    ];
    const budgets = computeAdaptiveBudgets(params.contextLimit);
    let finalText = '';
    let steps = 0;

    for (let s = 0; s < params.maxSteps; s++) {
      if (params.turn.abortController.signal.aborted || params.turn.finished) {
        return { ok: false, output: 'Subagent cancelled.', summary: 'Subagent cancelled' };
      }
      steps++;
      const stepRes = await streamLlmStep({
        source: params.source,
        model: params.model,
        provider: params.provider,
        cloudClient: this.cloudClient,
        messages: childHistory,
        reasoningEffort: params.reasoningEffort,
        toolsOverride: childTools,
        maxOutputTokens: params.maxOutput,
        persistentRetry: true,
        callbacks: {
          signal: params.turn.abortController.signal,
          onThinkingDelta: () => {},
          onTextDelta: (chunk) => {
            finalText += chunk;
            params.onDelta(chunk);
          },
        },
      });

      if (stepRes.toolCalls.length === 0) {
        finalText = stepRes.text.trim() || finalText.trim();
        break;
      }

      childHistory.push({
        role: 'assistant',
        content: stepRes.text,
        tool_calls: stepRes.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function' as const,
          function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
        })),
      });

      for (const tc of stepRes.toolCalls) {
        if (allowedNames && !allowedNames.has(tc.name)) {
          childHistory.push({
            role: 'tool',
            tool_call_id: tc.id,
            name: tc.name,
            content: `Tool "${tc.name}" is not allowed for "${params.role}" subagent.`,
          });
          continue;
        }
        const res = await executeTool(tc.name, tc.arguments, {
          sessionId: `${params.turn.sessionId}_sub_${params.depth}`,
          turnId: params.turn.turnId,
          itemId: `sub_${Date.now()}`,
          guard: params.guard,
          checkpoints: this.checkpoints,
          signal: params.turn.abortController.signal,
          onDelta: () => {},
          onDiffProposed: (payload) => {
            this.emitForTurn(params.turn, {
              type: 'diff/proposed',
              sessionId: params.turn.sessionId,
              turnId: params.turn.turnId,
              itemId: `sub_diff_${Date.now()}`,
              ...payload,
            });
          },
          onCheckpointSaved: (checkpointId, timestamp, summary, files) => {
            this.emitForTurn(params.turn, {
              type: 'checkpoint/saved',
              sessionId: params.turn.sessionId,
              checkpointId,
              timestamp,
              summary,
              files,
            });
          },
          requestApproval: params.requestApproval,
          getTodos: () => this.sessionTodos.get(params.turn.sessionId) ?? [],
          spawnSubagent:
            params.depth + 1 < MAX_SUBAGENT_DEPTH
              ? (sub) =>
                  this.runSubagent({
                    ...params,
                    role: sub.role,
                    prompt: sub.prompt,
                    maxSteps: sub.maxSteps ?? 8,
                    depth: params.depth + 1,
                  })
              : undefined,
        });

        childHistory.push({
          role: 'tool',
          tool_call_id: tc.id,
          name: tc.name,
          content: capOutput(res.output, Math.min(budgets.currentTurnCap, 24_000)),
        });
      }
    }

    return {
      ok: true,
      output: finalText || `(Subagent "${params.role}" completed in ${steps} step${steps === 1 ? '' : 's'} with no summary text.)`,
      summary: `Subagent ${params.role} finished (${steps} steps)`,
    };
  }

  private collectModifiedSummary(root: string): string {
    try {
      const status = execFileSync('git', ['status', '--short'], {
        cwd: root,
        encoding: 'utf8',
        timeout: 1_500,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      }).trim();
      return status ? status.split(/\r?\n/).slice(0, 20).join('\n') : '';
    } catch {
      return '';
    }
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
    const systemPrompt = this.buildSystemPrompt(guard, turn.sessionId);

    const existingHistory = this.sessionMessages.get(turn.sessionId);
    let history: LlmMessage[];
    if (existingHistory) {
      history = existingHistory;
    } else {
      // Prefer full encrypted wire history (exact tool_calls + tool outputs) over lossy event reconstruction
      const savedWire = this.sessionStore.loadWireHistory(turn.sessionId);
      if (savedWire && savedWire.length > 0) {
        history = sanitizeToolCallHistory(savedWire);
      } else {
        const saved = this.sessionStore.loadSession(turn.sessionId);
        history = saved
          ? reconstructMessagesFromSession(saved, systemPrompt, turn.turnId)
          : [{ role: 'system', content: systemPrompt }];
      }
    }
    if (history.length === 0 || history[0].role !== 'system') {
      history.unshift({ role: 'system', content: systemPrompt });
    } else {
      history[0] = { role: 'system', content: systemPrompt };
    }

    const tokenState = this.sessionTokens.get(turn.sessionId) ?? {
      promptTokens: null,
      promptChars: null,
    };
    this.sessionTokens.set(turn.sessionId, tokenState);

    const modelLimits = await this.resolveModelLimits(
      source,
      providerId,
      model,
      provider,
      turn.abortController.signal
    );
    const contextLimit = modelLimits.contextWindow;
    const maxOutput = modelLimits.maxOutput;
    const adaptiveBudgets = computeAdaptiveBudgets(contextLimit);

    if (history.length > 1) {
      history = applyPriorTurnToolBudgets(history, contextLimit);
    }
    history.push({ role: 'user', content: prompt });
    this.sessionMessages.set(turn.sessionId, history);

    // Only apply cloud mainAgentOnly policy when actively routing through Openmi Cloud
    const mainAgentOnly = source === 'cloud' && this.modelMainAgentOnlyCache.get(model) === true;
    const mainAgentTools = mainAgentOnly
      ? AGENT_TOOLS.filter(
          (t) =>
            !COMPUTER_USE_TOOL_ALIASES.has(t.function.name) &&
            t.function.name !== 'spawn_agent' &&
            t.function.name !== 'swarm_run_workers'
        )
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
          maxOutputTokens: Math.min(4_096, maxOutput),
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
    let todoCheckNudges = 0;
    let totalToolCalls = 0;
    let totalContinuations = 0;
    let totalEmptyRetries = 0;
    let totalCompletionNudges = 0;
    let totalTokens = 0;
    let ranAnyTool = false;
    let modifiedAnyFile = false;
    let lastStepHadAssistantText = false;
    let lastFailSignature: string | null = null;
    let consecutiveFailCount = 0;
    let overflowRetried = false;
    const providerLabel = source === 'cloud' ? 'Openmi Cloud' : provider?.name || providerId;

    const persistHistory = () => {
      const sanitized = sanitizeToolCallHistory(history);
      this.sessionMessages.set(turn.sessionId, sanitized);
      this.sessionStore.saveWireHistory(turn.sessionId, sanitized);
    };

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
          persistHistory();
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
          persistHistory();
          this.finishTurn(turn, 'cancelled', undefined, buildStopInfo({ reason: 'cancelled' }));
          return;
        }
        await this.waitIfPaused(turn, history);
        if (turn.abortController.signal.aborted || turn.finished) {
          persistHistory();
          this.finishTurn(turn, 'cancelled', undefined, buildStopInfo({ reason: 'cancelled' }));
          return;
        }

        // Deliver any completed auto-backgrounded task notices into the conversation automatically
        const bgNotices = this.pendingBgNotices.get(turn.sessionId);
        if (bgNotices && bgNotices.length > 0) {
          const batch = bgNotices.splice(0);
          const summaryMsg = batch
            .map(
              (n) =>
                `[Background task completed: ${n.taskId}]\nCommand: ${n.command}\nExit code: ${n.exitCode}${
                  n.timedOut ? ' (timed out)' : ''
                } (${Math.round(n.durationMs / 1000)}s)\nOutput tail:\n${n.outputTail || '(no output)'}`
            )
            .join('\n\n---\n\n');
          history.push({ role: 'user', content: summaryMsg });
        }

        // Refresh system prompt so live permission mode, shell cwd, todos, or OPENMI.md changes take effect mid-turn
        history[0] = { role: 'system', content: this.buildSystemPrompt(guard, turn.sessionId, mainAgentOnly) };
        history = sanitizeToolCallHistory(history);
        this.sessionMessages.set(turn.sessionId, history);

        // Token-budget two-stage preflight compaction before every LLM step
        const preflight = await compactWireMessages({
          messages: history,
          contextLimit,
          lastPromptTokens: tokenState.promptTokens,
          lastPromptChars: tokenState.promptChars,
          todos: this.sessionTodos.get(turn.sessionId),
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
            maxOutputTokens: maxOutput,
            parallelToolCalls: true,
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
            persistHistory();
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
              todos: this.sessionTodos.get(turn.sessionId),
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

        // No tool calls -> check auto-continuation / empty-response retry / error finish reasons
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
            persistHistory();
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
            persistHistory();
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
            const detail =
              stepResult.stopDetail ||
              `Provider halted output with finish_reason="${stepResult.finishReason}"`;
            persistHistory();
            this.finishTurn(
              turn,
              'error',
              `Response halted by provider content filter (${stepResult.finishReason}).`,
              buildStopInfo({
                reason: 'content_filter',
                finishReason: stepResult.finishReason,
                rawFinishReason: stepResult.rawFinishReason,
                sawDone: stepResult.sawDone,
                detail,
                provider: stepResult.providerLabel || providerLabel,
              })
            );
            return;
          }

          if (!isNormalStop) {
            const detail =
              stepResult.stopDetail ||
              `Provider ended step with non-standard finish_reason="${stepResult.finishReason}" and no tool calls`;
            persistHistory();
            this.finishTurn(
              turn,
              'error',
              `Provider stopped with non-standard finish_reason "${stepResult.finishReason}" without completing.`,
              buildStopInfo({
                reason: 'unknown',
                finishReason: stepResult.finishReason,
                rawFinishReason: stepResult.rawFinishReason,
                sawDone: stepResult.sawDone,
                detail,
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

          persistHistory();
          // If tools ran but the model never called task_complete even after nudges, mark as error/incomplete rather than silent success
          const turnOutcome: 'success' | 'error' = ranAnyTool ? 'error' : 'success';
          this.finishTurn(
            turn,
            turnOutcome,
            ranAnyTool
              ? `Model stopped early after running tools without calling ${TASK_COMPLETE_TOOL_NAME}. Send a follow-up to continue if work remains.`
              : undefined,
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

        // Helper to execute a single tool call (used both sequentially and in parallel read-only batches)
        const executeSingleToolCall = async (tc: LlmToolCall): Promise<{ tc: LlmToolCall; toolRes: ToolExecutionResult }> => {
          const itemId = `item_tool_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
          const target = String(
            tc.arguments.path ??
              tc.arguments.file_path ??
              tc.arguments.filePath ??
              tc.arguments.filename ??
              tc.arguments.from ??
              tc.arguments.command ??
              tc.arguments.cmd ??
              tc.arguments.query ??
              tc.arguments.pattern ??
              tc.arguments.question ??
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
            action:
              | 'file_edit'
              | 'file_delete'
              | 'command'
              | 'mcp_tool'
              | 'computer_use'
              | 'outside_workspace'
              | 'question'
              | 'plan_approval';
            target: string;
            reason: string;
            diff?: string;
            options?: string[];
            allowFreeform?: boolean;
          }): Promise<ApprovalResolution> => {
            if (turn.abortController.signal.aborted || turn.finished) {
              return Promise.resolve<ApprovalResolution>({ decision: 'reject' });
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
              options: req.options,
              allowFreeform: req.allowFreeform,
            };
            return new Promise<ApprovalResolution>((resolve) => {
              this.pendingApprovals.set(requestId, {
                request: approvalEvent,
                resolve: (decision, answer) => resolve({ decision, answer }),
              });
              this.emitForTurn(turn, approvalEvent);
            });
          };

          let toolRes: ToolExecutionResult;

          if (tc.parseError) {
            toolRes = {
              ok: false,
              output: `Error: Invalid JSON arguments for tool "${tc.name}": ${tc.parseError}. Retry with valid JSON arguments.`,
              summary: 'Invalid arguments',
            };
          } else {
            try {
              const preHook = await runLifecycleHooks({
                workspaceRoot: guard.root,
                event: 'PreToolUse',
                toolName: tc.name,
                args: tc.arguments,
              });
              if (preHook.blocked) {
                toolRes = {
                  ok: false,
                  rejected: true,
                  output: `Blocked by PreToolUse hook: ${preHook.reason}`,
                  summary: 'Blocked by hook',
                };
              } else {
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
                      'Swarm, subagents, and Computer-Use are disabled for this cloud model (Main Agent only). Complete the task directly as the main agent.',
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
                            const res = await requestApproval({
                              action: 'computer_use',
                              target: req.target,
                              reason: req.reason,
                            });
                            return res.decision;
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
                  const isReadOnlyMcp = this.mcpManager.isReadOnlyTool(tc.name);
                  if ((guard.permissionMode === 'read-only' || guard.permissionMode === 'plan') && !isReadOnlyMcp) {
                    toolRes = {
                      ok: false,
                      rejected: true,
                      output: `Blocked by PathGuard (${guard.permissionMode} mode): cannot invoke mutating MCP tool ${tc.name}. Read-only MCP tools are allowed; ask the user to switch mode to "ask" or "trusted" for mutations.`,
                      summary: `Blocked MCP tool (${guard.permissionMode})`,
                    };
                  } else {
                    let allowed = true;
                    if (guard.permissionMode === 'ask' && !isReadOnlyMcp) {
                      const decision = await requestApproval({
                        action: 'mcp_tool',
                        target: `${tc.name}(${JSON.stringify(tc.arguments).slice(0, 120)})`,
                        reason: `Invoke external MCP tool ${tc.name}`,
                      });
                      allowed = decision.decision === 'approve';
                    }

                    if (!allowed) {
                      toolRes = {
                        ok: false,
                        rejected: true,
                        output: `User rejected MCP tool call: ${tc.name}`,
                        summary: 'Rejected MCP tool',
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
                      modifiedAnyFile = true;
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
                    getTodos: () => this.sessionTodos.get(turn.sessionId) ?? [],
                    setTodos: (todos) => {
                      this.sessionTodos.set(turn.sessionId, todos);
                      this.emitForTurn(turn, {
                        type: 'todo/updated',
                        sessionId: turn.sessionId,
                        turnId: turn.turnId,
                        todos,
                        timestamp: new Date().toISOString(),
                      });
                    },
                    onBackgroundTaskComplete: (notice) => {
                      const list = this.pendingBgNotices.get(turn.sessionId) ?? [];
                      list.push(notice);
                      this.pendingBgNotices.set(turn.sessionId, list);
                      this.emitForTurn(turn, {
                        type: 'turn/status',
                        sessionId: turn.sessionId,
                        turnId: turn.turnId,
                        message: `Background task ${notice.taskId} finished (exit ${notice.exitCode})`,
                      });
                    },
                    spawnSubagent: (sub) =>
                      this.runSubagent({
                        turn,
                        guard,
                        source,
                        providerId,
                        provider,
                        model,
                        reasoningEffort,
                        contextLimit,
                        maxOutput,
                        role: sub.role,
                        prompt: sub.prompt,
                        maxSteps: sub.maxSteps ?? 12,
                        depth: 0,
                        onDelta: (chunk) => {
                          this.emitForTurn(turn, {
                            type: 'item/delta',
                            sessionId: turn.sessionId,
                            turnId: turn.turnId,
                            itemId,
                            chunk,
                          });
                        },
                        requestApproval,
                      }),
                  });
                }

                await runLifecycleHooks({
                  workspaceRoot: guard.root,
                  event: 'PostToolUse',
                  toolName: tc.name,
                  args: tc.arguments,
                  resultSummary: toolRes.summary,
                  ok: toolRes.ok,
                });
              }
            } catch (toolErr) {
              const msg = toolErr instanceof Error ? toolErr.message : String(toolErr);
              const isPathGuardBlock = msg.startsWith('PathGuard blocked');
              toolRes = {
                ok: false,
                ...(isPathGuardBlock ? { rejected: true } : {}),
                output: `Error executing ${tc.name}: ${msg}`,
                summary: isPathGuardBlock ? 'Blocked by PathGuard' : `${tc.name} failed`,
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
            output: toolRes.output.slice(0, 8000),
          });

          return { tc, toolRes };
        };

        // Partition regularToolCalls into consecutive parallel read-only batches vs sequential mutating calls
        let tcIdx = 0;
        while (tcIdx < regularToolCalls.length) {
          if (turn.abortController.signal.aborted || turn.finished) {
            persistHistory();
            this.finishTurn(turn, 'cancelled', undefined, buildStopInfo({ reason: 'cancelled' }));
            return;
          }
          await this.waitIfPaused(turn, history);
          if (turn.abortController.signal.aborted || turn.finished) {
            persistHistory();
            this.finishTurn(turn, 'cancelled', undefined, buildStopInfo({ reason: 'cancelled' }));
            return;
          }

          let batchResults: Array<{ tc: LlmToolCall; toolRes: ToolExecutionResult }>;
          if (this.isParallelSafeToolCall(regularToolCalls[tcIdx])) {
            const parallelBatch: LlmToolCall[] = [];
            while (
              tcIdx < regularToolCalls.length &&
              this.isParallelSafeToolCall(regularToolCalls[tcIdx]) &&
              parallelBatch.length < 8
            ) {
              parallelBatch.push(regularToolCalls[tcIdx]);
              tcIdx++;
            }
            batchResults = await Promise.all(parallelBatch.map((tc) => executeSingleToolCall(tc)));
          } else {
            const single = await executeSingleToolCall(regularToolCalls[tcIdx]);
            tcIdx++;
            batchResults = [single];
          }

          for (const { tc, toolRes } of batchResults) {
            let toolContent = capOutput(toolRes.output, adaptiveBudgets.currentTurnCap);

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
          }

          if (turn.abortController.signal.aborted || turn.finished) {
            persistHistory();
            this.finishTurn(turn, 'cancelled', undefined, buildStopInfo({ reason: 'cancelled' }));
            return;
          }
        }

        // Persist full wire history after every completed tool batch
        persistHistory();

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
                content: `Cannot end the turn yet because another tool call in this step failed. Inspect the error, resolve it, and call ${TASK_COMPLETE_TOOL_NAME} once finished.`,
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

          // Check for unfinished todos once before accepting status="completed"
          const activeTodos = this.sessionTodos.get(turn.sessionId) ?? [];
          const unfinishedTodos = activeTodos.filter((t) => t.status === 'pending' || t.status === 'in_progress');
          if (completionStatus === 'completed' && unfinishedTodos.length > 0 && todoCheckNudges < 1) {
            todoCheckNudges++;
            const openList = unfinishedTodos.map((t) => `- (${t.id}) [${t.status}] ${t.content}`).join('\n');
            for (const tc of completionCalls) {
              history.push({
                role: 'tool',
                tool_call_id: tc.id,
                name: tc.name,
                content: `Hold on: you still have ${unfinishedTodos.length} unfinished item(s) in your todo checklist:\n${openList}\nFinish them or update their status with todo_write before calling ${TASK_COMPLETE_TOOL_NAME}.`,
              });
            }
            continue;
          }

          const summary =
            typeof finalCall.arguments.summary === 'string' ? finalCall.arguments.summary.trim() : '';
          const gitSummary = modifiedAnyFile ? this.collectModifiedSummary(guard.root) : '';
          const completionNote = gitSummary
            ? `Task marked ${completionStatus}.\nWorkspace git status:\n${gitSummary}`
            : `Task marked ${completionStatus}.`;

          for (const tc of completionCalls) {
            history.push({
              role: 'tool',
              tool_call_id: tc.id,
              name: tc.name,
              content: completionNote,
            });
          }
          persistHistory();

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

          await runLifecycleHooks({
            workspaceRoot: guard.root,
            event: 'OnTurnComplete',
            resultSummary: completionStatus,
            ok: completionStatus === 'completed',
          });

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
      persistHistory();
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

  resetSessionShell(sessionId: string): void {
    if (this.guard) {
      resetSessionShellState(sessionId, this.guard.root);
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

