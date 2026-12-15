import { describe, expect, it } from "vitest";
import {
  BUILTIN_PALETTES,
  generateOklchTokens,
  OPENMI_FONTS,
  THEME_MODES,
} from "../theme";
import { convertFromIdr, formatPriceFromIdr, formatTokenBalanceM } from "../currency";
import { isShellLanguage, parseStreamingMarkdown } from "../markdown";
import { buildSplitRows, parseUnifiedDiff } from "../diffParser";
import { computeDownloadPercent, formatBytes, isVersionBelow } from "../updater";
import { useAppStore } from "../../store/appStore";

describe("OKLCH theme engine", () => {
  it("provides all 5 theme modes, 14 palettes, and 11 fonts", () => {
    expect(THEME_MODES).toHaveLength(5);
    expect(BUILTIN_PALETTES).toHaveLength(14);
    expect(OPENMI_FONTS).toHaveLength(11);
  });

  it("generates distinct light, dark, dusk, and oled tokens", () => {
    const light = generateOklchTokens(268, 0.17, "light");
    const dark = generateOklchTokens(268, 0.17, "dark");
    const dusk = generateOklchTokens(268, 0.17, "dusk");
    const oled = generateOklchTokens(268, 0.17, "oled");
    expect(light.bg).toContain("oklch(98.2%");
    expect(dark.bg).toContain("oklch(15.0%");
    expect(dusk.bg).toContain("oklch(21.5%");
    expect(oled.bg).toBe("#000000");
  });
});

describe("Currency and token balance formatting", () => {
  it("formats token balance in millions with 3-decimal precision", () => {
    expect(formatTokenBalanceM(1_250_000)).toBe("1.250M");
    expect(formatTokenBalanceM(0)).toBe("0.000M");
    expect(formatTokenBalanceM(42_500)).toBe("0.043M");
  });

  it("converts and formats prices from IDR", () => {
    const usd = convertFromIdr(100_000, "USD", { USD: 0.000062 });
    expect(usd).toBeCloseTo(6.2, 4);
    expect(formatPriceFromIdr(15_000, "IDR")).toContain("15");
    expect(formatPriceFromIdr(100_000, "MYR", { MYR: 0.000275 })).toContain("27.50");
  });
});

describe("Streaming GFM Markdown parser", () => {
  it("splits prose and fenced code blocks including unclosed live fences", () => {
    const md = "# Title\n\nRun this:\n\n```bash\necho hi\n```\n\n```ts\nconst x = 1;";
    const segs = parseStreamingMarkdown(md);
    expect(segs).toHaveLength(3);
    expect(segs[0].type).toBe("html");
    expect(segs[1]).toEqual({ type: "code", language: "bash", code: "echo hi", closed: true });
    expect(segs[2]).toEqual({ type: "code", language: "ts", code: "const x = 1;", closed: false });
    expect(isShellLanguage("powershell")).toBe(true);
    expect(isShellLanguage("rust")).toBe(false);
  });
});

describe("Unified & Split diff parser", () => {
  it("parses file headers, +/- line counts, and aligns split rows", () => {
    const raw = [
      "diff --git a/src/App.tsx b/src/App.tsx",
      "--- a/src/App.tsx",
      "+++ b/src/App.tsx",
      "@@ -10,3 +10,4 @@ export const App = () => {",
      " const a = 1;",
      "-const color = 'purple';",
      "+const color = 'obsidian';",
      "+const border = '#242424';",
    ].join("\n");
    const files = parseUnifiedDiff(raw);
    expect(files).toHaveLength(1);
    expect(files[0].path).toBe("src/App.tsx");
    expect(files[0].additions).toBe(2);
    expect(files[0].deletions).toBe(1);
    expect(files[0].hunks).toHaveLength(1);
    const split = buildSplitRows(files[0].hunks[0].lines);
    expect(split).toHaveLength(3);
    expect(split[0].left?.type).toBe("context");
    expect(split[1].left?.type).toBe("del");
    expect(split[1].right?.type).toBe("add");
    expect(split[2].left).toBeUndefined();
    expect(split[2].right?.text).toBe("const border = '#242424';");
  });
});

describe("Zustand appStore", () => {
  it("unlocks hidden admin panel after 10 logo clicks and updates balance", () => {
    const store = useAppStore.getState();
    for (let i = 0; i < 9; i++) {
      expect(useAppStore.getState().registerLogoClick()).toBe(false);
    }
    expect(useAppStore.getState().registerLogoClick()).toBe(true);
    expect(useAppStore.getState().adminUnlocked).toBe(true);
    expect(useAppStore.getState().activeTab).toBe("admin");

    store.updateBalanceFromDoneFrame(2_345_000);
    expect(useAppStore.getState().credits?.quota_wallet).toBe(2_345_000);
  });
});

describe("Desktop auto-updater helpers & store state", () => {
  it("compares semantic versions including optional v-prefix", () => {
    expect(isVersionBelow("1.1.0", "1.2.0")).toBe(true);
    expect(isVersionBelow("v1.1.0", "v1.1.1")).toBe(true);
    expect(isVersionBelow("1.2.0", "1.2.0")).toBe(false);
    expect(isVersionBelow("2.0.0", "1.9.9")).toBe(false);
  });

  it("formats bytes and computes bounded download percentages", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(12 * 1024 * 1024)).toBe("12.0 MB");

    expect(computeDownloadPercent(50, 200)).toBe(25);
    expect(computeDownloadPercent(300, 200)).toBe(100);
    expect(computeDownloadPercent(50, null)).toBeNull();
    expect(computeDownloadPercent(50, 0)).toBeNull();
  });

  it("tracks updater progress and banner dismissal in appStore", () => {
    const store = useAppStore.getState();
    store.setUpdater({
      status: "available",
      availableVersion: "1.2.0",
      source: "auto",
    });
    expect(useAppStore.getState().updater.availableVersion).toBe("1.2.0");

    store.dismissUpdateBanner();
    expect(useAppStore.getState().updater.dismissedVersion).toBe("1.2.0");

    store.setUpdater({
      status: "downloading",
      downloadedBytes: 5_242_880,
      totalBytes: 10_485_760,
      percent: 50,
    });
    expect(useAppStore.getState().updater.status).toBe("downloading");
    expect(useAppStore.getState().updater.percent).toBe(50);
  });
});

