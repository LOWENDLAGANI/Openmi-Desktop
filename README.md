# Openmi Desktop

**Native Windows coding studio for Openmi — companion to [Openmi Android](https://github.com/LOWENDLAGANI/Openmi-Android) and [Openmi CLI](https://github.com/LOWENDLAGANI/Openmi-cli).**

> **Openmi — your AI coding agent, on your phone, desktop, and terminal.**
>
> **Open Source Notice:** The client apps (`Openmi-Android`, `Openmi-Desktop`, `Openmi-cli`) are open source under the **MIT License**. The hosted Openmi Cloud backend is not open source.

---

## What You Can Do in 5 Minutes

1. **Install & open a repo** — Download the Windows installer (`.exe`) or portable `.zip` from [GitHub Releases](https://github.com/LOWENDLAGANI/Openmi-Desktop/releases/latest) and open any local folder.
2. **Pick a model or plug in your API key** — Start with **2M free starter tokens (no card required)** via Openmi Cloud, or bring your own OpenAI, Anthropic, Gemini, Groq, OpenRouter, or DeepSeek key locally.
3. **Ask Openmi to edit code & run tests** — Watch live diffs in the built-in editor, run commands in the integrated PowerShell/Git Bash/WSL terminal, and roll back any change with one-click checkpoint undo.
4. **Pick up where you left off on Android** — Your account, credits, and `OPENMI.md` project rules work seamlessly across Desktop, Android, and Terminal CLI.

---

## Download & Windows SmartScreen Note

- **Latest Release (`v1.3.3`):** [GitHub Releases](https://github.com/LOWENDLAGANI/Openmi-Desktop/releases/latest)
- **Checksums:** [SHA256SUMS.txt](https://github.com/LOWENDLAGANI/Openmi-Desktop/releases/latest/download/SHA256SUMS.txt)
- **Try in Browser (No Signup):** [openmi.space/try](https://www.openmi.space/try)

Because the Windows installer is not yet code-signed, Windows SmartScreen may show a warning on first launch. Click **More info** → **Run anyway**, and verify the SHA-256 checksum against `SHA256SUMS.txt`:

```powershell
Get-FileHash .\Openmi-Desktop_1.3.3_x64-setup.exe -Algorithm SHA256
```

---

## Feedback & Support

Found a bug or want to request a feature? Email **support@openmi.space** or open a [GitHub Issue](https://github.com/LOWENDLAGANI/Openmi-Desktop/issues).

## Development

Built with Tauri v2, React, Vite, TypeScript, Tailwind CSS v4, and shared Rust crates from [`LOWENDLAGANI/Openmi-cli`](https://github.com/LOWENDLAGANI/Openmi-cli).

```bash
pnpm install
pnpm test
pnpm build
pnpm tauri dev
```

## License

MIT — see [LICENSE](./LICENSE).
