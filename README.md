# Openmi Desktop

Local-first Windows 10/11 x64 agentic coding desktop workbench built with **Tauri 2 (WebView2)**, **Rust**, **React 19 + Tailwind v4 + `xterm.js`**, and a minimal **Supabase** backend for auth, Credit ledger, hourly pass grants, dynamic `ai_models`, and a managed streaming AI proxy.

> **Strict Local Boundary:** All project files, edits, diffs, ConPTY terminal sessions, and Undo checkpoints stay 100% on your PC (`%LOCALAPPDATA%\Openmi\`). Provider API keys (`DEEPSEEK_API_KEY`, `OPENROUTER_API_KEY`) live exclusively in Supabase Edge Function secrets—never in the Windows `.exe` (Zero BYOK).

## Workspace Structure

```text
├── crates/
│   ├── openmi-platform/     # Windows Path Guard (GetFinalPathNameByHandleW), atomic file I/O
│   │                        # (ReplaceFileW/MoveFileExW + BOM/CRLF preservation), Job Objects
│   │                        # (KILL_ON_JOB_CLOSE), and ConPTY (portable-pty) + Takeover State Machine
│   ├── openmi-core/         # Agent loop, 13 built-in tools, managed proxy SSE client, loop caps
│   ├── openmi-checkpoints/  # Pre-run Git hidden refs (refs/openmi/checkpoints/<run-id>) &
│   │                        # non-Git local object store, similar unified diffs, Per-File/Run Undo
│   ├── openmi-cli/          # Headless CLI harness (`smoke-test` & live proxy `run`)
│   └── openmi-desktop/      # Tauri 2 IPC backend, per-user NSIS config, passive updater config
├── ui/                      # React 19 + TypeScript + Vite + Tailwind v4 + xterm.js dark workbench
├── supabase/
│   ├── migrations/          # profiles, credit_transactions, ai_models, server-side hourly pass RPCs
│   └── functions/ai-proxy/  # DeepSeek + OpenRouter SSE proxy (3-Credit deduction + auto-refund)
└── .github/workflows/       # Windows x64 verification, per-user NSIS bundle & signed latest.json
```

## Local Development & Verification

```bash
# 1. Run all Rust workspace unit & integration tests
cargo test --workspace

# 2. Run the headless CLI end-to-end smoke test
cargo run -p openmi-cli -- smoke-test

# 3. Run Supabase AI proxy unit tests (JWT auth, 402 credits, DeepSeek/OpenRouter routing, refunds)
node --test supabase/functions/ai-proxy/proxy_logic.test.ts

# 4. Install & build the React 19 + Tailwind v4 + xterm.js frontend
pnpm --dir ui install
pnpm --dir ui build
```

## Supabase Backend Setup

See [`supabase/README.md`](supabase/README.md) for pushing migrations (`supabase db push`) and setting `DEEPSEEK_API_KEY` / `OPENROUTER_API_KEY` secrets for the `ai-proxy` Edge Function.

## Per-User Windows NSIS Packaging & Mandatory Updater

Openmi Desktop packages as a per-user Windows x64 NSIS installer (`"installMode": "currentUser"` → installs under `%LOCALAPPDATA%` with no admin UAC prompt) with `tauri-plugin-updater` set to `"installMode": "passive"`.

1. Generate a Minisign keypair once and store the private key in GitHub Actions Secrets (`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`):
   ```bash
   pnpm dlx @tauri-apps/cli signer generate -w ~/.tauri/openmi.key
   ```
2. Paste the generated public key into `crates/openmi-desktop/tauri.conf.json` under `plugins.updater.pubkey`.
3. Tag a release (`git tag v0.1.0 && git push origin v0.1.0`) to trigger `.github/workflows/release-windows.yml`, which builds the signed NSIS installer and publishes `latest.json`.