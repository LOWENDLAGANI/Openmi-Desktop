import { contextBridge, ipcRenderer } from 'electron';
import type { McpServerStatus } from './agent/mcp';
import type {
  AgentEvent,
  ApprovalRequestEvent,
  ByokProviderId,
  CatalogProvider,
  CheckpointRecord,
  CloudCredits,
  CloudModelsResponse,
  CloudProviderInfo,
  ComputerUseActionEvent,
  ComputerUseConfig,
  ComputerUseStatus,
  OpenmiConfig,
  PermissionMode,
  ReasoningEffort,
  RemoteControlConfig,
  SessionRecord,
  SessionSummary,
  WorkspaceInfo,
} from './agent/types';
import type { VersionGateResult } from './cloud';
import type { RemotePairingPayload, RemoteStatus } from './remote/types';
import type { UpdaterState } from './updater';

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
    reasoningEffort?: ReasoningEffort;
  }) => Promise<{ turnId: string }>;
  pauseTurn: (sessionId: string) => Promise<boolean>;
  resumeTurn: (sessionId: string, instruction?: string) => Promise<boolean>;
  cancelTurn: (sessionId?: string) => Promise<boolean>;
  getActiveTurn: () => Promise<{ sessionId: string; turnId: string; paused: boolean } | null>;
  respondApproval: (requestId: string, decision: 'approve' | 'reject', answer?: string) => Promise<boolean>;
  getPendingApprovals: () => Promise<ApprovalRequestEvent[]>;
  catalogGetProviders: (forceRefresh?: boolean) => Promise<CatalogProvider[]>;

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

  // Remote Control (Openmi Android Companion)
  remoteGetStatus: () => Promise<RemoteStatus>;
  remoteStart: () => Promise<RemoteStatus>;
  remoteStop: () => Promise<RemoteStatus>;
  remoteCreatePairing: () => Promise<RemotePairingPayload>;
  remoteRotateSecret: () => Promise<RemoteStatus>;
  remoteUpdateConfig: (patch: Partial<RemoteControlConfig>) => Promise<RemoteStatus>;

  // In-App GitHub Release Updater
  updaterGetState: () => Promise<UpdaterState>;
  updaterCheck: () => Promise<UpdaterState>;
  updaterInstall: () => Promise<UpdaterState>;

  // Computer-Use Harness
  computerUseGetStatus: () => Promise<ComputerUseStatus>;
  computerUseUpdateConfig: (patch: Partial<ComputerUseConfig>) => Promise<ComputerUseStatus>;
  computerUseEmergencyStop: () => Promise<ComputerUseStatus>;

  // Usage Analytics (respects telemetryEnabled opt-out)
  trackEvent: (
    event: string,
    data?: {
      feature?: string;
      outcome?: string;
      modelId?: string;
      modelTier?: string;
      modelSource?: string;
      byokProvider?: string;
      props?: Record<string, string | number | boolean>;
    }
  ) => Promise<void>;

  // Streaming Events
  onAgentEvent: (listener: (event: AgentEvent) => void) => () => void;
  onCloudAuthUpdated: (listener: (event: CloudAuthUpdateEvent) => void) => () => void;
  onRemoteStatusChanged: (listener: (status: RemoteStatus) => void) => () => void;
  onRemoteStateChanged: (listener: () => void) => () => void;
  onUpdaterStateChanged: (listener: (state: UpdaterState) => void) => () => void;
  onComputerUseAction: (listener: (event: ComputerUseActionEvent) => void) => () => void;
  onComputerUseStatusChanged: (listener: (status: ComputerUseStatus) => void) => () => void;
  onWorkspaceChanged: (listener: (workspace: WorkspaceInfo) => void) => () => void;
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
  getActiveTurn: () => ipcRenderer.invoke('turn/active'),
  respondApproval: (requestId, decision, answer) =>
    ipcRenderer.invoke('approval/respond', { requestId, decision, answer }),
  getPendingApprovals: () => ipcRenderer.invoke('approval/pending'),
  catalogGetProviders: (forceRefresh) => ipcRenderer.invoke('catalog/providers', forceRefresh),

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

  remoteGetStatus: () => ipcRenderer.invoke('remote/getStatus'),
  remoteStart: () => ipcRenderer.invoke('remote/start'),
  remoteStop: () => ipcRenderer.invoke('remote/stop'),
  remoteCreatePairing: () => ipcRenderer.invoke('remote/pair'),
  remoteRotateSecret: () => ipcRenderer.invoke('remote/rotateSecret'),
  remoteUpdateConfig: (patch) => ipcRenderer.invoke('remote/updateConfig', patch),

  updaterGetState: () => ipcRenderer.invoke('updater/getState'),
  updaterCheck: () => ipcRenderer.invoke('updater/check'),
  updaterInstall: () => ipcRenderer.invoke('updater/install'),

  computerUseGetStatus: () => ipcRenderer.invoke('computerUse/getStatus'),
  computerUseUpdateConfig: (patch) => ipcRenderer.invoke('computerUse/updateConfig', patch),
  computerUseEmergencyStop: () => ipcRenderer.invoke('computerUse/emergencyStop'),

  trackEvent: (event, data) => ipcRenderer.invoke('telemetry/track', { event, data }),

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

  onRemoteStatusChanged: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: RemoteStatus) => listener(payload);
    ipcRenderer.on('openmi:remote-status', wrapped);
    return () => {
      ipcRenderer.removeListener('openmi:remote-status', wrapped);
    };
  },

  onRemoteStateChanged: (listener) => {
    const wrapped = () => listener();
    ipcRenderer.on('openmi:remote-state-changed', wrapped);
    return () => {
      ipcRenderer.removeListener('openmi:remote-state-changed', wrapped);
    };
  },

  onUpdaterStateChanged: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: UpdaterState) => listener(payload);
    ipcRenderer.on('openmi:updater-state', wrapped);
    return () => {
      ipcRenderer.removeListener('openmi:updater-state', wrapped);
    };
  },

  onComputerUseAction: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: ComputerUseActionEvent) =>
      listener(payload);
    ipcRenderer.on('openmi:computer-use-action', wrapped);
    return () => {
      ipcRenderer.removeListener('openmi:computer-use-action', wrapped);
    };
  },

  onComputerUseStatusChanged: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: ComputerUseStatus) =>
      listener(payload);
    ipcRenderer.on('openmi:computer-use-status', wrapped);
    return () => {
      ipcRenderer.removeListener('openmi:computer-use-status', wrapped);
    };
  },

  onWorkspaceChanged: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: WorkspaceInfo) => listener(payload);
    ipcRenderer.on('openmi:workspace-changed', wrapped);
    return () => {
      ipcRenderer.removeListener('openmi:workspace-changed', wrapped);
    };
  },
};

contextBridge.exposeInMainWorld('openmi', api);
