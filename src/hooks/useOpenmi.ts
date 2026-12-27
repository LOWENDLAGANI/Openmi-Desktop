import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AgentEvent,
  ApprovalRequestEvent,
  ByokProviderId,
  CheckpointRecord,
  CloudAuthState,
  CloudCredits,
  CloudModel,
  CloudProviderInfo,
  FeedItem,
  FeedTurn,
  OpenmiConfig,
  PermissionMode,
  RemoteStatus,
  SessionSummary,
  UpdaterState,
  VersionGateResult,
  WorkspaceInfo,
} from '../types/openmi';

function applyEventToTurns(turns: FeedTurn[], event: AgentEvent): FeedTurn[] {
  switch (event.type) {
    case 'turn/started': {
      return [
        ...turns,
        {
          turnId: event.turnId,
          prompt: event.prompt,
          model: event.model,
          timestamp: event.timestamp,
          status: 'running',
          items: [],
          checkpoints: [],
        },
      ];
    }

    case 'item/started': {
      return turns.map((turn) => {
        if (turn.turnId !== event.turnId) return turn;
        const newItem: FeedItem = {
          itemId: event.itemId,
          itemType: event.itemType,
          target: event.target,
          label: event.label,
          content: '',
          status: 'running',
          timestamp: event.timestamp,
        };
        return { ...turn, items: [...turn.items, newItem] };
      });
    }

    case 'item/delta': {
      return turns.map((turn) => {
        if (turn.turnId !== event.turnId) return turn;
        return {
          ...turn,
          items: turn.items.map((item) =>
            item.itemId === event.itemId
              ? { ...item, content: item.content + event.chunk }
              : item
          ),
        };
      });
    }

    case 'item/completed': {
      return turns.map((turn) => {
        if (turn.turnId !== event.turnId) return turn;
        return {
          ...turn,
          items: turn.items.map((item) =>
            item.itemId === event.itemId
              ? {
                  ...item,
                  status: event.status,
                  summary: event.summary ?? item.summary,
                  content: item.content || event.output || '',
                }
              : item
          ),
        };
      });
    }

    case 'diff/proposed': {
      return turns.map((turn) => {
        if (turn.turnId !== event.turnId) return turn;
        return {
          ...turn,
          items: turn.items.map((item) =>
            item.itemId === event.itemId
              ? {
                  ...item,
                  diff: {
                    itemId: event.itemId,
                    filePath: event.filePath,
                    changeType: event.changeType,
                    diff: event.diff,
                    addedLines: event.addedLines,
                    removedLines: event.removedLines,
                  },
                }
              : item
          ),
        };
      });
    }

    case 'checkpoint/saved': {
      if (turns.length === 0) return turns;
      const lastIdx = turns.length - 1;
      return turns.map((turn, idx) =>
        idx === lastIdx
          ? {
              ...turn,
              checkpoints: [
                ...turn.checkpoints,
                {
                  checkpointId: event.checkpointId,
                  timestamp: event.timestamp,
                  summary: event.summary,
                  files: event.files,
                },
              ],
            }
          : turn
      );
    }

    case 'turn/paused': {
      return turns.map((turn) =>
        turn.turnId === event.turnId ? { ...turn, status: 'paused' } : turn
      );
    }

    case 'turn/resumed': {
      return turns.map((turn) =>
        turn.turnId === event.turnId ? { ...turn, status: 'running' } : turn
      );
    }

    case 'turn/completed': {
      return turns.map((turn) =>
        turn.turnId === event.turnId
          ? {
              ...turn,
              status: event.status,
              error: event.error,
              items: turn.items.map((item) =>
                item.status === 'running'
                  ? { ...item, status: event.status === 'error' ? 'error' : 'done' }
                  : item
              ),
            }
          : turn
      );
    }

    default:
      return turns;
  }
}

export function useOpenmi() {
  const [workspace, setWorkspace] = useState<WorkspaceInfo | null>(null);
  const [config, setConfig] = useState<OpenmiConfig | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [turns, setTurns] = useState<FeedTurn[]>([]);
  const [checkpoints, setCheckpoints] = useState<CheckpointRecord[]>([]);
  const [pendingApproval, setPendingApproval] = useState<ApprovalRequestEvent | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  // Openmi Cloud state
  const [cloudAuth, setCloudAuth] = useState<CloudAuthState>({
    signedIn: false,
    email: null,
    userId: null,
  });
  const [cloudCredits, setCloudCredits] = useState<CloudCredits | null>(null);
  const [cloudModels, setCloudModels] = useState<CloudModel[]>([]);
  const [freePoolPct, setFreePoolPct] = useState<number | null>(null);
  const [cloudProviders, setCloudProviders] = useState<CloudProviderInfo[]>([]);
  const [versionGate, setVersionGate] = useState<VersionGateResult | null>(null);
  const [appVersion, setAppVersion] = useState('1.6.0');
  const [remoteStatus, setRemoteStatus] = useState<RemoteStatus | null>(null);
  const [updaterState, setUpdaterState] = useState<UpdaterState | null>(null);

  const activeSessionRef = useRef<string | null>(null);
  activeSessionRef.current = activeSessionId;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 3500);
  }, []);

  const refreshSessions = useCallback(async () => {
    const list = await window.openmi.listSessions();
    setSessions(list);
  }, []);

  const refreshCheckpoints = useCallback(async (sessionId: string | null) => {
    if (!sessionId) {
      setCheckpoints([]);
      return;
    }
    const list = await window.openmi.listCheckpoints(sessionId);
    setCheckpoints(list);
  }, []);

  const refreshCloudData = useCallback(async () => {
    try {
      const state = await window.openmi.getCloudState();
      setCloudAuth(state);

      const modelsRes = await window.openmi.cloudGetModels().catch(() => ({
        models: [],
        freePoolAvailabilityPct: null,
      }));
      setCloudModels(modelsRes.models);
      setFreePoolPct(modelsRes.freePoolAvailabilityPct);

      if (state.signedIn) {
        const [credits, providers] = await Promise.all([
          window.openmi.cloudGetCredits().catch(() => null),
          window.openmi.cloudListProviders().catch(() => []),
        ]);
        setCloudCredits(credits);
        setCloudProviders(providers);
      } else {
        setCloudCredits(null);
        setCloudProviders([]);
      }
    } catch {
      // Ignore offline errors during startup
    }
  }, []);

  // Initial load
  useEffect(() => {
    let mounted = true;
    (async () => {
      const [cfg, ws, sessList, ver, remStatus, updState] = await Promise.all([
        window.openmi.getConfig(),
        window.openmi.getWorkspace(),
        window.openmi.listSessions(),
        window.openmi.getAppVersion(),
        window.openmi.remoteGetStatus().catch(() => null),
        window.openmi.updaterGetState().catch(() => null),
      ]);
      if (!mounted) return;
      setConfig(cfg);
      setWorkspace(ws);
      setSessions(sessList);
      setAppVersion(ver);
      if (remStatus) setRemoteStatus(remStatus);
      if (updState) setUpdaterState(updState);

      window.openmi
        .cloudCheckVersion()
        .then((gate) => {
          if (mounted) setVersionGate(gate);
        })
        .catch(() => undefined);

      void refreshCloudData();
    })();

    const unsubscribe = window.openmi.onAgentEvent((event) => {
      if (event.sessionId !== activeSessionRef.current) return;

      if (event.type === 'approval/request') {
        setPendingApproval(event);
        return;
      }

      if (event.type === 'turn/started') {
        setIsRunning(true);
        setIsPaused(false);
      } else if (event.type === 'turn/paused') {
        setIsPaused(true);
      } else if (event.type === 'turn/resumed') {
        setIsPaused(false);
      } else if (event.type === 'turn/completed') {
        setIsRunning(false);
        setIsPaused(false);
        setPendingApproval(null);
        void refreshSessions();
        void refreshCheckpoints(event.sessionId);
      } else if (event.type === 'checkpoint/saved' || event.type === 'checkpoint/restored') {
        void refreshCheckpoints(event.sessionId);
      }

      setTurns((prev) => applyEventToTurns(prev, event));
    });

    const unsubscribeCloud = window.openmi.onCloudAuthUpdated((ev) => {
      if (ev.ok && ev.signedIn) {
        showToast(`Signed in to Openmi Cloud${ev.email ? ` as ${ev.email}` : ''}`);
        void refreshCloudData();
      } else if (ev.error) {
        showToast(ev.error);
      }
    });

    const unsubscribeRemoteStatus = window.openmi.onRemoteStatusChanged((nextStatus) => {
      setRemoteStatus(nextStatus);
    });

    const unsubscribeRemoteState = window.openmi.onRemoteStateChanged(() => {
      void Promise.all([
        window.openmi.getConfig(),
        window.openmi.getWorkspace(),
        window.openmi.listSessions(),
      ]).then(([cfg, ws, sessList]) => {
        setConfig(cfg);
        setWorkspace(ws);
        setSessions(sessList);
      });
    });

    const unsubscribeUpdater = window.openmi.onUpdaterStateChanged((nextUpdater) => {
      setUpdaterState(nextUpdater);
    });

    return () => {
      mounted = false;
      unsubscribe();
      unsubscribeCloud();
      unsubscribeRemoteStatus();
      unsubscribeRemoteState();
      unsubscribeUpdater();
    };
  }, [refreshCheckpoints, refreshCloudData, refreshSessions, showToast]);

  const pickWorkspace = useCallback(async () => {
    const ws = await window.openmi.pickWorkspace();
    if (!ws) return;
    setWorkspace(ws);
    const cfg = await window.openmi.getConfig();
    setConfig(cfg);
    const created = await window.openmi.createSession(ws.path, `Session · ${ws.name}`);
    setActiveSessionId(created.sessionId);
    setTurns([]);
    setCheckpoints([]);
    setPendingApproval(null);
    await refreshSessions();
    showToast(`Locked PathGuard to ${ws.name}`);
  }, [refreshSessions, showToast]);

  const openWorkspace = useCallback(
    async (folderPath: string) => {
      try {
        const ws = await window.openmi.openWorkspace(folderPath);
        setWorkspace(ws);
        const cfg = await window.openmi.getConfig();
        setConfig(cfg);
        const created = await window.openmi.createSession(ws.path, `Session · ${ws.name}`);
        setActiveSessionId(created.sessionId);
        setTurns([]);
        setCheckpoints([]);
        setPendingApproval(null);
        await refreshSessions();
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to open folder');
      }
    },
    [refreshSessions, showToast]
  );

  const changePermissionMode = useCallback(
    async (mode: PermissionMode) => {
      const ws = await window.openmi.setPermissionMode(mode);
      if (ws) setWorkspace(ws);
      const cfg = await window.openmi.getConfig();
      setConfig(cfg);
      showToast(`PathGuard mode: ${mode}`);
    },
    [showToast]
  );

  const newSession = useCallback(async () => {
    if (!workspace) {
      await pickWorkspace();
      return;
    }
    const created = await window.openmi.createSession(workspace.path, `Session · ${workspace.name}`);
    setActiveSessionId(created.sessionId);
    setTurns([]);
    setCheckpoints([]);
    setPendingApproval(null);
    await refreshSessions();
  }, [pickWorkspace, refreshSessions, workspace]);

  const selectSession = useCallback(
    async (sessionId: string) => {
      const record = await window.openmi.loadSession(sessionId);
      if (!record) return;
      setActiveSessionId(record.sessionId);
      let rebuilt: FeedTurn[] = [];
      for (const ev of record.events) {
        rebuilt = applyEventToTurns(rebuilt, ev);
      }
      setTurns(rebuilt);
      setPendingApproval(null);
      if (record.summary.workspacePath) {
        try {
          const ws = await window.openmi.openWorkspace(record.summary.workspacePath);
          setWorkspace(ws);
        } catch {
          // Folder might have moved
        }
      }
      await refreshCheckpoints(record.sessionId);
    },
    [refreshCheckpoints]
  );

  const deleteSession = useCallback(
    async (sessionId: string) => {
      await window.openmi.deleteSession(sessionId);
      if (activeSessionId === sessionId) {
        setActiveSessionId(null);
        setTurns([]);
        setCheckpoints([]);
      }
      await refreshSessions();
    },
    [activeSessionId, refreshSessions]
  );

  const updateConfig = useCallback(async (next: OpenmiConfig) => {
    const saved = await window.openmi.saveConfig(next);
    setConfig(saved);
    return saved;
  }, []);

  const selectModel = useCallback(
    async (source: 'cloud' | 'byok', model: string, providerId?: ByokProviderId) => {
      if (!config) return;
      const next: OpenmiConfig = {
        ...config,
        activeSource: source,
        activeModel: model,
        activeProvider: providerId ?? config.activeProvider,
      };
      await updateConfig(next);
    },
    [config, updateConfig]
  );

  const sendPrompt = useCallback(
    async (prompt: string) => {
      const trimmed = prompt.trim();
      if (!trimmed) return;

      // Built-in slash command: /undo
      if (trimmed === '/undo') {
        const latest = checkpoints.find((c) => !c.undone);
        if (!latest || !activeSessionId) {
          showToast('No checkpoint available to undo');
          return;
        }
        const res = await window.openmi.undoCheckpoint(activeSessionId, latest.checkpointId);
        showToast(`Restored exact bytes for ${res.restoredFiles.join(', ')}`);
        await refreshCheckpoints(activeSessionId);
        return;
      }

      // Built-in slash command: /clear
      if (trimmed === '/clear') {
        await newSession();
        return;
      }

      if (!workspace) {
        showToast('Select a project folder first');
        return;
      }

      let sessionId = activeSessionId;
      if (!sessionId) {
        const created = await window.openmi.createSession(workspace.path, trimmed.slice(0, 64));
        sessionId = created.sessionId;
        setActiveSessionId(sessionId);
        activeSessionRef.current = sessionId;
        await refreshSessions();
      }

      // If currently paused, treat prompt as a takeover redirect!
      if (isPaused) {
        await window.openmi.resumeTurn(sessionId, trimmed);
        showToast('Redirected paused run');
        return;
      }

      try {
        await window.openmi.startTurn({
          sessionId,
          prompt: trimmed,
          model: config?.activeModel,
          source: config?.activeSource,
          providerId: config?.activeProvider,
        });
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Failed to start run');
      }
    },
    [
      activeSessionId,
      checkpoints,
      config,
      isPaused,
      newSession,
      refreshCheckpoints,
      refreshSessions,
      showToast,
      workspace,
    ]
  );

  const togglePause = useCallback(async () => {
    if (!activeSessionId || !isRunning) return;
    if (isPaused) {
      await window.openmi.resumeTurn(activeSessionId);
    } else {
      await window.openmi.pauseTurn(activeSessionId);
    }
  }, [activeSessionId, isPaused, isRunning]);

  const cancelRun = useCallback(async () => {
    if (!activeSessionId || !isRunning) return;
    await window.openmi.cancelTurn(activeSessionId);
  }, [activeSessionId, isRunning]);

  const respondApproval = useCallback(
    async (decision: 'approve' | 'reject') => {
      if (!pendingApproval) return;
      const reqId = pendingApproval.requestId;
      setPendingApproval(null);
      await window.openmi.respondApproval(reqId, decision);
    },
    [pendingApproval]
  );

  const undoCheckpoint = useCallback(
    async (checkpointId: string) => {
      if (!activeSessionId) return;
      try {
        const res = await window.openmi.undoCheckpoint(activeSessionId, checkpointId);
        await refreshCheckpoints(activeSessionId);
        showToast(`Exact-byte /undo restored: ${res.restoredFiles.join(', ')}`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Undo failed');
      }
    },
    [activeSessionId, refreshCheckpoints, showToast]
  );

  const checkForUpdates = useCallback(async () => {
    try {
      const next = await window.openmi.updaterCheck();
      setUpdaterState(next);
      if (next.status === 'up-to-date') {
        showToast(`Openmi Desktop v${next.currentVersion} is up to date`);
      } else if (next.status === 'available' && next.release) {
        showToast(`Update v${next.release.version} is available`);
      } else if (next.status === 'error' && next.error) {
        showToast(next.error);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Update check failed');
    }
  }, [showToast]);

  const installUpdate = useCallback(async () => {
    try {
      const next = await window.openmi.updaterInstall();
      setUpdaterState(next);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to install update');
    }
  }, [showToast]);

  return {
    workspace,
    config,
    sessions,
    activeSessionId,
    turns,
    checkpoints,
    pendingApproval,
    isRunning,
    isPaused,
    toast,
    cloudAuth,
    cloudCredits,
    cloudModels,
    freePoolPct,
    cloudProviders,
    versionGate,
    appVersion,
    remoteStatus,
    setRemoteStatus,
    updaterState,
    pickWorkspace,
    openWorkspace,
    changePermissionMode,
    newSession,
    selectSession,
    deleteSession,
    updateConfig,
    selectModel,
    sendPrompt,
    togglePause,
    cancelRun,
    respondApproval,
    undoCheckpoint,
    refreshCloudData,
    checkForUpdates,
    installUpdate,
    showToast,
  };
}
