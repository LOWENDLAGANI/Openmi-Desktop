import React, { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { SPRING_SNAPPY } from "./Motion";

export interface PopoverOption {
  value: string;
  label: string;
  description?: string;
  badges?: string[];
  accentColor?: string;
}

interface SelectPopoverProps {
  value: string;
  options: PopoverOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  direction?: "up" | "down";
  align?: "left" | "right";
  triggerClassName?: string;
  menuWidthClassName?: string;
  fullWidth?: boolean;
  renderTriggerLabel?: (selected: PopoverOption | undefined) => React.ReactNode;
  title?: string;
}

export const SelectPopover: React.FC<SelectPopoverProps> = ({
  value,
  options,
  onChange,
  placeholder = "Select...",
  searchable = false,
  searchPlaceholder = "Search...",
  direction = "down",
  align = "left",
  triggerClassName = "",
  menuWidthClassName = "min-w-[220px]",
  fullWidth = false,
  renderTriggerLabel,
  title,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const selected = useMemo(
    () => options.find((o) => o.value === value),
    [options, value],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (o) =>
        o.label.toLowerCase().includes(q) ||
        o.value.toLowerCase().includes(q) ||
        (o.description && o.description.toLowerCase().includes(q)) ||
        (o.badges && o.badges.some((b) => b.toLowerCase().includes(q))),
    );
  }, [options, query]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    if (searchable) {
      window.setTimeout(() => searchRef.current?.focus(), 10);
    }
    const handleMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", handleMouseDown);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("keydown", handleKey);
    };
  }, [open, searchable]);

  const posClass = direction === "up" ? "bottom-full mb-1.5" : "top-full mt-1.5";
  const alignClass = align === "right" ? "right-0" : "left-0";
  const originClass = direction === "up"
    ? (align === "right" ? "origin-bottom-right" : "origin-bottom-left")
    : (align === "right" ? "origin-top-right" : "origin-top-left");

  return (
    <div ref={containerRef} className={`relative ${fullWidth ? "flex w-full" : "inline-flex"}`}>
      <motion.button
        type="button"
        title={title}
        whileTap={{ scale: 0.97 }}
        transition={SPRING_SNAPPY}
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs transition cursor-pointer select-none ${triggerClassName}`}
      >
        <span className="truncate">
          {renderTriggerLabel ? renderTriggerLabel(selected) : selected?.label || placeholder}
        </span>
        <motion.span
          animate={{ rotate: open ? 180 : 0 }}
          transition={SPRING_SNAPPY}
          className="inline-flex shrink-0"
        >
          <ChevronDown className="h-3 w-3 opacity-60" />
        </motion.span>
      </motion.button>

      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, scale: 0.94, y: direction === "up" ? 6 : -6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: direction === "up" ? 4 : -4 }}
            transition={SPRING_SNAPPY}
            className={`absolute ${posClass} ${alignClass} ${originClass} ${menuWidthClassName} z-50 overflow-hidden rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] shadow-2xl shadow-black/50`}
          >
            {searchable && (
              <div className="flex items-center gap-1.5 border-b border-[var(--border)] px-2.5 py-2">
                <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                <input
                  ref={searchRef}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={searchPlaceholder}
                  className="w-full bg-transparent text-xs text-[var(--text)] placeholder:text-[var(--text-subtle)] outline-none"
                />
              </div>
            )}

            <div className="max-h-64 overflow-y-auto p-1">
              {filtered.length === 0 ? (
                <div className="px-2.5 py-3 text-center text-[11px] text-[var(--text-muted)]">
                  No matches
                </div>
              ) : (
                filtered.map((opt) => {
                  const active = opt.value === value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        onChange(opt.value);
                        setOpen(false);
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition cursor-pointer ${
                        active
                          ? "bg-[var(--surface-hover)] text-[var(--text)]"
                          : "text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="truncate font-medium"
                            style={opt.accentColor ? { color: opt.accentColor } : undefined}
                          >
                            {opt.label}
                          </span>
                          {opt.badges && opt.badges.length > 0 && (
                            <span className="flex items-center gap-1 shrink-0">
                              {opt.badges.map((b) => (
                                <span
                                  key={b}
                                  className={`rounded px-1 py-0.2 text-[9px] font-mono font-semibold uppercase tracking-wide border ${
                                    b === "ULTRA"
                                      ? "border-[var(--accent-amber)]/40 bg-[var(--accent-amber)]/10 text-[var(--accent-amber)]"
                                      : b === "PRO"
                                        ? "border-[var(--accent)]/40 bg-[var(--accent)]/10 text-[var(--accent)]"
                                        : b === "BYOK"
                                          ? "border-[var(--success)]/40 bg-[var(--success)]/10 text-[var(--success)]"
                                          : "border-[var(--border-strong)] bg-[var(--bg)] text-[var(--text-muted)]"
                                  }`}
                                >
                                  {b}
                                </span>
                              ))}
                            </span>
                          )}
                        </div>
                        {opt.description && (
                          <div className="truncate text-[10px] text-[var(--text-subtle)]">
                            {opt.description}
                          </div>
                        )}
                      </div>
                      {active && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--text)]" />}
                    </button>
                  );
                })
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
