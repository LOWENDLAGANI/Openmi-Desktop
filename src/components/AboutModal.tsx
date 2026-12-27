import React from 'react';
import { ExternalLink, X } from 'lucide-react';
import { OpenmiLogo } from './OpenmiLogo';

interface AboutModalProps {
  open: boolean;
  version: string;
  onClose: () => void;
}

export const AboutModal: React.FC<AboutModalProps> = ({ open, version, onClose }) => {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="w-full max-w-sm rounded-2xl border border-white/[0.1] bg-[#111114] p-6 relative shadow-2xl">
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="absolute top-4 right-4 p-1 rounded-lg text-zinc-500 hover:text-zinc-200 hover:bg-white/[0.06]"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="flex flex-col items-center text-center">
          <OpenmiLogo size={54} className="mb-3" />
          <h2 className="text-base font-semibold text-zinc-100">Openmi Desktop</h2>
          <span className="text-xs font-mono-code text-zinc-500 mt-0.5">v{version}</span>
          <p className="mt-3 text-xs text-zinc-400 leading-relaxed">
            Local-first Windows desktop AI coding agent with PathGuard sandboxing, live reviewable
            diffs, exact-byte <span className="font-mono-code text-pink-300">/undo</span>, and
            Openmi Cloud or local BYOK support.
          </p>

          <div className="mt-5 w-full space-y-2">
            <button
              type="button"
              onClick={() => void window.openmi.openExternal('https://www.openmi.space')}
              className="w-full flex items-center justify-between px-3.5 py-2 rounded-lg bg-[#09090B] hover:bg-white/[0.04] border border-white/[0.08] text-xs text-zinc-300 transition-colors"
            >
              <span>openmi.space</span>
              <ExternalLink className="w-3.5 h-3.5 text-zinc-500" />
            </button>
            <button
              type="button"
              onClick={() =>
                void window.openmi.openExternal('https://github.com/LOWENDLAGANI/Openmi-Desktop')
              }
              className="w-full flex items-center justify-between px-3.5 py-2 rounded-lg bg-[#09090B] hover:bg-white/[0.04] border border-white/[0.08] text-xs text-zinc-300 transition-colors"
            >
              <span>GitHub · Openmi-Desktop</span>
              <ExternalLink className="w-3.5 h-3.5 text-zinc-500" />
            </button>
          </div>

          <div className="mt-6 pt-4 w-full border-t border-white/[0.06] text-[11px] text-zinc-500">
            Crafted by <span className="text-zinc-300 font-medium">Minetallest</span>
          </div>
        </div>
      </div>
    </div>
  );
};
