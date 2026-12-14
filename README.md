# Openmi Desktop

Native Windows coding studio for **Openmi**, built with **Tauri v2**, **React**, **Vite**, **TypeScript**, and **Tailwind CSS v4**, linking directly to the shared Rust crates from [`LOWENDLAGANI/Openmi-cli`](https://github.com/LOWENDLAGANI/Openmi-cli) (`openmi-core`, `openmi-client`, `openmi-checkpoints`, `openmi-platform`).

## Features (v1.0.0)

- **Shared Rust Core**: 15-tool coding agent, sub-agents, Win32 Job Objects (`KILL_ON_JOB_CLOSE`), `CREATE_NO_WINDOW`, Windows high-risk command guards, and checkpoint diff/undo.
- **Auth**: Device-code login (`/verify`), email/password login & signup, loopback PKCE S256 for Google & GitHub, automatic token refresh, CLI credential import, Windows Credential Manager (`keyring`), and Bind Account.
- **Coding Studio**: Streaming GFM Markdown with Copy & "Run in Terminal", collapsible Thinking cards, live ToolRunCards & sub-agent logs, `todo_write` strip, `@file` autocomplete, image attachments with vision checks, model picker (`PRO`/`ULTRA`/`BYOK`/`VISION`), and `Ctrl+K` command palette.
- **Multi-Tab ConPTY Terminal**: Powered by `portable-pty` + `xterm.js` with auto-detection for PowerShell 7, Windows PowerShell, CMD, Git Bash, and WSL, plus font zoom and a split dock.
- **Workspace Explorer & Editor**: Project switcher with trust banner, CodeMirror 6 editor, Reveal in Explorer, safe ZIP backup/restore (with zip-slip and symlink rejection), MCP server manager, and skills/instructions editor.
- **Full Openmi-Android Parity**: Live 3-decimal `M` token balance, Plans & Receipts with 190+ currencies, BYOK (8 presets + `/models` probe), 5 theme modes × 14 palettes + OKLCH Palette Maker + 11 fonts, 60 s notifications inbox, and the 10-click hidden Admin Panel.

## Unsigned v1 Build & SmartScreen

Openmi Desktop v1.0.0 is distributed as an unsigned per-user NSIS `.exe` installer and a portable `.zip`, accompanied by an automated `SHA256SUMS.txt` and an Ed25519-signed updater manifest (`latest.json`).

If Windows SmartScreen appears on first launch, click **More info** → **Run anyway**, and verify the download checksum against `SHA256SUMS.txt`:

```powershell
Get-FileHash .\Openmi-Desktop_1.0.0_x64-setup.exe -Algorithm SHA256
```

## Development

```bash
pnpm install
pnpm test
pnpm build
pnpm tauri dev
```

## License

MIT — see [LICENSE](./LICENSE).
