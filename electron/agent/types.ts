export type PermissionMode = 'read-only' | 'ask' | 'trusted';

export type ActionItemType =
  | 'thought'
  | 'assistant'
  | 'file_read'
  | 'file_edit'
  | 'file_delete'
  | 'command'
  | 'mcp_tool';

export interface WorkspaceInfo {
  path: string;
  name: string;
  permissionMode: PermissionMode;
  hasOpenmiMd: boolean;
  hasAgentsMd: boolean;
  instructionFiles: string[];
}

export interface CheckpointFileEntry {
  relativePath: string;
  changeType: 'created' | 'modified' | 'deleted';
}

export interface CheckpointRecord {
  checkpointId: string;
  sessionId: string;
  timestamp: string;
  summary: string;
  files: string[];
  entries: CheckpointFileEntry[];
  workspaceRoot?: string;
  undone?: boolean;
}

export interface ApprovalRequestEvent {
  type: 'approval/request';
  sessionId: string;
  requestId: string;
  action: 'file_edit' | 'file_delete' | 'command' | 'mcp_tool';
  target: string;
  reason: string;
  diff?: string;
}

export type TurnStopReason =
  | 'completed'
  | 'no_tool_calls'
  | 'length_limit'
  | 'interrupted'
  | 'incomplete_tool_call'
  | 'content_filter'
  | 'empty_response'
  | 'max_iterations'
  | 'cancelled'
  | 'error'
  | 'unknown';

export type TaskCompletionStatus = 'completed' | 'needs_input' | 'blocked';

export interface TurnStopInfo {
  reason: TurnStopReason;
  completionStatus?: TaskCompletionStatus;
  finishReason?: string;
  rawFinishReason?: string;
  sawDone?: boolean;
  detail?: string;
  steps: number;
  toolCalls: number;
  continuations: number;
  emptyRetries: number;
  completionNudges?: number;
  provider?: string;
}

export type AgentEvent =
  | {
      type: 'turn/started';
      sessionId: string;
      turnId: string;
      prompt: string;
      model: string;
      timestamp: string;
    }
  | {
      type: 'item/started';
      sessionId: string;
      turnId: string;
      itemId: string;
      itemType: ActionItemType;
      target?: string;
      label?: string;
      timeoutMs?: number;
      timestamp: string;
    }
  | {
      type: 'item/delta';
      sessionId: string;
      turnId: string;
      itemId: string;
      chunk: string;
    }
  | {
      type: 'item/completed';
      sessionId: string;
      turnId: string;
      itemId: string;
      status: 'done' | 'error' | 'rejected';
      summary?: string;
      output?: string;
    }
  | {
      type: 'diff/proposed';
      sessionId: string;
      turnId: string;
      itemId: string;
      filePath: string;
      changeType: 'created' | 'modified' | 'deleted';
      diff: string;
      addedLines: number;
      removedLines: number;
    }
  | ApprovalRequestEvent
  | {
      type: 'approval/resolved';
      sessionId: string;
      requestId: string;
      decision: 'approve' | 'reject';
    }
  | {
      type: 'checkpoint/saved';
      sessionId: string;
      checkpointId: string;
      timestamp: string;
      summary: string;
      files: string[];
    }
  | {
      type: 'checkpoint/restored';
      sessionId: string;
      checkpointId: string;
      restoredFiles: string[];
      timestamp: string;
    }
  | {
      type: 'turn/paused';
      sessionId: string;
      turnId: string;
      reason: string;
    }
  | {
      type: 'turn/resumed';
      sessionId: string;
      turnId: string;
      instruction?: string;
    }
  | {
      type: 'turn/status';
      sessionId: string;
      turnId: string;
      message: string | null;
    }
  | {
      type: 'turn/completed';
      sessionId: string;
      turnId: string;
      status: 'success' | 'cancelled' | 'error';
      error?: string;
      stopInfo?: TurnStopInfo;
      timestamp: string;
    };

export type ByokProviderId =
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'openrouter'
  | 'groq'
  | 'deepseek'
  | 'ollama'
  | 'custom';

export interface ByokProviderConfig {
  id: ByokProviderId;
  name: string;
  enabled: boolean;
  apiKey: string;
  baseUrl: string;
  defaultModel: string;
  models: string[];
}

export interface McpServerConfig {
  id: string;
  name: string;
  command: string;
  args: string[];
  url?: string;
  enabled: boolean;
}

export interface RemoteControlConfig {
  enabled: boolean;
  port: number;
  bindHost: string;
  deviceName: string;
  customUrl: string;
  tunnelEnabled: boolean;
  allowTerminal: boolean;
  allowFileWrite: boolean;
  allowPermissionElevation: boolean;
  allowMcpControl: boolean;
}

export interface OpenmiConfig {
  setupCompleted: boolean;
  activeSource: 'cloud' | 'byok';
  activeProvider: ByokProviderId;
  activeModel: string;
  defaultPermissionMode: PermissionMode;
  recentWorkspaces: string[];
  providers: Record<ByokProviderId, ByokProviderConfig>;
  mcpServers: McpServerConfig[];
  remote: RemoteControlConfig;
  configPath: string;
}

export interface CloudSession {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  userId?: string;
  email?: string;
}

export interface CloudCredits {
  plan: string;
  isPaid: boolean;
  isUltra: boolean;
  walletCredit: number;
  passQuotaRemaining: number;
  passQuotaTotal: number;
  quotaWallet: number;
  debtUnits: number;
  dailyTokensUsed: number;
  dailyTokenLimit: number;
  freeStarterQuota: number;
  spendableUnits: number;
  aiEnabled: boolean;
  payUrl: string;
}

export interface CloudModel {
  id: string;
  label: string;
  displayName: string;
  contextWindow: number;
  paidOnly?: boolean;
  ultraOnly?: boolean;
  isByok?: boolean;
  providerName?: string;
  freeUnlimited?: boolean;
  tokenMultiplier?: number;
}

export interface CloudModelsResponse {
  models: CloudModel[];
  freePoolAvailabilityPct: number | null;
}

export interface CloudProviderInfo {
  id: string;
  preset: string;
  name: string;
  baseUrl: string;
  apiKeyHint?: string;
  models: string[];
  isFreeApi?: boolean;
  freeApiEnabled?: boolean;
}

export interface SessionSummary {
  sessionId: string;
  title: string;
  workspacePath: string;
  updatedAt: string;
  createdAt: string;
  eventCount: number;
  checkpointCount: number;
}

export interface SessionRecord {
  sessionId: string;
  summary: SessionSummary;
  events: AgentEvent[];
}
