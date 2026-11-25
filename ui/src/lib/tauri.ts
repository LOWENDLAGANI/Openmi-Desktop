import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import type {
  AgentEvent,
  AiModel,
  ControlStateLabel,
  CreditStatus,
  LocalSettings,
  PermissionMode,
  ProjectInfo,
  RunDiff,
  RunSummary,
  UndoResult,
} from "../types";

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

export function encodeUtf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function decodeBase64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export const EVENT_AGENT = "openmi://agent-event";
export const EVENT_PTY_OUTPUT = "openmi://pty-output";
export const EVENT_CONTROL_STATE = "openmi://control-state";
export const EVENT_RUN_CHECKPOINT_READY = "openmi://run-checkpoint-ready";

export const DEFAULT_FALLBACK_MODELS: AiModel[] = [
  {
    id: "deepseek-chat",
    display_name: "DeepSeek V3",
    provider: "deepseek",
    credit_cost: 3,
    supports_tools: true,
    context_window: 128000,
    sort_order: 10,
    description: "Fast general coding model routed via DeepSeek API.",
  },
  {
    id: "deepseek-reasoner",
    display_name: "DeepSeek R1",
    provider: "deepseek",
    credit_cost: 3,
    supports_tools: true,
    context_window: 128000,
    sort_order: 20,
    description: "Deep reasoning coding model routed via DeepSeek API.",
  },
  {
    id: "claude-sonnet-4",
    display_name: "Claude Sonnet 4",
    provider: "openrouter",
    credit_cost: 3,
    supports_tools: true,
    context_window: 200000,
    sort_order: 40,
    description: "High-precision coding model routed via OpenRouter.",
  },
  {
    id: "gpt-4.1",
    display_name: "GPT-4.1",
    provider: "openrouter",
    credit_cost: 3,
    supports_tools: true,
    context_window: 128000,
    sort_order: 50,
    description: "Frontier coding model routed via OpenRouter.",
  },
];

export async function pickProjectFolder(): Promise<string | null> {
  if (!isTauriRuntime()) {
    return "C:\\Users\\Dev\\Projects\\openmi-sample";
  }
  const selected = await openDialog({
    directory: true,
    multiple: false,
    title: "Select Project Folder",
  });
  return typeof selected === "string" ? selected : null;
}

export async function getSettings(): Promise<LocalSettings> {
  if (!isTauriRuntime()) {
    return {
      last_project_root: "C:\\Users\\Dev\\Projects\\openmi-sample",
      full_access_acknowledged: false,
      project_modes: {},
    };
  }
  return invoke<LocalSettings>("get_settings");
}

export async function acknowledgeFullAccess(): Promise<LocalSettings> {
  if (!isTauriRuntime()) {
    return {
      last_project_root: null,
      full_access_acknowledged: true,
      project_modes: {},
    };
  }
  return invoke<LocalSettings>("acknowledge_full_access");
}

export async function openProject(path: string): Promise<ProjectInfo> {
  if (!isTauriRuntime()) {
    const parts = path.split(/[/\\]/).filter(Boolean);
    return {
      root: path,
      name: parts[parts.length - 1] ?? path,
      is_git: true,
      shell: "pwsh.exe",
      permission_mode: "ask",
      control_state: "AGENT_CONTROL",
    };
  }
  return invoke<ProjectInfo>("open_project", { path });
}

export async function setPermissionMode(mode: PermissionMode): Promise<PermissionMode> {
  if (!isTauriRuntime()) return mode;
  return invoke<PermissionMode>("set_permission_mode", { mode });
}

export async function newChat(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("new_chat");
}

export async function fetchModels(
  supabaseUrl: string,
  supabaseAnonKey: string,
  supabaseJwt: string,
): Promise<AiModel[]> {
  if (!isTauriRuntime() || !supabaseUrl || !supabaseJwt) {
    return DEFAULT_FALLBACK_MODELS;
  }
  return invoke<AiModel[]>("fetch_models", {
    supabaseUrl,
    supabaseAnonKey,
    supabaseJwt,
  });
}

export async function fetchCreditStatus(
  supabaseUrl: string,
  supabaseAnonKey: string,
  supabaseJwt: string,
): Promise<CreditStatus> {
  if (!isTauriRuntime() || !supabaseUrl || !supabaseJwt) {
    const nextGrant = new Date(Date.now() + 42 * 60 * 1000).toISOString();
    return {
      user_id: "preview-user",
      tier: "free",
      credit_balance: 6,
      daily_allowance: 6,
      daily_granted: 3,
      granted_now: 0,
      next_grant_at: nextGrant,
      server_time: new Date().toISOString(),
      turn_cost: 3,
    };
  }
  return invoke<CreditStatus>("fetch_credit_status", {
    supabaseUrl,
    supabaseAnonKey,
    supabaseJwt,
  });
}

export async function sendTurn(params: {
  prompt: string;
  model: string;
  supabaseUrl: string;
  supabaseJwt: string;
}): Promise<{ run_id: string }> {
  return invoke<{ run_id: string }>("send_turn", params);
}

export async function cancelTurn(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("cancel_turn");
}

export async function resolveApproval(
  callId: string,
  approved: boolean,
  reason?: string,
): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("resolve_approval", { callId, approved, reason: reason ?? null });
}

export async function terminalTakeOver(): Promise<ControlStateLabel> {
  if (!isTauriRuntime()) return "USER_CONTROL";
  return invoke<ControlStateLabel>("terminal_take_over");
}

export async function terminalReturnToAi(): Promise<string> {
  if (!isTauriRuntime()) return "";
  return invoke<string>("terminal_return_to_ai");
}

export async function terminalWriteInput(text: string): Promise<ControlStateLabel> {
  if (!isTauriRuntime()) return "USER_CONTROL";
  return invoke<ControlStateLabel>("terminal_write_input", {
    dataBase64: encodeUtf8ToBase64(text),
  });
}

export async function terminalResize(cols: number, rows: number): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke("terminal_resize", { cols, rows });
}

export async function listCheckpointRuns(): Promise<RunSummary[]> {
  if (!isTauriRuntime()) return [];
  return invoke<RunSummary[]>("list_checkpoint_runs");
}

export async function getRunDiff(runId: string): Promise<RunDiff> {
  return invoke<RunDiff>("get_run_diff", { runId });
}

export async function undoCheckpointFile(
  runId: string,
  relPath: string,
): Promise<UndoResult> {
  return invoke<UndoResult>("undo_checkpoint_file", { runId, relPath });
}

export async function undoCheckpointRun(runId: string): Promise<UndoResult[]> {
  return invoke<UndoResult[]>("undo_checkpoint_run", { runId });
}

export async function subscribeAgentEvents(
  handler: (event: AgentEvent) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<AgentEvent>(EVENT_AGENT, (ev) => handler(ev.payload));
}

export async function subscribePtyOutput(
  handler: (bytes: Uint8Array) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<string>(EVENT_PTY_OUTPUT, (ev) =>
    handler(decodeBase64ToBytes(ev.payload)),
  );
}

export async function subscribeControlState(
  handler: (state: ControlStateLabel) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<ControlStateLabel>(EVENT_CONTROL_STATE, (ev) =>
    handler(ev.payload),
  );
}

export async function subscribeCheckpointReady(
  handler: (payload: { run_id: string; modified_count: number }) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<{ run_id: string; modified_count: number }>(
    EVENT_RUN_CHECKPOINT_READY,
    (ev) => handler(ev.payload),
  );
}
