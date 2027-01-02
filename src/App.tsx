import React, { useMemo, useState } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'framer-motion';
import { ArrowRight, Loader2, X } from 'lucide-react';
import { AboutModal } from './components/AboutModal';
import { ActionFeed } from './components/ActionFeed';
import { ApprovalBar } from './components/ApprovalBar';
import { ConfirmModal, type ConfirmDialogState } from './components/ConfirmModal';
import { OpenmiLogo } from './components/OpenmiLogo';
import { PromptBar } from './components/PromptBar';
import { RemoteControlModal } from './components/RemoteControlModal';
import { ReviewPane } from './components/ReviewPane';
import { SettingsDrawer } from './components/SettingsDrawer';
import { SetupScreen } from './components/SetupScreen';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { MandatoryUpdateOverlay, UpdateBanner } from './components/UpdateBanner';
import { useOpenmi } from './hooks/useOpenmi';
import { useTheme } from './hooks/useTheme';
import { EASE_OUT_EXPO, SPRING_SMOOTH, SPRING_SNAPPY } from './lib/motion';

export default function App() {
  const openmi = useOpenmi();
  const theme = useTheme();
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [reviewPaneOpen, setReviewPaneOpen] = useState(false);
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
      title: 'Delete thread?',
      description:
        'This permanently deletes the saved conversation history for this thread. Files in your workspace will not be touched.',
      detail: target?.title || sessionId,
      confirmLabel: 'Delete Thread',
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

  const activeSessionTitle = openmi.sessions.find(
    (s) => s.sessionId === openmi.activeSessionId
  )?.title;

  const viewingDifferentRunningSession = Boolean(
    openmi.runningSessionId && openmi.runningSessionId !== openmi.activeSessionId
  );
  const runningSessionTitle = openmi.sessions.find(
    (s) => s.sessionId === openmi.runningSessionId
  )?.title;
  const pendingApprovalSessionIds = openmi.pendingApprovals.map((a) => a.sessionId);

  // Aggregate diff summary for the TopBar Changes pill
  const diffStats = useMemo(() => {
    const files = new Set<string>();
    let added = 0;
    let removed = 0;
    for (const turn of openmi.turns) {
      for (const item of turn.items) {
        if (!item.diff) continue;
        files.add(item.diff.filePath);
        added += item.diff.addedLines;
        removed += item.diff.removedLines;
      }
    }
    return { fileCount: files.size, added, removed };
  }, [openmi.turns]);

  return (
    <MotionConfig reducedMotion="user">
      <div className="h-screen w-screen bg-[var(--bg-app)] text-[var(--text-primary)] overflow-hidden relative">
        <AnimatePresence mode="wait">
          {openmi.config === null ? (
            /* Brief smooth boot splash while initial IPC config loads */
            <motion.div
              key="boot-splash"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.18, ease: EASE_OUT_EXPO } }}
              className="h-full w-full flex flex-col items-center justify-center gap-3 bg-[var(--bg-app)]"
            >
              <motion.div
                animate={{ scale: [1, 1.05, 1], opacity: [0.85, 1, 0.85] }}
                transition={{ duration: 1.8, repeat: Infinity, ease: 'easeInOut' }}
              >
                <OpenmiLogo size={50} />
              </motion.div>
            </motion.div>
          ) : showSetup ? (
            /* Multi-Step Setup Wizard */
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
            /* Main Codex-Style Three-Pane Workspace Shell */
            <motion.div
              key="main-workspace"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2, ease: EASE_OUT_EXPO }}
              className="h-full w-full flex bg-[var(--bg-app)] text-[var(--text-primary)] overflow-hidden"
            >
              {/* Left Sidebar (Full Height like Codex) */}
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
                      remoteStatus={openmi.remoteStatus}
                      themePreference={theme.preference}
                      onChangeTheme={theme.setPreference}
                      onNewSession={() => void openmi.newSession()}
                      onSelectSession={(id) => void openmi.selectSession(id)}
                      onDeleteSession={requestDeleteSession}
                      onOpenWorkspace={(p) => void openmi.openWorkspace(p)}
                      onPickWorkspace={() => void openmi.pickWorkspace()}
                      onUndoCheckpoint={requestUndoCheckpoint}
                      onOpenRemote={() => setRemoteOpen(true)}
                      onOpenSettings={() => setSettingsOpen(true)}
                      onOpenAbout={() => setAboutOpen(true)}
                    />
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Center Column: TopBar + Update Banner + Thread + Composer */}
              <div className="flex-1 flex flex-col min-w-0 h-full">
                <TopBar
                  workspace={openmi.workspace}
                  activeSessionTitle={activeSessionTitle}
                  remoteStatus={openmi.remoteStatus}
                  isRunning={openmi.isRunning}
                  isPaused={openmi.isPaused}
                  sidebarOpen={sidebarOpen}
                  reviewPaneOpen={reviewPaneOpen}
                  changedFileCount={diffStats.fileCount}
                  totalAddedLines={diffStats.added}
                  totalRemovedLines={diffStats.removed}
                  onToggleSidebar={() => setSidebarOpen((v) => !v)}
                  onToggleReviewPane={() => setReviewPaneOpen((v) => !v)}
                  onPickWorkspace={() => void openmi.pickWorkspace()}
                  onTogglePause={() => void openmi.togglePause()}
                  onCancelRun={() => void openmi.cancelRun()}
                  onOpenRemote={() => setRemoteOpen(true)}
                />

                <UpdateBanner
                  updater={openmi.updaterState}
                  dismissed={updateBannerDismissed}
                  onDismiss={() => setUpdateBannerDismissed(true)}
                  onInstall={() => void openmi.installUpdate()}
                  onRetry={() => void openmi.installUpdate()}
                />

                <div className="flex-1 flex min-h-0">
                  {/* Center Thread + Composer */}
                  <main className="flex-1 flex flex-col min-w-0 bg-[var(--bg-app)]">
                    {viewingDifferentRunningSession && openmi.runningSessionId && (
                      <div className="mx-4 sm:mx-6 mt-2.5">
                        <div className="max-w-3xl mx-auto px-3.5 py-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] flex items-center justify-between gap-3 text-xs">
                          <div className="flex items-center gap-2 min-w-0 text-[var(--text-secondary)]">
                            <Loader2 className="w-3.5 h-3.5 text-[var(--text-primary)] animate-spin shrink-0" />
                            <span className="truncate">
                              Agent is {openmi.isPaused ? 'paused' : 'running'} in{' '}
                              <strong className="font-medium text-[var(--text-primary)]">
                                {runningSessionTitle || 'another thread'}
                              </strong>
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => void openmi.selectSession(openmi.runningSessionId!)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--bg-app)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-subtle)] text-[var(--text-primary)] font-medium shrink-0 transition-colors"
                          >
                            <span>Switch back</span>
                            <ArrowRight className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    )}

                    <ActionFeed
                      workspace={openmi.workspace}
                      turns={openmi.turns}
                      cloudCredits={openmi.cloudCredits}
                      onPickWorkspace={() => void openmi.pickWorkspace()}
                      onQuickPrompt={(p) => void openmi.sendPrompt(p)}
                    />

                    <AnimatePresence>
                      {openmi.pendingApproval && (
                        <ApprovalBar
                          key={openmi.pendingApproval.requestId}
                          request={openmi.pendingApproval}
                          isOtherSession={
                            openmi.pendingApproval.sessionId !== openmi.activeSessionId
                          }
                          onJumpToSession={() =>
                            void openmi.selectSession(openmi.pendingApproval!.sessionId)
                          }
                          onRespond={(d, answer) => void openmi.respondApproval(d, answer)}
                          onApproveAndTrust={
                            openmi.pendingApproval.action === 'computer_use' ||
                            openmi.pendingApproval.action === 'question' ||
                            openmi.pendingApproval.action === 'outside_workspace'
                              ? undefined
                              : () => void openmi.approveAndTrust()
                          }
                        />
                      )}
                    </AnimatePresence>

                    <PromptBar
                      disabled={!openmi.workspace}
                      isRunning={openmi.isRunning}
                      isPaused={
                        openmi.isPaused && openmi.runningSessionId === openmi.activeSessionId
                      }
                      workspace={openmi.workspace}
                      config={openmi.config}
                      cloudModels={openmi.cloudModels}
                      computerUseStatus={openmi.computerUseStatus}
                      onSend={(p) => void openmi.sendPrompt(p)}
                      onCancel={() => void openmi.cancelRun()}
                      onSelectModel={(src, model, prov, effort) =>
                        void openmi.selectModel(src, model, prov, effort)
                      }
                      onChangePermissionMode={(m) => void openmi.changePermissionMode(m)}
                      onUpdateComputerUseConfig={(patch) =>
                        void openmi.updateComputerUseConfig(patch)
                      }
                      onEmergencyStopComputerUse={() => void openmi.emergencyStopComputerUse()}
                    />
                  </main>

                  {/* Right Collapsible Review / Changes Pane */}
                  <AnimatePresence initial={false}>
                    {reviewPaneOpen && (
                      <motion.div
                        key="review-pane-shell"
                        initial={{ width: 0, opacity: 0 }}
                        animate={{ width: 380, opacity: 1 }}
                        exit={{ width: 0, opacity: 0 }}
                        transition={SPRING_SMOOTH}
                        className="shrink-0 overflow-hidden h-full"
                      >
                        <ReviewPane
                          turns={openmi.turns}
                          checkpoints={openmi.checkpoints}
                          undoDisabled={openmi.isRunning && !openmi.isPaused}
                          onUndoCheckpoint={requestUndoCheckpoint}
                          onClose={() => setReviewPaneOpen(false)}
                        />
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </div>

              {/* Slide-Over Settings Drawer */}
              <SettingsDrawer
                open={settingsOpen}
                config={openmi.config}
                cloudAuth={openmi.cloudAuth}
                cloudCredits={openmi.cloudCredits}
                freePoolPct={openmi.freePoolPct}
                cloudProviders={openmi.cloudProviders}
                themePreference={theme.preference}
                onChangeTheme={theme.setPreference}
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

        {/* Full-Screen Mandatory Update Overlay */}
        <MandatoryUpdateOverlay
          updater={openmi.updaterState}
          onInstall={() => void openmi.installUpdate()}
          onRetry={handleCheckUpdates}
        />

        {/* Subtle Codex-Style Toast Notification */}
        <AnimatePresence>
          {openmi.toast && (
            <motion.div
              key={openmi.toast}
              role="status"
              aria-live="polite"
              initial={{ opacity: 0, y: -10, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -8, scale: 0.97 }}
              transition={SPRING_SNAPPY}
              style={{ boxShadow: 'var(--shadow-popover)' }}
              className="fixed top-14 right-4 z-50 max-w-sm flex items-center gap-2.5 px-3.5 py-2 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-xs text-[var(--text-primary)]"
            >
              <span className="leading-snug">{openmi.toast}</span>
              <button
                type="button"
                onClick={openmi.dismissToast}
                aria-label="Dismiss notification"
                className="p-0.5 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] shrink-0 transition-colors"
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
