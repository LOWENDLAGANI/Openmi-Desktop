import { contextBridge, ipcRenderer } from 'electron';
import type { McpServerStatus } from './agent/mcp';
import type {
  AgentEvent,
  ByokProviderId,
  CheckpointRecord,
  CloudCredits,
  CloudModelsResponse,
  CloudProviderInfo,
  OpenmiConfig,
  PermissionMode,
  SessionRecord,
  SessionSummary,
  WorkspaceInfo,
} from './agent/types';
import type { VersionGateResult } from './cloud';

export interface CloudAuthState {
  signedIn: boolean;
  email: string | null;
  userId: string | null;
}

export interface CloudAuthUpdateEvent {
  ok: boolean;
  signedIn?: boolean;
  email?: string | null;
  userId?: string | null;
  error?: string;
}

export interface OpenmiBridge {
  // Window & App
  windowMinimize: () => Promise<void>;
  windowMaximize: () => Promise<boolean>;
  windowClose: () => Promise<void>;
  getAppVersion: () => Promise<string>;
  openExternal: (url: string) => Promise<void>;

  // Workspace & PathGuard
  pickWorkspace: () => Promise<WorkspaceInfo | null>;
  openWorkspace: (path: string, permissionMode?: PermissionMode) => Promise<WorkspaceInfo>;
  getWorkspace: () => Promise<WorkspaceInfo | null>;
  setPermissionMode: (mode: PermissionMode) => Promise<WorkspaceInfo | null>;

  // Agent Turns & Approvals
  startTurn: (params: {
    sessionId: string;
    prompt: string;
    model?: string;
    source?: 'cloud' | 'byok';
    providerId?: ByokProviderId;
  }) => Promise<{ turnId: string }>;
  pauseTurn: (sessionId: string) => Promise<boolean>;
  resumeTurn: (sessionId: string, instruction?: string) => Promise<boolean>;
  cancelTurn: (sessionId: string) => Promise<boolean>;
  respondApproval: (requestId: string, decision: 'approve' | 'reject') => Promise<boolean>;

  // Checkpoints (/undo)
  listCheckpoints: (sessionId: string) => Promise<CheckpointRecord[]>;
  undoCheckpoint: (sessionId: string, checkpointId: string) => Promise<{ restoredFiles: string[] }>;

  // Local JSONL Sessions
  createSession: (workspacePath: string, title?: string) => Promise<SessionSummary>;
  listSessions: () => Promise<SessionSummary[]>;
  loadSession: (sessionId: string) => Promise<SessionRecord | null>;
  deleteSession: (sessionId: string) => Promise<boolean>;

  // Config (~/.openmi/config.toml) & MCP Runtime
  getConfig: () => Promise<OpenmiConfig>;
  saveConfig: (config: OpenmiConfig) => Promise<OpenmiConfig>;
  mcpGetStatus: () => Promise<McpServerStatus[]>;
  mcpSync: () => Promise<McpServerStatus[]>;

  // Openmi Cloud
  getCloudState: () => Promise<CloudAuthState>;
  cloudStartOAuth: (provider: 'google' | 'github') => Promise<{ started: boolean }>;
  cloudSignInEmail: (email: string, password: string) => Promise<CloudAuthState>;
  cloudSignUpEmail: (
    email: string,
    password: string
  ) => Promise<{ signedIn: boolean; needsVerification: boolean; email: string }>;
  cloudQuickLogin: (code: string) => Promise<CloudAuthState>;
  cloudSignOut: () => Promise<{ signedIn: boolean }>;
  cloudGetCredits: () => Promise<CloudCredits | null>;
  cloudGetModels: () => Promise<CloudModelsResponse>;
  cloudListProviders: () => Promise<CloudProviderInfo[]>;
  cloudAddProvider: (input: {
    preset: string;
    name: string;
    baseUrl: string;
    apiKey: string;
    models: string[];
  }) => Promise<void>;
  cloudDeleteProvider: (providerId: string) => Promise<void>;
  cloudCheckVersion: () => Promise<VersionGateResult>;

  // Streaming Events
  onAgentEvent: (listener: (event: AgentEvent) => void) => () => void;
  onCloudAuthUpdated: (listener: (event: CloudAuthUpdateEvent) => void) => () => void;
}

const api: OpenmiBridge = {
  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowMaximize: () => ipcRenderer.invoke('window:maximize'),
  windowClose: () => ipcRenderer.invoke('window:close'),
  getAppVersion: () => ipcRenderer.invoke('app:version'),
  openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),

  pickWorkspace: () => ipcRenderer.invoke('workspace/pick'),
  openWorkspace: (path, permissionMode) =>
    ipcRenderer.invoke('workspace/open', { path, permissionMode }),
  getWorkspace: () => ipcRenderer.invoke('workspace/get'),
  setPermissionMode: (mode) => ipcRenderer.invoke('workspace/setPermissionMode', mode),

  startTurn: (params) => ipcRenderer.invoke('turn/start', params),
  pauseTurn: (sessionId) => ipcRenderer.invoke('turn/pause', { sessionId }),
  resumeTurn: (sessionId, instruction) =>
    ipcRenderer.invoke('turn/resume', { sessionId, instruction }),
  cancelTurn: (sessionId) => ipcRenderer.invoke('turn/cancel', { sessionId }),
  respondApproval: (requestId, decision) =>
    ipcRenderer.invoke('approval/respond', { requestId, decision }),

  listCheckpoints: (sessionId) => ipcRenderer.invoke('checkpoint/list', { sessionId }),
  undoCheckpoint: (sessionId, checkpointId) =>
    ipcRenderer.invoke('checkpoint/undo', { sessionId, checkpointId }),

  createSession: (workspacePath, title) =>
    ipcRenderer.invoke('session/create', { workspacePath, title }),
  listSessions: () => ipcRenderer.invoke('session/list'),
  loadSession: (sessionId) => ipcRenderer.invoke('session/load', sessionId),
  deleteSession: (sessionId) => ipcRenderer.invoke('session/delete', sessionId),

  getConfig: () => ipcRenderer.invoke('config/get'),
  saveConfig: (config) => ipcRenderer.invoke('config/save', config),
  mcpGetStatus: () => ipcRenderer.invoke('mcp/status'),
  mcpSync: () => ipcRenderer.invoke('mcp/sync'),

  getCloudState: () => ipcRenderer.invoke('cloud/getState'),
  cloudStartOAuth: (provider) => ipcRenderer.invoke('cloud/startOAuth', provider),
  cloudSignInEmail: (email, password) =>
    ipcRenderer.invoke('cloud/signInEmail', { email, password }),
  cloudSignUpEmail: (email, password) =>
    ipcRenderer.invoke('cloud/signUpEmail', { email, password }),
  cloudQuickLogin: (code) => ipcRenderer.invoke('cloud/quickLogin', code),
  cloudSignOut: () => ipcRenderer.invoke('cloud/signOut'),
  cloudGetCredits: () => ipcRenderer.invoke('cloud/credits'),
  cloudGetModels: () => ipcRenderer.invoke('cloud/models'),
  cloudListProviders: () => ipcRenderer.invoke('cloud/providers/list'),
  cloudAddProvider: (input) => ipcRenderer.invoke('cloud/providers/add', input),
  cloudDeleteProvider: (providerId) => ipcRenderer.invoke('cloud/providers/delete', providerId),
  cloudCheckVersion: () => ipcRenderer.invoke('cloud/checkVersion'),

  onAgentEvent: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: AgentEvent) => listener(payload);
    ipcRenderer.on('openmi:event', wrapped);
    return () => {
      ipcRenderer.removeListener('openmi:event', wrapped);
    };
  },

  onCloudAuthUpdated: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: CloudAuthUpdateEvent) =>
      listener(payload);
    ipcRenderer.on('openmi:cloud-auth-updated', wrapped);
    return () => {
      ipcRenderer.removeListener('openmi:cloud-auth-updated', wrapped);
    };
  },
};

contextBridge.exposeInMainWorld('openmi', api);
