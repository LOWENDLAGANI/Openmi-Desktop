import React, { useMemo, useState } from "react";
import { CheckCircle2, Download, Link2, Loader2, LogOut, Palette, Plus, RefreshCw, Trash2 } from "lucide-react";
import {
  BUILTIN_PALETTES,
  OPENMI_FONTS,
  THEME_MODES,
  ThemeMode,
} from "../lib/theme";
import { ipc } from "../lib/ipc";
import { checkForUpdates, downloadAndInstallUpdate, formatBytes } from "../lib/updater";
import { useAppStore } from "../store/appStore";
import { motion } from "motion/react";
import { SelectPopover } from "./Dropdown";
import { OpenmiGlyph } from "./OpenmiWordmark";
import {
  RollingNumber,
  SPRING_SNAPPY,
  SharedPill,
  StaggerGroup,
  StaggerItem,
} from "./Motion";

export const SettingsView: React.FC = () => {
  const {
    themeMode,
    paletteId,
    customPalettes,
    fontId,
    uiScale,
    reduceMotion,
    auth,
    setAuth,
    updater,
    updatePrefs,
    addCustomPalette,
    deleteCustomPalette,
    registerLogoClick,
    logoClickCount,
    adminUnlocked,
    setBindAccountOpen,
  } = useAppStore();

  const [makerName, setMakerName] = useState("My OKLCH Theme");
  const [makerHue, setMakerHue] = useState(215);
  const [makerChroma, setMakerChroma] = useState(0.17);

  const fontOptions = useMemo(
    () => OPENMI_FONTS.map((f) => ({ value: f.id, label: f.label })),
    [],
  );

  const updaterBusy =
    updater.status === "checking" ||
    updater.status === "downloading" ||
    updater.status === "installing";

  const handleCheckUpdate = () => {
    checkForUpdates({ silent: false, source: "manual" }).catch(() => {});
  };

  return (
    <div className="h-full overflow-y-auto bg-[var(--bg)] p-6 text-xs">
      <div className="mx-auto max-w-4xl space-y-5">
        {/* About header with hidden 10-click admin unlock */}
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => registerLogoClick()}
              className="flex h-10 w-10 items-center justify-center rounded-md border border-[var(--border-strong)] bg-[var(--bg)] text-[var(--text)] select-none cursor-pointer active:scale-95 transition"
              title="Openmi Desktop"
            >
              <OpenmiGlyph className="h-5 w-5" />
            </button>
            <div>
              <div className="text-sm font-semibold text-[var(--text)]">
                Openmi Desktop v{updater.currentVersion}
              </div>
              <div className="text-[var(--text-muted)]">
                Signed in as{" "}
                <span className="font-mono text-[var(--text)]">
                  {auth?.email || auth?.user_id || "Guest"}
                </span>
                {logoClickCount >= 5 && !adminUnlocked && (
                  <span className="ml-2 font-mono text-[var(--accent)]">
                    ({10 - logoClickCount} clicks left)
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setBindAccountOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[var(--text)] hover:border-[var(--border-strong)] transition cursor-pointer"
            >
              <Link2 className="h-3.5 w-3.5 text-[var(--text-muted)]" /> Bind Account
            </button>
            <button
              type="button"
              disabled={updaterBusy}
              onClick={handleCheckUpdate}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[var(--text)] hover:border-[var(--border-strong)] disabled:opacity-55 transition cursor-pointer disabled:cursor-not-allowed"
            >
              {updater.status === "checking" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--text-muted)]" />
              ) : (
                <Download className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              )}
              {updater.status === "checking" ? "Checking..." : "Check Updates"}
            </button>
            <button
              type="button"
              onClick={async () => {
                await ipc.authLogout();
                setAuth(null);
              }}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--danger)]/35 px-3 py-1.5 text-[var(--danger)] hover:bg-[var(--danger)]/10 transition cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" /> Sign Out
            </button>
          </div>
        </div>

        {/* Updater status & live download progress */}
        {updater.status !== "idle" && (
          <div
            className={`rounded-md border px-3.5 py-2.5 space-y-2 ${
              updater.status === "error"
                ? "border-[var(--danger)]/35 bg-[var(--danger)]/10 text-[var(--danger)]"
                : "border-[var(--accent)]/35 bg-[var(--accent)]/10 text-[var(--text)]"
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                {updater.status === "checking" ||
                updater.status === "downloading" ||
                updater.status === "installing" ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
                ) : updater.status === "up_to_date" ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--success)]" />
                ) : (
                  <Download className="h-3.5 w-3.5 shrink-0" />
                )}

                <span className="truncate">
                  {updater.status === "checking" && "Checking for signed updates..."}
                  {updater.status === "up_to_date" &&
                    `You are on the latest version (v${updater.currentVersion}).`}
                  {updater.status === "available" &&
                    `Openmi Desktop v${updater.availableVersion} is ready to install.`}
                  {updater.status === "downloading" &&
                    `Downloading v${updater.availableVersion}...`}
                  {updater.status === "installing" &&
                    `Installing v${updater.availableVersion} & restarting...`}
                  {updater.status === "error" &&
                    `Update check: ${updater.error || "Unknown error"}`}
                </span>
              </div>

              {updater.status === "available" && (
                <button
                  type="button"
                  onClick={() => downloadAndInstallUpdate()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[var(--primary)] px-3 py-1 text-[11px] font-medium text-[var(--primary-fg)] hover:opacity-90 transition cursor-pointer"
                >
                  <Download className="h-3 w-3" /> Download & Restart
                </button>
              )}

              {updater.status === "error" && (
                <button
                  type="button"
                  onClick={
                    updater.availableVersion ? () => downloadAndInstallUpdate() : handleCheckUpdate
                  }
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--danger)]/40 bg-[var(--bg)] px-2.5 py-1 text-[11px] text-[var(--text)] hover:border-[var(--border-strong)] transition cursor-pointer"
                >
                  <RefreshCw className="h-3 w-3" /> Retry
                </button>
              )}
            </div>

            {(updater.status === "downloading" || updater.status === "installing") && (
              <div className="space-y-1">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-elevated)]">
                  <div
                    className={`h-full rounded-full bg-[var(--accent)] transition-all duration-150 ${
                      updater.percent === null && updater.status === "downloading"
                        ? "w-1/2 animate-pulse"
                        : ""
                    }`}
                    style={
                      updater.percent !== null
                        ? { width: `${updater.percent}%` }
                        : updater.status === "installing"
                          ? { width: "100%" }
                          : undefined
                    }
                  />
                </div>
                <div className="flex items-center justify-between font-mono text-[10px] text-[var(--text-muted)]">
                  <span>
                    {updater.status === "installing"
                      ? "Verifying signature & launching installer..."
                      : updater.totalBytes
                        ? `${formatBytes(updater.downloadedBytes)} / ${formatBytes(updater.totalBytes)}`
                        : `${formatBytes(updater.downloadedBytes)} downloaded`}
                  </span>
                  <span>{updater.percent !== null ? `${updater.percent}%` : ""}</span>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 5 Theme Modes */}
        <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] flex items-center gap-2">
            <Palette className="h-3.5 w-3.5" /> Theme Mode
          </h3>
          <div className="inline-flex flex-wrap gap-1.5">
            {THEME_MODES.map((m) => {
              const active = themeMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => updatePrefs({ themeMode: m.id as ThemeMode })}
                  className={`relative rounded-md border px-3 py-1.5 font-medium transition cursor-pointer ${
                    active
                      ? "border-[var(--border-strong)] text-[var(--primary-fg)]"
                      : "border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)] hover:text-[var(--text)]"
                  }`}
                >
                  {active && (
                    <SharedPill
                      layoutId="settings-theme-mode"
                      className="absolute inset-0 rounded-[5px] bg-[var(--primary)]"
                    />
                  )}
                  <span className="relative z-10">{m.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 14 Built-in Palettes + Custom OKLCH Palettes */}
        <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Palettes (14 Built-In + Custom OKLCH)
            </h3>
            <span className="font-mono text-[10.5px] text-[var(--text-subtle)]">
              Default: Obsidian
            </span>
          </div>

          <StaggerGroup className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2">
            {BUILTIN_PALETTES.map((p) => (
              <StaggerItem key={p.id}>
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.95 }}
                  transition={SPRING_SNAPPY}
                  onClick={() => updatePrefs({ paletteId: p.id })}
                  className={`relative flex w-full items-center gap-2 rounded-md border px-2.5 py-2 transition cursor-pointer ${
                    paletteId === p.id
                      ? "border-[var(--border-strong)] bg-[var(--surface-elevated)] text-[var(--text)]"
                      : "border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text)]"
                  }`}
                >
                  <span
                    className="h-3.5 w-3.5 rounded-full shrink-0 border border-white/15"
                    style={{ backgroundColor: p.swatch }}
                  />
                  <span className="truncate font-medium">{p.label}</span>
                </motion.button>
              </StaggerItem>
            ))}

            {customPalettes.map((cp) => (
              <StaggerItem key={cp.id}>
                <div
                  onClick={() => updatePrefs({ paletteId: cp.id })}
                  className={`flex items-center justify-between gap-1 rounded-md border px-2.5 py-2 cursor-pointer transition ${
                    paletteId === cp.id
                      ? "border-[var(--border-strong)] bg-[var(--surface-elevated)] text-[var(--text)]"
                      : "border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)] hover:text-[var(--text)]"
                  }`}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className="h-3.5 w-3.5 rounded-full shrink-0"
                      style={{ backgroundColor: `oklch(68% ${cp.chroma} ${cp.hue})` }}
                    />
                    <span className="truncate">{cp.label}</span>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      deleteCustomPalette(cp.id);
                    }}
                    className="text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              </StaggerItem>
            ))}
          </StaggerGroup>

          {/* OKLCH Palette Maker */}
          <div className="rounded-md border border-[var(--border)] bg-[var(--bg)] p-3.5 space-y-3">
            <div className="font-medium text-[var(--text)]">OKLCH Palette Maker</div>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-center">
              <input
                value={makerName}
                onChange={(e) => setMakerName(e.target.value)}
                placeholder="Palette Name"
                className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[var(--text)] outline-none focus:border-[var(--border-strong)]"
              />
              <label className="space-y-1">
                <span className="font-mono text-[11px] text-[var(--text-muted)]">
                  Hue: <RollingNumber value={`${makerHue}°`} />
                </span>
                <input
                  type="range"
                  min={0}
                  max={360}
                  value={makerHue}
                  onChange={(e) => setMakerHue(Number(e.target.value))}
                  className="w-full accent-[var(--accent)]"
                />
              </label>
              <label className="space-y-1">
                <span className="font-mono text-[11px] text-[var(--text-muted)]">
                  Chroma: <RollingNumber value={makerChroma.toFixed(2)} />
                </span>
                <input
                  type="range"
                  min={0.01}
                  max={0.26}
                  step={0.01}
                  value={makerChroma}
                  onChange={(e) => setMakerChroma(Number(e.target.value))}
                  className="w-full accent-[var(--accent)]"
                />
              </label>
              <motion.button
                type="button"
                whileTap={{ scale: 0.96 }}
                transition={SPRING_SNAPPY}
                onClick={() =>
                  addCustomPalette({
                    id: `custom-${Date.now()}`,
                    label: makerName.trim() || "Custom OKLCH",
                    hue: makerHue,
                    chroma: makerChroma,
                  })
                }
                className="flex items-center justify-center gap-1.5 rounded-md bg-[var(--primary)] px-3 py-2 font-medium text-[var(--primary-fg)] hover:opacity-90 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" /> Save & Apply
              </motion.button>
            </div>
            <div className="flex items-center gap-2">
              <span
                className="h-5 w-14 rounded border border-white/10"
                style={{ backgroundColor: `oklch(72% ${makerChroma} ${makerHue})` }}
              />
              <span className="font-mono text-[11px] text-[var(--text-muted)]">
                oklch(72% {makerChroma.toFixed(2)} {makerHue})
              </span>
            </div>
          </div>
        </div>

        {/* Typography (11 fonts), Scale Slider & Reduce Motion */}
        <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 grid grid-cols-1 md:grid-cols-3 gap-4 items-center">
          <div>
            <label className="block font-medium text-[var(--text)] mb-1.5">UI Font (11 Fonts)</label>
            <SelectPopover
              value={fontId}
              options={fontOptions}
              onChange={(v) => updatePrefs({ fontId: v })}
              direction="up"
              fullWidth
              menuWidthClassName="w-full min-w-[220px]"
              triggerClassName="w-full justify-between border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--text)]"
            />
          </div>

          <div>
            <label className="block font-medium text-[var(--text)] mb-1.5">
              UI Scale{" "}
              <span className="font-mono text-[var(--text-muted)]">
                (<RollingNumber value={`${Math.round(uiScale * 100)}%`} />)
              </span>
            </label>
            <input
              type="range"
              min={0.85}
              max={1.25}
              step={0.05}
              value={uiScale}
              onChange={(e) => updatePrefs({ uiScale: Number(e.target.value) })}
              className="w-full accent-[var(--accent)]"
            />
          </div>

          <label className="flex items-center gap-2.5 cursor-pointer pt-4">
            <input
              type="checkbox"
              checked={reduceMotion}
              onChange={(e) => updatePrefs({ reduceMotion: e.target.checked })}
              className="h-4 w-4 accent-[var(--accent)]"
            />
            <span className="font-medium text-[var(--text)]">Reduce Motion</span>
          </label>
        </div>
      </div>
    </div>
  );
};
