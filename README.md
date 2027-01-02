# Openmi Desktop

A cross-platform desktop AI coding agent for **Windows, macOS, and Linux**, built with Electron, React, TypeScript, Vite, and Tailwind CSS.

## Features
- **Self-Contained Agent Runtime:** Runs directly inside Electron's Node main process—no external CLI binary required.
- **Full Repo Toolset:** Async ripgrep-backed regex `grep` / `search_files`, `glob`, 2000-line / 50 KB `read_file` (UTF-8, UTF-16, images, PDFs), ambiguity-safe `edit_file`, multi-file `apply_patch`, `append_file`, `move_file`, recursive `delete_file`, `web_search`, `web_fetch`, persistent `todo_write`/`todo_read`, `ask_user`, `memory_*`, `load_skill`, lifecycle hooks, `spawn_agent` subagents, and `swarm_run_workers`.
- **Persistent & Interactive Shell:** Persists working directory (`cd`) and exported environment variables across `run_command` calls, uses a rolling head+tail output buffer so long build/test logs keep their tail, auto-backgrounds long commands with completion notifications, and supports interactive stdin via `send_task_input`.
- **Workspace Permissions & External-Path Approval:** Choose `read-only` (allows read-only MCP tools), `plan` (blocks edits and prompts on commands), `ask`, or `trusted`, auto-discover root and nested `OPENMI.md` / `AGENTS.md` / `CLAUDE.md`, and approve outside-workspace file access when needed.
- **Exact-Byte `/undo` Checkpoints & Encrypted Wire History:** Captures exact file bytes (including recursive directory deletes) before mutations and persists encrypted wire conversation history so reopened chats retain real tool calls and outputs.
- **200+ Local BYOK Providers (`models.dev`) & Optional Openmi Cloud:** Connect directly from your machine to 200+ providers discovered via `models.dev` (OpenAI, Anthropic, Gemini, OpenRouter, Groq, DeepSeek, Ollama, and custom endpoints—requests go directly from your machine to your provider with encrypted local keys), or optionally sign in to Openmi Cloud (`openmi.space`) for managed models and synced credits (note: cloud-selected models route requests through Openmi Cloud).

## Development

```bash
pnpm install
pnpm dev
```

## Build & Installers

```bash
# Typecheck + build renderer and Electron main process
pnpm build

# Package platform installers (output in release/)
pnpm dist:win    # Windows NSIS (x64 / arm64)
pnpm dist:mac    # macOS DMG & ZIP (arm64 / x64)
pnpm dist:linux  # Linux AppImage & DEB (x64 / arm64)
```

---

Crafted by **Minetallest**.
