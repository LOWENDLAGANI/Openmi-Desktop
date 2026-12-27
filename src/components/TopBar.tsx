import React from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  FolderOpen,
  Minus,
  PanelLeft,
  Pause,
  Play,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Square,
  X,
} from 'lucide-react';
import type {
  ByokProviderId,
  CloudModel,
  OpenmiConfig,
  PermissionMode,
  RemoteStatus,
  WorkspaceInfo,
} from '../types/openmi';
import { SPRING_SNAPPY } from '../lib/motion';
import { OpenmiLogo } from './OpenmiLogo';

interface TopBarProps {
  workspace: WorkspaceInfo | null;
  config: OpenmiConfig | null;
  cloudModels: CloudModel[];
  remoteStatus: RemoteStatus | null;
  isRunning: boolean;
  isPaused: boolean;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  onPickWorkspace: () => void;
  onChangePermissionMode: (mode: PermissionMode) => void;
  onSelectModel: (source: 'cloud' | 'byok', model: string, providerId?: ByokProviderId) => void;
  onTogglePause: () => void;
  onCancelRun: () => void;
  onOpenRemote: () => void;
  onOpenSettings: () => void;
}

const MODES: Array<{ id: PermissionMode; label: string; color: string }> = [
  { id: 'read-only', label: 'read-only', color: 'text-zinc-300' },
  { id: 'ask', label: 'ask', color: 'text-pink-300' },
  { id: 'trusted', label: 'trusted', color: 'text-purple-300' },
];

export const TopBar: React.FC<TopBarProps> = ({
  workspace,
  config,
  cloudModels,
  remoteStatus,
  isRunning,
  isPaused,
  sidebarOpen,
  onToggleSidebar,
  onPickWorkspace,
  onChangePermissionMode,
  onSelectModel,
  onTogglePause,
  onCancelRun,
  onOpenRemote,
  onOpenSettings,
}) => {
  const activeMode: PermissionMode =
    workspace?.permissionMode ?? config?.defaultPermissionMode ?? 'ask';

  const currentModelValue = config
    ? config.activeSource === 'cloud'
      ? `cloud::${config.activeModel}`
      : `byok::${config.activeProvider}::${config.activeModel}`
    : 'cloud::openmi-default';

  const handleModelChange = (val: string) => {
    const parts = val.split('::');
    if (parts[0] === 'cloud' && parts[1]) {
      onSelectModel('cloud', parts[1]);
    } else if (parts[0] === 'byok' && parts[1] && parts[2]) {
      onSelectModel('byok', parts[2], parts[1] as ByokProviderId);
    }
  };

  const enabledByokProviders = config
    ? Object.values(config.providers).filter((p) => p.enabled || (p.apiKey && p.id !== 'ollama'))
    : [];

  return (
    <header className="h-12 shrink-0 bg-[#111114] border-b border-white/[0.08] flex items-center justify-between px-3 gap-2 app-drag select-none">
      {/* Left: Sidebar toggle, Logo & Workspace Picker */}
      <div className="flex items-center gap-2 min-w-0 app-no-drag">
        <motion.button
          type="button"
          whileHover={{ scale: 1.06 }}
          whileTap={{ scale: 0.92 }}
          transition={SPRING_SNAPPY}
          onClick={onToggleSidebar}
          title={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
          className={`p-1.5 rounded-lg transition-colors ${
            sidebarOpen
              ? 'text-zinc-200 bg-white/[0.05]'
              : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06]'
          }`}
        >
          <PanelLeft className="w-4 h-4" />
        </motion.button>

        <div className="flex items-center gap-2 pr-1">
          <OpenmiLogo size={22} />
          <span className="text-xs font-semibold tracking-tight text-zinc-100 hidden md:inline">
            Openmi
          </span>
        </div>

        <div className="h-4 w-px bg-white/[0.08] mx-0.5" />

        <motion.button
          type="button"
          whileHover={{ scale: 1.02 }}
          whileTap={{ scale: 0.97 }}
          transition={SPRING_SNAPPY}
          onClick={onPickWorkspace}
          title={workspace ? workspace.path : 'Select workspace folder'}
          className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-[#09090B] hover:bg-[#17171C] border border-white/[0.08] hover:border-pink-500/35 text-xs text-zinc-200 max-w-[230px] transition-colors"
        >
          <FolderOpen className="w-3.5 h-3.5 text-pink-400 shrink-0" />
          <span className="truncate font-medium">
            {workspace ? workspace.name : 'Select Folder'}
          </span>
        </motion.button>

        {/* PathGuard Mode Pill with Spring Sliding Indicator */}
        <div
          className="flex items-center p-0.5 rounded-lg bg-[#09090B] border border-white/[0.08]"
          title="PathGuard Permission Mode"
        >
          {MODES.map((m) => {
            const active = activeMode === m.id;
            const Icon =
              m.id === 'read-only' ? Shield : m.id === 'ask' ? ShieldAlert : ShieldCheck;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => onChangePermissionMode(m.id)}
                className={`relative flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors ${
                  active ? 'text-zinc-100' : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="topbar-mode-pill"
                    transition={SPRING_SNAPPY}
                    className="absolute inset-0 rounded-md bg-gradient-to-r from-pink-500/20 to-purple-500/20 border border-pink-500/35"
                  />
                )}
                <Icon className={`relative z-10 w-3 h-3 ${active ? m.color : ''}`} />
                <span className="relative z-10 hidden lg:inline">{m.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Right: Model Selector, Pause/Take Over, Settings & Window Controls */}
      <div className="flex items-center gap-2 app-no-drag">
        {/* Model Selector */}
        <select
          value={currentModelValue}
          onChange={(e) => handleModelChange(e.target.value)}
          aria-label="Select model"
          className="h-7 max-w-[210px] rounded-lg bg-[#09090B] border border-white/[0.08] hover:border-purple-500/40 focus:border-pink-500/60 focus:outline-none px-2 text-xs text-zinc-200 truncate transition-colors"
        >
          <optgroup label="Openmi Cloud">
            {cloudModels.length > 0 ? (
              cloudModels.map((m) => (
                <option key={m.id} value={`cloud::${m.id}`}>
                  {m.displayName}
                </option>
              ))
            ) : (
              <option value="cloud::openmi-default">Openmi Cloud (default)</option>
            )}
          </optgroup>

          {enabledByokProviders.map((prov) => (
            <optgroup key={prov.id} label={`Local BYOK · ${prov.name}`}>
              {(prov.models.length > 0 ? prov.models : [prov.defaultModel || 'custom-model']).map(
                (modelId) => (
                  <option key={`${prov.id}-${modelId}`} value={`byok::${prov.id}::${modelId}`}>
                    {modelId}
                  </option>
                )
              )}
            </optgroup>
          ))}
        </select>

        {/* Prominent Pause / Take Over Button */}
        <AnimatePresence>
          {isRunning && (
            <motion.div
              initial={{ opacity: 0, scale: 0.9, x: 8 }}
              animate={{ opacity: 1, scale: 1, x: 0 }}
              exit={{ opacity: 0, scale: 0.9, x: 8 }}
              transition={SPRING_SNAPPY}
              className="flex items-center gap-1.5"
            >
              <motion.button
                type="button"
                whileHover={{ scale: 1.03 }}
                whileTap={{ scale: 0.96 }}
                onClick={onTogglePause}
                className={`flex items-center gap-1.5 h-7 px-3 rounded-lg text-xs font-medium transition-colors ${
                  isPaused
                    ? 'bg-gradient-to-r from-pink-500 to-purple-500 text-white shadow-[0_0_16px_rgba(236,72,153,0.3)]'
                    : 'bg-pink-500/15 hover:bg-pink-500/25 text-pink-200 border border-pink-500/40'
                }`}
              >
                {isPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                <span>{isPaused ? 'Resume' : 'Pause / Take Over'}</span>
              </motion.button>
              <motion.button
                type="button"
                whileHover={{ scale: 1.03 }}
                whileTap={{ scale: 0.95 }}
                onClick={onCancelRun}
                title="Stop run"
                className="h-7 px-2 rounded-lg text-xs bg-white/[0.05] hover:bg-rose-500/20 text-zinc-300 hover:text-rose-200 border border-white/[0.08] transition-colors"
              >
                Stop
              </motion.button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Remote Control for Openmi Android */}
        <motion.button
          type="button"
          whileHover={{ scale: 1.04 }}
          whileTap={{ scale: 0.95 }}
          transition={SPRING_SNAPPY}
          onClick={onOpenRemote}
          title={
            remoteStatus?.running
              ? `Remote Control active on port ${remoteStatus.port} (${remoteStatus.connectedClients} connected)`
              : 'Remote Control for Openmi Android'
          }
          className={`flex items-center gap-1.5 h-7 px-2 rounded-lg border text-xs font-medium transition-colors ${
            remoteStatus?.running
              ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-200 hover:bg-emerald-500/20'
              : 'bg-transparent border-transparent text-zinc-400 hover:text-pink-300 hover:bg-white/[0.06]'
          }`}
        >
          <span className="relative flex items-center justify-center">
            <Smartphone className="w-3.5 h-3.5" />
            {remoteStatus?.running && (
              <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.9)]" />
            )}
          </span>
          <span className="hidden xl:inline text-[11px]">
            {remoteStatus?.running
              ? remoteStatus.connectedClients > 0
                ? `Remote · ${remoteStatus.connectedClients}`
                : 'Remote'
              : 'Remote'}
          </span>
        </motion.button>

        <motion.button
          type="button"
          whileHover={{ scale: 1.08, rotate: 24 }}
          whileTap={{ scale: 0.92 }}
          transition={SPRING_SNAPPY}
          onClick={onOpenSettings}
          title="Settings, BYOK & Openmi Cloud"
          className="p-1.5 rounded-lg text-zinc-400 hover:text-pink-300 hover:bg-white/[0.06] transition-colors"
        >
          <Settings className="w-4 h-4" />
        </motion.button>

        {/* Frameless Window Controls */}
        <div className="h-4 w-px bg-white/[0.08] mx-0.5" />
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => void window.openmi.windowMinimize()}
            aria-label="Minimize"
            className="w-7 h-7 flex items-center justify-center rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.07] transition-colors"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void window.openmi.windowMaximize()}
            aria-label="Maximize"
            className="w-7 h-7 flex items-center justify-center rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.07] transition-colors"
          >
            <Square className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => void window.openmi.windowClose()}
            aria-label="Close"
            className="w-7 h-7 flex items-center justify-center rounded-md text-zinc-400 hover:text-white hover:bg-rose-500/80 transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </header>
  );
};
