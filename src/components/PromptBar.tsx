import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  MousePointerClick,
  OctagonX,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Square,
} from 'lucide-react';
import {
  REASONING_EFFORT_OPTIONS,
  getReasoningEffortOption,
  normalizeReasoningEffort,
  type ByokProviderId,
  type CloudModel,
  type ComputerUseApprovalMode,
  type ComputerUseConfig,
  type ComputerUseStatus,
  type OpenmiConfig,
  type PermissionMode,
  type ReasoningEffort,
  type WorkspaceInfo,
} from '../types/openmi';
import { SPRING_SNAPPY } from '../lib/motion';

interface PromptBarProps {
  disabled: boolean;
  isRunning: boolean;
  isPaused: boolean;
  workspace: WorkspaceInfo | null;
  config: OpenmiConfig | null;
  cloudModels: CloudModel[];
  computerUseStatus?: ComputerUseStatus | null;
  onSend: (prompt: string) => void;
  onCancel: () => void;
  onSelectModel: (
    source: 'cloud' | 'byok',
    model: string,
    providerId?: ByokProviderId,
    reasoningEffort?: ReasoningEffort
  ) => void;
  onChangePermissionMode: (mode: PermissionMode) => void;
  onUpdateComputerUseConfig?: (patch: Partial<ComputerUseConfig>) => void;
  onEmergencyStopComputerUse?: () => void;
}

const COMPUTER_USE_MODES: Array<{
  id: ComputerUseApprovalMode;
  label: string;
  description: string;
}> = [
  {
    id: 'auto',
    label: 'Auto (AI Cursor)',
    description: 'Glide AI cursor & act autonomously; pause on Submit/Pay/passwords',
  },
  {
    id: 'suggest',
    label: 'Suggest',
    description: 'Highlight target on screen and wait for approval before every action',
  },
  {
    id: 'full-auto',
    label: 'Full-Auto',
    description: 'Run without approval pauses (global kill-switch stays active)',
  },
];

const MODES: Array<{
  id: PermissionMode;
  label: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: 'read-only',
    label: 'Read-only',
    description: 'Inspect code without modifying files or running commands (read-only MCP allowed)',
    icon: Shield,
  },
  {
    id: 'plan',
    label: 'Plan',
    description: 'Research & design a plan first; edits blocked, shell commands require approval',
    icon: Shield,
  },
  {
    id: 'ask',
    label: 'Ask',
    description: 'Request approval before edits, deletes, or commands',
    icon: ShieldAlert,
  },
  {
    id: 'trusted',
    label: 'Trusted',
    description: 'Run edits & commands automatically with /undo checkpoints',
    icon: ShieldCheck,
  },
];

export const PromptBar: React.FC<PromptBarProps> = ({
  disabled,
  isRunning,
  isPaused,
  workspace,
  config,
  cloudModels,
  computerUseStatus,
  onSend,
  onCancel,
  onSelectModel,
  onChangePermissionMode,
  onUpdateComputerUseConfig,
  onEmergencyStopComputerUse,
}) => {
  const [value, setValue] = useState('');
  const [openMenu, setOpenMenu] = useState<'model' | 'mode' | 'computer-use' | null>(null);
  const [expandedModelKey, setExpandedModelKey] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const menuContainerRef = useRef<HTMLDivElement>(null);

  const activeMode: PermissionMode =
    workspace?.permissionMode ?? config?.defaultPermissionMode ?? 'ask';
  const activeModeInfo = MODES.find((m) => m.id === activeMode) ?? MODES[1];
  const ActiveModeIcon = activeModeInfo.icon;

  const activeReasoningEffort = normalizeReasoningEffort(config?.reasoningEffort);
  const activeReasoningOption = getReasoningEffortOption(activeReasoningEffort);

  const activeModelDisplay = (() => {
    if (!config) return '';
    if (config.activeSource === 'cloud') {
      const found = cloudModels.find((m) => m.id === config.activeModel);
      return found?.displayName || '';
    }
    return config.activeModel || config.providers[config.activeProvider]?.defaultModel || '';
  })();

  const enabledByokProviders = config
    ? Object.values(config.providers).filter((p) => p.enabled || (p.apiKey && p.id !== 'ollama'))
    : [];

  // Auto-resize textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [value]);

  // Reset expanded thinking panel whenever the model popover closes
  useEffect(() => {
    if (openMenu !== 'model') {
      setExpandedModelKey(null);
    }
  }, [openMenu]);

  // Close popovers on outside click or Escape
  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (!menuContainerRef.current?.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenu]);

  const submit = () => {
    const trimmed = value.trim();
    if (!trimmed) return;
    setValue('');
    onSend(trimmed);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!disabled && (!isRunning || isPaused)) {
        submit();
      }
    }
  };

  const placeholder = disabled
    ? 'Select a project folder to start a thread…'
    : isPaused
      ? 'Type a takeover instruction to redirect Openmi…'
      : isRunning
        ? 'Agent is working… Pause to redirect or Stop to cancel'
        : 'Ask Openmi anything… (/undo, /clear)';

  const renderModelRow = (opts: {
    rowKey: string;
    source: 'cloud' | 'byok';
    modelId: string;
    displayName: string;
    providerId?: ByokProviderId;
    selected: boolean;
    mono?: boolean;
  }) => {
    const isExpanded = expandedModelKey === opts.rowKey;
    return (
      <div key={opts.rowKey} className="space-y-0.5">
        <div
          className={`flex items-center rounded-lg transition-colors ${
            opts.selected
              ? 'bg-[var(--bg-surface-active)] text-[var(--text-primary)] font-medium'
              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
          }`}
        >
          <button
            type="button"
            onClick={() => {
              onSelectModel(opts.source, opts.modelId, opts.providerId);
              setOpenMenu(null);
            }}
            className="flex-1 min-w-0 flex items-center justify-between gap-2 pl-2.5 pr-1.5 py-1.5 text-xs text-left"
          >
            <span className={`truncate ${opts.mono ? 'font-mono-code text-[11.5px]' : ''}`}>
              {opts.displayName}
            </span>
            <span className="inline-flex items-center gap-1.5 shrink-0">
              {opts.selected && activeReasoningEffort !== 'auto' && (
                <span className="text-[10.5px] font-normal text-[var(--text-muted)]">
                  {activeReasoningOption.shortLabel}
                </span>
              )}
              {opts.selected && <Check className="w-3.5 h-3.5 shrink-0" />}
            </span>
          </button>

          <button
            type="button"
            aria-label={`Thinking levels for ${opts.displayName}`}
            aria-expanded={isExpanded}
            title="Choose thinking level"
            onClick={(e) => {
              e.stopPropagation();
              setExpandedModelKey((prev) => (prev === opts.rowKey ? null : opts.rowKey));
            }}
            className="shrink-0 w-7 h-7 mr-0.5 rounded-md flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors"
          >
            <ChevronRight
              className={`w-3.5 h-3.5 transition-transform duration-150 ${
                isExpanded ? 'rotate-90 text-[var(--text-primary)]' : ''
              }`}
            />
          </button>
        </div>

        <AnimatePresence initial={false}>
          {isExpanded && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.16 }}
              className="overflow-hidden"
            >
              <div className="ml-2.5 pl-2 border-l border-[var(--border-subtle)] my-1 space-y-0.5">
                <div className="px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  Thinking level
                </div>
                {REASONING_EFFORT_OPTIONS.map((opt) => {
                  const isLevelSelected = opts.selected && activeReasoningEffort === opt.id;
                  return (
                    <button
                      key={`${opts.rowKey}-${opt.id}`}
                      type="button"
                      onClick={() => {
                        onSelectModel(opts.source, opts.modelId, opts.providerId, opt.id);
                        setOpenMenu(null);
                      }}
                      className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-left transition-colors ${
                        isLevelSelected
                          ? 'bg-[var(--bg-surface-active)] text-[var(--text-primary)] font-medium'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-[11.5px] leading-tight">{opt.label}</div>
                        <div className="text-[10.5px] text-[var(--text-muted)] leading-snug truncate">
                          {opt.description}
                        </div>
                      </div>
                      {isLevelSelected && <Check className="w-3 h-3 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    );
  };

  return (
    <div className="px-4 sm:px-6 pb-4 pt-2 bg-[var(--bg-app)] shrink-0">
      <div
        ref={menuContainerRef}
        style={{ boxShadow: 'var(--shadow-composer)' }}
        className="max-w-3xl mx-auto rounded-2xl border border-[var(--border-subtle)] focus-within:border-[var(--border-strong)] bg-[var(--bg-surface)] transition-colors"
      >
        <textarea
          ref={textareaRef}
          rows={1}
          value={value}
          disabled={disabled || (isRunning && !isPaused)}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          className="w-full resize-none bg-transparent px-4 pt-3.5 pb-2 text-[14px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none disabled:opacity-50 min-h-[44px] max-h-[180px]"
        />

        {/* Bottom Composer Toolbar (Codex Style) */}
        <div className="flex items-center justify-between gap-2 px-2.5 pb-2.5 pt-1">
          <div className="flex items-center gap-1 min-w-0 relative">
            {/* Model Selector Popover Trigger */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setOpenMenu((m) => (m === 'model' ? null : 'model'))}
                className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors max-w-[260px]"
              >
                <span className="truncate">{activeModelDisplay}</span>
                {activeReasoningEffort !== 'auto' && (
                  <span className="shrink-0 text-[11px] font-normal text-[var(--text-muted)]">
                    · {activeReasoningOption.shortLabel}
                  </span>
                )}
                <ChevronDown className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
              </button>

              <AnimatePresence>
                {openMenu === 'model' && (
                  <motion.div
                    initial={{ opacity: 0, y: 6, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 4, scale: 0.98 }}
                    transition={SPRING_SNAPPY}
                    style={{ boxShadow: 'var(--shadow-popover)' }}
                    className="absolute bottom-9 left-0 z-40 w-72 max-h-80 overflow-y-auto rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1.5"
                  >
                    <div className="px-2 py-1 text-[10.5px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                      Openmi Cloud
                    </div>
                    {cloudModels.map((m) =>
                      renderModelRow({
                        rowKey: `cloud-${m.id}`,
                        source: 'cloud',
                        modelId: m.id,
                        displayName: m.displayName,
                        selected:
                          config?.activeSource === 'cloud' && config.activeModel === m.id,
                      })
                    )}

                    {enabledByokProviders.map((prov) => (
                      <div key={prov.id} className="mt-1.5 pt-1.5 border-t border-[var(--border-subtle)]">
                        <div className="px-2 py-1 text-[10.5px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                          BYOK · {prov.name}
                        </div>
                        {(prov.models.length > 0
                          ? prov.models
                          : prov.defaultModel
                            ? [prov.defaultModel]
                            : []
                        ).map((modelId) =>
                          renderModelRow({
                            rowKey: `${prov.id}-${modelId}`,
                            source: 'byok',
                            modelId,
                            displayName: modelId,
                            providerId: prov.id,
                            selected:
                              config?.activeSource === 'byok' &&
                              config.activeProvider === prov.id &&
                              config.activeModel === modelId,
                            mono: true,
                          })
                        )}
                      </div>
                    ))}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* Permission Mode Popover Trigger */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setOpenMenu((m) => (m === 'mode' ? null : 'mode'))}
                title="PathGuard permission mode"
                className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors"
              >
                <ActiveModeIcon className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                <span>{activeModeInfo.label}</span>
                <ChevronDown className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
              </button>

              <AnimatePresence>
                {openMenu === 'mode' && (
                  <motion.div
                    initial={{ opacity: 0, y: 6, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 4, scale: 0.98 }}
                    transition={SPRING_SNAPPY}
                    style={{ boxShadow: 'var(--shadow-popover)' }}
                    className="absolute bottom-9 left-0 z-40 w-64 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1.5 space-y-0.5"
                  >
                    <div className="px-2 py-1 text-[10.5px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                      PathGuard Permissions
                    </div>
                    {MODES.map((m) => {
                      const Icon = m.icon;
                      const selected = activeMode === m.id;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => {
                            onChangePermissionMode(m.id);
                            setOpenMenu(null);
                          }}
                          className={`w-full flex items-start gap-2.5 px-2.5 py-2 rounded-lg text-left transition-colors ${
                            selected
                              ? 'bg-[var(--bg-surface-active)] text-[var(--text-primary)]'
                              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[var(--text-muted)]" />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-medium">{m.label}</span>
                              {selected && <Check className="w-3.5 h-3.5 shrink-0" />}
                            </div>
                            <p className="text-[11px] text-[var(--text-muted)] leading-snug mt-0.5">
                              {m.description}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* Computer-Use Popover Trigger */}
            {onUpdateComputerUseConfig && (() => {
              const activeModelMainAgentOnly =
                config?.activeSource === 'cloud' &&
                cloudModels.some((m) => m.id === config.activeModel && m.mainAgentOnly);
              return (
              <div className="relative">
                <button
                  type="button"
                  disabled={activeModelMainAgentOnly}
                  onClick={() =>
                    setOpenMenu((m) => (m === 'computer-use' ? null : 'computer-use'))
                  }
                  title={
                    activeModelMainAgentOnly
                      ? 'Main Agent Only — Swarm, subagents, and Computer-Use are disabled for this model'
                      : 'Computer-Use Harness (AI cursor + browser/OS automation)'
                  }
                  className={`inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg text-xs font-medium transition-colors ${
                    activeModelMainAgentOnly
                      ? 'text-[var(--text-faint)] opacity-60 cursor-not-allowed'
                      : computerUseStatus?.running
                        ? 'bg-[var(--accent-primary)]/15 text-[var(--accent-primary)]'
                        : computerUseStatus?.enabled === false
                          ? 'text-[var(--text-faint)] hover:text-[var(--text-secondary)] hover:bg-[var(--bg-surface-hover)]'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
                  }`}
                >
                  <MousePointerClick className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {activeModelMainAgentOnly
                      ? 'Main only'
                      : computerUseStatus?.enabled === false
                        ? 'CU Off'
                        : `CU · ${computerUseStatus?.approvalMode ?? config?.computerUse?.approvalMode ?? 'auto'}`}
                  </span>
                  {!activeModelMainAgentOnly && <ChevronDown className="w-3 h-3 text-[var(--text-muted)] shrink-0" />}
                </button>

                <AnimatePresence>
                  {openMenu === 'computer-use' && (
                    <motion.div
                      initial={{ opacity: 0, y: 6, scale: 0.98 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: 4, scale: 0.98 }}
                      transition={SPRING_SNAPPY}
                      style={{ boxShadow: 'var(--shadow-popover)' }}
                      className="absolute bottom-9 left-0 z-40 w-72 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1.5 space-y-1"
                    >
                      <div className="flex items-center justify-between px-2 py-1">
                        <span className="text-[10.5px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                          Computer-Use Harness
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateComputerUseConfig({
                              enabled: !(computerUseStatus?.enabled ?? config?.computerUse?.enabled ?? true),
                            })
                          }
                          className={`px-2 py-0.5 rounded-md text-[10.5px] font-medium border transition-colors ${
                            (computerUseStatus?.enabled ?? config?.computerUse?.enabled ?? true)
                              ? 'bg-[var(--accent-primary)]/15 border-[var(--accent-primary)]/40 text-[var(--accent-primary)]'
                              : 'bg-[var(--bg-app)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                          }`}
                        >
                          {(computerUseStatus?.enabled ?? config?.computerUse?.enabled ?? true)
                            ? 'Enabled'
                            : 'Disabled'}
                        </button>
                      </div>

                      {COMPUTER_USE_MODES.map((m) => {
                        const activeCuMode =
                          computerUseStatus?.approvalMode ?? config?.computerUse?.approvalMode ?? 'auto';
                        const selected = activeCuMode === m.id;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => {
                              onUpdateComputerUseConfig({ approvalMode: m.id, enabled: true });
                              setOpenMenu(null);
                            }}
                            className={`w-full flex items-start gap-2.5 px-2.5 py-2 rounded-lg text-left transition-colors ${
                              selected
                                ? 'bg-[var(--bg-surface-active)] text-[var(--text-primary)]'
                                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-medium">{m.label}</span>
                                {selected && <Check className="w-3.5 h-3.5 shrink-0" />}
                              </div>
                              <p className="text-[11px] text-[var(--text-muted)] leading-snug mt-0.5">
                                {m.description}
                              </p>
                            </div>
                          </button>
                        );
                      })}

                      <div className="px-2.5 pt-1.5 pb-1 border-t border-[var(--border-subtle)] text-[10.5px] text-[var(--text-muted)] flex items-center justify-between gap-2">
                        <span>Kill-switch</span>
                        <span className="font-mono-code text-[var(--text-secondary)]">
                          {computerUseStatus?.killSwitchAccelerator ?? 'Ctrl+Shift+Esc'} · 2×Esc
                        </span>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
              );
            })()}
          </div>

          {/* Right: Emergency Stop (when Computer-Use active) + Circular Send / Stop Button */}
          <div className="flex items-center gap-2 shrink-0">
            {computerUseStatus?.running && onEmergencyStopComputerUse && (
              <button
                type="button"
                onClick={onEmergencyStopComputerUse}
                title={`Emergency Stop Computer-Use (${computerUseStatus.killSwitchAccelerator} or double-tap Esc)`}
                className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-full text-xs font-semibold bg-[var(--status-danger-bg)] text-[var(--status-danger-text)] border border-[var(--status-danger-border)] hover:opacity-90 transition-opacity"
              >
                <OctagonX className="w-3.5 h-3.5 shrink-0" />
                <span>Kill Switch</span>
              </button>
            )}
            <AnimatePresence mode="wait" initial={false}>
              {isRunning && !isPaused ? (
                <motion.button
                  key="stop-btn"
                  type="button"
                  initial={{ opacity: 0, scale: 0.9 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.9 }}
                  transition={SPRING_SNAPPY}
                  onClick={onCancel}
                  title="Stop generation"
                  aria-label="Stop generation"
                  className="w-8 h-8 rounded-full flex items-center justify-center bg-[var(--accent-primary)] hover:bg-[var(--accent-primary-hover)] text-[var(--accent-primary-text)] transition-colors"
                >
                  <Square className="w-3 h-3 fill-current" />
                </motion.button>
              ) : (
                <motion.button
                  key="run-btn"
                  type="button"
                  disabled={disabled || !value.trim()}
                  initial={{ opacity: 0, scale: 0.9 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.9 }}
                  transition={SPRING_SNAPPY}
                  onClick={submit}
                  title={isPaused ? 'Send redirect' : 'Send message'}
                  aria-label={isPaused ? 'Send redirect' : 'Send message'}
                  className="w-8 h-8 rounded-full flex items-center justify-center bg-[var(--accent-primary)] hover:bg-[var(--accent-primary-hover)] text-[var(--accent-primary-text)] disabled:opacity-25 disabled:cursor-not-allowed transition-colors"
                >
                  <ArrowUp className="w-4 h-4 stroke-[2.25]" />
                </motion.button>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>
    </div>
  );
};
