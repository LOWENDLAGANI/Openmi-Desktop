import { create } from "zustand";
import {
  AuthSessionView,
  CheckpointSummary,
  DetectedShell,
  ModelInfo,
  RuntimeConfig,
  SessionSummary,
  WorkspaceInfo,
} from "../lib/ipc";
import { applyThemeToDocument, CustomPalette, ThemeMode } from "../lib/theme";
import { FALLBACK_IDR_RATES } from "../lib/currency";
import type { UpdaterState } from "../lib/updater";

export type NavTab =
  | "chat"
  | "explorer"
  | "terminal"
  | "mcp"
  | "plans"
  | "byok"
  | "notifications"
  | "settings"
  | "admin";

export type PermissionMode = "read_only" | "ask" | "trusted" | "full_access";
export type ReasoningEffort = "auto" | "low" | "medium" | "high";

export interface ToolRunItem {
  id: string;
  name: string;
  summary: string;
  status: "running" | "done" | "error";
  output?: string;
  startedAt: number;
  finishedAt?: number;
  subagentLogs?: string[];
}

export interface TodoItem {
  id: string;
  content: string;
  status: "pending" | "in_progress" | "completed";
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  thinking?: string;
  failoverNote?: string;
  queueNote?: string;
  tools?: ToolRunItem[];
  attachments?: { name: string; mimeType: string; previewUrl?: string }[];
  createdAt: number;
  finishedAt?: number;
}

export interface TerminalTab {
  id: string;
  label: string;
  shellId: string;
  exited: boolean;
}

export interface NotificationItem {
  id: string;
  title: string;
  body: string;
  kind?: string;
  read: boolean;
  created_at: string;
}

export interface PendingApproval {
  call_id: string;
  tool_name: string;
  summary: string;
}

export interface PendingAskUser {
  call_id: string;
  question: string;
  options: string[];
  allow_custom: boolean;
}

export interface CreditBalance {
  plan: string;
  quota_wallet: number;
  pass_quota_remaining: number;
  pass_quota_total: number;
  wallet_credit: number;
  is_paid: boolean;
}

interface PersistedPrefs {
  themeMode: ThemeMode;
  paletteId: string;
  customPalettes: CustomPalette[];
  fontId: string;
  uiScale: number;
  reduceMotion: boolean;
  currency: string;
  permissionMode: PermissionMode;
  reasoningEffort: ReasoningEffort;
  selectedModel: string;
  terminalFontSize: number;
}

const PREFS_KEY = "openmi_desktop_prefs_v2";
const LEGACY_PREFS_KEY = "openmi_desktop_prefs_v1";

function loadPrefs(): PersistedPrefs {
  const defaults: PersistedPrefs = {
    themeMode: "dark",
    paletteId: "mono",
    customPalettes: [],
    fontId: "inter",
    uiScale: 1,
    reduceMotion: false,
    currency: "MYR",
    permissionMode: "ask",
    reasoningEffort: "auto",
    selectedModel: "openai/gpt-4o-mini",
    terminalFontSize: 13,
  };
  if (typeof localStorage === "undefined") return defaults;
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) {
      return { ...defaults, ...JSON.parse(raw) };
    }
    const legacyRaw = localStorage.getItem(LEGACY_PREFS_KEY);
    if (legacyRaw) {
      const legacy = JSON.parse(legacyRaw);
      // Migrate functional prefs while moving old default "openmi" to the crisp Obsidian ("mono") default
      const migrated: PersistedPrefs = {
        ...defaults,
        ...legacy,
        paletteId: legacy.paletteId === "openmi" || !legacy.paletteId ? "mono" : legacy.paletteId,
      };
      localStorage.setItem(PREFS_KEY, JSON.stringify(migrated));
      return migrated;
    }
    return defaults;
  } catch {
    return defaults;
  }
}

function savePrefs(p: PersistedPrefs): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    // ignore storage quota errors
  }
}

interface AppStoreState extends PersistedPrefs {
  // Navigation & shell
  activeTab: NavTab;
  terminalDockOpen: boolean;
  terminalDockHeight: number;
  commandPaletteOpen: boolean;
  checkpointDrawerOpen: boolean;
  reviewPaneWidth: number;
  sessionsDrawerOpen: boolean;
  bindAccountOpen: boolean;
  adminUnlocked: boolean;
  logoClickCount: number;

  // Auth & cloud config
  auth: AuthSessionView | null;
  runtimeConfig: RuntimeConfig | null;
  credits: CreditBalance | null;
  exchangeRates: Record<string, number>;

  // Workspace & agent
  workspace: WorkspaceInfo | null;
  mcpServerCount: number;
  models: ModelInfo[];
  sessions: SessionSummary[];
  activeSessionId: string | null;
  activeSessionTitle: string;
  messages: ChatMessage[];
  todos: TodoItem[];
  planMode: boolean;
  streaming: boolean;
  pendingApproval: PendingApproval | null;
  pendingAskUser: PendingAskUser | null;
  checkpoints: CheckpointSummary;
  previewFilePath: string | null;

  // Terminal
  detectedShells: DetectedShell[];
  terminalTabs: TerminalTab[];
  activeTerminalTabId: string | null;

  // Notifications & updater
  notifications: NotificationItem[];
  updater: UpdaterState;

  // Actions
  setActiveTab: (tab: NavTab) => void;
  setTerminalDockOpen: (open: boolean) => void;
  setTerminalDockHeight: (height: number) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setCheckpointDrawerOpen: (open: boolean) => void;
  setReviewPaneWidth: (width: number) => void;
  setSessionsDrawerOpen: (open: boolean) => void;
  setBindAccountOpen: (open: boolean) => void;
  registerLogoClick: () => boolean;
  setAuth: (auth: AuthSessionView | null) => void;
  setRuntimeConfig: (cfg: RuntimeConfig | null) => void;
  setCredits: (credits: CreditBalance | null) => void;
  updateBalanceFromDoneFrame: (remainingUnits: number) => void;
  setExchangeRates: (rates: Record<string, number>) => void;
  setWorkspace: (ws: WorkspaceInfo | null) => void;
  setMcpServerCount: (count: number) => void;
  setModels: (models: ModelInfo[]) => void;
  setSessions: (sessions: SessionSummary[]) => void;
  setActiveSession: (id: string | null, title?: string) => void;
  setMessages: (msgs: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[])) => void;
  setTodos: (todos: TodoItem[]) => void;
  setPlanMode: (enabled: boolean) => void;
  setStreaming: (streaming: boolean) => void;
  setPendingApproval: (req: PendingApproval | null) => void;
  setPendingAskUser: (req: PendingAskUser | null) => void;
  setCheckpoints: (cp: CheckpointSummary) => void;
  setPreviewFilePath: (path: string | null) => void;
  setDetectedShells: (shells: DetectedShell[]) => void;
  addTerminalTab: (tab: TerminalTab) => void;
  removeTerminalTab: (id: string) => void;
  markTerminalExited: (id: string) => void;
  setActiveTerminalTabId: (id: string | null) => void;
  setNotifications: (items: NotificationItem[]) => void;
  setUpdater: (patch: Partial<UpdaterState>) => void;
  dismissUpdateBanner: () => void;
  updatePrefs: (patch: Partial<PersistedPrefs>) => void;
  addCustomPalette: (palette: CustomPalette) => void;
  deleteCustomPalette: (id: string) => void;
}

const initialPrefs = loadPrefs();
applyThemeToDocument({
  mode: initialPrefs.themeMode,
  paletteId: initialPrefs.paletteId,
  customPalettes: initialPrefs.customPalettes,
  fontId: initialPrefs.fontId,
  uiScale: initialPrefs.uiScale,
  reduceMotion: initialPrefs.reduceMotion,
});

export const useAppStore = create<AppStoreState>((set, get) => ({
  ...initialPrefs,
  activeTab: "chat",
  terminalDockOpen: false,
  terminalDockHeight: 240,
  commandPaletteOpen: false,
  checkpointDrawerOpen: true,
  reviewPaneWidth: 460,
  sessionsDrawerOpen: true,
  bindAccountOpen: false,
  adminUnlocked: false,
  logoClickCount: 0,

  auth: null,
  runtimeConfig: null,
  credits: null,
  exchangeRates: FALLBACK_IDR_RATES,

  workspace: null,
  mcpServerCount: 0,
  models: [],
  sessions: [],
  activeSessionId: null,
  activeSessionTitle: "New session",
  messages: [],
  todos: [],
  planMode: false,
  streaming: false,
  pendingApproval: null,
  pendingAskUser: null,
  checkpoints: { count: 0, latest_files: [], diff: "" },
  previewFilePath: null,

  detectedShells: [],
  terminalTabs: [],
  activeTerminalTabId: null,

  notifications: [],
  updater: {
    status: "idle",
    currentVersion: "1.3.0",
    availableVersion: null,
    releaseNotes: null,
    downloadedBytes: 0,
    totalBytes: null,
    percent: null,
    error: null,
    dismissedVersion: null,
    lastCheckedAt: null,
    source: null,
  },

  setActiveTab: (activeTab) => set({ activeTab }),
  setTerminalDockOpen: (terminalDockOpen) => set({ terminalDockOpen }),
  setTerminalDockHeight: (terminalDockHeight) =>
    set({ terminalDockHeight: Math.min(520, Math.max(150, terminalDockHeight)) }),
  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
  setCheckpointDrawerOpen: (checkpointDrawerOpen) => set({ checkpointDrawerOpen }),
  setReviewPaneWidth: (reviewPaneWidth) =>
    set({ reviewPaneWidth: Math.min(760, Math.max(300, reviewPaneWidth)) }),
  setSessionsDrawerOpen: (sessionsDrawerOpen) => set({ sessionsDrawerOpen }),
  setBindAccountOpen: (bindAccountOpen) => set({ bindAccountOpen }),

  registerLogoClick: () => {
    const next = get().logoClickCount + 1;
    if (next >= 10) {
      set({ logoClickCount: 0, adminUnlocked: true, activeTab: "admin" });
      return true;
    }
    set({ logoClickCount: next });
    return false;
  },

  setAuth: (auth) => set({ auth }),
  setRuntimeConfig: (runtimeConfig) => set({ runtimeConfig }),
  setCredits: (credits) => set({ credits }),
  updateBalanceFromDoneFrame: (remainingUnits) =>
    set((state) => {
      if (!state.credits) {
        return {
          credits: {
            plan: "free",
            quota_wallet: remainingUnits,
            pass_quota_remaining: 0,
            pass_quota_total: 0,
            wallet_credit: 0,
            is_paid: false,
          },
        };
      }
      return {
        credits: {
          ...state.credits,
          quota_wallet: remainingUnits,
        },
      };
    }),
  setExchangeRates: (exchangeRates) => set({ exchangeRates }),
  setWorkspace: (workspace) => set({ workspace }),
  setMcpServerCount: (mcpServerCount) => set({ mcpServerCount }),
  setModels: (models) => set({ models }),
  setSessions: (sessions) => set({ sessions }),
  setActiveSession: (activeSessionId, title) =>
    set((state) => ({
      activeSessionId,
      activeSessionTitle: title ?? (activeSessionId ? state.activeSessionTitle : "New session"),
    })),
  setMessages: (updater) =>
    set((state) => ({
      messages: typeof updater === "function" ? updater(state.messages) : updater,
    })),
  setTodos: (todos) => set({ todos }),
  setPlanMode: (planMode) => set({ planMode }),
  setStreaming: (streaming) => set({ streaming }),
  setPendingApproval: (pendingApproval) => set({ pendingApproval }),
  setPendingAskUser: (pendingAskUser) => set({ pendingAskUser }),
  setCheckpoints: (checkpoints) => set({ checkpoints }),
  setPreviewFilePath: (previewFilePath) => set({ previewFilePath }),
  setDetectedShells: (detectedShells) => set({ detectedShells }),
  addTerminalTab: (tab) =>
    set((state) => ({
      terminalTabs: [...state.terminalTabs, tab],
      activeTerminalTabId: tab.id,
    })),
  removeTerminalTab: (id) =>
    set((state) => {
      const next = state.terminalTabs.filter((t) => t.id !== id);
      const active =
        state.activeTerminalTabId === id ? (next[next.length - 1]?.id ?? null) : state.activeTerminalTabId;
      return { terminalTabs: next, activeTerminalTabId: active };
    }),
  markTerminalExited: (id) =>
    set((state) => ({
      terminalTabs: state.terminalTabs.map((t) => (t.id === id ? { ...t, exited: true } : t)),
    })),
  setActiveTerminalTabId: (activeTerminalTabId) => set({ activeTerminalTabId }),
  setNotifications: (notifications) => set({ notifications }),
  setUpdater: (patch) =>
    set((state) => ({
      updater: { ...state.updater, ...patch },
    })),
  dismissUpdateBanner: () =>
    set((state) => ({
      updater: {
        ...state.updater,
        dismissedVersion: state.updater.availableVersion,
      },
    })),

  updatePrefs: (patch) => {
    const s = get();
    const nextPrefs: PersistedPrefs = {
      themeMode: patch.themeMode ?? s.themeMode,
      paletteId: patch.paletteId ?? s.paletteId,
      customPalettes: patch.customPalettes ?? s.customPalettes,
      fontId: patch.fontId ?? s.fontId,
      uiScale: patch.uiScale ?? s.uiScale,
      reduceMotion: patch.reduceMotion ?? s.reduceMotion,
      currency: patch.currency ?? s.currency,
      permissionMode: patch.permissionMode ?? s.permissionMode,
      reasoningEffort: patch.reasoningEffort ?? s.reasoningEffort,
      selectedModel: patch.selectedModel ?? s.selectedModel,
      terminalFontSize: patch.terminalFontSize ?? s.terminalFontSize,
    };
    savePrefs(nextPrefs);
    applyThemeToDocument({
      mode: nextPrefs.themeMode,
      paletteId: nextPrefs.paletteId,
      customPalettes: nextPrefs.customPalettes,
      fontId: nextPrefs.fontId,
      uiScale: nextPrefs.uiScale,
      reduceMotion: nextPrefs.reduceMotion,
    });
    set(nextPrefs);
  },

  addCustomPalette: (palette) => {
    const existing = get().customPalettes.filter((p) => p.id !== palette.id);
    get().updatePrefs({
      customPalettes: [...existing, palette],
      paletteId: palette.id,
    });
  },

  deleteCustomPalette: (id) => {
    const next = get().customPalettes.filter((p) => p.id !== id);
    const active = get().paletteId === id ? "mono" : get().paletteId;
    get().updatePrefs({ customPalettes: next, paletteId: active });
  },
}));
