import { AlertTriangle } from "lucide-react";

interface FullAccessModalProps {
  open: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function FullAccessModal({ open, onCancel, onConfirm }: FullAccessModalProps) {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="full-access-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
    >
      <div className="w-full max-w-[460px] rounded-md border border-[#3F3F46] bg-[#18181B] p-5 shadow-2xl">
        <div className="mb-3 flex items-center gap-2.5">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded border border-amber-500/30 bg-amber-500/10">
            <AlertTriangle className="h-4 w-4 text-amber-400" />
          </div>
          <div>
            <h2
              id="full-access-title"
              className="text-sm font-semibold text-[#FAFAFA]"
            >
              Enable Full Access Mode
            </h2>
            <p className="text-xs text-[#A1A1AA]">
              One-time safety confirmation
            </p>
          </div>
        </div>

        <p className="rounded border border-[#27272A] bg-[#121212] p-3 text-xs leading-relaxed text-[#FAFAFA]">
          This app is not sandboxed. It can read and change files and run commands
          with your Windows account&apos;s permissions. Approvals and checkpoints reduce
          accidents; they are not a security boundary.
        </p>

        <p className="mt-3 text-xs text-[#A1A1AA]">
          Commands still stream live in the visible ConPTY terminal with{" "}
          <span className="text-[#FAFAFA]">Take Over</span> /{" "}
          <span className="text-[#FAFAFA]">Stop</span> controls and automatic pre-run
          Undo checkpoints.
        </p>

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded border border-[#27272A] bg-transparent px-3 py-1.5 text-xs font-medium text-[#A1A1AA] transition-colors hover:border-[#3F3F46] hover:text-[#FAFAFA]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="rounded border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-300 transition-colors hover:bg-amber-500/25"
          >
            Enable Full Access
          </button>
        </div>
      </div>
    </div>
  );
}
