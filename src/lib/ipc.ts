import { Channel, invoke } from "@tauri-apps/api/core";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export interface AuthSessionView {
  signed_in: boolean;
  user_id: string | null;
  email: string | null;
  api_base_url: string;
  expires_at: number;
}

export interface DeviceStartResponse {
  device_code: string;
  user_code: string;
  verify_url: string;
  expires_in: number;
  interval: number;
}

export interface DevicePollView {
  status: string;
  session: AuthSessionView | null;
}

export interface ModelInfo {
  id: string;
  label: string;
  context_window: number;
  credit_cost: number;
  token_multiplier: number;
  paid_only: boolean;
  ultra_only: boolean;
  display_name?: string | null;
  description?: string | null;
  is_byok: boolean;
  provider_name?: string | null;
  supports_vision?: boolean;
  requires_data_consent?: boolean;
  data_consent_accepted?: boolean;
}

export interface SessionSummary {
  id: string;
  model: string;
  cwd: string;
  updated_at: number;
  message_count: number;
  preview: string;
}

export interface SavedMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
}

export interface SavedSession {
  id: string;
  model: string;
  cwd: string;
  updated_at: number;
  messages: SavedMessage[];
}

export interface CheckpointSummary {
  count: number;
  latest_files: string[];
  diff: string;
}

export interface DetectedShell {
  id: string;
  label: string;
  program: string;
  args: string[];
}

export interface WorkspaceInfo {
  root: string;
  name: string;
  trusted: boolean;
  has_openmi_md: boolean;
  has_agents_md: boolean;
}

export interface DirEntryItem {
  name: string;
  rel_path: string;
  is_dir: boolean;
  size: number;
  modified_ms: number;
}

export interface SkillFileItem {
  name: string;
  path: string;
  scope: string;
}

export interface RuntimeConfig {
  captcha_enabled: boolean;
  adblock_guard_enabled: boolean;
  min_desktop_version: string;
  desktop_force_update: boolean;
}

export type DesktopStreamPacket =
  | { kind: "agent"; event: Record<string, unknown> }
  | { kind: "approval_request"; request: { call_id: string; tool_name: string; summary: string } }
  | {
      kind: "ask_user_request";
      request: { call_id: string; question: string; options: string[]; allow_custom: boolean };
    };

export const ipc = {
  // Auth
  authGetSession: () => invoke<AuthSessionView>("auth_get_session"),
  authImportCli: () => invoke<AuthSessionView>("auth_import_cli"),
  authLogout: () => invoke<void>("auth_logout"),
  authRefresh: () => invoke<AuthSessionView>("auth_refresh"),
  authDeviceStart: (openBrowser = true) =>
    invoke<DeviceStartResponse>("auth_device_start", { openBrowser }),
  authDevicePoll: (deviceCode: string) =>
    invoke<DevicePollView>("auth_device_poll", { deviceCode }),
  authEmailLogin: (email: string, password: string) =>
    invoke<AuthSessionView>("auth_email_login", { email, password }),
  authEmailSignup: (email: string, password: string) =>
    invoke<{ confirmed: boolean; session?: AuthSessionView; message?: string }>(
      "auth_email_signup",
      { email, password },
    ),
  authOauthPkceStart: (provider: "google" | "github") =>
    invoke<AuthSessionView>("auth_oauth_pkce_start", { provider }),
  authBindAccount: (email: string, password: string) =>
    invoke<AuthSessionView>("auth_bind_account", { email, password }),

  // Agent & Checkpoints
  agentSendMessage: (
    input: {
      prompt: string;
      model?: string;
      permission_mode?: string;
      plan_mode?: boolean;
      reasoning_effort?: string;
      attachments?: { mime_type: string; data_base64: string }[];
    },
    onPacket: (packet: DesktopStreamPacket) => void,
  ) => {
    const channel = new Channel<DesktopStreamPacket>();
    channel.onmessage = onPacket;
    return invoke<void>("agent_send_message", { input, onEvent: channel });
  },
  agentCancelTurn: () => invoke<void>("agent_cancel_turn"),
  agentRespondApproval: (callId: string, decision: "approve" | "approve_always" | "deny") =>
    invoke<void>("agent_respond_approval", { callId, decision }),
  agentRespondAskUser: (callId: string, answer: string | null) =>
    invoke<void>("agent_respond_ask_user", { callId, answer }),
  agentListModels: () => invoke<ModelInfo[]>("agent_list_models"),
  agentNewChat: () => invoke<string>("agent_new_chat"),
  agentListSessions: (limit = 30) => invoke<SessionSummary[]>("agent_list_sessions", { limit }),
  agentLoadSession: (sessionId: string) =>
    invoke<SavedSession>("agent_load_session", { sessionId }),
  agentDeleteSession: (sessionId: string) =>
    invoke<void>("agent_delete_session", { sessionId }),
  checkpointStatus: () => invoke<CheckpointSummary>("checkpoint_status"),
  checkpointUndo: () => invoke<number>("checkpoint_undo"),

  // Terminal
  terminalDetectShells: () => invoke<DetectedShell[]>("terminal_detect_shells"),
  terminalCreate: (shellId?: string, cols?: number, rows?: number) =>
    invoke<string>("terminal_create", { shellId, cols, rows }),
  terminalWrite: (tabId: string, data: string) =>
    invoke<void>("terminal_write", { tabId, data }),
  terminalResize: (tabId: string, cols: number, rows: number) =>
    invoke<void>("terminal_resize", { tabId, cols, rows }),
  terminalClose: (tabId: string) => invoke<void>("terminal_close", { tabId }),

  // Workspace, ZIP, MCP, Skills
  workspaceGetInfo: () => invoke<WorkspaceInfo>("workspace_get_info"),
  workspaceSetRoot: (path: string) => invoke<WorkspaceInfo>("workspace_set_root", { path }),
  workspaceTrustCurrent: () => invoke<boolean>("workspace_trust_current"),
  workspaceListDir: (relPath?: string) =>
    invoke<DirEntryItem[]>("workspace_list_dir", { relPath }),
  workspaceSearchFiles: (query: string, limit = 80) =>
    invoke<string[]>("workspace_search_files", { query, limit }),
  workspaceReadFile: (relPath: string) => invoke<string>("workspace_read_file", { relPath }),
  workspaceWriteFile: (relPath: string, content: string) =>
    invoke<void>("workspace_write_file", { relPath, content }),
  workspaceCreateEntry: (relPath: string, isDir: boolean) =>
    invoke<void>("workspace_create_entry", { relPath, isDir }),
  workspaceRenameEntry: (fromRel: string, toRel: string) =>
    invoke<void>("workspace_rename_entry", { fromRel, toRel }),
  workspaceDeleteEntry: (relPath: string) =>
    invoke<void>("workspace_delete_entry", { relPath }),
  workspaceRevealInExplorer: (relPath?: string) =>
    invoke<void>("workspace_reveal_in_explorer", { relPath }),
  workspaceBackupZip: (destZipPath: string) =>
    invoke<number>("workspace_backup_zip", { destZipPath }),
  workspaceRestoreZip: (srcZipPath: string) =>
    invoke<number>("workspace_restore_zip", { srcZipPath }),
  mcpGetConfig: () =>
    invoke<{ global_path: string; project_path: string; global_json: string; project_json: string }>(
      "mcp_get_config",
    ),
  mcpSaveConfig: (scope: "global" | "project", jsonContent: string) =>
    invoke<void>("mcp_save_config", { scope, jsonContent }),
  skillsList: () => invoke<SkillFileItem[]>("skills_list"),

  // Openmi Cloud
  cloudGetConfig: () => invoke<RuntimeConfig>("cloud_get_config"),
  cloudFunctionCall: <T = Record<string, unknown>>(
    functionPath: string,
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" = "GET",
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ) =>
    invoke<T>("cloud_function_call", {
      functionPath,
      method,
      body: body ?? null,
      extraHeaders: extraHeaders ?? null,
    }),
  cloudRestCall: <T = unknown>(
    restPath: string,
    method: "GET" | "POST" | "PATCH" | "DELETE" = "GET",
    body?: unknown,
  ) => invoke<T>("cloud_rest_call", { restPath, method, body: body ?? null }),
  cloudByokProbeModels: (baseUrl: string, apiKey: string) =>
    invoke<string[]>("cloud_byok_probe_models", { baseUrl, apiKey }),
  cloudSubmitPaymentProof: (payload: {
    referenceCode: string;
    planId: string;
    fileName: string;
    mimeType: string;
    dataBase64: string;
    note?: string;
  }) => invoke<Record<string, unknown>>("cloud_submit_payment_proof", payload),
  cloudFetchExchangeRates: () =>
    invoke<{ rates?: Record<string, number> }>("cloud_fetch_exchange_rates"),
  cloudAcceptModelDataConsent: (modelId: string) =>
    invoke<{ ok?: boolean; model_id?: string; data_consent_accepted?: boolean }>(
      "cloud_function_call",
      {
        functionPath: "models",
        method: "POST",
        body: { action: "accept_data_consent", model_id: modelId },
        extraHeaders: null,
      },
    ),
  cloudOpenExternal: (url: string) => invoke<void>("cloud_open_external", { url }),
};
