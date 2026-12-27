import React, { useState } from 'react';
import { ArrowUp, CornerDownLeft, Square } from 'lucide-react';

interface PromptBarProps {
  disabled: boolean;
  isRunning: boolean;
  isPaused: boolean;
  onSend: (prompt: string) => void;
  onCancel: () => void;
}

export const PromptBar: React.FC<PromptBarProps> = ({
  disabled,
  isRunning,
  isPaused,
  onSend,
  onCancel,
}) => {
  const [value, setValue] = useState('');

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
    ? 'Select a project folder to begin...'
    : isPaused
      ? 'Type a takeover instruction to redirect Openmi...'
      : isRunning
        ? 'Agent is working... Click Pause / Take Over to redirect'
        : 'Ask Openmi to inspect, edit, or build... (supports /undo, /clear)';

  return (
    <div className="px-4 pb-4 pt-2 bg-[#09090B]">
      <div className="max-w-4xl mx-auto rounded-2xl border border-white/[0.1] bg-[#111114] focus-within:border-pink-500/50 focus-within:shadow-[0_0_20px_rgba(236,72,153,0.1)] transition-all">
        <textarea
          rows={2}
          value={value}
          disabled={disabled || (isRunning && !isPaused)}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          className="w-full resize-none bg-transparent px-4 pt-3 pb-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none disabled:opacity-50"
        />
        <div className="flex items-center justify-between px-3 pb-2.5">
          <div className="flex items-center gap-3 text-[11px] text-zinc-500">
            <span className="inline-flex items-center gap-1">
              <CornerDownLeft className="w-3 h-3" />
              Enter to {isPaused ? 'redirect' : 'send'}
            </span>
            <span className="font-mono-code text-zinc-600">/undo · /clear</span>
          </div>

          <div className="flex items-center gap-2">
            {isRunning && !isPaused ? (
              <button
                type="button"
                onClick={onCancel}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 border border-rose-500/35 transition-colors"
              >
                <Square className="w-3 h-3 fill-current" />
                Stop
              </button>
            ) : (
              <button
                type="button"
                disabled={disabled || !value.trim()}
                onClick={submit}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium text-white bg-gradient-to-r from-pink-500 to-purple-500 hover:from-pink-400 hover:to-purple-400 disabled:opacity-35 disabled:cursor-not-allowed transition-all"
              >
                <span>{isPaused ? 'Redirect' : 'Run'}</span>
                <ArrowUp className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
