import type {
  ComputerUseActionEvent,
  ComputerUseConfig,
  ComputerUseStatus,
} from '../computer-use/types';

export type PermissionMode = 'read-only' | 'plan' | 'ask' | 'trusted';

export type ActionItemType =
  | 'thought'
  | 'assistant'
  | 'file_read'
  | 'file_edit'
  | 'file_delete'
  | 'command'
  | 'mcp_tool'
  | 'computer_use'
  | 'subagent'
  | 'todo'
  | 'question';

export interface TodoItem {
  id: string;
  content: string;
  status: 'pending' | 'in_progress' | 'completed' | 'cancelled';
  priority?: 'high' | 'medium' | 'low';
}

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
}

export type { ComputerUseActionEvent, ComputerUseConfig, ComputerUseStatus };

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
  tokensTotal?: number;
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
      answer?: string;
    }
  | {
      type: 'todo/updated';
      sessionId: string;
      turnId?: string;
      todos: TodoItem[];
      timestamp: string;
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
      queueWait?: QueueWaitInfo | null;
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

export interface QueueWaitInfo {
  position: number;
  estimatedWaitSec: number;
  tier: string;
  pool: string;
  reason: string;
  attempt: number;
  startedAtMs: number;
  nextRetryAtMs: number;
  isEstimatedPosition: boolean;
}

export type BuiltInByokProviderId =
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'openrouter'
  | 'groq'
  | 'deepseek'
  | 'ollama'
  | 'custom';

export type ByokProviderId = BuiltInByokProviderId | (string & {});

export interface ByokProviderConfig {
  id: ByokProviderId;
  name: string;
  enabled: boolean;
  apiKey: string;
  baseUrl: string;
  defaultModel: string;
  models: string[];
  apiFormat?: 'openai' | 'anthropic';
  modelContextWindows?: Record<string, number>;
  modelMaxOutputs?: Record<string, number>;
}

export interface CatalogModel {
  id: string;
  name: string;
  providerId: string;
  contextWindow: number;
  maxOutput: number;
  reasoning?: boolean;
  toolCall?: boolean;
  vision?: boolean;
}

export interface CatalogProvider {
  id: string;
  name: string;
  apiUrl: string;
  apiFormat: 'openai' | 'anthropic';
  envVars: string[];
  models: CatalogModel[];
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

export type ReasoningEffort = 'auto' | 'low' | 'medium' | 'high';

export interface ReasoningEffortOption {
  id: ReasoningEffort;
  label: string;
  shortLabel: string;
  description: string;
}

export const REASONING_EFFORT_OPTIONS: ReasoningEffortOption[] = [
  {
    id: 'auto',
    label: 'Auto',
    shortLabel: 'Auto',
    description: "Use the model's default thinking depth",
  },
  {
    id: 'low',
    label: 'Low',
    shortLabel: 'Low',
    description: 'Fast responses with light thinking',
  },
  {
    id: 'medium',
    label: 'Medium',
    shortLabel: 'Med',
    description: 'Balanced speed and thinking depth',
  },
  {
    id: 'high',
    label: 'High',
    shortLabel: 'High',
    description: 'Deep step-by-step reasoning for hard tasks',
  },
];

export function normalizeReasoningEffort(raw: unknown): ReasoningEffort {
  if (typeof raw !== 'string') return 'auto';
  switch (raw.trim().toLowerCase()) {
    case 'low':
      return 'low';
    case 'medium':
    case 'med':
      return 'medium';
    case 'high':
      return 'high';
    default:
      return 'auto';
  }
}

export function getReasoningEffortOption(raw: unknown): ReasoningEffortOption {
  const norm = normalizeReasoningEffort(raw);
  return REASONING_EFFORT_OPTIONS.find((opt) => opt.id === norm) ?? REASONING_EFFORT_OPTIONS[0];
}

export interface OpenmiConfig {
  setupCompleted: boolean;
  activeSource: 'cloud' | 'byok';
  activeProvider: ByokProviderId;
  activeModel: string;
  reasoningEffort: ReasoningEffort;
  defaultPermissionMode: PermissionMode;
  recentWorkspaces: string[];
  providers: Record<ByokProviderId, ByokProviderConfig>;
  mcpServers: McpServerConfig[];
  remote: RemoteControlConfig;
  computerUse?: ComputerUseConfig;
  telemetryEnabled?: boolean;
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
  mainAgentOnly?: boolean;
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
