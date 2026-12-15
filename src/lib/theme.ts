/**
 * Openmi Desktop Theme Engine — full parity with Openmi-Android plus
 * an Obsidian matte-charcoal neutral default inspired by OpenCode Desktop:
 * - 5 theme modes: system, light, dark, dusk, oled
 * - 14 built-in palettes: mono (Obsidian default), openmi, ocean, forest, sunset,
 *   rose, grape, mint, ember, amber, cyber, midnight, lime, cocoa
 * - OKLCH Palette Maker (hue + chroma -> full light/dark/dusk/oled token set)
 * - 11 font families + UI scale + Reduce Motion
 */

export type ThemeMode = "system" | "light" | "dark" | "dusk" | "oled";

export interface ThemeTokens {
  bg: string;
  surface: string;
  surfaceElevated: string;
  surfaceHover?: string;
  border: string;
  borderStrong?: string;
  text: string;
  textMuted: string;
  textSubtle?: string;
  primary: string;
  primaryFg: string;
  accent: string;
  accentAmber?: string;
}

export interface PalettePreset {
  id: string;
  label: string;
  hue: number;
  chroma: number;
  accentHue: number;
  swatch: string;
}

export interface CustomPalette {
  id: string;
  label: string;
  hue: number;
  chroma: number;
}

export const THEME_MODES: { id: ThemeMode; label: string }[] = [
  { id: "system", label: "System" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
  { id: "dusk", label: "Dusk" },
  { id: "oled", label: "OLED Black" },
];

export const BUILTIN_PALETTES: PalettePreset[] = [
  { id: "mono", label: "Obsidian", hue: 260, chroma: 0.008, accentHue: 220, swatch: "#d4d4d8" },
  { id: "openmi", label: "Openmi", hue: 268, chroma: 0.17, accentHue: 122, swatch: "#676BEA" },
  { id: "ocean", label: "Ocean", hue: 232, chroma: 0.16, accentHue: 12, swatch: "#0095DA" },
  { id: "forest", label: "Forest", hue: 148, chroma: 0.15, accentHue: 68, swatch: "#199646" },
  { id: "sunset", label: "Sunset", hue: 42, chroma: 0.18, accentHue: 325, swatch: "#F77F37" },
  { id: "rose", label: "Rose", hue: 356, chroma: 0.17, accentHue: 255, swatch: "#E54D73" },
  { id: "grape", label: "Grape", hue: 304, chroma: 0.17, accentHue: 165, swatch: "#A855F7" },
  { id: "mint", label: "Mint", hue: 172, chroma: 0.14, accentHue: 280, swatch: "#14B8A6" },
  { id: "ember", label: "Ember", hue: 24, chroma: 0.19, accentHue: 200, swatch: "#EF4444" },
  { id: "amber", label: "Amber", hue: 78, chroma: 0.16, accentHue: 250, swatch: "#F59E0B" },
  { id: "cyber", label: "Cyber", hue: 198, chroma: 0.17, accentHue: 328, swatch: "#06B6D4" },
  { id: "midnight", label: "Midnight", hue: 254, chroma: 0.14, accentHue: 185, swatch: "#4F46E5" },
  { id: "lime", label: "Lime", hue: 124, chroma: 0.17, accentHue: 285, swatch: "#84CC16" },
  { id: "cocoa", label: "Cocoa", hue: 52, chroma: 0.09, accentHue: 155, swatch: "#A16207" },
];

export const OPENMI_FONTS: { id: string; label: string; stack: string }[] = [
  { id: "spaceGrotesk", label: "Space Grotesk", stack: '"Space Grotesk", "Inter Variable", "Inter", system-ui, sans-serif' },
  { id: "outfit", label: "Outfit", stack: '"Outfit", "Inter Variable", "Inter", system-ui, sans-serif' },
  { id: "plusJakarta", label: "Plus Jakarta Sans", stack: '"Plus Jakarta Sans", "Inter Variable", "Inter", system-ui, sans-serif' },
  { id: "inter", label: "Inter", stack: '"Inter Variable", "Inter", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif' },
  { id: "dmSans", label: "DM Sans", stack: '"DM Sans", "Inter Variable", "Inter", system-ui, sans-serif' },
  { id: "manrope", label: "Manrope", stack: '"Manrope", "Inter Variable", "Inter", system-ui, sans-serif' },
  { id: "poppins", label: "Poppins", stack: '"Poppins", "Inter Variable", "Inter", system-ui, sans-serif' },
  { id: "rubik", label: "Rubik", stack: '"Rubik", "Inter Variable", "Inter", system-ui, sans-serif' },
  { id: "nunitoSans", label: "Nunito Sans", stack: '"Nunito Sans", "Inter Variable", "Inter", system-ui, sans-serif' },
  { id: "jetbrains", label: "JetBrains Mono", stack: '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, monospace' },
  { id: "systemDefault", label: "System Default", stack: 'system-ui, -apple-system, "Segoe UI", sans-serif' },
];

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function normHue(h: number): number {
  return ((h % 360) + 360) % 360;
}

/**
 * Curated matte neutral Obsidian tokens (zero purple tint, crisp 1px hairlines,
 * restrained blue/amber functional accents) matching the OpenCode aesthetic.
 */
function generateObsidianTokens(mode: Exclude<ThemeMode, "system">): ThemeTokens {
  if (mode === "light") {
    return {
      bg: "#fafafa",
      surface: "#f3f3f3",
      surfaceElevated: "#ebebeb",
      surfaceHover: "#e4e4e4",
      border: "#e0e0e0",
      borderStrong: "#cccccc",
      text: "#141414",
      textMuted: "#666666",
      textSubtle: "#8e8e8e",
      primary: "#171717",
      primaryFg: "#fafafa",
      accent: "#2563eb",
      accentAmber: "#d97706",
    };
  }

  if (mode === "dusk") {
    return {
      bg: "#161618",
      surface: "#1c1c1f",
      surfaceElevated: "#232327",
      surfaceHover: "#2a2a2f",
      border: "#2e2e34",
      borderStrong: "#3e3e46",
      text: "#f0f0f2",
      textMuted: "#94949d",
      textSubtle: "#686870",
      primary: "#ececef",
      primaryFg: "#141416",
      accent: "#60a5fa",
      accentAmber: "#fbbf24",
    };
  }

  if (mode === "oled") {
    return {
      bg: "#000000",
      surface: "#0b0b0b",
      surfaceElevated: "#141414",
      surfaceHover: "#1c1c1c",
      border: "#202020",
      borderStrong: "#303030",
      text: "#f0f0f0",
      textMuted: "#848484",
      textSubtle: "#575757",
      primary: "#f0f0f0",
      primaryFg: "#000000",
      accent: "#60a5fa",
      accentAmber: "#f59e0b",
    };
  }

  // Default: deep matte dark obsidian (pure black canvas + charcoal sidebar)
  return {
    bg: "#050506",
    surface: "#0f0f12",
    surfaceElevated: "#17171c",
    surfaceHover: "#202027",
    border: "#222229",
    borderStrong: "#32323c",
    text: "#f4f4f6",
    textMuted: "#9696a2",
    textSubtle: "#62626e",
    primary: "#f4f4f6",
    primaryFg: "#09090b",
    accent: "#3b82f6",
    accentAmber: "#f59e0b",
  };
}

/**
 * Generate perceptual OKLCH theme tokens for any hue (0..360), chroma (0..0.28),
 * and resolved mode (`light`, `dark`, `dusk`, `oled`).
 */
export function generateOklchTokens(
  hue: number,
  chroma: number,
  mode: Exclude<ThemeMode, "system">,
  accentHue?: number,
): ThemeTokens {
  const h = normHue(hue);
  const c = clamp(chroma, 0, 0.28);
  const ah = normHue(accentHue ?? h + 135);
  const tintC = Math.min(c * 0.16, 0.028);

  if (mode === "light") {
    return {
      bg: `oklch(98.2% ${tintC.toFixed(4)} ${h})`,
      surface: `oklch(95.4% ${(tintC * 1.1).toFixed(4)} ${h})`,
      surfaceElevated: `oklch(92.0% ${(tintC * 1.25).toFixed(4)} ${h})`,
      surfaceHover: `oklch(89.0% ${(tintC * 1.3).toFixed(4)} ${h})`,
      border: `oklch(83.5% ${(tintC * 1.4).toFixed(4)} ${h})`,
      borderStrong: `oklch(75.0% ${(tintC * 1.5).toFixed(4)} ${h})`,
      text: `oklch(22.0% ${(tintC * 0.9).toFixed(4)} ${h})`,
      textMuted: `oklch(45.5% ${(tintC * 0.9).toFixed(4)} ${h})`,
      textSubtle: `oklch(58.0% ${(tintC * 0.8).toFixed(4)} ${h})`,
      primary: `oklch(50.5% ${c.toFixed(4)} ${h})`,
      primaryFg: `oklch(98.5% 0.004 ${h})`,
      accent: `oklch(56.0% ${Math.min(c, 0.16).toFixed(4)} ${ah})`,
      accentAmber: "#d97706",
    };
  }

  if (mode === "dusk") {
    return {
      bg: `oklch(21.5% ${(tintC * 1.6).toFixed(4)} ${h})`,
      surface: `oklch(25.2% ${(tintC * 1.6).toFixed(4)} ${h})`,
      surfaceElevated: `oklch(30.0% ${(tintC * 1.7).toFixed(4)} ${h})`,
      surfaceHover: `oklch(33.5% ${(tintC * 1.7).toFixed(4)} ${h})`,
      border: `oklch(37.5% ${(tintC * 1.6).toFixed(4)} ${h})`,
      borderStrong: `oklch(45.0% ${(tintC * 1.6).toFixed(4)} ${h})`,
      text: `oklch(93.5% ${(tintC * 0.6).toFixed(4)} ${h})`,
      textMuted: `oklch(74.0% ${(tintC * 0.9).toFixed(4)} ${h})`,
      textSubtle: `oklch(56.0% ${(tintC * 0.9).toFixed(4)} ${h})`,
      primary: `oklch(75.5% ${Math.min(c, 0.19).toFixed(4)} ${h})`,
      primaryFg: `oklch(17.0% ${(tintC * 1.2).toFixed(4)} ${h})`,
      accent: `oklch(82.0% ${Math.min(c, 0.16).toFixed(4)} ${ah})`,
      accentAmber: "#fbbf24",
    };
  }

  if (mode === "oled") {
    return {
      bg: "#000000",
      surface: `oklch(13.5% ${(tintC * 0.7).toFixed(4)} ${h})`,
      surfaceElevated: `oklch(18.5% ${(tintC * 0.9).toFixed(4)} ${h})`,
      surfaceHover: `oklch(22.5% ${(tintC * 0.9).toFixed(4)} ${h})`,
      border: `oklch(27.0% ${(tintC * 0.9).toFixed(4)} ${h})`,
      borderStrong: `oklch(35.0% ${(tintC * 0.9).toFixed(4)} ${h})`,
      text: `oklch(94.0% ${(tintC * 0.4).toFixed(4)} ${h})`,
      textMuted: `oklch(68.0% ${(tintC * 0.6).toFixed(4)} ${h})`,
      textSubtle: `oklch(50.0% ${(tintC * 0.6).toFixed(4)} ${h})`,
      primary: `oklch(76.0% ${Math.min(c, 0.20).toFixed(4)} ${h})`,
      primaryFg: "#000000",
      accent: `oklch(83.0% ${Math.min(c, 0.16).toFixed(4)} ${ah})`,
      accentAmber: "#f59e0b",
    };
  }

  // Default: dark
  return {
    bg: `oklch(15.0% ${(tintC * 0.9).toFixed(4)} ${h})`,
    surface: `oklch(19.0% ${(tintC * 1.0).toFixed(4)} ${h})`,
    surfaceElevated: `oklch(23.5% ${(tintC * 1.15).toFixed(4)} ${h})`,
    surfaceHover: `oklch(27.5% ${(tintC * 1.15).toFixed(4)} ${h})`,
    border: `oklch(31.5% ${(tintC * 1.1).toFixed(4)} ${h})`,
    borderStrong: `oklch(39.0% ${(tintC * 1.1).toFixed(4)} ${h})`,
    text: `oklch(92.5% ${(tintC * 0.5).toFixed(4)} ${h})`,
    textMuted: `oklch(69.5% ${(tintC * 0.8).toFixed(4)} ${h})`,
    textSubtle: `oklch(52.0% ${(tintC * 0.8).toFixed(4)} ${h})`,
    primary: `oklch(74.5% ${Math.min(c, 0.19).toFixed(4)} ${h})`,
    primaryFg: `oklch(16.0% ${(tintC * 1.0).toFixed(4)} ${h})`,
    accent: `oklch(82.0% ${Math.min(c, 0.16).toFixed(4)} ${ah})`,
    accentAmber: "#f59e0b",
  };
}

export function resolveThemeMode(mode: ThemeMode): Exclude<ThemeMode, "system"> {
  if (mode !== "system") return mode;
  if (typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: light)").matches) {
    return "light";
  }
  return "dark";
}

export function applyThemeToDocument(opts: {
  mode: ThemeMode;
  paletteId: string;
  customPalettes: CustomPalette[];
  fontId: string;
  uiScale: number;
  reduceMotion: boolean;
}): void {
  if (typeof document === "undefined") return;
  const resolvedMode = resolveThemeMode(opts.mode);
  const builtin = BUILTIN_PALETTES.find((p) => p.id === opts.paletteId);
  const custom = opts.customPalettes.find((p) => p.id === opts.paletteId);

  const tokens =
    opts.paletteId === "mono" && !custom
      ? generateObsidianTokens(resolvedMode)
      : generateOklchTokens(
          custom?.hue ?? builtin?.hue ?? 268,
          custom?.chroma ?? builtin?.chroma ?? 0.17,
          resolvedMode,
          builtin?.accentHue,
        );

  const root = document.documentElement;
  root.style.setProperty("--bg", tokens.bg);
  root.style.setProperty("--surface", tokens.surface);
  root.style.setProperty("--surface-elevated", tokens.surfaceElevated);
  root.style.setProperty("--surface-hover", tokens.surfaceHover ?? tokens.surfaceElevated);
  root.style.setProperty("--border", tokens.border);
  root.style.setProperty("--border-strong", tokens.borderStrong ?? tokens.border);
  root.style.setProperty("--text", tokens.text);
  root.style.setProperty("--text-muted", tokens.textMuted);
  root.style.setProperty("--text-subtle", tokens.textSubtle ?? tokens.textMuted);
  root.style.setProperty("--primary", tokens.primary);
  root.style.setProperty("--primary-fg", tokens.primaryFg);
  root.style.setProperty("--accent", tokens.accent);
  root.style.setProperty("--accent-amber", tokens.accentAmber ?? "#f59e0b");
  root.dataset.themeMode = resolvedMode;

  const font = OPENMI_FONTS.find((f) => f.id === opts.fontId) ?? OPENMI_FONTS[3];
  root.style.setProperty("--font-ui", font.stack);
  root.style.setProperty("--ui-scale", String(clamp(opts.uiScale, 0.85, 1.3)));
  root.classList.toggle("reduce-motion", opts.reduceMotion);
}
