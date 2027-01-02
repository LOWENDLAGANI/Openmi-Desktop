import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectDefaultShell } from './projectContext';

export interface SkillMeta {
  name: string;
  description: string;
  filePath: string;
  scope: 'workspace' | 'global';
}

function parseFrontmatter(raw: string): { name?: string; description?: string; body: string } {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return { body: raw };
  const fm = match[1];
  const body = match[2];
  const nameMatch = fm.match(/^name:\s*['"]?(.+?)['"]?\s*$/m);
  const descMatch = fm.match(/^description:\s*['"]?(.+?)['"]?\s*$/m);
  return {
    name: nameMatch?.[1]?.trim(),
    description: descMatch?.[1]?.trim(),
    body,
  };
}

export function discoverSkills(workspaceRoot: string): SkillMeta[] {
  const found = new Map<string, SkillMeta>();
  const roots: Array<{ dir: string; scope: 'workspace' | 'global' }> = [
    { dir: path.join(os.homedir(), '.openmi', 'skills'), scope: 'global' },
    { dir: path.join(workspaceRoot, '.openmi', 'skills'), scope: 'workspace' },
  ];

  for (const { dir, scope } of roots) {
    if (!fs.existsSync(dir)) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skillFile = path.join(dir, entry.name, 'SKILL.md');
      if (!fs.existsSync(skillFile)) continue;
      try {
        const raw = fs.readFileSync(skillFile, 'utf8');
        const parsed = parseFrontmatter(raw);
        const name = parsed.name || entry.name;
        const description = parsed.description || `Skill from ${scope} (${entry.name})`;
        found.set(name, { name, description, filePath: skillFile, scope });
      } catch {
        // Ignore unreadable skill
      }
    }
  }

  return Array.from(found.values()).sort((a, b) => a.name.localeCompare(b.name));
}

export function loadSkillContent(workspaceRoot: string, skillName: string): { ok: boolean; content: string } {
  const skills = discoverSkills(workspaceRoot);
  const norm = skillName.trim().toLowerCase();
  const match = skills.find((s) => s.name.toLowerCase() === norm || path.basename(path.dirname(s.filePath)).toLowerCase() === norm);
  if (!match) {
    const names = skills.map((s) => s.name).join(', ') || '(none installed)';
    return { ok: false, content: `Skill "${skillName}" not found. Available skills: ${names}` };
  }
  try {
    const raw = fs.readFileSync(match.filePath, 'utf8');
    return { ok: true, content: `# Skill: ${match.name} (${match.scope})\n\n${raw.slice(0, 32_000)}` };
  } catch (err) {
    return { ok: false, content: `Failed to read skill "${skillName}": ${err instanceof Error ? err.message : String(err)}` };
  }
}

export function formatSkillsPromptSection(workspaceRoot: string): string {
  const skills = discoverSkills(workspaceRoot);
  if (skills.length === 0) return '';
  const list = skills.map((s) => `- **${s.name}** (${s.scope}): ${s.description}`).join('\n');
  return `## Available Skills\nUse \`load_skill\` when a task matches one of these workspace/global skills:\n${list}`;
}

// --- Persistent Project / Global Memory ---

function sanitizeMemoryKey(key: string): string {
  return key.trim().replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.{2,}/g, '_').slice(0, 80);
}

function getMemoryDir(workspaceRoot: string, scope: 'workspace' | 'global'): string {
  const dir =
    scope === 'global'
      ? path.join(os.homedir(), '.openmi', 'memory')
      : path.join(workspaceRoot, '.openmi', 'memory');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function listMemories(workspaceRoot: string, scope: 'workspace' | 'global' | 'all' = 'all'): string[] {
  const scopes: Array<'workspace' | 'global'> = scope === 'all' ? ['workspace', 'global'] : [scope];
  const entries: string[] = [];
  for (const sc of scopes) {
    const dir =
      sc === 'global'
        ? path.join(os.homedir(), '.openmi', 'memory')
        : path.join(workspaceRoot, '.openmi', 'memory');
    if (!fs.existsSync(dir)) continue;
    try {
      for (const f of fs.readdirSync(dir)) {
        if (f.endsWith('.md') || f.endsWith('.txt') || f.endsWith('.json')) {
          entries.push(`[${sc}] ${f.replace(/\.(md|txt)$/, '')}`);
        }
      }
    } catch {
      // Ignore
    }
  }
  return entries.sort();
}

export function readMemory(
  workspaceRoot: string,
  key: string,
  scope: 'workspace' | 'global' = 'workspace'
): { ok: boolean; content: string } {
  const safe = sanitizeMemoryKey(key);
  if (!safe) return { ok: false, content: 'Error: memory key is required.' };
  const dir =
    scope === 'global'
      ? path.join(os.homedir(), '.openmi', 'memory')
      : path.join(workspaceRoot, '.openmi', 'memory');
  const candidates = [path.join(dir, `${safe}.md`), path.join(dir, safe)];
  for (const fp of candidates) {
    if (fs.existsSync(fp) && fs.statSync(fp).isFile()) {
      return { ok: true, content: fs.readFileSync(fp, 'utf8') };
    }
  }
  return { ok: false, content: `Memory "${key}" not found in ${scope} memory.` };
}

export function writeMemory(
  workspaceRoot: string,
  key: string,
  content: string,
  scope: 'workspace' | 'global' = 'workspace',
  append = false
): { ok: boolean; path: string } {
  const safe = sanitizeMemoryKey(key);
  if (!safe) return { ok: false, path: '' };
  const dir = getMemoryDir(workspaceRoot, scope);
  const fp = path.join(dir, safe.endsWith('.md') ? safe : `${safe}.md`);
  if (append && fs.existsSync(fp)) {
    fs.appendFileSync(fp, `\n${content}`, 'utf8');
  } else {
    fs.writeFileSync(fp, content, 'utf8');
  }
  return { ok: true, path: fp };
}

// --- Hooks Engine (matching Openmi-Android HooksEngine.kt) ---

export type HookEventName = 'PreToolUse' | 'PostToolUse' | 'OnTurnComplete';

export interface HookEntry {
  matcher?: string;
  command: string;
  timeoutMs?: number;
}

export interface HookExecutionResult {
  blocked: boolean;
  reason?: string;
  output?: string;
}

function loadHooksConfig(workspaceRoot: string): Partial<Record<HookEventName, HookEntry[]>> {
  const merged: Partial<Record<HookEventName, HookEntry[]>> = {};
  const candidateFiles = [
    path.join(os.homedir(), '.openmi', 'hooks.json'),
    path.join(workspaceRoot, '.openmi', 'hooks.json'),
    path.join(workspaceRoot, '.openmi', 'settings.json'),
  ];

  for (const fp of candidateFiles) {
    if (!fs.existsSync(fp)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8')) as Record<string, unknown>;
      const source =
        parsed.hooks && typeof parsed.hooks === 'object'
          ? (parsed.hooks as Record<string, unknown>)
          : parsed;
      for (const eventName of ['PreToolUse', 'PostToolUse', 'OnTurnComplete'] as HookEventName[]) {
        const list = source[eventName];
        if (!Array.isArray(list)) continue;
        const target = merged[eventName] ?? [];
        for (const item of list) {
          if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).command === 'string') {
            const obj = item as Record<string, unknown>;
            target.push({
              matcher: typeof obj.matcher === 'string' ? obj.matcher : undefined,
              command: String(obj.command),
              timeoutMs: typeof obj.timeoutMs === 'number' ? obj.timeoutMs : 10_000,
            });
          }
        }
        if (target.length > 0) merged[eventName] = target;
      }
    } catch {
      // Ignore invalid hook config
    }
  }
  return merged;
}

export async function runLifecycleHooks(params: {
  workspaceRoot: string;
  event: HookEventName;
  toolName?: string;
  args?: Record<string, unknown>;
  resultSummary?: string;
  ok?: boolean;
}): Promise<HookExecutionResult> {
  const cfg = loadHooksConfig(params.workspaceRoot);
  const hooks = cfg[params.event];
  if (!hooks || hooks.length === 0) return { blocked: false };

  const shell = detectDefaultShell();
  const isPs = shell.kind === 'pwsh' || shell.kind === 'powershell5';
  const outputs: string[] = [];

  for (const hook of hooks) {
    if (hook.matcher && params.toolName) {
      try {
        const rx = new RegExp(hook.matcher);
        if (!rx.test(params.toolName)) continue;
      } catch {
        if (hook.matcher !== '*' && hook.matcher !== params.toolName) continue;
      }
    }

    const res = await new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
      const cmdArgs = isPs
        ? ['-NoProfile', '-NonInteractive', '-Command', hook.command]
        : ['-c', hook.command];
      execFile(
        shell.executable,
        cmdArgs,
        {
          cwd: params.workspaceRoot,
          timeout: Math.min(30_000, Math.max(1_000, hook.timeoutMs ?? 10_000)),
          windowsHide: true,
          env: {
            ...process.env,
            OPENMI_HOOK_EVENT: params.event,
            OPENMI_TOOL_NAME: params.toolName ?? '',
            OPENMI_TOOL_ARGS: params.args ? JSON.stringify(params.args).slice(0, 8_000) : '',
            OPENMI_TOOL_OK: params.ok === undefined ? '' : String(params.ok),
            OPENMI_WORKSPACE: params.workspaceRoot,
          },
        },
        (err, stdout, stderr) => {
          const code = err && typeof (err as { code?: unknown }).code === 'number' ? Number((err as { code: number }).code) : err ? 1 : 0;
          resolve({ code, stdout: String(stdout ?? '').trim(), stderr: String(stderr ?? '').trim() });
        }
      );
    });

    const combined = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
    if (combined) outputs.push(combined);

    // Exit code 2 blocks tool execution (Claude Code / Openmi-Android convention)
    if (params.event === 'PreToolUse' && res.code === 2) {
      return {
        blocked: true,
        reason: combined || `Blocked by PreToolUse hook (${hook.command})`,
        output: outputs.join('\n'),
      };
    }
  }

  return { blocked: false, output: outputs.join('\n') || undefined };
}
