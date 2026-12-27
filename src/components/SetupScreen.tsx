import React, { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Cloud,
  Eye,
  EyeOff,
  Folder,
  FolderOpen,
  History,
  KeyRound,
  Lock,
  Minus,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import type {
  ByokProviderId,
  CloudAuthState,
  OpenmiConfig,
  PermissionMode,
  WorkspaceInfo,
} from '../types/openmi';
import {
  EASE_OUT_EXPO,
  SPRING_GENTLE,
  SPRING_SMOOTH,
  SPRING_SNAPPY,
  staggerContainer,
  staggerItem,
} from '../lib/motion';
import { OpenmiLogo } from './OpenmiLogo';

interface SetupScreenProps {
  config: OpenmiConfig;
  workspace: WorkspaceInfo | null;
  cloudAuth: CloudAuthState;
  onSaveConfig: (next: OpenmiConfig) => Promise<OpenmiConfig>;
  onPickWorkspace: () => Promise<void>;
  onOpenWorkspace: (folderPath: string) => Promise<void>;
  onChangePermissionMode: (mode: PermissionMode) => Promise<void>;
  onRefreshCloud: () => Promise<void>;
  onToast: (msg: string) => void;
  onComplete: () => Promise<void>;
}

const STEPS = [
  { id: 'welcome', label: 'Welcome' },
  { id: 'ai', label: 'AI Connection' },
  { id: 'safety', label: 'PathGuard' },
  { id: 'workspace', label: 'Workspace' },
] as const;

const PROVIDER_LIST: Array<{ id: ByokProviderId; label: string }> = [
  { id: 'openai', label: 'OpenAI' },
  { id: 'anthropic', label: 'Anthropic' },
  { id: 'gemini', label: 'Gemini' },
  { id: 'openrouter', label: 'OpenRouter' },
  { id: 'groq', label: 'Groq' },
  { id: 'deepseek', label: 'DeepSeek' },
  { id: 'ollama', label: 'Ollama' },
  { id: 'custom', label: 'Custom' },
];

const PERMISSION_CARDS: Array<{
  id: PermissionMode;
  title: string;
  badge?: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  accent: string;
}> = [
  {
    id: 'read-only',
    title: 'Read-Only',
    description: 'Inspect files, search symbols, and explain architecture. Never edits or runs commands.',
    icon: Shield,
    accent: 'text-zinc-300',
  },
  {
    id: 'ask',
    title: 'Ask Before Acting',
    badge: 'Recommended',
    description: 'Preview live diffs and approve every file edit, delete, or terminal command before it runs.',
    icon: ShieldAlert,
    accent: 'text-pink-400',
  },
  {
    id: 'trusted',
    title: 'Trusted Local',
    description: 'Autonomous edits and commands inside your locked folder, backed by exact-byte /undo checkpoints.',
    icon: ShieldCheck,
    accent: 'text-purple-400',
  },
];

const stepSlideVariants = {
  enter: (direction: number) => ({
    x: direction >= 0 ? 44 : -44,
    opacity: 0,
    scale: 0.985,
  }),
  center: {
    x: 0,
    opacity: 1,
    scale: 1,
    transition: SPRING_SMOOTH,
  },
  exit: (direction: number) => ({
    x: direction >= 0 ? -44 : 44,
    opacity: 0,
    scale: 0.985,
    transition: { duration: 0.18, ease: EASE_OUT_EXPO },
  }),
};

export const SetupScreen: React.FC<SetupScreenProps> = ({
  config,
  workspace,
  cloudAuth,
  onSaveConfig,
  onPickWorkspace,
  onOpenWorkspace,
  onChangePermissionMode,
  onRefreshCloud,
  onToast,
  onComplete,
}) => {
  const [step, setStep] = useState(0);
  const [direction, setDirection] = useState(1);

  // Step 1: AI Connection state
  const [aiTab, setAiTab] = useState<'cloud' | 'byok'>(
    config.activeSource === 'byok' ? 'byok' : 'cloud'
  );
  const [authSubMode, setAuthSubMode] = useState<'oauth' | 'email' | 'quick'>('oauth');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isSignUp, setIsSignUp] = useState(false);
  const [quickCode, setQuickCode] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Local BYOK quick-config state
  const [selectedProv, setSelectedProv] = useState<ByokProviderId>(config.activeProvider);
  const [apiKey, setApiKey] = useState(config.providers[config.activeProvider]?.apiKey ?? '');
  const [baseUrl, setBaseUrl] = useState(config.providers[config.activeProvider]?.baseUrl ?? '');
  const [defaultModel, setDefaultModel] = useState(
    config.providers[config.activeProvider]?.defaultModel ?? ''
  );
  const [showKey, setShowKey] = useState(false);
  const [byokSaved, setByokSaved] = useState(false);

  // Step 2: PathGuard mode
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(
    workspace?.permissionMode ?? config.defaultPermissionMode ?? 'ask'
  );

  const [finishing, setFinishing] = useState(false);

  const goTo = (nextStep: number) => {
    setDirection(nextStep >= step ? 1 : -1);
    setStep(nextStep);
  };

  const handleSelectProvider = (id: ByokProviderId) => {
    setSelectedProv(id);
    const p = config.providers[id];
    setApiKey(p?.apiKey ?? '');
    setBaseUrl(p?.baseUrl ?? '');
    setDefaultModel(p?.defaultModel ?? '');
    setByokSaved(false);
  };

  const handleSaveByok = async () => {
    const trimmedKey = apiKey.trim();
    const trimmedUrl = baseUrl.trim();
    const trimmedModel = defaultModel.trim();
    if (!trimmedKey && selectedProv !== 'ollama') {
      onToast('Enter an API key first');
      return;
    }
    const existing = config.providers[selectedProv];
    const models =
      trimmedModel && !existing.models.includes(trimmedModel)
        ? [trimmedModel, ...existing.models]
        : existing.models;

    const next: OpenmiConfig = {
      ...config,
      activeSource: 'byok',
      activeProvider: selectedProv,
      activeModel: trimmedModel || existing.defaultModel || models[0] || config.activeModel,
      providers: {
        ...config.providers,
        [selectedProv]: {
          ...existing,
          enabled: true,
          apiKey: trimmedKey || existing.apiKey,
          baseUrl: trimmedUrl || existing.baseUrl,
          defaultModel: trimmedModel || existing.defaultModel,
          models,
        },
      },
    };
    await onSaveConfig(next);
    setByokSaved(true);
    onToast(`Connected ${existing.name} locally`);
  };

  const handleOAuth = async (provider: 'google' | 'github') => {
    setAuthError(null);
    try {
      await window.openmi.cloudStartOAuth(provider);
      onToast(`Opened ${provider === 'google' ? 'Google' : 'GitHub'} sign-in in your browser`);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Failed to start OAuth');
    }
  };

  const handleCloudFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    setAuthError(null);
    try {
      if (authSubMode === 'quick') {
        await window.openmi.cloudQuickLogin(quickCode);
        setQuickCode('');
        onToast('Signed in to Openmi Cloud');
      } else if (isSignUp) {
        const res = await window.openmi.cloudSignUpEmail(email, password);
        setPassword('');
        onToast(
          res.needsVerification
            ? 'Check your email to verify your Openmi account'
            : 'Account created & signed in'
        );
      } else {
        await window.openmi.cloudSignInEmail(email, password);
        setPassword('');
        onToast('Signed in to Openmi Cloud');
      }
      await onRefreshCloud();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSelectPermission = async (mode: PermissionMode) => {
    setPermissionMode(mode);
    await onChangePermissionMode(mode);
  };

  const handleFinish = async () => {
    if (finishing) return;
    setFinishing(true);
    try {
      await onComplete();
    } finally {
      setFinishing(false);
    }
  };

  // Ambient glow shifts subtly per step
  const glowPositions = [
    { x: '50%', y: '28%' },
    { x: '35%', y: '22%' },
    { x: '65%', y: '25%' },
    { x: '50%', y: '35%' },
  ];
  const currentGlow = glowPositions[step] ?? glowPositions[0];

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, scale: 0.985, transition: { duration: 0.22, ease: EASE_OUT_EXPO } }}
      className="h-screen w-screen flex flex-col bg-[#09090B] text-zinc-100 overflow-hidden relative select-none"
    >
      {/* Animated Ambient Gradient Backdrop */}
      <motion.div
        aria-hidden="true"
        animate={{
          background: `radial-gradient(640px circle at ${currentGlow.x} ${currentGlow.y}, rgba(236, 72, 153, 0.13), rgba(168, 85, 247, 0.06) 42%, transparent 72%)`,
        }}
        transition={{ duration: 0.8, ease: EASE_OUT_EXPO }}
        className="pointer-events-none absolute inset-0"
      />

      {/* Frameless Top Bar with Window Controls */}
      <header className="h-12 shrink-0 px-4 flex items-center justify-between border-b border-white/[0.06] bg-[#0B0B0E]/80 backdrop-blur-md app-drag relative z-10">
        <div className="flex items-center gap-2.5 app-no-drag">
          <OpenmiLogo size={22} />
          <span className="text-xs font-semibold tracking-tight text-zinc-200">
            Openmi Desktop
          </span>
          <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-pink-500/12 border border-pink-500/25 text-pink-300">
            Setup
          </span>
        </div>

        {/* Step Indicator Pills */}
        <nav className="hidden sm:flex items-center gap-1.5 app-no-drag" aria-label="Setup steps">
          {STEPS.map((s, idx) => {
            const isCurrent = idx === step;
            const isDone = idx < step;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => goTo(idx)}
                className="relative flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors"
              >
                {isCurrent && (
                  <motion.span
                    layoutId="setup-step-pill"
                    transition={SPRING_SNAPPY}
                    className="absolute inset-0 rounded-full bg-white/[0.08] border border-pink-500/35"
                  />
                )}
                <span
                  className={`relative z-10 w-4 h-4 rounded-full flex items-center justify-center text-[10px] font-semibold transition-colors ${
                    isDone
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                      : isCurrent
                        ? 'bg-gradient-to-r from-pink-500 to-purple-500 text-white'
                        : 'bg-white/[0.06] text-zinc-500'
                  }`}
                >
                  {isDone ? <Check className="w-2.5 h-2.5" /> : idx + 1}
                </span>
                <span
                  className={`relative z-10 ${
                    isCurrent ? 'text-zinc-100' : isDone ? 'text-zinc-300' : 'text-zinc-500'
                  }`}
                >
                  {s.label}
                </span>
              </button>
            );
          })}
        </nav>

        {/* Window Controls */}
        <div className="flex items-center gap-0.5 app-no-drag">
          <button
            type="button"
            onClick={() => void window.openmi.windowMinimize()}
            aria-label="Minimize"
            className="w-7 h-7 flex items-center justify-center rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.07] transition-colors"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void window.openmi.windowMaximize()}
            aria-label="Maximize"
            className="w-7 h-7 flex items-center justify-center rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.07] transition-colors"
          >
            <Square className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => void window.openmi.windowClose()}
            aria-label="Close"
            className="w-7 h-7 flex items-center justify-center rounded-md text-zinc-400 hover:text-white hover:bg-rose-500/80 transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>

      {/* Progress Bar */}
      <div className="h-[2px] w-full bg-white/[0.04] relative z-10 overflow-hidden">
        <motion.div
          className="h-full bg-gradient-to-r from-pink-500 via-fuchsia-500 to-purple-500"
          initial={false}
          animate={{ width: `${((step + 1) / STEPS.length) * 100}%` }}
          transition={SPRING_SMOOTH}
        />
      </div>

      {/* Main Centered Step Stage */}
      <div className="flex-1 overflow-y-auto flex items-center justify-center px-6 py-8 relative z-10">
        <div className="w-full max-w-2xl">
          <AnimatePresence mode="wait" custom={direction}>
            {/* STEP 0: WELCOME */}
            {step === 0 && (
              <motion.div
                key="step-welcome"
                custom={direction}
                variants={stepSlideVariants}
                initial="enter"
                animate="center"
                exit="exit"
                className="flex flex-col items-center text-center"
              >
                {/* Animated Logo Hero */}
                <div className="relative mb-6">
                  <motion.div
                    aria-hidden="true"
                    animate={{ scale: [1, 1.12, 1], opacity: [0.35, 0.6, 0.35] }}
                    transition={{ duration: 4.5, repeat: Infinity, ease: 'easeInOut' }}
                    className="absolute -inset-4 rounded-3xl bg-gradient-to-tr from-pink-500/30 to-purple-500/30 blur-2xl"
                  />
                  <motion.div
                    initial={{ scale: 0.78, opacity: 0, rotate: -6 }}
                    animate={{ scale: 1, opacity: 1, rotate: 0 }}
                    transition={SPRING_GENTLE}
                    whileHover={{ scale: 1.05, rotate: 2 }}
                    className="relative"
                  >
                    <OpenmiLogo size={76} className="drop-shadow-[0_12px_32px_rgba(236,72,153,0.35)]" />
                  </motion.div>
                </div>

                <motion.div
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ ...SPRING_SMOOTH, delay: 0.08 }}
                >
                  <h1 className="text-3xl font-bold tracking-tight bg-gradient-to-r from-white via-zinc-100 to-zinc-400 bg-clip-text text-transparent">
                    Welcome to Openmi Desktop
                  </h1>
                  <p className="mt-3 max-w-lg mx-auto text-sm text-zinc-400 leading-relaxed">
                    Your local-first Windows AI coding agent. Let&apos;s connect an AI model, set your
                    PathGuard safety level, and pick your first project folder in under a minute.
                  </p>
                </motion.div>

                {/* Feature Highlight Cards */}
                <motion.div
                  variants={staggerContainer}
                  initial="hidden"
                  animate="visible"
                  className="mt-8 grid grid-cols-1 sm:grid-cols-3 gap-3 w-full text-left"
                >
                  {[
                    {
                      icon: Lock,
                      title: 'PathGuard Sandbox',
                      desc: 'Every file read, edit, and command stays strictly inside your chosen folder.',
                      color: 'text-pink-400',
                    },
                    {
                      icon: History,
                      title: 'Exact-Byte /undo',
                      desc: 'Automatic snapshots before every edit—instant rollback without needing Git.',
                      color: 'text-purple-400',
                    },
                    {
                      icon: Sparkles,
                      title: 'Cloud or Local BYOK',
                      desc: 'Use Openmi Cloud credits or bring your own OpenAI, Anthropic, Gemini, or Ollama keys.',
                      color: 'text-fuchsia-400',
                    },
                  ].map((feat) => {
                    const Icon = feat.icon;
                    return (
                      <motion.div
                        key={feat.title}
                        variants={staggerItem}
                        whileHover={{ y: -3, borderColor: 'rgba(236, 72, 153, 0.35)' }}
                        transition={SPRING_SNAPPY}
                        className="p-4 rounded-2xl border border-white/[0.08] bg-[#111114]/90 backdrop-blur-sm"
                      >
                        <div className="w-8 h-8 rounded-xl bg-white/[0.04] border border-white/[0.07] flex items-center justify-center mb-3">
                          <Icon className={`w-4 h-4 ${feat.color}`} />
                        </div>
                        <div className="text-xs font-semibold text-zinc-100">{feat.title}</div>
                        <p className="mt-1 text-[11.5px] text-zinc-400 leading-relaxed">
                          {feat.desc}
                        </p>
                      </motion.div>
                    );
                  })}
                </motion.div>

                <motion.div
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ ...SPRING_SMOOTH, delay: 0.24 }}
                  className="mt-8 flex flex-col items-center gap-3"
                >
                  <motion.button
                    type="button"
                    whileHover={{ scale: 1.03 }}
                    whileTap={{ scale: 0.97 }}
                    transition={SPRING_SNAPPY}
                    onClick={() => goTo(1)}
                    className="group inline-flex items-center gap-2.5 px-7 py-3 rounded-xl text-sm font-semibold text-white bg-gradient-to-r from-pink-500 to-purple-500 hover:from-pink-400 hover:to-purple-400 shadow-[0_0_32px_rgba(236,72,153,0.3)]"
                  >
                    <span>Get Started</span>
                    <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
                  </motion.button>
                  <button
                    type="button"
                    onClick={() => void handleFinish()}
                    className="text-xs text-zinc-500 hover:text-zinc-300 transition-colors"
                  >
                    Skip setup and go straight to workspace
                  </button>
                </motion.div>
              </motion.div>
            )}

            {/* STEP 1: AI CONNECTION */}
            {step === 1 && (
              <motion.div
                key="step-ai"
                custom={direction}
                variants={stepSlideVariants}
                initial="enter"
                animate="center"
                exit="exit"
                className="space-y-5"
              >
                <div className="text-center">
                  <h2 className="text-2xl font-bold tracking-tight text-zinc-100">
                    Connect Your AI Engine
                  </h2>
                  <p className="mt-1.5 text-xs text-zinc-400">
                    Sign in with Openmi Cloud for managed models, or configure a local BYOK API key.
                    You can switch anytime.
                  </p>
                </div>

                {/* Segmented Switcher */}
                <div className="mx-auto max-w-sm p-1 rounded-xl bg-[#111114] border border-white/[0.08] grid grid-cols-2 gap-1">
                  {[
                    { id: 'cloud' as const, label: 'Openmi Cloud', icon: Cloud },
                    { id: 'byok' as const, label: 'Local BYOK', icon: KeyRound },
                  ].map((item) => {
                    const Icon = item.icon;
                    const active = aiTab === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setAiTab(item.id)}
                        className="relative flex items-center justify-center gap-2 py-2 rounded-lg text-xs font-medium transition-colors"
                      >
                        {active && (
                          <motion.span
                            layoutId="setup-ai-mode"
                            transition={SPRING_SNAPPY}
                            className="absolute inset-0 rounded-lg bg-gradient-to-r from-pink-500/20 to-purple-500/20 border border-pink-500/35"
                          />
                        )}
                        <Icon
                          className={`relative z-10 w-3.5 h-3.5 ${active ? 'text-pink-300' : 'text-zinc-500'}`}
                        />
                        <span className={`relative z-10 ${active ? 'text-zinc-100' : 'text-zinc-400'}`}>
                          {item.label}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Tab Content */}
                <div className="rounded-2xl border border-white/[0.08] bg-[#111114] p-5 shadow-xl">
                  <AnimatePresence mode="wait">
                    {aiTab === 'cloud' ? (
                      <motion.div
                        key="ai-cloud"
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -8 }}
                        transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
                        className="space-y-4"
                      >
                        {cloudAuth.signedIn ? (
                          <div className="flex items-center gap-3.5 p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30">
                            <div className="w-10 h-10 rounded-xl bg-emerald-500/20 flex items-center justify-center shrink-0">
                              <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                            </div>
                            <div className="min-w-0">
                              <div className="text-sm font-semibold text-emerald-200">
                                Connected to Openmi Cloud
                              </div>
                              <div className="text-xs text-zinc-400 truncate mt-0.5">
                                {cloudAuth.email || 'Signed in and ready'}
                              </div>
                            </div>
                          </div>
                        ) : (
                          <>
                            {/* Auth sub-tabs */}
                            <div className="flex items-center gap-1.5 border-b border-white/[0.06] pb-3">
                              {[
                                { id: 'oauth' as const, label: 'Google / GitHub' },
                                { id: 'email' as const, label: 'Email & Password' },
                                { id: 'quick' as const, label: 'Quick Login Code' },
                              ].map((t) => (
                                <button
                                  key={t.id}
                                  type="button"
                                  onClick={() => {
                                    setAuthSubMode(t.id);
                                    setAuthError(null);
                                  }}
                                  className={`px-3 py-1.5 rounded-lg text-[11px] font-medium transition-colors ${
                                    authSubMode === t.id
                                      ? 'bg-white/[0.09] text-zinc-100'
                                      : 'text-zinc-500 hover:text-zinc-300'
                                  }`}
                                >
                                  {t.label}
                                </button>
                              ))}
                            </div>

                            {authSubMode === 'oauth' && (
                              <div className="space-y-3">
                                <p className="text-xs text-zinc-400">
                                  Sign in with one click in your browser. Openmi Desktop will
                                  automatically catch the callback.
                                </p>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                  <motion.button
                                    type="button"
                                    whileHover={{ scale: 1.02 }}
                                    whileTap={{ scale: 0.98 }}
                                    onClick={() => void handleOAuth('google')}
                                    className="flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-[#09090B] hover:bg-white/[0.06] border border-white/[0.1] text-xs font-medium text-zinc-100 transition-colors"
                                  >
                                    Continue with Google
                                  </motion.button>
                                  <motion.button
                                    type="button"
                                    whileHover={{ scale: 1.02 }}
                                    whileTap={{ scale: 0.98 }}
                                    onClick={() => void handleOAuth('github')}
                                    className="flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-[#09090B] hover:bg-white/[0.06] border border-white/[0.1] text-xs font-medium text-zinc-100 transition-colors"
                                  >
                                    Continue with GitHub
                                  </motion.button>
                                </div>
                              </div>
                            )}

                            {authSubMode === 'email' && (
                              <form onSubmit={(e) => void handleCloudFormSubmit(e)} className="space-y-3">
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                  <input
                                    type="email"
                                    required
                                    value={email}
                                    onChange={(e) => setEmail(e.target.value)}
                                    placeholder="you@example.com"
                                    className="w-full rounded-xl bg-[#09090B] border border-white/[0.1] focus:border-pink-500/60 focus:outline-none px-3 py-2 text-xs text-zinc-100"
                                  />
                                  <input
                                    type="password"
                                    required
                                    value={password}
                                    onChange={(e) => setPassword(e.target.value)}
                                    placeholder="Password"
                                    className="w-full rounded-xl bg-[#09090B] border border-white/[0.1] focus:border-pink-500/60 focus:outline-none px-3 py-2 text-xs text-zinc-100"
                                  />
                                </div>
                                <div className="flex items-center justify-between">
                                  <button
                                    type="button"
                                    onClick={() => setIsSignUp((v) => !v)}
                                    className="text-[11px] text-zinc-400 hover:text-pink-300 transition-colors"
                                  >
                                    {isSignUp
                                      ? 'Already have an account? Sign in'
                                      : "Don't have an account? Create one"}
                                  </button>
                                  <motion.button
                                    type="submit"
                                    disabled={authBusy}
                                    whileHover={{ scale: 1.02 }}
                                    whileTap={{ scale: 0.98 }}
                                    className="px-4 py-2 rounded-xl text-xs font-medium text-white bg-gradient-to-r from-pink-500 to-purple-500 disabled:opacity-50"
                                  >
                                    {authBusy ? 'Working...' : isSignUp ? 'Create Account' : 'Sign In'}
                                  </motion.button>
                                </div>
                              </form>
                            )}

                            {authSubMode === 'quick' && (
                              <form onSubmit={(e) => void handleCloudFormSubmit(e)} className="space-y-3">
                                <p className="text-xs text-zinc-400">
                                  Generate a 6-character quick login code from{' '}
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void window.openmi.openExternal('https://www.openmi.space/dashboard')
                                    }
                                    className="text-pink-400 hover:underline"
                                  >
                                    openmi.space/dashboard
                                  </button>{' '}
                                  and paste it below.
                                </p>
                                <div className="flex items-center gap-2">
                                  <input
                                    type="text"
                                    required
                                    value={quickCode}
                                    onChange={(e) => setQuickCode(e.target.value.toUpperCase())}
                                    placeholder="ABC123"
                                    className="flex-1 rounded-xl bg-[#09090B] border border-white/[0.1] focus:border-pink-500/60 focus:outline-none px-3 py-2 text-xs font-mono-code tracking-widest text-zinc-100"
                                  />
                                  <motion.button
                                    type="submit"
                                    disabled={authBusy}
                                    whileHover={{ scale: 1.02 }}
                                    whileTap={{ scale: 0.98 }}
                                    className="px-4 py-2 rounded-xl text-xs font-medium text-white bg-gradient-to-r from-pink-500 to-purple-500 disabled:opacity-50"
                                  >
                                    {authBusy ? 'Verifying...' : 'Verify Code'}
                                  </motion.button>
                                </div>
                              </form>
                            )}

                            {authError && (
                              <div className="px-3 py-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
                                {authError}
                              </div>
                            )}
                          </>
                        )}
                      </motion.div>
                    ) : (
                      <motion.div
                        key="ai-byok"
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -8 }}
                        transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
                        className="space-y-4"
                      >
                        {/* Provider Pills */}
                        <div className="flex flex-wrap gap-1.5">
                          {PROVIDER_LIST.map((p) => {
                            const active = selectedProv === p.id;
                            return (
                              <button
                                key={p.id}
                                type="button"
                                onClick={() => handleSelectProvider(p.id)}
                                className={`relative px-2.5 py-1.5 rounded-lg text-[11px] font-medium transition-colors ${
                                  active
                                    ? 'text-zinc-100'
                                    : 'text-zinc-400 hover:text-zinc-200 bg-[#09090B] border border-white/[0.06]'
                                }`}
                              >
                                {active && (
                                  <motion.span
                                    layoutId="setup-byok-pill"
                                    transition={SPRING_SNAPPY}
                                    className="absolute inset-0 rounded-lg bg-pink-500/20 border border-pink-500/40"
                                  />
                                )}
                                <span className="relative z-10">{p.label}</span>
                              </button>
                            );
                          })}
                        </div>

                        <div className="space-y-3">
                          <div>
                            <label className="block text-[11px] text-zinc-400 mb-1">
                              API Key {selectedProv === 'ollama' && '(optional for local Ollama)'}
                            </label>
                            <div className="relative">
                              <input
                                type={showKey ? 'text' : 'password'}
                                value={apiKey}
                                onChange={(e) => {
                                  setApiKey(e.target.value);
                                  setByokSaved(false);
                                }}
                                placeholder={
                                  selectedProv === 'ollama' ? 'ollama' : 'sk-... (stays local on your PC)'
                                }
                                className="w-full rounded-xl bg-[#09090B] border border-white/[0.1] focus:border-pink-500/60 focus:outline-none px-3 py-2 pr-9 text-xs font-mono-code text-zinc-100"
                              />
                              <button
                                type="button"
                                onClick={() => setShowKey((v) => !v)}
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300"
                              >
                                {showKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                              </button>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <div>
                              <label className="block text-[11px] text-zinc-400 mb-1">Base URL</label>
                              <input
                                type="text"
                                value={baseUrl}
                                onChange={(e) => {
                                  setBaseUrl(e.target.value);
                                  setByokSaved(false);
                                }}
                                placeholder="https://api.openai.com/v1"
                                className="w-full rounded-xl bg-[#09090B] border border-white/[0.1] focus:border-pink-500/60 focus:outline-none px-3 py-2 text-xs font-mono-code text-zinc-100"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] text-zinc-400 mb-1">
                                Default Model
                              </label>
                              <input
                                type="text"
                                value={defaultModel}
                                onChange={(e) => {
                                  setDefaultModel(e.target.value);
                                  setByokSaved(false);
                                }}
                                placeholder="gpt-4.1"
                                className="w-full rounded-xl bg-[#09090B] border border-white/[0.1] focus:border-pink-500/60 focus:outline-none px-3 py-2 text-xs font-mono-code text-zinc-100"
                              />
                            </div>
                          </div>

                          <div className="flex items-center justify-between pt-1">
                            <span className="text-[11px] text-zinc-500">
                              Saved to <span className="font-mono-code">~/.openmi/config.toml</span>
                            </span>
                            <motion.button
                              type="button"
                              whileHover={{ scale: 1.02 }}
                              whileTap={{ scale: 0.98 }}
                              onClick={() => void handleSaveByok()}
                              className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-medium transition-colors ${
                                byokSaved
                                  ? 'bg-emerald-500/20 border border-emerald-500/40 text-emerald-200'
                                  : 'bg-gradient-to-r from-pink-500 to-purple-500 text-white'
                              }`}
                            >
                              {byokSaved ? (
                                <>
                                  <Check className="w-3.5 h-3.5" />
                                  Saved & Active
                                </>
                              ) : (
                                'Save & Activate'
                              )}
                            </motion.button>
                          </div>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </motion.div>
            )}

            {/* STEP 2: PATHGUARD SAFETY MODE */}
            {step === 2 && (
              <motion.div
                key="step-safety"
                custom={direction}
                variants={stepSlideVariants}
                initial="enter"
                animate="center"
                exit="exit"
                className="space-y-5"
              >
                <div className="text-center">
                  <h2 className="text-2xl font-bold tracking-tight text-zinc-100">
                    Choose Your PathGuard Mode
                  </h2>
                  <p className="mt-1.5 text-xs text-zinc-400">
                    Control how much autonomy Openmi has inside your workspace. You can toggle this
                    anytime from the top bar.
                  </p>
                </div>

                <motion.div
                  variants={staggerContainer}
                  initial="hidden"
                  animate="visible"
                  className="space-y-3"
                >
                  {PERMISSION_CARDS.map((card) => {
                    const Icon = card.icon;
                    const active = permissionMode === card.id;
                    return (
                      <motion.button
                        key={card.id}
                        type="button"
                        variants={staggerItem}
                        whileHover={{ scale: 1.01 }}
                        whileTap={{ scale: 0.99 }}
                        transition={SPRING_SNAPPY}
                        onClick={() => void handleSelectPermission(card.id)}
                        className={`relative w-full text-left p-4 rounded-2xl border transition-colors flex items-start gap-4 ${
                          active
                            ? 'border-pink-500/50 bg-[#15121B] shadow-[0_0_24px_rgba(236,72,153,0.12)]'
                            : 'border-white/[0.08] bg-[#111114] hover:border-white/[0.16]'
                        }`}
                      >
                        <div
                          className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border ${
                            active
                              ? 'bg-pink-500/15 border-pink-500/35'
                              : 'bg-[#09090B] border-white/[0.07]'
                          }`}
                        >
                          <Icon className={`w-5 h-5 ${card.accent}`} />
                        </div>

                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-semibold text-zinc-100">{card.title}</span>
                            {card.badge && (
                              <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-pink-500/15 border border-pink-500/30 text-pink-300">
                                {card.badge}
                              </span>
                            )}
                          </div>
                          <p className="mt-1 text-xs text-zinc-400 leading-relaxed">
                            {card.description}
                          </p>
                        </div>

                        <div
                          className={`w-5 h-5 rounded-full border flex items-center justify-center shrink-0 mt-1 transition-colors ${
                            active
                              ? 'bg-gradient-to-r from-pink-500 to-purple-500 border-transparent text-white'
                              : 'border-white/[0.15] bg-transparent'
                          }`}
                        >
                          {active && (
                            <motion.span
                              initial={{ scale: 0 }}
                              animate={{ scale: 1 }}
                              transition={SPRING_SNAPPY}
                            >
                              <Check className="w-3 h-3" />
                            </motion.span>
                          )}
                        </div>
                      </motion.button>
                    );
                  })}
                </motion.div>
              </motion.div>
            )}

            {/* STEP 3: CHOOSE WORKSPACE */}
            {step === 3 && (
              <motion.div
                key="step-workspace"
                custom={direction}
                variants={stepSlideVariants}
                initial="enter"
                animate="center"
                exit="exit"
                className="space-y-5"
              >
                <div className="text-center">
                  <h2 className="text-2xl font-bold tracking-tight text-zinc-100">
                    Pick Your Project Workspace
                  </h2>
                  <p className="mt-1.5 text-xs text-zinc-400">
                    Lock PathGuard to a folder on your machine. Openmi will automatically load{' '}
                    <span className="font-mono-code text-zinc-300">OPENMI.md</span> or{' '}
                    <span className="font-mono-code text-zinc-300">AGENTS.md</span> if present.
                  </p>
                </div>

                <div className="rounded-2xl border border-white/[0.08] bg-[#111114] p-6 text-center space-y-4">
                  <AnimatePresence mode="wait">
                    {workspace ? (
                      <motion.div
                        key="ws-selected"
                        initial={{ opacity: 0, scale: 0.96 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0, scale: 0.96 }}
                        transition={SPRING_SMOOTH}
                        className="flex flex-col items-center"
                      >
                        <div className="w-12 h-12 rounded-2xl bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-center mb-3">
                          <CheckCircle2 className="w-6 h-6 text-emerald-400" />
                        </div>
                        <div className="text-base font-semibold text-zinc-100">
                          {workspace.name}
                        </div>
                        <div className="text-xs font-mono-code text-zinc-400 mt-1 max-w-md truncate">
                          {workspace.path}
                        </div>
                        {workspace.instructionFiles.length > 0 && (
                          <div className="mt-2.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] bg-purple-500/12 border border-purple-500/30 text-purple-300">
                            <Sparkles className="w-3 h-3" />
                            Detected {workspace.instructionFiles.join(' & ')}
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={() => void onPickWorkspace()}
                          className="mt-4 text-xs text-pink-400 hover:text-pink-300 transition-colors"
                        >
                          Choose a different folder
                        </button>
                      </motion.div>
                    ) : (
                      <motion.div
                        key="ws-empty"
                        initial={{ opacity: 0, scale: 0.96 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0, scale: 0.96 }}
                        transition={SPRING_SMOOTH}
                        className="flex flex-col items-center py-2"
                      >
                        <motion.div
                          whileHover={{ scale: 1.06, rotate: -3 }}
                          transition={SPRING_SNAPPY}
                          className="w-14 h-14 rounded-2xl bg-gradient-to-br from-pink-500/15 to-purple-500/15 border border-pink-500/30 flex items-center justify-center mb-4"
                        >
                          <FolderOpen className="w-7 h-7 text-pink-400" />
                        </motion.div>
                        <motion.button
                          type="button"
                          whileHover={{ scale: 1.03 }}
                          whileTap={{ scale: 0.97 }}
                          transition={SPRING_SNAPPY}
                          onClick={() => void onPickWorkspace()}
                          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs font-semibold text-white bg-gradient-to-r from-pink-500 to-purple-500 hover:from-pink-400 hover:to-purple-400 shadow-[0_0_24px_rgba(236,72,153,0.25)]"
                        >
                          <FolderOpen className="w-4 h-4" />
                          Choose Project Folder
                        </motion.button>
                        <p className="mt-2.5 text-[11px] text-zinc-500">
                          You can also pick a folder later from the top bar.
                        </p>
                      </motion.div>
                    )}
                  </AnimatePresence>

                  {config.recentWorkspaces.length > 0 && (
                    <div className="pt-4 border-t border-white/[0.06] text-left">
                      <div className="text-[10px] font-medium uppercase tracking-wider text-zinc-500 mb-2">
                        Recent Folders
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                        {config.recentWorkspaces.slice(0, 4).map((folder) => {
                          const folderName = folder.split(/[/\\]/).filter(Boolean).pop() || folder;
                          const isCurrent = workspace?.path === folder;
                          return (
                            <motion.button
                              key={folder}
                              type="button"
                              whileHover={{ scale: 1.01 }}
                              whileTap={{ scale: 0.99 }}
                              onClick={() => void onOpenWorkspace(folder)}
                              title={folder}
                              className={`flex items-center gap-2 px-3 py-2 rounded-xl text-xs border transition-colors ${
                                isCurrent
                                  ? 'border-purple-500/40 bg-purple-500/10 text-purple-200'
                                  : 'border-white/[0.06] bg-[#09090B] hover:border-white/[0.15] text-zinc-300'
                              }`}
                            >
                              <Folder className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                              <span className="truncate">{folderName}</span>
                            </motion.button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      {/* Bottom Navigation Footer (shown on steps 1..3) */}
      <AnimatePresence>
        {step > 0 && (
          <motion.footer
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 16 }}
            transition={SPRING_SMOOTH}
            className="h-16 shrink-0 px-6 border-t border-white/[0.06] bg-[#0B0B0E]/85 backdrop-blur-md flex items-center justify-between relative z-10"
          >
            <motion.button
              type="button"
              whileHover={{ x: -2 }}
              whileTap={{ scale: 0.97 }}
              onClick={() => goTo(step - 1)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.05] transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back
            </motion.button>

            <div className="flex items-center gap-3">
              {step < STEPS.length - 1 ? (
                <>
                  <button
                    type="button"
                    onClick={() => goTo(step + 1)}
                    className="text-xs text-zinc-500 hover:text-zinc-300 transition-colors px-2 py-1"
                  >
                    Skip
                  </button>
                  <motion.button
                    type="button"
                    whileHover={{ scale: 1.03 }}
                    whileTap={{ scale: 0.97 }}
                    transition={SPRING_SNAPPY}
                    onClick={() => goTo(step + 1)}
                    className="group inline-flex items-center gap-2 px-5 py-2 rounded-xl text-xs font-semibold text-white bg-gradient-to-r from-pink-500 to-purple-500 hover:from-pink-400 hover:to-purple-400 shadow-[0_0_20px_rgba(236,72,153,0.22)]"
                  >
                    <span>Continue</span>
                    <ArrowRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5" />
                  </motion.button>
                </>
              ) : (
                <motion.button
                  type="button"
                  disabled={finishing}
                  whileHover={{ scale: 1.03 }}
                  whileTap={{ scale: 0.97 }}
                  transition={SPRING_SNAPPY}
                  onClick={() => void handleFinish()}
                  className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl text-xs font-semibold text-white bg-gradient-to-r from-pink-500 to-purple-500 hover:from-pink-400 hover:to-purple-400 shadow-[0_0_28px_rgba(236,72,153,0.3)] disabled:opacity-50"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{finishing ? 'Launching...' : 'Launch Openmi'}</span>
                </motion.button>
              )}
            </div>
          </motion.footer>
        )}
      </AnimatePresence>
    </motion.div>
  );
};
