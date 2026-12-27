import React, { useState } from 'react';
import { AboutModal } from './components/AboutModal';
import { ActionFeed } from './components/ActionFeed';
import { ApprovalBar } from './components/ApprovalBar';
import { PromptBar } from './components/PromptBar';
import { SettingsDrawer } from './components/SettingsDrawer';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { useOpenmi } from './hooks/useOpenmi';

export default function App() {
  const openmi = useOpenmi();
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);

  return (
    <div className="h-screen w-screen flex flex-col bg-[#09090B] text-zinc-100 overflow-hidden">
      {/* Top Bar */}
      <TopBar
        workspace={openmi.workspace}
        config={openmi.config}
        cloudModels={openmi.cloudModels}
        isRunning={openmi.isRunning}
        isPaused={openmi.isPaused}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
        onPickWorkspace={() => void openmi.pickWorkspace()}
        onChangePermissionMode={(m) => void openmi.changePermissionMode(m)}
        onSelectModel={(src, model, prov) => void openmi.selectModel(src, model, prov)}
        onTogglePause={() => void openmi.togglePause()}
        onCancelRun={() => void openmi.cancelRun()}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      {/* Optional Version Gate Banner */}
      {openmi.versionGate && !openmi.versionGate.allowed && (
        <div className="px-4 py-2 bg-pink-500/15 border-b border-pink-500/35 flex items-center justify-between text-xs text-pink-100">
          <span>
            {openmi.versionGate.message ||
              `A newer Openmi Desktop version (v${openmi.versionGate.minVersion}) is available.`}
          </span>
          <button
            type="button"
            onClick={() => void window.openmi.openExternal(openmi.versionGate!.downloadUrl)}
            className="px-2.5 py-1 rounded-md bg-pink-500 text-white font-medium"
          >
            Update
          </button>
        </div>
      )}

      {/* Main Split Layout */}
      <div className="flex-1 flex min-h-0">
        {sidebarOpen && (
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
        )}

        {/* Main Panel: Live Feed + Approval Bar + Prompt Composer */}
        <main className="flex-1 flex flex-col min-w-0 bg-[#09090B]">
          <ActionFeed
            workspace={openmi.workspace}
            turns={openmi.turns}
            onPickWorkspace={() => void openmi.pickWorkspace()}
            onUndoCheckpoint={(id) => void openmi.undoCheckpoint(id)}
            onQuickPrompt={(p) => void openmi.sendPrompt(p)}
          />

          {openmi.pendingApproval && (
            <ApprovalBar
              request={openmi.pendingApproval}
              onRespond={(d) => void openmi.respondApproval(d)}
            />
          )}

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
      />

      {/* About Modal */}
      <AboutModal
        open={aboutOpen}
        version={openmi.appVersion}
        onClose={() => setAboutOpen(false)}
      />

      {/* Subtle Toast Notification */}
      {openmi.toast && (
        <div className="fixed bottom-24 right-5 z-50 px-3.5 py-2 rounded-xl bg-[#16161B] border border-pink-500/40 text-xs text-zinc-100 shadow-lg">
          {openmi.toast}
        </div>
      )}
    </div>
  );
}
