import type { OpenmiBridge, CloudAuthState, CloudAuthUpdateEvent } from '../../electron/preload';
import type { McpServerStatus } from '../../electron/agent/mcp';
import {
  REASONING_EFFORT_OPTIONS,
  getReasoningEffortOption,
  normalizeReasoningEffort,
} from '../../electron/agent/types';
import type {
  ActionItemType,
  AgentEvent,
  ApprovalRequestEvent,
  ByokProviderConfig,
  ByokProviderId,
  CatalogModel,
  CatalogProvider,
  CheckpointRecord,
  CloudCredits,
  CloudModel,
  CloudModelsResponse,
  CloudProviderInfo,
  ComputerUseActionEvent,
  ComputerUseConfig,
  ComputerUseStatus,
  McpServerConfig,
  OpenmiConfig,
  PermissionMode,
  QueueWaitInfo,
  ReasoningEffort,
  ReasoningEffortOption,
  RemoteControlConfig,
  SessionRecord,
  SessionSummary,
  TodoItem,
  TurnStopInfo,
  TurnStopReason,
  WorkspaceInfo,
} from '../../electron/agent/types';
import type { ComputerUseApprovalMode } from '../../electron/computer-use/types';
import type { VersionGateResult } from '../../electron/cloud';
import type { RemotePairingPayload, RemoteStatus } from '../../electron/remote/types';
import type { GitHubReleaseInfo, UpdaterState, UpdaterStatus } from '../../electron/updater';

export { REASONING_EFFORT_OPTIONS, getReasoningEffortOption, normalizeReasoningEffort };
export type {
  ActionItemType,
  AgentEvent,
  ApprovalRequestEvent,
  ByokProviderConfig,
  ByokProviderId,
  CatalogModel,
  CatalogProvider,
  CheckpointRecord,
  CloudAuthState,
  CloudAuthUpdateEvent,
  CloudCredits,
  CloudModel,
  CloudModelsResponse,
  CloudProviderInfo,
  ComputerUseActionEvent,
  ComputerUseApprovalMode,
  ComputerUseConfig,
  ComputerUseStatus,
  GitHubReleaseInfo,
  McpServerConfig,
  McpServerStatus,
  OpenmiBridge,
  OpenmiConfig,
  PermissionMode,
  QueueWaitInfo,
  ReasoningEffort,
  ReasoningEffortOption,
  RemoteControlConfig,
  RemotePairingPayload,
  RemoteStatus,
  SessionRecord,
  SessionSummary,
  TodoItem,
  TurnStopInfo,
  TurnStopReason,
  UpdaterState,
  UpdaterStatus,
  VersionGateResult,
  WorkspaceInfo,
};

export interface DiffProposal {
  itemId: string;
  filePath: string;
  changeType: 'created' | 'modified' | 'deleted';
  diff: string;
  addedLines: number;
  removedLines: number;
}

export interface FeedItem {
  itemId: string;
  itemType: ActionItemType;
  target?: string;
  label?: string;
  content: string;
  status: 'running' | 'done' | 'error' | 'rejected';
  summary?: string;
  timeoutMs?: number;
  diff?: DiffProposal;
  timestamp: string;
}

export interface FeedTurn {
  turnId: string;
  prompt: string;
  model: string;
  timestamp: string;
  status: 'running' | 'paused' | 'success' | 'cancelled' | 'error';
  statusMessage?: string | null;
  queueWait?: QueueWaitInfo | null;
  error?: string;
  stopInfo?: TurnStopInfo;
  items: FeedItem[];
  checkpoints: Array<{
    checkpointId: string;
    timestamp: string;
    summary: string;
    files: string[];
  }>;
}

declare global {
  interface Window {
    openmi: OpenmiBridge;
  }
}
