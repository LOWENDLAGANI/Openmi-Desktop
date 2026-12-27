import path from 'node:path';
import fs from 'node:fs';
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { CheckpointManager } from './agent/checkpoints';
import { OpenmiAgentEngine } from './agent/engine';
import type { AgentEvent, ByokProviderId, OpenmiConfig, PermissionMode } from './agent/types';
import { OPENMI_APP_VERSION, OpenmiCloudClient } from './cloud';
import { ConfigStore } from './config';
import { SessionStore } from './sessions';

let mainWindow: BrowserWindow | null = null;
let configStore: ConfigStore;
let cloudClient: OpenmiCloudClient;
let sessionStore: SessionStore;
let checkpoints: CheckpointManager;
let agentEngine: OpenmiAgentEngine;

function getLaunchWorkspaceArg(): string | null {
  const args = process.argv.slice(app.isPackaged ? 1 : 2);
  for (const arg of args) {
    if (!arg || arg.startsWith('-')) continue;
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

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function broadcastAgentEvent(event: AgentEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('openmi:event', event);
  }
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
    return agentEngine.openWorkspace(res.filePaths[0]);
  });

  ipcMain.handle(
    'workspace/open',
    (_e, params: { path: string; permissionMode?: PermissionMode }) => {
      return agentEngine.openWorkspace(params.path, params.permissionMode);
    }
  );

  ipcMain.handle('workspace/get', () => agentEngine.getWorkspace());

  ipcMain.handle('workspace/setPermissionMode', (_e, mode: PermissionMode) => {
    return agentEngine.setPermissionMode(mode);
  });

  // --- Agent Turns & Approvals ---
  ipcMain.handle(
    'turn/start',
    (
      _e,
      params: {
        sessionId: string;
        prompt: string;
        model?: string;
        source?: 'cloud' | 'byok';
        providerId?: ByokProviderId;
      }
    ) => {
      return agentEngine.startTurn(params);
    }
  );

  ipcMain.handle('turn/pause', (_e, params: { sessionId: string }) => {
    return agentEngine.pauseTurn(params.sessionId);
  });

  ipcMain.handle('turn/resume', (_e, params: { sessionId: string; instruction?: string }) => {
    return agentEngine.resumeTurn(params.sessionId, params.instruction);
  });

  ipcMain.handle('turn/cancel', (_e, params: { sessionId: string }) => {
    return agentEngine.cancelTurn(params.sessionId);
  });

  ipcMain.handle(
    'approval/respond',
    (_e, params: { requestId: string; decision: 'approve' | 'reject' }) => {
      return agentEngine.respondApproval(params.requestId, params.decision);
    }
  );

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

  // --- Config (~/.openmi/config.toml) ---
  ipcMain.handle('config/get', () => configStore.load());
  ipcMain.handle('config/save', (_e, config: OpenmiConfig) => configStore.save(config));

  // --- Openmi Cloud ---
  ipcMain.handle('cloud/getState', async () => {
    const session = await cloudClient.ensureValidSession();
    return {
      signedIn: Boolean(session),
      email: session?.email ?? null,
      userId: session?.userId ?? null,
    };
  });

  ipcMain.handle('cloud/signInEmail', async (_e, params: { email: string; password: string }) => {
    const session = await cloudClient.signInWithEmail(params.email, params.password);
    return { signedIn: true, email: session.email ?? null, userId: session.userId ?? null };
  });

  ipcMain.handle('cloud/signUpEmail', async (_e, params: { email: string; password: string }) => {
    const res = await cloudClient.signUpWithEmail(params.email, params.password);
    return {
      signedIn: Boolean(res.session),
      needsVerification: res.needsVerification,
      email: res.session?.email ?? params.email,
    };
  });

  ipcMain.handle('cloud/quickLogin', async (_e, code: string) => {
    const session = await cloudClient.signInWithQuickCode(code);
    return { signedIn: true, email: session.email ?? null, userId: session.userId ?? null };
  });

  ipcMain.handle('cloud/signOut', async () => {
    await cloudClient.signOut();
    return { signedIn: false };
  });

  ipcMain.handle('cloud/credits', () => cloudClient.getCredits());
  ipcMain.handle('cloud/models', () => cloudClient.getModels());
  ipcMain.handle('cloud/providers/list', () => cloudClient.getCloudProviders());
  ipcMain.handle(
    'cloud/providers/add',
    (
      _e,
      input: { preset: string; name: string; baseUrl: string; apiKey: string; models: string[] }
    ) => cloudClient.addCloudProvider(input)
  );
  ipcMain.handle('cloud/providers/delete', (_e, providerId: string) =>
    cloudClient.deleteCloudProvider(providerId)
  );
  ipcMain.handle('cloud/checkVersion', () => cloudClient.checkClientVersion());
}

app.whenReady().then(() => {
  const userDataDir = app.getPath('userData');
  configStore = new ConfigStore(userDataDir);
  cloudClient = new OpenmiCloudClient(configStore);
  sessionStore = new SessionStore(userDataDir);
  checkpoints = new CheckpointManager(userDataDir);
  agentEngine = new OpenmiAgentEngine(
    configStore,
    cloudClient,
    sessionStore,
    checkpoints,
    broadcastAgentEvent
  );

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

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
