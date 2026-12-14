import React, { useState } from "react";
import { check as checkUpdater } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { Download, Link2, LogOut, Palette, Plus, Trash2 } from "lucide-react";
import {
  BUILTIN_PALETTES,
  OPENMI_FONTS,
  THEME_MODES,
  ThemeMode,
} from "../lib/theme";
import { ipc } from "../lib/ipc";
import { useAppStore } from "../store/appStore";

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
  const [updateMsg, setUpdateMsg] = useState<string | null>(null);

  const handleCheckUpdate = async () => {
    setUpdateMsg("Checking for signed updates...");
    try {
      const update = await checkUpdater();
      if (!update) {
        setUpdateMsg("You are on the latest version (v1.0.0).");
        return;
      }
      setUpdateMsg(`Downloading v${update.version}...`);
      await update.downloadAndInstall();
      await relaunch();
    } catch (e) {
      setUpdateMsg(`Update check: ${String(e)}`);
    }
  };

  return (
    <div className="h-full overflow-y-auto p-5 space-y-6 text-xs">
      {/* About header with hidden 10-click admin unlock */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => registerLogoClick()}
            className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--primary)] text-[var(--primary-fg)] text-xl font-extrabold select-none cursor-pointer active:scale-95 transition"
            title="Openmi Desktop"
          >
            O
          </button>
          <div>
            <div className="text-sm font-bold">Openmi Desktop v1.0.0</div>
            <div className="text-[var(--text-muted)]">
              Signed in as {auth?.email || auth?.user_id || "Guest"}
              {logoClickCount >= 5 && !adminUnlocked && (
                <span className="ml-2 text-[var(--primary)]">
                  ({10 - logoClickCount} clicks left)
                </span>
              )}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setBindAccountOpen(true)}
            className="flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-1.5 hover:border-[var(--primary)] cursor-pointer"
          >
            <Link2 className="h-3.5 w-3.5" /> Bind Account
          </button>
          <button
            type="button"
            onClick={handleCheckUpdate}
            className="flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-1.5 hover:border-[var(--primary)] cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" /> Check Updates
          </button>
          <button
            type="button"
            onClick={async () => {
              await ipc.authLogout();
              setAuth(null);
            }}
            className="flex items-center gap-1.5 rounded-lg border border-[var(--danger)]/40 px-3 py-1.5 text-[var(--danger)] hover:bg-[var(--danger)]/10 cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" /> Sign Out
          </button>
        </div>
      </div>

      {updateMsg && (
        <div className="rounded-xl border border-[var(--primary)]/40 bg-[var(--primary)]/10 px-4 py-2">
          {updateMsg}
        </div>
      )}

      {/* 5 Theme Modes */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
        <h3 className="text-sm font-bold flex items-center gap-2">
          <Palette className="h-4 w-4 text-[var(--primary)]" /> Theme Mode (5 Modes)
        </h3>
        <div className="flex flex-wrap gap-2">
          {THEME_MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => updatePrefs({ themeMode: m.id as ThemeMode })}
              className={`rounded-lg border px-3 py-1.5 font-medium cursor-pointer ${
                themeMode === m.id
                  ? "border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-fg)]"
                  : "border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)]"
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {/* 14 Built-in Palettes + Custom OKLCH Palettes */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 space-y-3">
        <h3 className="text-sm font-bold">Palettes (14 Built-In + Custom OKLCH)</h3>
        <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2">
          {BUILTIN_PALETTES.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => updatePrefs({ paletteId: p.id })}
              className={`flex items-center gap-2 rounded-xl border px-2.5 py-2 cursor-pointer ${
                paletteId === p.id
                  ? "border-[var(--primary)] bg-[var(--primary)]/15"
                  : "border-[var(--border)] bg-[var(--bg)]"
              }`}
            >
              <span
                className="h-4 w-4 rounded-full shrink-0"
                style={{ backgroundColor: p.swatch }}
              />
              <span className="truncate font-medium">{p.label}</span>
            </button>
          ))}
          {customPalettes.map((cp) => (
            <div
              key={cp.id}
              onClick={() => updatePrefs({ paletteId: cp.id })}
              className={`flex items-center justify-between gap-1 rounded-xl border px-2.5 py-2 cursor-pointer ${
                paletteId === cp.id
                  ? "border-[var(--primary)] bg-[var(--primary)]/15"
                  : "border-[var(--border)] bg-[var(--bg)]"
              }`}
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  className="h-4 w-4 rounded-full shrink-0"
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
                className="text-[var(--text-muted)] hover:text-[var(--danger)]"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          ))}
        </div>

        {/* OKLCH Palette Maker */}
        <div className="mt-4 rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3.5 space-y-3">
          <div className="font-semibold">OKLCH Palette Maker</div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-center">
            <input
              value={makerName}
              onChange={(e) => setMakerName(e.target.value)}
              placeholder="Palette Name"
              className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 outline-none"
            />
            <label className="space-y-1">
              <span className="text-[var(--text-muted)]">Hue: {makerHue}°</span>
              <input
                type="range"
                min={0}
                max={360}
                value={makerHue}
                onChange={(e) => setMakerHue(Number(e.target.value))}
                className="w-full"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[var(--text-muted)]">Chroma: {makerChroma.toFixed(2)}</span>
              <input
                type="range"
                min={0.01}
                max={0.26}
                step={0.01}
                value={makerChroma}
                onChange={(e) => setMakerChroma(Number(e.target.value))}
                className="w-full"
              />
            </label>
            <button
              type="button"
              onClick={() =>
                addCustomPalette({
                  id: `custom-${Date.now()}`,
                  label: makerName.trim() || "Custom OKLCH",
                  hue: makerHue,
                  chroma: makerChroma,
                })
              }
              className="flex items-center justify-center gap-1.5 rounded-lg bg-[var(--primary)] px-3 py-2 font-semibold text-[var(--primary-fg)] cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" /> Save & Apply
            </button>
          </div>
          <div className="flex items-center gap-2">
            <span
              className="h-6 w-16 rounded-lg border border-white/10"
              style={{ backgroundColor: `oklch(72% ${makerChroma} ${makerHue})` }}
            />
            <span className="font-mono text-[11px] text-[var(--text-muted)]">
              oklch(72% {makerChroma.toFixed(2)} {makerHue})
            </span>
          </div>
        </div>
      </div>

      {/* Typography (11 fonts), Scale Slider & Reduce Motion */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 grid grid-cols-1 md:grid-cols-3 gap-4 items-center">
        <div>
          <label className="block font-semibold mb-1.5">UI Font (11 Fonts)</label>
          <select
            value={fontId}
            onChange={(e) => updatePrefs({ fontId: e.target.value })}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 outline-none"
          >
            {OPENMI_FONTS.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block font-semibold mb-1.5">
            UI Scale ({Math.round(uiScale * 100)}%)
          </label>
          <input
            type="range"
            min={0.85}
            max={1.25}
            step={0.05}
            value={uiScale}
            onChange={(e) => updatePrefs({ uiScale: Number(e.target.value) })}
            className="w-full"
          />
        </div>

        <label className="flex items-center gap-2.5 cursor-pointer pt-4">
          <input
            type="checkbox"
            checked={reduceMotion}
            onChange={(e) => updatePrefs({ reduceMotion: e.target.checked })}
            className="h-4 w-4"
          />
          <span className="font-semibold">Reduce Motion</span>
        </label>
      </div>
    </div>
  );
};
