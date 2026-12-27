# Openmi Desktop

A local-first Windows desktop AI coding agent built with Electron, React, TypeScript, Vite, and Tailwind CSS.

## Features
- **Self-Contained Agent Runtime:** Runs directly inside Electron's Node main process—no external CLI binary required.
- **Native Workspace Picker & `PathGuard` Sandbox:** Lock file operations to a local project directory, auto-load `OPENMI.md` / `AGENTS.md`, and toggle `read-only`, `ask`, or `trusted` mode in the top bar.
- **Live Action Feed & Mid-Run Takeover:** Real-time streaming of reasoning, file reads/edits/deletes, shell commands, inline unified diff cards, and a **Pause / Take Over** button to redirect runs mid-flight.
- **Exact-Byte `/undo` Checkpoints:** Captures exact file bytes before every mutation so you can restore any file without touching Git.
- **Local JSONL Session History:** Automatically appends every turn and checkpoint to `%APPDATA%\Openmi\sessions\*.jsonl`.
- **Local BYOK & Openmi Cloud:** Configure OpenAI, Anthropic, Gemini, OpenRouter, Groq, DeepSeek, Ollama, and MCP servers in `~/.openmi/config.toml`, or sign in to Openmi Cloud (`openmi.space`) for managed models, token wallet balance, and synced BYOK keys.
- **Windows NSIS Installer:** Packages to a Windows `.exe` installer with optional **"Open with Openmi"** File Explorer context menu integration.

## Development

```bash
pnpm install
pnpm dev
```

## Build & Windows Installer

```bash
# Typecheck + build renderer and Electron main process
pnpm build

# Package Windows NSIS .exe installer (output in release/)
pnpm dist:win
```

---

Crafted by **Minetallest**.
