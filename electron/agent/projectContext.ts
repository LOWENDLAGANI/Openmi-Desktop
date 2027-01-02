import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface DetectedShellInfo {
  executable: string;
  name: string;
  kind: 'pwsh' | 'powershell5' | 'bash' | 'zsh' | 'sh';
  supportsAndAnd: boolean;
  syntaxNote: string;
}

let cachedShellInfo: DetectedShellInfo | null = null;

function commandExists(cmd: string): boolean {
  try {
    const checker = process.platform === 'win32' ? 'where' : 'which';
    execFileSync(checker, [cmd], { stdio: 'ignore', timeout: 1_500, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

export function detectDefaultShell(): DetectedShellInfo {
  if (cachedShellInfo) return cachedShellInfo;

  if (process.platform === 'win32') {
    if (commandExists('pwsh.exe') || commandExists('pwsh')) {
      cachedShellInfo = {
        executable: 'pwsh.exe',
        name: 'PowerShell 7 (pwsh)',
        kind: 'pwsh',
        supportsAndAnd: true,
        syntaxNote:
          'Shell is PowerShell 7 (pwsh.exe). Use PowerShell syntax ($env:VAR, Test-Path, Get-ChildItem). Pipeline operators and `&&` / `||` are supported.',
      };
      return cachedShellInfo;
    }
    cachedShellInfo = {
      executable: 'powershell.exe',
      name: 'Windows PowerShell 5.1 (powershell.exe)',
      kind: 'powershell5',
      supportsAndAnd: false,
      syntaxNote:
        'Shell is Windows PowerShell 5.1 (powershell.exe). Do NOT use bash syntax or `&&` (PowerShell 5.1 rejects `&&`). Chain commands with `;` or `if ($?) { ... }`, and set env vars with `$env:KEY = "val"`.',
    };
    return cachedShellInfo;
  }

  const envShell = (process.env.SHELL ?? '').trim();
  if (envShell && fs.existsSync(envShell)) {
    const base = path.basename(envShell).toLowerCase();
    if (base === 'zsh') {
      cachedShellInfo = {
        executable: envShell,
        name: `zsh (${envShell})`,
        kind: 'zsh',
        supportsAndAnd: true,
        syntaxNote: `Shell is zsh (${envShell}). Standard POSIX/zsh syntax and \`&&\` are supported.`,
      };
      return cachedShellInfo;
    }
    if (base === 'bash') {
      cachedShellInfo = {
        executable: envShell,
        name: `bash (${envShell})`,
        kind: 'bash',
        supportsAndAnd: true,
        syntaxNote: `Shell is bash (${envShell}). Standard POSIX/bash syntax and \`&&\` are supported.`,
      };
      return cachedShellInfo;
    }
  }

  if (fs.existsSync('/bin/bash')) {
    cachedShellInfo = {
      executable: '/bin/bash',
      name: 'bash (/bin/bash)',
      kind: 'bash',
      supportsAndAnd: true,
      syntaxNote: 'Shell is bash (/bin/bash). Standard POSIX/bash syntax and `&&` are supported.',
    };
    return cachedShellInfo;
  }

  cachedShellInfo = {
    executable: '/bin/sh',
    name: 'sh (/bin/sh)',
    kind: 'sh',
    supportsAndAnd: true,
    syntaxNote: 'Shell is POSIX sh (/bin/sh). Standard POSIX syntax and `&&` are supported.',
  };
  return cachedShellInfo;
}

const SKIP_LAYOUT_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'dist-electron',
  'release',
  'build',
  '.next',
  '.nuxt',
  'target',
  'vendor',
  '.venv',
  'venv',
  '__pycache__',
  '.gradle',
  '.idea',
  '.vscode',
  '.cache',
  'coverage',
  'out',
]);

function runGitQuick(root: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      timeout: 1_500,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    }).trim();
  } catch {
    return null;
  }
}

function detectPackageManifests(root: string): { manifests: string[]; commands: string[] } {
  const manifests: string[] = [];
  const commands: string[] = [];

  const pkgPath = path.join(root, 'package.json');
  if (fs.existsSync(pkgPath)) {
    manifests.push('package.json');
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        packageManager?: string;
        scripts?: Record<string, string>;
      };
      const pm = fs.existsSync(path.join(root, 'pnpm-lock.yaml'))
        ? 'pnpm'
        : fs.existsSync(path.join(root, 'bun.lock')) || fs.existsSync(path.join(root, 'bun.lockb'))
          ? 'bun'
          : fs.existsSync(path.join(root, 'yarn.lock'))
            ? 'yarn'
            : 'npm';
      const scripts = pkg.scripts ?? {};
      const notable = ['typecheck', 'check', 'lint', 'test', 'build', 'dev'].filter((k) => Boolean(scripts[k]));
      for (const s of notable) {
        commands.push(`${pm} run ${s} (${scripts[s].slice(0, 80)})`);
      }
    } catch {
      // Ignore invalid JSON
    }
  }

  if (fs.existsSync(path.join(root, 'Cargo.toml'))) {
    manifests.push('Cargo.toml');
    commands.push('cargo test', 'cargo check');
  }
  if (fs.existsSync(path.join(root, 'go.mod'))) {
    manifests.push('go.mod');
    commands.push('go test ./...');
  }
  if (fs.existsSync(path.join(root, 'pyproject.toml')) || fs.existsSync(path.join(root, 'requirements.txt'))) {
    manifests.push(fs.existsSync(path.join(root, 'pyproject.toml')) ? 'pyproject.toml' : 'requirements.txt');
    commands.push('pytest');
  }
  if (fs.existsSync(path.join(root, 'build.gradle.kts')) || fs.existsSync(path.join(root, 'build.gradle'))) {
    manifests.push(fs.existsSync(path.join(root, 'build.gradle.kts')) ? 'build.gradle.kts' : 'build.gradle');
    commands.push(process.platform === 'win32' ? '.\\gradlew.bat test' : './gradlew test');
  }
  if (fs.existsSync(path.join(root, 'Makefile'))) {
    manifests.push('Makefile');
  }
  if (fs.existsSync(path.join(root, 'CMakeLists.txt'))) {
    manifests.push('CMakeLists.txt');
  }

  return { manifests, commands };
}

function collectTopLevelLayout(root: string): string {
  try {
    const entries = fs
      .readdirSync(root, { withFileTypes: true })
      .filter((e) => !SKIP_LAYOUT_DIRS.has(e.name))
      .sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name);
      })
      .slice(0, 40)
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
    return entries.join(', ');
  } catch {
    return '';
  }
}

export function buildRuntimeContextSnapshot(root: string, persistedCwd?: string): string {
  const shell = detectDefaultShell();
  const now = new Date();
  const platformLabel = `${os.platform()} ${os.release()} (${os.arch()})`;
  const lines: string[] = [
    '## Runtime & Workspace Snapshot',
    `- Date: ${now.toISOString().slice(0, 10)} (${now.toISOString()})`,
    `- OS: ${platformLabel}`,
    `- Shell: ${shell.name}`,
    `- Shell guidance: ${shell.syntaxNote}`,
    `- Workspace root: ${root}`,
  ];
  if (persistedCwd && path.resolve(persistedCwd) !== path.resolve(root)) {
    lines.push(`- Current shell working directory: ${persistedCwd}`);
  }

  const branch = runGitQuick(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch) {
    lines.push(`- Git branch: ${branch}`);
    const status = runGitQuick(root, ['status', '--short']);
    if (status) {
      const statusLines = status.split(/\r?\n/).slice(0, 20);
      const more = status.split(/\r?\n/).length > 20 ? ' ...' : '';
      lines.push(`- Git status (${statusLines.length}${more}): ${statusLines.join('; ')}`);
    } else {
      lines.push('- Git status: clean');
    }
  }

  const layout = collectTopLevelLayout(root);
  if (layout) {
    lines.push(`- Top-level files: ${layout}`);
  }

  const { manifests, commands } = detectPackageManifests(root);
  if (manifests.length > 0) {
    lines.push(`- Detected manifests: ${manifests.join(', ')}`);
  }
  if (commands.length > 0) {
    lines.push(`- Detected build/test commands: ${commands.slice(0, 8).join(' | ')}`);
  }

  return lines.join('\n');
}
