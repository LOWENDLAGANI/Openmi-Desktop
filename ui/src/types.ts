export type PermissionMode = "read_only" | "ask" | "trusted" | "full_access";

export type ToolRisk = "read_only" | "local_write" | "local_command" | "remote_write";

export type ControlStateLabel = "AGENT_CONTROL" | "USER_CONTROL";

export interface LocalSettings {
  last_project_root: string | null;
  full_access_acknowledged: boolean;
  project_modes: Record<string, PermissionMode>;
}

export interface ProjectInfo {
  root: string;
  name: string;
  is_git: boolean;
  shell: string;
  permission_mode: PermissionMode;
  control_state: ControlStateLabel;
}

export interface AiModel {
  id: string;
  display_name: string;
  provider: "deepseek" | "openrouter" | string;
  credit_cost: number;
  supports_tools: boolean;
  context_window: number;
  sort_order: number;
  description?: string | null;
}

export interface CreditStatus {
  user_id: string;
  tier: "free" | "paid" | string;
  credit_balance: number;
  daily_allowance: number;
  daily_granted: number;
  granted_now: number;
  next_grant_at: string;
  server_time: string;
  turn_cost: number;
}

export interface ApprovalRequest {
  call_id: string;
  tool_name: string;
  risk: ToolRisk;
  arguments: Record<string, unknown>;
  summary: string;
}

export type AgentEvent =
  | { type: "step_started"; step: number }
  | { type: "text_delta"; delta: string }
  | {
      type: "tool_call_requested";
      call_id: string;
      tool_name: string;
      risk: ToolRisk;
      arguments: Record<string, unknown>;
    }
  | { type: "approval_required"; request: ApprovalRequest }
  | { type: "tool_started"; call_id: string; tool_name: string }
  | {
      type: "tool_completed";
      call_id: string;
      tool_name: string;
      is_error: boolean;
      output_preview: string;
      modified_path: string | null;
    }
  | { type: "control_state_changed"; state: ControlStateLabel }
  | {
      type: "turn_completed";
      steps: number;
      final_text: string;
      modified_files: string[];
    }
  | { type: "error"; message: string };

export interface RunSummary {
  run_id: string;
  backend: "git_hidden_ref" | "local_object_store" | string;
  git_ref: string | null;
  created_at_epoch_ms: number;
  file_count: number;
  files: string[];
}

export interface FileDiff {
  rel_path: string;
  status: "modified" | "created" | "deleted" | "unchanged";
  additions: number;
  deletions: number;
  unified_diff: string;
  is_binary: boolean;
}

export interface RunDiff {
  run_id: string;
  backend: string;
  git_ref: string | null;
  total_additions: number;
  total_deletions: number;
  files: FileDiff[];
}

export interface UndoResult {
  rel_path: string;
  action: "restored_bytes" | "deleted_new_file" | "already_missing";
}

export interface ToolTimelineItem {
  callId: string;
  toolName: string;
  risk: ToolRisk;
  arguments: Record<string, unknown>;
  status: "pending_approval" | "running" | "completed" | "error";
  outputPreview?: string;
  modifiedPath?: string | null;
}

export interface ChatTimelineEntry {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  runId?: string;
  tools: ToolTimelineItem[];
  modifiedFiles?: string[];
  error?: string;
  isStreaming?: boolean;
  timestamp: number;
}
