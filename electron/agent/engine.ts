import crypto from 'node:crypto';
import type {
  AgentEvent,
  ApprovalRequestEvent,
  ByokProviderId,
  CheckpointRecord,
  PermissionMode,
  WorkspaceInfo,
} from './types';
import { CheckpointManager } from './checkpoints';
import { OpenmiCloudClient } from '../cloud';
import { ConfigStore } from '../config';
import { SessionStore } from '../sessions';
import { streamLlmStep, type LlmMessage } from './llm';
import { McpManager } from './mcp';
import { PathGuard } from './pathGuard';
import { executeTool, mapToolToActionType } from './tools';

interface ActiveTurnState {
  sessionId: string;
  turnId: string;
  abortController: AbortController;
  paused: boolean;
  pauseWaiters: Array<(instruction?: string) => void>;
}

/**
 * Self-contained Codex-style Agent Engine running inside Electron's main process.
 * Zero external CLI dependencies: manages PathGuard, exact-byte checkpoints,
 * MCP stdio servers, streaming LLM calls, live tool execution, pause/takeover, and approvals.
 */
export class OpenmiAgentEngine {
  private guard: PathGuard | null = null;
  private activeTurn: ActiveTurnState | null = null;
  private readonly sessionMessages = new Map<string, LlmMessage[]>();
  private readonly pendingApprovals = new Map<
    string,
    { request: ApprovalRequestEvent; resolve: (decision: 'approve' | 'reject') => void }
  >();

  constructor(
    private readonly configStore: ConfigStore,
    private readonly cloudClient: OpenmiCloudClient,
    private readonly sessionStore: SessionStore,
    private readonly checkpoints: CheckpointManager,
    private readonly mcpManager: McpManager,
    private readonly emitEvent: (event: AgentEvent) => void
  ) {}

  private emit(event: AgentEvent): void {
    this.sessionStore.appendEvent(event.sessionId, event);
    this.emitEvent(event);
  }

  openWorkspace(workspacePath: string, permissionMode?: PermissionMode): WorkspaceInfo {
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
      return this.guard.getWorkspaceInfo();
    }
    return null;
  }

  async startTurn(params: {
    sessionId: string;
    prompt: string;
    model?: string;
    source?: 'cloud' | 'byok';
    providerId?: ByokProviderId;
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
    void this.runAgentLoop(turnState, params.prompt, source, providerId, model);

    return { turnId };
  }

  pauseTurn(sessionId: string): boolean {
    if (!this.activeTurn || this.activeTurn.sessionId !== sessionId) return false;
    if (this.activeTurn.paused) return true;
    this.activeTurn.paused = true;
    this.emit({
      type: 'turn/paused',
      sessionId,
      turnId: this.activeTurn.turnId,
      reason: 'Paused by user for takeover',
    });
    return true;
  }

  resumeTurn(sessionId: string, instruction?: string): boolean {
    if (!this.activeTurn || this.activeTurn.sessionId !== sessionId) return false;
    if (!this.activeTurn.paused) return false;
    this.activeTurn.paused = false;
    this.emit({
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

  cancelTurn(sessionId: string): boolean {
    if (!this.activeTurn || this.activeTurn.sessionId !== sessionId) return false;
    this.activeTurn.abortController.abort();
    // Release any paused waiters or pending approvals cleanly
    const waiters = this.activeTurn.pauseWaiters.splice(0);
    for (const resolve of waiters) resolve(undefined);
    for (const [reqId, pending] of this.pendingApprovals.entries()) {
      pending.resolve('reject');
      this.pendingApprovals.delete(reqId);
    }
    return true;
  }

  respondApproval(requestId: string, decision: 'approve' | 'reject'): boolean {
    const pending = this.pendingApprovals.get(requestId);
    if (!pending) return false;
    this.pendingApprovals.delete(requestId);
    pending.resolve(decision);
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

  private buildSystemPrompt(guard: PathGuard): string {
    const instructions = guard.loadProjectInstructions();
    return [
      `You are Openmi, a precise local-first Windows desktop AI coding agent.`,
      `Workspace root: ${guard.root}`,
      `Current PathGuard permission mode: ${guard.permissionMode}`,
      `Use the provided tools (list_dir, read_file, search_files, write_file, edit_file, delete_file, run_command) to inspect and modify files directly inside the workspace.`,
      `Always read files before editing them. Keep edits minimal and accurate. Never attempt to access files outside the workspace root.`,
      `Format responses in clean GitHub-Flavored Markdown. Always include the language identifier on fenced code blocks (e.g. \`\`\`ts, \`\`\`bash, \`\`\`json) and use concise headings, bullet lists, and tables when presenting structured information.`,
      instructions,
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  private async runAgentLoop(
    turn: ActiveTurnState,
    prompt: string,
    source: 'cloud' | 'byok',
    providerId: ByokProviderId,
    model: string
  ): Promise<void> {
    const guard = this.guard!;
    const cfg = this.configStore.load();
    const provider = cfg.providers[providerId];

    const history = this.sessionMessages.get(turn.sessionId) ?? [
      { role: 'system', content: this.buildSystemPrompt(guard) },
    ];
    // Refresh system prompt in case permission mode or OPENMI.md changed
    history[0] = { role: 'system', content: this.buildSystemPrompt(guard) };
    history.push({ role: 'user', content: prompt });
    this.sessionMessages.set(turn.sessionId, history);

    const maxSteps = 16;

    try {
      for (let step = 0; step < maxSteps; step++) {
        if (turn.abortController.signal.aborted) {
          this.finishTurn(turn, 'cancelled');
          return;
        }
        await this.waitIfPaused(turn, history);
        if (turn.abortController.signal.aborted) {
          this.finishTurn(turn, 'cancelled');
          return;
        }

        let thoughtItemId: string | null = null;
        let assistantItemId: string | null = null;

        let stepResult;
        try {
          stepResult = await streamLlmStep({
            source,
            model,
            provider,
            cloudClient: this.cloudClient,
            messages: history,
            extraTools: this.mcpManager.getToolDefinitions(),
            callbacks: {
              signal: turn.abortController.signal,
              onThinkingDelta: (chunk) => {
                if (!thoughtItemId) {
                  thoughtItemId = `item_thought_${Date.now()}_${step}`;
                  this.emit({
                    type: 'item/started',
                    sessionId: turn.sessionId,
                    turnId: turn.turnId,
                    itemId: thoughtItemId,
                    itemType: 'thought',
                    label: 'Reasoning',
                    timestamp: new Date().toISOString(),
                  });
                }
                this.emit({
                  type: 'item/delta',
                  sessionId: turn.sessionId,
                  turnId: turn.turnId,
                  itemId: thoughtItemId,
                  chunk,
                });
              },
              onTextDelta: (chunk) => {
                if (thoughtItemId) {
                  this.emit({
                    type: 'item/completed',
                    sessionId: turn.sessionId,
                    turnId: turn.turnId,
                    itemId: thoughtItemId,
                    status: 'done',
                  });
                  thoughtItemId = null;
                }
                if (!assistantItemId) {
                  assistantItemId = `item_msg_${Date.now()}_${step}`;
                  this.emit({
                    type: 'item/started',
                    sessionId: turn.sessionId,
                    turnId: turn.turnId,
                    itemId: assistantItemId,
                    itemType: 'assistant',
                    label: 'Openmi',
                    timestamp: new Date().toISOString(),
                  });
                }
                this.emit({
                  type: 'item/delta',
                  sessionId: turn.sessionId,
                  turnId: turn.turnId,
                  itemId: assistantItemId,
                  chunk,
                });
              },
            },
          });
        } finally {
          if (thoughtItemId) {
            this.emit({
              type: 'item/completed',
              sessionId: turn.sessionId,
              turnId: turn.turnId,
              itemId: thoughtItemId,
              status: 'done',
            });
            thoughtItemId = null;
          }
          if (assistantItemId) {
            this.emit({
              type: 'item/completed',
              sessionId: turn.sessionId,
              turnId: turn.turnId,
              itemId: assistantItemId,
              status: 'done',
            });
            assistantItemId = null;
          }
        }

        // Record assistant step in conversation history
        history.push({
          role: 'assistant',
          content: stepResult.text,
          ...(stepResult.toolCalls.length > 0
            ? {
                tool_calls: stepResult.toolCalls.map((tc) => ({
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

        // No tool calls -> turn is complete!
        if (stepResult.toolCalls.length === 0) {
          this.finishTurn(turn, 'success');
          return;
        }

        // Execute each requested tool call sequentially
        for (const tc of stepResult.toolCalls) {
          if (turn.abortController.signal.aborted) {
            this.finishTurn(turn, 'cancelled');
            return;
          }
          await this.waitIfPaused(turn, history);
          if (turn.abortController.signal.aborted) {
            this.finishTurn(turn, 'cancelled');
            return;
          }

          const itemId = `item_tool_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
          const target = String(tc.arguments.path ?? tc.arguments.command ?? tc.arguments.query ?? tc.name);

          this.emit({
            type: 'item/started',
            sessionId: turn.sessionId,
            turnId: turn.turnId,
            itemId,
            itemType: mapToolToActionType(tc.name),
            target,
            label: tc.name,
            timestamp: new Date().toISOString(),
          });

          const requestApproval = (req: {
            action: 'file_edit' | 'file_delete' | 'command' | 'mcp_tool';
            target: string;
            reason: string;
            diff?: string;
          }) => {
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
            this.emit(approvalEvent);
            return new Promise<'approve' | 'reject'>((resolve) => {
              this.pendingApprovals.set(requestId, { request: approvalEvent, resolve });
            });
          };

          let toolRes: { ok: boolean; rejected?: boolean; output: string; summary: string };

          if (this.mcpManager.isMcpTool(tc.name)) {
            if (guard.permissionMode === 'read-only') {
              toolRes = {
                ok: false,
                rejected: true,
                output: `Blocked by PathGuard (read-only mode): cannot invoke MCP tool ${tc.name}`,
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
                  this.emit({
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
                this.emit({
                  type: 'item/delta',
                  sessionId: turn.sessionId,
                  turnId: turn.turnId,
                  itemId,
                  chunk,
                });
              },
              onDiffProposed: (payload) => {
                this.emit({
                  type: 'diff/proposed',
                  sessionId: turn.sessionId,
                  turnId: turn.turnId,
                  itemId,
                  ...payload,
                });
              },
              onCheckpointSaved: (checkpointId, timestamp, summary, files) => {
                this.emit({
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

          this.emit({
            type: 'item/completed',
            sessionId: turn.sessionId,
            turnId: turn.turnId,
            itemId,
            status: toolRes.rejected ? 'rejected' : toolRes.ok ? 'done' : 'error',
            summary: toolRes.summary,
            output: toolRes.output.slice(0, 4000),
          });

          history.push({
            role: 'tool',
            tool_call_id: tc.id,
            name: tc.name,
            content: toolRes.output.slice(0, 16_000),
          });
        }
      }

      this.finishTurn(turn, 'success');
    } catch (err) {
      if (turn.abortController.signal.aborted) {
        this.finishTurn(turn, 'cancelled');
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      this.finishTurn(turn, 'error', message);
    }
  }

  private finishTurn(turn: ActiveTurnState, status: 'success' | 'cancelled' | 'error', error?: string): void {
    if (this.activeTurn?.turnId === turn.turnId) {
      this.activeTurn = null;
    }
    this.emit({
      type: 'turn/completed',
      sessionId: turn.sessionId,
      turnId: turn.turnId,
      status,
      error,
      timestamp: new Date().toISOString(),
    });
  }
}
