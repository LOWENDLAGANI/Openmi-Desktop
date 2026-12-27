import React, { useState } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'framer-motion';
import { AboutModal } from './components/AboutModal';
import { ActionFeed } from './components/ActionFeed';
import { ApprovalBar } from './components/ApprovalBar';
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
                        checkpoints={openmi.checkpoints}
                        onNewSession={() => void openmi.newSession()}
                        onSelectSession={(id) => void openmi.selectSession(id)}
                        onDeleteSession={(id) => void openmi.deleteSession(id)}
                        onOpenWorkspace={(p) => void openmi.openWorkspace(p)}
                        onUndoCheckpoint={(id) => void openmi.undoCheckpoint(id)}
                        onOpenAbout={() => setAboutOpen(true)}
                      />
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Main Panel: Live Feed + Approval Bar + Prompt Composer */}
                <main className="flex-1 flex flex-col min-w-0 bg-[#09090B]">
                  <ActionFeed
                    workspace={openmi.workspace}
                    turns={openmi.turns}
                    onPickWorkspace={() => void openmi.pickWorkspace()}
                    onUndoCheckpoint={(id) => void openmi.undoCheckpoint(id)}
                    onQuickPrompt={(p) => void openmi.sendPrompt(p)}
                  />

                  <AnimatePresence>
                    {openmi.pendingApproval && (
                      <ApprovalBar
                        key={openmi.pendingApproval.requestId}
                        request={openmi.pendingApproval}
                        onRespond={(d) => void openmi.respondApproval(d)}
                      />
                    )}
                  </AnimatePresence>

                  <PromptBar
                    disabled={!openmi.workspace}
                    isRunning={openmi.isRunning}
                    isPaused={openmi.isPaused}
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

        {/* Full-Screen Mandatory Auto-Update Overlay (Admin Panel Force Update on Launch) */}
        <MandatoryUpdateOverlay
          updater={openmi.updaterState}
          onRetry={handleCheckUpdates}
        />

        {/* Animated Toast Notification (visible in both Setup and Workspace) */}
        <AnimatePresence>
          {openmi.toast && (
            <motion.div
              key={openmi.toast}
              initial={{ opacity: 0, y: 16, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 10, scale: 0.96 }}
              transition={SPRING_SNAPPY}
              className="fixed bottom-20 right-5 z-50 px-3.5 py-2 rounded-xl bg-[#16161B]/95 backdrop-blur-md border border-pink-500/40 text-xs text-zinc-100 shadow-[0_8px_30px_rgba(0,0,0,0.45)]"
            >
              {openmi.toast}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}
