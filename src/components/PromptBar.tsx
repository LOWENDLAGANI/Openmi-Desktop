import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowUp,
  Check,
  ChevronDown,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Square,
} from 'lucide-react';
import type {
  ByokProviderId,
  CloudModel,
  OpenmiConfig,
  PermissionMode,
  WorkspaceInfo,
} from '../types/openmi';
import { SPRING_SNAPPY } from '../lib/motion';

interface PromptBarProps {
  disabled: boolean;
  isRunning: boolean;
  isPaused: boolean;
  workspace: WorkspaceInfo | null;
  config: OpenmiConfig | null;
  cloudModels: CloudModel[];
  onSend: (prompt: string) => void;
  onCancel: () => void;
  onSelectModel: (source: 'cloud' | 'byok', model: string, providerId?: ByokProviderId) => void;
  onChangePermissionMode: (mode: PermissionMode) => void;
}

const MODES: Array<{
  id: PermissionMode;
  label: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: 'read-only',
    label: 'Read-only',
    description: 'Inspect code without modifying files or running commands',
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
  onSend,
  onCancel,
  onSelectModel,
  onChangePermissionMode,
}) => {
  const [value, setValue] = useState('');
  const [openMenu, setOpenMenu] = useState<'model' | 'mode' | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const menuContainerRef = useRef<HTMLDivElement>(null);

  const activeMode: PermissionMode =
    workspace?.permissionMode ?? config?.defaultPermissionMode ?? 'ask';
  const activeModeInfo = MODES.find((m) => m.id === activeMode) ?? MODES[1];
  const ActiveModeIcon = activeModeInfo.icon;

  const activeModelDisplay = (() => {
    if (!config) return 'Openmi Cloud';
    if (config.activeSource === 'cloud') {
      const found = cloudModels.find((m) => m.id === config.activeModel);
      return found?.displayName || config.activeModel || 'Openmi Cloud';
    }
    return config.activeModel || config.providers[config.activeProvider]?.defaultModel || 'BYOK';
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
                className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)] transition-colors max-w-[200px]"
              >
                <span className="truncate">{activeModelDisplay}</span>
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
                    className="absolute bottom-9 left-0 z-40 w-64 max-h-72 overflow-y-auto rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1.5"
                  >
                    <div className="px-2 py-1 text-[10.5px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                      Openmi Cloud
                    </div>
                    {(cloudModels.length > 0
                      ? cloudModels
                      : [{ id: 'openmi-default', displayName: 'Openmi Cloud (default)' }]
                    ).map((m) => {
                      const selected =
                        config?.activeSource === 'cloud' && config.activeModel === m.id;
                      return (
                        <button
                          key={`cloud-${m.id}`}
                          type="button"
                          onClick={() => {
                            onSelectModel('cloud', m.id);
                            setOpenMenu(null);
                          }}
                          className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs text-left transition-colors ${
                            selected
                              ? 'bg-[var(--bg-surface-active)] text-[var(--text-primary)] font-medium'
                              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
                          }`}
                        >
                          <span className="truncate">{m.displayName}</span>
                          {selected && <Check className="w-3.5 h-3.5 shrink-0" />}
                        </button>
                      );
                    })}

                    {enabledByokProviders.map((prov) => (
                      <div key={prov.id} className="mt-1.5 pt-1.5 border-t border-[var(--border-subtle)]">
                        <div className="px-2 py-1 text-[10.5px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                          BYOK · {prov.name}
                        </div>
                        {(prov.models.length > 0
                          ? prov.models
                          : [prov.defaultModel || 'custom-model']
                        ).map((modelId) => {
                          const selected =
                            config?.activeSource === 'byok' &&
                            config.activeProvider === prov.id &&
                            config.activeModel === modelId;
                          return (
                            <button
                              key={`${prov.id}-${modelId}`}
                              type="button"
                              onClick={() => {
                                onSelectModel('byok', modelId, prov.id);
                                setOpenMenu(null);
                              }}
                              className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs text-left transition-colors ${
                                selected
                                  ? 'bg-[var(--bg-surface-active)] text-[var(--text-primary)] font-medium'
                                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
                              }`}
                            >
                              <span className="truncate font-mono-code text-[11.5px]">{modelId}</span>
                              {selected && <Check className="w-3.5 h-3.5 shrink-0" />}
                            </button>
                          );
                        })}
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
          </div>

          {/* Right: Circular Monochrome Send / Stop Button */}
          <div className="flex items-center gap-2 shrink-0">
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
