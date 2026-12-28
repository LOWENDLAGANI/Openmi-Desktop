import React, { useState } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'framer-motion';
import { ArrowRight, Loader2, X } from 'lucide-react';
import { AboutModal } from './components/AboutModal';
import { ActionFeed } from './components/ActionFeed';
import { ApprovalBar } from './components/ApprovalBar';
import { ConfirmModal, type ConfirmDialogState } from './components/ConfirmModal';
import { OpenmiLogo } from './components/OpenmiLogo';
import { PromptBar } from './components/PromptBar';
import { RemoteControlModal } from './components/RemoteControlModal';
import { SettingsDrawer } from './components/SettingsDrawer';
import { SetupScreen } from './components/SetupScreen';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { MandatoryUpdateOverlay, UpdateBanner } from './components/UpdateBanner';
import { useOpenmi } from './hooks/useOpenmi';
import { EASE_OUT_EXPO, SPRING_SMOOTH, SPRING_SNAPPY } from './lib/motion';

export default function App() {
  const openmi = useOpenmi();
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [manualSetupOpen, setManualSetupOpen] = useState(false);
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);

  const showSetup =
    openmi.config !== null && (!openmi.config.setupCompleted || manualSetupOpen);

  const handleCompleteSetup = async () => {
    if (openmi.config && !openmi.config.setupCompleted) {
      await openmi.updateConfig({
        ...openmi.config,
        setupCompleted: true,
      });
    }
    setManualSetupOpen(false);
    openmi.showToast('Openmi Desktop is ready');
  };

  const handleRerunSetup = () => {
    setSettingsOpen(false);
    setManualSetupOpen(true);
  };

  const handleCheckUpdates = () => {
    setUpdateBannerDismissed(false);
    void openmi.checkForUpdates();
  };

  const requestDeleteSession = (sessionId: string) => {
    const target = openmi.sessions.find((s) => s.sessionId === sessionId);
    setConfirmDialog({
      title: 'Delete chat session?',
      description:
        'This permanently deletes the saved chat history for this session. Files in your workspace will not be touched.',
      detail: target?.title || sessionId,
      confirmLabel: 'Delete Session',
      tone: 'danger',
      onConfirm: () => void openmi.deleteSession(sessionId),
    });
  };

  const requestUndoCheckpoint = (checkpointId: string) => {
    if (openmi.isRunning && !openmi.isPaused) {
      openmi.showToast('Cannot undo while the AI is actively running. Pause or stop it first.');
      return;
    }
    const cp = openmi.checkpoints.find((c) => c.checkpointId === checkpointId);
    const fileList = cp?.files?.length ? cp.files.join(', ') : 'checkpoint files';
    const folderNote = cp?.workspaceRoot ? `\nFolder: ${cp.workspaceRoot}` : '';
    setConfirmDialog({
      title: 'Restore files from checkpoint?',
      description:
        'This overwrites the current files on disk with the exact bytes saved before this change (or deletes newly created files).',
      detail: `${fileList}${folderNote}`,
      confirmLabel: 'Restore Files',
      tone: 'warning',
      onConfirm: () => void openmi.undoCheckpoint(checkpointId),
    });
  };

  const viewingDifferentRunningSession = Boolean(
    openmi.runningSessionId && openmi.runningSessionId !== openmi.activeSessionId
  );
  const runningSessionTitle = openmi.sessions.find(
    (s) => s.sessionId === openmi.runningSessionId
  )?.title;
  const pendingApprovalSessionIds = openmi.pendingApprovals.map((a) => a.sessionId);

  return (
    <MotionConfig reducedMotion="user">
      <div className="h-screen w-screen bg-[#09090B] text-zinc-100 overflow-hidden relative">
        <AnimatePresence mode="wait">
          {openmi.config === null ? (
            /* Brief smooth boot splash while initial IPC config loads */
            <motion.div
              key="boot-splash"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.18, ease: EASE_OUT_EXPO } }}
              className="h-full w-full flex flex-col items-center justify-center gap-3 bg-[#09090B]"
            >
              <motion.div
                animate={{ scale: [1, 1.06, 1], opacity: [0.85, 1, 0.85] }}
                transition={{ duration: 1.8, repeat: Infinity, ease: 'easeInOut' }}
              >
                <OpenmiLogo size={54} />
              </motion.div>
            </motion.div>
          ) : showSetup ? (
            /* Multi-Step Animated Setup Wizard */
            <SetupScreen
              key="setup-screen"
              config={openmi.config}
              workspace={openmi.workspace}
              cloudAuth={openmi.cloudAuth}
              onSaveConfig={openmi.updateConfig}
              onPickWorkspace={openmi.pickWorkspace}
              onOpenWorkspace={openmi.openWorkspace}
              onChangePermissionMode={openmi.changePermissionMode}
              onRefreshCloud={openmi.refreshCloudData}
              onToast={openmi.showToast}
              onComplete={handleCompleteSetup}
            />
          ) : (
            /* Main Workspace Shell */
            <motion.div
              key="main-workspace"
              initial={{ opacity: 0, scale: 0.99 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.985 }}
              transition={{ duration: 0.24, ease: EASE_OUT_EXPO }}
              className="h-full w-full flex flex-col bg-[#09090B] text-zinc-100 overflow-hidden"
            >
              {/* Top Bar */}
              <TopBar
                workspace={openmi.workspace}
                config={openmi.config}
                cloudModels={openmi.cloudModels}
                remoteStatus={openmi.remoteStatus}
                isRunning={openmi.isRunning}
                isPaused={openmi.isPaused}
                sidebarOpen={sidebarOpen}
                onToggleSidebar={() => setSidebarOpen((v) => !v)}
                onPickWorkspace={() => void openmi.pickWorkspace()}
                onChangePermissionMode={(m) => void openmi.changePermissionMode(m)}
                onSelectModel={(src, model, prov) => void openmi.selectModel(src, model, prov)}
                onTogglePause={() => void openmi.togglePause()}
                onCancelRun={() => void openmi.cancelRun()}
                onOpenRemote={() => setRemoteOpen(true)}
                onOpenSettings={() => setSettingsOpen(true)}
              />

              {/* Medium-Sized In-App GitHub Release Update Banner */}
              <UpdateBanner
                updater={openmi.updaterState}
                dismissed={updateBannerDismissed}
                onDismiss={() => setUpdateBannerDismissed(true)}
                onInstall={() => void openmi.installUpdate()}
                onRetry={() => void openmi.installUpdate()}
              />

              {/* Main Split Layout */}
              <div className="flex-1 flex min-h-0">
                <AnimatePresence initial={false}>
                  {sidebarOpen && (
                    <motion.div
                      key="sidebar-shell"
                      initial={{ width: 0, opacity: 0 }}
                      animate={{ width: 256, opacity: 1 }}
                      exit={{ width: 0, opacity: 0 }}
                      transition={SPRING_SMOOTH}
                      className="shrink-0 overflow-hidden h-full"
                    >
                      <Sidebar
                        workspace={openmi.workspace}
                        recentWorkspaces={openmi.config?.recentWorkspaces ?? []}
                        sessions={openmi.sessions}
                        activeSessionId={openmi.activeSessionId}
                        runningSessionId={openmi.runningSessionId}
                        isRunning={openmi.isRunning}
                        isPaused={openmi.isPaused}
                        pendingApprovalSessionIds={pendingApprovalSessionIds}
                        checkpoints={openmi.checkpoints}
                        onNewSession={() => void openmi.newSession()}
                        onSelectSession={(id) => void openmi.selectSession(id)}
                        onDeleteSession={requestDeleteSession}
                        onOpenWorkspace={(p) => void openmi.openWorkspace(p)}
                        onUndoCheckpoint={requestUndoCheckpoint}
                        onOpenAbout={() => setAboutOpen(true)}
                      />
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Main Panel: Live Feed + Approval Bar + Prompt Composer */}
                <main className="flex-1 flex flex-col min-w-0 bg-[#09090B]">
                  {/* Background Running Session Banner so switching tabs never loses sight of active work */}
                  {viewingDifferentRunningSession && openmi.runningSessionId && (
                    <div className="mx-4 mt-2.5 px-3.5 py-2 rounded-xl border border-pink-500/30 bg-pink-500/10 flex items-center justify-between gap-3 text-xs">
                      <div className="flex items-center gap-2 min-w-0 text-pink-100">
                        <Loader2 className="w-3.5 h-3.5 text-pink-400 animate-spin shrink-0" />
                        <span className="truncate">
                          AI is {openmi.isPaused ? 'paused' : 'running'} in{' '}
                          <strong className="font-semibold">
                            {runningSessionTitle || 'another chat'}
                          </strong>
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void openmi.selectSession(openmi.runningSessionId!)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-pink-500/20 hover:bg-pink-500/30 border border-pink-500/40 text-pink-100 font-medium shrink-0 transition-colors"
                      >
                        <span>Switch back</span>
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    </div>
                  )}

                  <ActionFeed
                    workspace={openmi.workspace}
                    turns={openmi.turns}
                    undoDisabled={openmi.isRunning && !openmi.isPaused}
                    onPickWorkspace={() => void openmi.pickWorkspace()}
                    onUndoCheckpoint={requestUndoCheckpoint}
                    onQuickPrompt={(p) => void openmi.sendPrompt(p)}
                  />

                  <AnimatePresence>
                    {openmi.pendingApproval && (
                      <ApprovalBar
                        key={openmi.pendingApproval.requestId}
                        request={openmi.pendingApproval}
                        isOtherSession={openmi.pendingApproval.sessionId !== openmi.activeSessionId}
                        onJumpToSession={() =>
                          void openmi.selectSession(openmi.pendingApproval!.sessionId)
                        }
                        onRespond={(d) => void openmi.respondApproval(d)}
                        onApproveAndTrust={() => void openmi.approveAndTrust()}
                      />
                    )}
                  </AnimatePresence>

                  <PromptBar
                    disabled={!openmi.workspace}
                    isRunning={openmi.isRunning}
                    isPaused={openmi.isPaused && openmi.runningSessionId === openmi.activeSessionId}
                    onSend={(p) => void openmi.sendPrompt(p)}
                    onCancel={() => void openmi.cancelRun()}
                  />
                </main>
              </div>

              {/* Slide-Over Settings Drawer */}
              <SettingsDrawer
                open={settingsOpen}
                config={openmi.config}
                cloudAuth={openmi.cloudAuth}
                cloudCredits={openmi.cloudCredits}
                freePoolPct={openmi.freePoolPct}
                cloudProviders={openmi.cloudProviders}
                onClose={() => setSettingsOpen(false)}
                onSaveConfig={openmi.updateConfig}
                onRefreshCloud={openmi.refreshCloudData}
                onToast={openmi.showToast}
                onRerunSetup={handleRerunSetup}
              />

              {/* Remote Control Modal for Openmi Android */}
              <RemoteControlModal
                open={remoteOpen}
                config={openmi.config}
                status={openmi.remoteStatus}
                onClose={() => setRemoteOpen(false)}
                onToast={openmi.showToast}
                onStatusUpdated={openmi.setRemoteStatus}
                onRequestConfirm={(opts) => setConfirmDialog({ ...opts, tone: 'danger' })}
              />

              {/* About Modal */}
              <AboutModal
                open={aboutOpen}
                version={openmi.appVersion}
                updaterState={openmi.updaterState}
                onCheckUpdates={handleCheckUpdates}
                onClose={() => setAboutOpen(false)}
              />
            </motion.div>
          )}
        </AnimatePresence>

        {/* Confirmation Modal for Destructive Actions (Delete, Undo, Revoke) */}
        <ConfirmModal dialog={confirmDialog} onClose={() => setConfirmDialog(null)} />

        {/* Full-Screen Mandatory Update Overlay (always requires explicit user approval) */}
        <MandatoryUpdateOverlay
          updater={openmi.updaterState}
          onInstall={() => void openmi.installUpdate()}
          onRetry={handleCheckUpdates}
        />

        {/* Animated Toast Notification positioned at top-right so it never blocks the prompt composer */}
        <AnimatePresence>
          {openmi.toast && (
            <motion.div
              key={openmi.toast}
              role="status"
              aria-live="polite"
              initial={{ opacity: 0, y: -12, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -8, scale: 0.96 }}
              transition={SPRING_SNAPPY}
              className="fixed top-14 right-4 z-50 max-w-sm flex items-center gap-2.5 px-3.5 py-2 rounded-xl bg-[#16161B]/95 backdrop-blur-md border border-pink-500/40 text-xs text-zinc-100 shadow-[0_8px_30px_rgba(0,0,0,0.45)]"
            >
              <span className="leading-snug">{openmi.toast}</span>
              <button
                type="button"
                onClick={openmi.dismissToast}
                aria-label="Dismiss notification"
                className="p-0.5 rounded text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.08] shrink-0 transition-colors"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}
