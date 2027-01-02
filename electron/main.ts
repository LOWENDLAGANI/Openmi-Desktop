import path from 'node:path';
import fs from 'node:fs';
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { CheckpointManager } from './agent/checkpoints';
import { OpenmiAgentEngine } from './agent/engine';
import { McpManager } from './agent/mcp';
import { ModelCatalogService } from './agent/modelCatalog';
import type {
  AgentEvent,
  ByokProviderId,
  ComputerUseConfig,
  OpenmiConfig,
  PermissionMode,
  ReasoningEffort,
  RemoteControlConfig,
} from './agent/types';
import { OPENMI_APP_VERSION, OpenmiCloudClient } from './cloud';
import { ConfigStore } from './config';
import { sanitizeDesktopErrorMessage } from './errorMessages';
import { RemoteControlServer } from './remote/server';
import { SessionStore } from './sessions';
import { DesktopTelemetry, type DesktopTrackPayload } from './telemetry';
import { OpenmiDesktopUpdater } from './updater';

let mainWindow: BrowserWindow | null = null;
let configStore: ConfigStore;
let cloudClient: OpenmiCloudClient;
let sessionStore: SessionStore;
let checkpoints: CheckpointManager;
let mcpManager: McpManager;
let agentEngine: OpenmiAgentEngine;
let remoteServer: RemoteControlServer;
let desktopUpdater: OpenmiDesktopUpdater;
let telemetry: DesktopTelemetry;

// Register openmi:// custom URL protocol for Google & GitHub OAuth PKCE callbacks
if (process.defaultApp && process.argv.length >= 2) {
  app.setAsDefaultProtocolClient('openmi', process.execPath, [path.resolve(process.argv[1])]);
} else {
  app.setAsDefaultProtocolClient('openmi');
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

function findDeepLinkInArgv(argv: string[]): string | null {
  for (const arg of argv) {
    if (typeof arg === 'string' && arg.startsWith('openmi://')) {
      return arg;
    }
  }
  return null;
}

async function processDeepLink(url: string): Promise<void> {
  if (!url.startsWith('openmi://auth-callback')) return;
  try {
    const session = await cloudClient.handleOAuthCallback(url);
    telemetry?.track('login_done', { props: { method: 'oauth' } });
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('openmi:cloud-auth-updated', {
        ok: true,
        signedIn: true,
        email: session.email ?? null,
        userId: session.userId ?? null,
      });
    }
  } catch (err) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('openmi:cloud-auth-updated', {
        ok: false,
        error: err instanceof Error ? sanitizeDesktopErrorMessage(err.message) : 'OAuth sign-in failed',
      });
    }
  }
}

function getLaunchWorkspaceArg(argv: string[] = process.argv): string | null {
  const args = argv.slice(app.isPackaged ? 1 : 2);
  for (const arg of args) {
    if (!arg || arg.startsWith('-') || arg.startsWith('openmi://')) continue;
    const resolved = path.resolve(arg);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      return resolved;
    }
  }
  return null;
}

function createWindow(): void {
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, 'icon.png')
    : path.join(__dirname, '..', 'build', 'icon.png');

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#09090B',
    title: 'Openmi Desktop',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    titleBarStyle: 'hidden',
    titleBarOverlay: false,
    frame: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  mainWindow.on('focus', () => telemetry?.setWindowActive(true));
  mainWindow.on('blur', () => telemetry?.setWindowActive(false));
  mainWindow.on('minimize', () => telemetry?.setWindowActive(false));
  mainWindow.on('restore', () => telemetry?.setWindowActive(true));
  mainWindow.on('closed', () => {
    telemetry?.setWindowActive(false);
    mainWindow = null;
  });
}

function broadcastAgentEvent(event: AgentEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('openmi:event', event);
  }
  remoteServer?.handleAgentEvent(event);
  telemetry?.handleAgentEvent(event);
}

function registerIpcHandlers(): void {
  // --- Window controls ---
  ipcMain.handle('window:minimize', () => mainWindow?.minimize());
  ipcMain.handle('window:maximize', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
      return false;
    }
    mainWindow.maximize();
    return true;
  });
  ipcMain.handle('window:close', () => mainWindow?.close());
  ipcMain.handle('app:version', () => OPENMI_APP_VERSION);
  ipcMain.handle('app:openExternal', (_e, url: string) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
      if (/openmi\.space\/pay/i.test(url)) {
        telemetry?.track('quota_action', { feature: 'upgrade_click' });
      } else if (/openmi\.space\/refill/i.test(url)) {
        telemetry?.track('quota_action', { feature: 'refill_click' });
      } else if (/openmi\.space\/provider/i.test(url)) {
        telemetry?.track('quota_action', { feature: 'switch_to_byok' });
      }
      return shell.openExternal(url);
    }
    return undefined;
  });

  // --- Workspace & PathGuard ---
  ipcMain.handle('workspace/pick', async () => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Project Workspace',
      properties: ['openDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    telemetry?.trackFeatureOnce('workspace_open');
    return agentEngine.openWorkspace(res.filePaths[0]);
  });

  ipcMain.handle(
    'workspace/open',
    (_e, params: { path: string; permissionMode?: PermissionMode }) => {
      telemetry?.trackFeatureOnce('workspace_open');
      return agentEngine.openWorkspace(params.path, params.permissionMode);
    }
  );

  ipcMain.handle('workspace/get', () => agentEngine.getWorkspace());

  ipcMain.handle('workspace/setPermissionMode', (_e, mode: PermissionMode) => {
    if (mode === 'trusted') telemetry?.trackFeatureOnce('permission_trusted');
    if (mode === 'read-only') telemetry?.trackFeatureOnce('permission_read_only');
    return agentEngine.setPermissionMode(mode);
  });

  // --- Agent Turns & Approvals ---
  ipcMain.handle(
    'turn/start',
    async (
      _e,
      params: {
        sessionId: string;
        prompt: string;
        model?: string;
        source?: 'cloud' | 'byok';
        providerId?: ByokProviderId;
        reasoningEffort?: ReasoningEffort;
      }
    ) => {
      const cfg = configStore.load();
      const source = params.source ?? cfg.activeSource;
      const providerId = params.providerId ?? cfg.activeProvider;
      const model = params.model?.trim() || cfg.activeModel || 'openmi-default';
      const reasoningEffort = params.reasoningEffort ?? cfg.reasoningEffort;
      const res = await agentEngine.startTurn(params);
      telemetry?.trackTurnStarted({
        turnId: res.turnId,
        source,
        providerId,
        model,
        reasoningEffort,
      });
      return res;
    }
  );

  ipcMain.handle('turn/pause', (_e, params: { sessionId: string }) => {
    return agentEngine.pauseTurn(params.sessionId);
  });

  ipcMain.handle('turn/resume', (_e, params: { sessionId: string; instruction?: string }) => {
    return agentEngine.resumeTurn(params.sessionId, params.instruction);
  });

  ipcMain.handle('turn/cancel', (_e, params?: { sessionId?: string }) => {
    return agentEngine.cancelTurn(params?.sessionId);
  });

  ipcMain.handle('turn/active', () => {
    return agentEngine.getActiveTurn();
  });

  ipcMain.handle(
    'approval/respond',
    (_e, params: { requestId: string; decision: 'approve' | 'reject'; answer?: string }) => {
      return agentEngine.respondApproval(params.requestId, params.decision, params.answer);
    }
  );

  ipcMain.handle('approval/pending', () => {
    return agentEngine.getPendingApprovals();
  });

  ipcMain.handle('catalog/providers', (_e, forceRefresh?: boolean) => {
    return agentEngine.getModelCatalog().getProviders(Boolean(forceRefresh));
  });

  // --- Exact-Byte /undo Checkpoints ---
  ipcMain.handle('checkpoint/list', (_e, params: { sessionId: string }) => {
    return agentEngine.listCheckpoints(params.sessionId);
  });

  ipcMain.handle(
    'checkpoint/undo',
    (_e, params: { sessionId: string; checkpointId: string }) => {
      return agentEngine.undoCheckpoint(params.sessionId, params.checkpointId);
    }
  );

  // --- Local JSONL Sessions ---
  ipcMain.handle('session/create', (_e, params: { workspacePath: string; title?: string }) => {
    return sessionStore.createSession(params.workspacePath, params.title);
  });
  ipcMain.handle('session/list', () => sessionStore.listSessions());
  ipcMain.handle('session/load', (_e, sessionId: string) => sessionStore.loadSession(sessionId));
  ipcMain.handle('session/delete', (_e, sessionId: string) => {
    sessionStore.deleteSession(sessionId);
    return true;
  });

  // --- Config (~/.openmi/config.toml) & MCP Runtime ---
  ipcMain.handle('config/get', () => configStore.load());
  ipcMain.handle('config/save', async (_e, config: OpenmiConfig) => {
    const prev = configStore.load();
    const saved = configStore.save(config);
    telemetry?.syncConfigChange(prev, saved);
    void mcpManager.syncServers(saved.mcpServers);
    return saved;
  });

  ipcMain.handle('mcp/status', () => {
    const cfg = configStore.load();
    return mcpManager.getStatuses(cfg.mcpServers);
  });

  ipcMain.handle('mcp/sync', async () => {
    const cfg = configStore.load();
    return mcpManager.syncServers(cfg.mcpServers);
  });

  // --- Openmi Cloud ---
  ipcMain.handle('cloud/getState', async () => {
    const session = await cloudClient.ensureValidSession();
    return {
      signedIn: Boolean(session),
      email: session?.email ?? null,
      userId: session?.userId ?? null,
    };
  });

  ipcMain.handle('cloud/startOAuth', async (_e, provider: 'google' | 'github') => {
    telemetry?.track('signup_start', { props: { method: provider } });
    const authorizeUrl = cloudClient.beginOAuth(provider);
    await shell.openExternal(authorizeUrl);
    return { started: true };
  });

  ipcMain.handle('cloud/signInEmail', async (_e, params: { email: string; password: string }) => {
    const session = await cloudClient.signInWithEmail(params.email, params.password);
    telemetry?.track('login_done', { props: { method: 'email' } });
    return { signedIn: true, email: session.email ?? null, userId: session.userId ?? null };
  });

  ipcMain.handle('cloud/signUpEmail', async (_e, params: { email: string; password: string }) => {
    telemetry?.track('signup_start', { props: { method: 'email' } });
    const res = await cloudClient.signUpWithEmail(params.email, params.password);
    telemetry?.track('signup_done', { props: { method: 'email' } });
    return {
      signedIn: Boolean(res.session),
      needsVerification: res.needsVerification,
      email: res.session?.email ?? params.email,
    };
  });

  ipcMain.handle('cloud/quickLogin', async (_e, code: string) => {
    const session = await cloudClient.signInWithQuickCode(code);
    telemetry?.track('login_done', { props: { method: 'quick_code' } });
    return { signedIn: true, email: session.email ?? null, userId: session.userId ?? null };
  });

  ipcMain.handle('cloud/signOut', async () => {
    await cloudClient.signOut();
    return { signedIn: false };
  });

  ipcMain.handle('cloud/credits', () => cloudClient.getCredits());
  ipcMain.handle('cloud/models', async () => {
    const res = await cloudClient.getModels();
    telemetry?.updateCloudModels(res.models);
    return res;
  });
  ipcMain.handle('cloud/providers/list', () => cloudClient.getCloudProviders());
  ipcMain.handle(
    'cloud/providers/add',
    async (
      _e,
      input: { preset: string; name: string; baseUrl: string; apiKey: string; models: string[] }
    ) => {
      await cloudClient.addCloudProvider(input);
      telemetry?.track('byok_configured', {
        modelSource: 'byok',
        byokProvider: input.preset || 'custom',
        outcome: 'added',
      });
    }
  );
  ipcMain.handle('cloud/providers/delete', async (_e, providerId: string) => {
    await cloudClient.deleteCloudProvider(providerId);
    telemetry?.track('byok_configured', {
      modelSource: 'byok',
      byokProvider: 'custom',
      outcome: 'deleted',
    });
  });
  ipcMain.handle('cloud/checkVersion', () => cloudClient.checkClientVersion());

  // --- Remote Control (Openmi Android Companion) ---
  ipcMain.handle('remote/getStatus', () => remoteServer.getStatus());
  ipcMain.handle('remote/start', async () => {
    const cfg = configStore.load();
    cfg.remote.enabled = true;
    // If bound to localhost with no custom URL, enable Cloudflare Tunnel automatically
    // so Android can reach Desktop from any network instead of getting a broken 127.0.0.1 QR.
    if (
      !cfg.remote.tunnelEnabled &&
      (cfg.remote.bindHost === '127.0.0.1' || cfg.remote.bindHost === 'localhost') &&
      !cfg.remote.customUrl.trim()
    ) {
      cfg.remote.tunnelEnabled = true;
    }
    configStore.save(cfg);
    telemetry?.trackFeatureOnce('remote_control');
    return remoteServer.start();
  });
  ipcMain.handle('remote/stop', async () => {
    const cfg = configStore.load();
    cfg.remote.enabled = false;
    configStore.save(cfg);
    return remoteServer.stop();
  });
  ipcMain.handle('remote/pair', () => {
    telemetry?.trackFeatureOnce('remote_control');
    return remoteServer.createPairing();
  });
  ipcMain.handle('remote/rotateSecret', () => remoteServer.rotateSecret());
  ipcMain.handle('remote/updateConfig', async (_e, patch: Partial<RemoteControlConfig>) => {
    const cfg = configStore.load();
    cfg.remote = {
      ...cfg.remote,
      ...patch,
      port:
        typeof patch.port === 'number' && Number.isInteger(patch.port) && patch.port >= 1024 && patch.port <= 65535
          ? patch.port
          : cfg.remote.port,
    };
    configStore.save(cfg);
    if (cfg.remote.enabled) {
      return remoteServer.start();
    }
    return remoteServer.stop();
  });

  // --- In-App GitHub Release Updater ---
  ipcMain.handle('updater/getState', () => desktopUpdater.getState());
  ipcMain.handle('updater/check', () =>
    desktopUpdater.checkForUpdates({ silent: false })
  );
  ipcMain.handle('updater/install', () => desktopUpdater.downloadAndInstall());

  // --- Computer-Use Harness & Global Kill-Switch ---
  ipcMain.handle('computerUse/getStatus', () => agentEngine.getComputerUseStatus());
  ipcMain.handle('computerUse/updateConfig', (_e, patch: Partial<ComputerUseConfig>) => {
    if (patch.enabled) telemetry?.trackFeatureOnce('computer_use');
    return agentEngine.updateComputerUseConfig(patch);
  });
  ipcMain.handle('computerUse/emergencyStop', () => agentEngine.emergencyStopComputerUse());

  // --- Usage Analytics ---
  ipcMain.handle('telemetry/track', (_e, req: { event: string; data?: DesktopTrackPayload }) => {
    if (req && typeof req.event === 'string') {
      telemetry?.track(req.event, req.data);
    }
  });
}

// Handle Windows/Linux deep-link callbacks & "Open with Openmi" launches when app is already open
app.on('second-instance', (_event, argv) => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
  const deepLink = findDeepLinkInArgv(argv);
  if (deepLink) {
    void processDeepLink(deepLink);
    return;
  }
  const folder = getLaunchWorkspaceArg(argv);
  if (folder && agentEngine) {
    try {
      const ws = agentEngine.openWorkspace(folder);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('openmi:workspace-changed', ws);
      }
    } catch {
      // Ignore
    }
  }
});

// Handle macOS open-url deep-link callbacks
app.on('open-url', (event, url) => {
  event.preventDefault();
  void processDeepLink(url);
});

app.whenReady().then(() => {
  const userDataDir = app.getPath('userData');
  configStore = new ConfigStore(userDataDir);
  cloudClient = new OpenmiCloudClient(configStore);
  telemetry = new DesktopTelemetry(userDataDir, configStore, cloudClient);
  sessionStore = new SessionStore(userDataDir, { secretBox: configStore.secretBox });
  checkpoints = new CheckpointManager(userDataDir);
  mcpManager = new McpManager();
  const modelCatalog = new ModelCatalogService(userDataDir);
  void modelCatalog.getProviders(false).catch(() => {});
  agentEngine = new OpenmiAgentEngine(
    configStore,
    cloudClient,
    sessionStore,
    checkpoints,
    mcpManager,
    broadcastAgentEvent,
    {
      onActionEvent: (event) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('openmi:computer-use-action', event);
        }
      },
      onStatusChanged: (status) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('openmi:computer-use-status', status);
        }
      },
    },
    modelCatalog
  );
  agentEngine.registerComputerUseKillSwitch();

  remoteServer = new RemoteControlServer({
    userDataDir,
    configStore,
    cloudClient,
    sessionStore,
    mcpManager,
    agentEngine,
    onStatusChanged: (status) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('openmi:remote-status', status);
      }
    },
    onDesktopStateChanged: () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('openmi:remote-state-changed');
      }
    },
  });

  desktopUpdater = new OpenmiDesktopUpdater(cloudClient, (state) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('openmi:updater-state', state);
    }
  });

  // Sync configured MCP stdio servers in the background
  const initialCfg = configStore.load();
  if (initialCfg.mcpServers.length > 0) {
    void mcpManager.syncServers(initialCfg.mcpServers);
  }

  // Auto-start Remote Control server if enabled in ~/.openmi/config.toml
  if (initialCfg.remote.enabled) {
    void remoteServer.start().catch(() => undefined);
  }

  // Auto-open workspace if launched via "Open with Openmi" context menu
  const launchDir = getLaunchWorkspaceArg();
  if (launchDir) {
    try {
      agentEngine.openWorkspace(launchDir);
    } catch {
      // Ignore invalid launch dir
    }
  }

  registerIpcHandlers();
  createWindow();
  telemetry.start();

  // Check Admin Panel version policy & GitHub Releases on launch without silently installing.
  setTimeout(() => {
    void desktopUpdater.checkOnLaunch();
  }, 600);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('before-quit', () => {
  telemetry?.shutdown();
  agentEngine?.unregisterComputerUseKillSwitch();
  void agentEngine?.emergencyStopComputerUse();
  sessionStore?.flushAll();
  remoteServer?.shutdown();
  mcpManager?.shutdown();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
