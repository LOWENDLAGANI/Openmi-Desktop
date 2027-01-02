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
  ComputerUseActionEvent,
  ComputerUseConfig,
  ComputerUseStatus,
  FeedItem,
  FeedTurn,
  OpenmiConfig,
  PermissionMode,
  ReasoningEffort,
  RemoteStatus,
  SessionSummary,
  UpdaterState,
  VersionGateResult,
  WorkspaceInfo,
} from '../types/openmi';
import { normalizeReasoningEffort } from '../types/openmi';
import { formatDesktopUiError } from '../lib/errorFormat';

export interface ActiveTurnSummary {
  sessionId: string;
  turnId: string;
  paused: boolean;
}

function applyEventToTurns(turns: FeedTurn[], event: AgentEvent): FeedTurn[] {
  switch (event.type) {
    case 'turn/started': {
      if (turns.some((t) => t.turnId === event.turnId)) return turns;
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
        if (turn.items.some((item) => item.itemId === event.itemId)) return turn;
        const newItem: FeedItem = {
          itemId: event.itemId,
          itemType: event.itemType,
          target: event.target,
          label: event.label,
          content: '',
          status: 'running',
          timeoutMs: event.timeoutMs,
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

    case 'turn/status': {
      return turns.map((turn) => {
        if (turn.turnId !== event.turnId) return turn;
        const incoming = event.queueWait ?? null;
        const nextQueueWait = incoming
          ? {
              ...incoming,
              startedAtMs: turn.queueWait?.startedAtMs ?? incoming.startedAtMs,
            }
          : null;
        return {
          ...turn,
          statusMessage: event.message,
          queueWait: event.message == null ? null : nextQueueWait,
        };
      });
    }

    case 'turn/completed': {
      return turns.map((turn) =>
        turn.turnId === event.turnId
          ? {
              ...turn,
              status: event.status,
              statusMessage: null,
              queueWait: null,
              error: event.error,
              stopInfo: event.stopInfo,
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
  const [activeTurn, setActiveTurn] = useState<ActiveTurnSummary | null>(null);
  const [pendingApprovals, setPendingApprovals] = useState<ApprovalRequestEvent[]>([]);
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
  const [appVersion, setAppVersion] = useState('1.7.4');
  const [remoteStatus, setRemoteStatus] = useState<RemoteStatus | null>(null);
  const [updaterState, setUpdaterState] = useState<UpdaterState | null>(null);
  const [computerUseStatus, setComputerUseStatus] = useState<ComputerUseStatus | null>(null);
  const [computerUseActions, setComputerUseActions] = useState<ComputerUseActionEvent[]>([]);

  const activeSessionRef = useRef<string | null>(null);
  activeSessionRef.current = activeSessionId;

  const activeTurnRef = useRef<ActiveTurnSummary | null>(null);
  activeTurnRef.current = activeTurn;

  const isRunning = activeTurn !== null;
  const isPaused = Boolean(activeTurn?.paused);
  const runningSessionId = activeTurn?.sessionId ?? null;

  // Prefer an approval for the currently viewed session; otherwise keep background approvals visible
  // so switching tabs never hides or stalls an active approval prompt.
  const pendingApproval =
    pendingApprovals.find((req) => req.sessionId === activeSessionId) ??
    pendingApprovals[0] ??
    null;

  const dismissToast = useCallback(() => {
    setToast(null);
  }, []);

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

  useEffect(() => {
    if (!config || config.activeSource !== 'cloud' || cloudModels.length === 0) return;
    const hasMatch = cloudModels.some((m) => m.id === config.activeModel);
    if (!hasMatch) {
      const next: OpenmiConfig = { ...config, activeModel: cloudModels[0].id };
      setConfig(next);
      void window.openmi.saveConfig(next).catch(() => undefined);
    }
  }, [config, cloudModels]);

  // Initial load
  useEffect(() => {
    let mounted = true;
    (async () => {
      const [cfg, ws, sessList, ver, remStatus, updState, liveTurn, liveApprovals, cuStatus] =
        await Promise.all([
          window.openmi.getConfig(),
          window.openmi.getWorkspace(),
          window.openmi.listSessions(),
          window.openmi.getAppVersion(),
          window.openmi.remoteGetStatus().catch(() => null),
          window.openmi.updaterGetState().catch(() => null),
          window.openmi.getActiveTurn().catch(() => null),
          window.openmi.getPendingApprovals().catch(() => []),
          window.openmi.computerUseGetStatus().catch(() => null),
        ]);
      if (!mounted) return;
      setConfig(cfg);
      setWorkspace(ws);
      setSessions(sessList);
      setAppVersion(ver);
      if (remStatus) setRemoteStatus(remStatus);
      if (updState) setUpdaterState(updState);
      if (liveTurn) setActiveTurn(liveTurn);
      if (liveApprovals.length > 0) setPendingApprovals(liveApprovals);
      if (cuStatus) setComputerUseStatus(cuStatus);

      window.openmi
        .cloudCheckVersion()
        .then((gate) => {
          if (mounted) setVersionGate(gate);
        })
        .catch(() => undefined);

      void refreshCloudData();
    })();

    const unsubscribe = window.openmi.onAgentEvent((event) => {
      // Always track global turn & approval lifecycle across all sessions,
      // even when the user has switched to another chat tab.
      if (event.type === 'approval/request') {
        setPendingApprovals((prev) =>
          prev.some((r) => r.requestId === event.requestId) ? prev : [...prev, event]
        );
        return;
      }

      if (event.type === 'approval/resolved') {
        setPendingApprovals((prev) => prev.filter((r) => r.requestId !== event.requestId));
        return;
      }

      if (event.type === 'turn/started') {
        setActiveTurn({ sessionId: event.sessionId, turnId: event.turnId, paused: false });
      } else if (event.type === 'turn/paused') {
        setActiveTurn((prev) =>
          prev && prev.turnId === event.turnId ? { ...prev, paused: true } : prev
        );
      } else if (event.type === 'turn/resumed') {
        setActiveTurn((prev) =>
          prev && prev.turnId === event.turnId ? { ...prev, paused: false } : prev
        );
      } else if (event.type === 'turn/completed') {
        setActiveTurn((prev) => (prev && prev.turnId === event.turnId ? null : prev));
        setPendingApprovals((prev) => prev.filter((r) => r.sessionId !== event.sessionId));
        void refreshSessions();
        if (event.sessionId === activeSessionRef.current) {
          void refreshCheckpoints(event.sessionId);
        }
      } else if (event.type === 'checkpoint/saved' || event.type === 'checkpoint/restored') {
        if (event.sessionId === activeSessionRef.current) {
          void refreshCheckpoints(event.sessionId);
        }
      }

      if (event.sessionId !== activeSessionRef.current) return;
      setTurns((prev) => applyEventToTurns(prev, event));
    });

    const unsubscribeCloud = window.openmi.onCloudAuthUpdated((ev) => {
      if (ev.ok && ev.signedIn) {
        showToast(`Signed in to Openmi Cloud${ev.email ? ` as ${ev.email}` : ''}`);
        void refreshCloudData();
      } else if (ev.error) {
        showToast(formatDesktopUiError(ev.error, 'Sign-in failed'));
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
        window.openmi.getActiveTurn().catch(() => null),
        window.openmi.getPendingApprovals().catch(() => []),
      ]).then(([cfg, ws, sessList, liveTurn, liveApprovals]) => {
        setConfig(cfg);
        setWorkspace(ws);
        setSessions(sessList);
        setActiveTurn(liveTurn);
        setPendingApprovals(liveApprovals);
      });
    });

    const unsubscribeUpdater = window.openmi.onUpdaterStateChanged((nextUpdater) => {
      setUpdaterState(nextUpdater);
    });

    const unsubscribeComputerUseStatus = window.openmi.onComputerUseStatusChanged((nextCu) => {
      setComputerUseStatus(nextCu);
    });

    const unsubscribeComputerUseAction = window.openmi.onComputerUseAction((actionEv) => {
      setComputerUseActions((prev) => [...prev.slice(-99), actionEv]);
      if (actionEv.action === 'emergency_stop') {
        showToast('Emergency Stop triggered — Computer-Use halted');
      }
    });

    const unsubscribeWorkspaceChanged = window.openmi.onWorkspaceChanged((nextWs) => {
      setWorkspace(nextWs);
      showToast(`Opened workspace ${nextWs.name}`);
    });

    let lastEscMs = 0;
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const now = Date.now();
      if (now - lastEscMs <= 400) {
        lastEscMs = 0;
        void window.openmi.computerUseEmergencyStop().then(setComputerUseStatus).catch(() => {});
      } else {
        lastEscMs = now;
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown);

    return () => {
      mounted = false;
      unsubscribe();
      unsubscribeCloud();
      unsubscribeRemoteStatus();
      unsubscribeRemoteState();
      unsubscribeUpdater();
      unsubscribeComputerUseStatus();
      unsubscribeComputerUseAction();
      unsubscribeWorkspaceChanged();
      window.removeEventListener('keydown', onGlobalKeyDown);
    };
  }, [refreshCheckpoints, refreshCloudData, refreshSessions, showToast]);

  const resetToDraftSession = useCallback(() => {
    setActiveSessionId(null);
    activeSessionRef.current = null;
    setTurns([]);
    setCheckpoints([]);
  }, []);

  const pickWorkspace = useCallback(async () => {
    if (activeTurnRef.current) {
      showToast('Pause or stop the active run before switching project folders.');
      return;
    }
    const ws = await window.openmi.pickWorkspace();
    if (!ws) return;
    setWorkspace(ws);
    const cfg = await window.openmi.getConfig();
    setConfig(cfg);
    resetToDraftSession();
    showToast(`Locked PathGuard to ${ws.name}`);
  }, [resetToDraftSession, showToast]);

  const openWorkspace = useCallback(
    async (folderPath: string) => {
      if (activeTurnRef.current) {
        showToast('Pause or stop the active run before switching project folders.');
        return;
      }
      try {
        const ws = await window.openmi.openWorkspace(folderPath);
        setWorkspace(ws);
        const cfg = await window.openmi.getConfig();
        setConfig(cfg);
        resetToDraftSession();
      } catch (err) {
        showToast(formatDesktopUiError(err, 'Failed to open folder'));
      }
    },
    [resetToDraftSession, showToast]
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
    resetToDraftSession();
  }, [pickWorkspace, resetToDraftSession, workspace]);

  const selectSession = useCallback(
    async (sessionId: string) => {
      const record = await window.openmi.loadSession(sessionId);
      if (!record) return;
      setActiveSessionId(record.sessionId);
      activeSessionRef.current = record.sessionId;
      let rebuilt: FeedTurn[] = [];
      for (const ev of record.events) {
        rebuilt = applyEventToTurns(rebuilt, ev);
      }
      setTurns(rebuilt);
      // Do NOT clear pendingApprovals or mutate the active workspace while a background turn is running
      if (!activeTurnRef.current && record.summary.workspacePath) {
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
      if (activeTurnRef.current?.sessionId === sessionId) {
        showToast('Stop the running session before deleting it.');
        return;
      }
      await window.openmi.deleteSession(sessionId);
      if (activeSessionId === sessionId) {
        setActiveSessionId(null);
        setTurns([]);
        setCheckpoints([]);
      }
      await refreshSessions();
    },
    [activeSessionId, refreshSessions, showToast]
  );

  const updateConfig = useCallback(async (next: OpenmiConfig) => {
    const saved = await window.openmi.saveConfig(next);
    setConfig(saved);
    return saved;
  }, []);

  const selectModel = useCallback(
    async (
      source: 'cloud' | 'byok',
      model: string,
      providerId?: ByokProviderId,
      reasoningEffort?: ReasoningEffort
    ) => {
      if (!config) return;
      const next: OpenmiConfig = {
        ...config,
        activeSource: source,
        activeModel: model,
        activeProvider: providerId ?? config.activeProvider,
        reasoningEffort:
          reasoningEffort !== undefined
            ? normalizeReasoningEffort(reasoningEffort)
            : normalizeReasoningEffort(config.reasoningEffort),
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
        if (activeTurnRef.current && !activeTurnRef.current.paused) {
          showToast('Pause or stop the active run before undoing.');
          return;
        }
        const latest = checkpoints.find((c) => !c.undone);
        if (!latest || !activeSessionId) {
          showToast('No checkpoint available to undo');
          return;
        }
        try {
          const res = await window.openmi.undoCheckpoint(activeSessionId, latest.checkpointId);
          showToast(`Restored exact bytes for ${res.restoredFiles.join(', ')}`);
          await refreshCheckpoints(activeSessionId);
        } catch (err) {
          showToast(formatDesktopUiError(err, 'Undo failed'));
        }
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

      // If currently paused on this session, treat prompt as a takeover redirect!
      if (activeTurnRef.current?.paused && activeSessionId && activeTurnRef.current.sessionId === activeSessionId) {
        await window.openmi.resumeTurn(activeSessionId, trimmed);
        showToast('Redirected paused run');
        return;
      }

      if (activeTurnRef.current) {
        showToast('Another chat is currently running. Switch to it or stop it first.');
        return;
      }

      let sessionId = activeSessionId;
      let createdForPrompt = false;
      if (!sessionId) {
        const created = await window.openmi.createSession(workspace.path, trimmed.slice(0, 64));
        sessionId = created.sessionId;
        createdForPrompt = true;
        setActiveSessionId(sessionId);
        activeSessionRef.current = sessionId;
      }

      try {
        await window.openmi.startTurn({
          sessionId,
          prompt: trimmed,
          model: config?.activeModel,
          source: config?.activeSource,
          providerId: config?.activeProvider,
          reasoningEffort: config?.reasoningEffort,
        });
        await refreshSessions();
      } catch (err) {
        if (createdForPrompt) {
          await window.openmi.deleteSession(sessionId).catch(() => undefined);
          if (activeSessionRef.current === sessionId) {
            setActiveSessionId(null);
            activeSessionRef.current = null;
          }
          await refreshSessions();
        }
        showToast(formatDesktopUiError(err, 'Failed to start run'));
      }
    },
    [
      activeSessionId,
      checkpoints,
      config,
      newSession,
      refreshCheckpoints,
      refreshSessions,
      showToast,
      workspace,
    ]
  );

  const togglePause = useCallback(async () => {
    const targetSessionId = activeTurnRef.current?.sessionId;
    if (!targetSessionId) return;
    if (activeTurnRef.current?.paused) {
      await window.openmi.resumeTurn(targetSessionId);
    } else {
      await window.openmi.pauseTurn(targetSessionId);
    }
  }, []);

  const cancelRun = useCallback(async () => {
    const targetSessionId = activeTurnRef.current?.sessionId;
    const cancelled = await window.openmi.cancelTurn(targetSessionId);
    if (!cancelled) {
      const liveTurn = await window.openmi.getActiveTurn().catch(() => null);
      if (liveTurn) {
        await window.openmi.cancelTurn(liveTurn.sessionId);
      } else {
        setActiveTurn(null);
      }
    }
  }, []);

  const respondApproval = useCallback(
    async (decision: 'approve' | 'reject', answer?: string) => {
      if (!pendingApproval) return;
      const reqId = pendingApproval.requestId;
      setPendingApprovals((prev) => prev.filter((r) => r.requestId !== reqId));
      await window.openmi.respondApproval(reqId, decision, answer);
    },
    [pendingApproval]
  );

  const approveAndTrust = useCallback(async () => {
    await changePermissionMode('trusted');
  }, [changePermissionMode]);

  const undoCheckpoint = useCallback(
    async (checkpointId: string) => {
      if (!activeSessionId) return;
      if (activeTurnRef.current && !activeTurnRef.current.paused) {
        showToast('Cannot undo while the AI is actively running. Pause or stop it first.');
        return;
      }
      try {
        const res = await window.openmi.undoCheckpoint(activeSessionId, checkpointId);
        await refreshCheckpoints(activeSessionId);
        showToast(`Exact-byte /undo restored: ${res.restoredFiles.join(', ')}`);
      } catch (err) {
        showToast(formatDesktopUiError(err, 'Undo failed'));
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
        showToast(formatDesktopUiError(next.error, 'Update check failed'));
      }
    } catch (err) {
      showToast(formatDesktopUiError(err, 'Update check failed'));
    }
  }, [showToast]);

  const installUpdate = useCallback(async () => {
    try {
      const next = await window.openmi.updaterInstall();
      setUpdaterState(next);
    } catch (err) {
      showToast(formatDesktopUiError(err, 'Failed to install update'));
    }
  }, [showToast]);

  const updateComputerUseConfig = useCallback(
    async (patch: Partial<ComputerUseConfig>) => {
      try {
        const next = await window.openmi.computerUseUpdateConfig(patch);
        setComputerUseStatus(next);
        const cfg = await window.openmi.getConfig();
        setConfig(cfg);
        if (patch.approvalMode) {
          showToast(`Computer-Use mode: ${patch.approvalMode}`);
        } else if (patch.enabled !== undefined) {
          showToast(patch.enabled ? 'Computer-Use enabled' : 'Computer-Use disabled');
        }
      } catch (err) {
        showToast(formatDesktopUiError(err, 'Failed to update Computer-Use settings'));
      }
    },
    [showToast]
  );

  const emergencyStopComputerUse = useCallback(async () => {
    try {
      const next = await window.openmi.computerUseEmergencyStop();
      setComputerUseStatus(next);
      showToast('Emergency Stop triggered — Computer-Use halted');
    } catch (err) {
      showToast(formatDesktopUiError(err, 'Emergency stop failed'));
    }
  }, [showToast]);

  return {
    workspace,
    config,
    sessions,
    activeSessionId,
    runningSessionId,
    turns,
    checkpoints,
    pendingApproval,
    pendingApprovals,
    isRunning,
    isPaused,
    toast,
    dismissToast,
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
    computerUseStatus,
    computerUseActions,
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
    approveAndTrust,
    undoCheckpoint,
    refreshCloudData,
    checkForUpdates,
    installUpdate,
    updateComputerUseConfig,
    emergencyStopComputerUse,
    showToast,
  };
}
