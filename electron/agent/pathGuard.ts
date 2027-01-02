import fs from 'node:fs';
import path from 'node:path';
import type { PermissionMode, WorkspaceInfo } from './types';

const INSTRUCTION_FILENAMES = ['OPENMI.md', 'AGENTS.md', 'CLAUDE.md'];
const SKIP_INSTRUCTION_DIRS = new Set([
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
  '.cache',
  'coverage',
  'out',
]);

export interface ResolvedPathResult {
  absolutePath: string;
  relativePath: string;
  outsideWorkspace: boolean;
}

export class PathGuard {
  public readonly root: string;
  public readonly realRoot: string;
  public permissionMode: PermissionMode;
  public allowOutsideApproval: boolean;
  private readonly approvedExternalRoots = new Set<string>();

  constructor(
    workspacePath: string,
    permissionMode: PermissionMode = 'ask',
    options?: { allowOutsideApproval?: boolean }
  ) {
    const resolved = path.resolve(workspacePath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`Workspace path does not exist or is not a directory: ${resolved}`);
    }
    this.root = resolved;
    this.realRoot = fs.realpathSync(resolved);
    this.permissionMode = permissionMode;
    this.allowOutsideApproval = Boolean(options?.allowOutsideApproval);
  }

  /**
   * Authorizes an external file or directory root after explicit user approval.
   */
  approveExternalPath(targetAbsPath: string): void {
    const resolved = path.resolve(targetAbsPath);
    this.approvedExternalRoots.add(this.normalizePath(resolved));
    try {
      let probe = resolved;
      while (!fs.existsSync(probe)) {
        const parent = path.dirname(probe);
        if (parent === probe) break;
        probe = parent;
      }
      if (fs.existsSync(probe)) {
        const realProbe = fs.realpathSync(probe);
        const rel = path.relative(probe, resolved);
        this.approvedExternalRoots.add(this.normalizePath(path.resolve(realProbe, rel)));
      }
    } catch {
      // Ignore realpath failures on virtual paths
    }
  }

  isApprovedExternal(candidate: string): boolean {
    const norm = this.normalizePath(path.resolve(candidate));
    for (const approved of this.approvedExternalRoots) {
      if (norm === approved || this.isSubPath(approved, norm)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Resolves a user/model-supplied path and guarantees it stays strictly
   * inside the locked workspace root (preventing `..` and symlink escapes),
   * unless that external path was explicitly approved by the user.
   */
  resolveInside(targetPath: string): { absolutePath: string; relativePath: string } {
    const res = this.resolvePath(targetPath);
    if (res.outsideWorkspace && !this.isApprovedExternal(res.absolutePath)) {
      throw new Error(`PathGuard blocked access outside workspace: ${targetPath}`);
    }
    return { absolutePath: res.absolutePath, relativePath: res.relativePath };
  }

  /**
   * Resolves a path and reports whether it falls outside the workspace root
   * (including symlink escapes), enabling an explicit approval workflow when
   * `allowOutsideApproval` is enabled.
   */
  resolvePath(targetPath: string): ResolvedPathResult {
    if (typeof targetPath !== 'string' || !targetPath.trim()) {
      throw new Error('PathGuard: target path is required');
    }

    const trimmed = targetPath.trim();
    let candidate = path.isAbsolute(trimmed)
      ? path.resolve(trimmed)
      : path.resolve(this.root, trimmed);

    let outsideWorkspace = false;
    if (!this.isSubPath(this.root, candidate)) {
      if (this.isSubPath(this.realRoot, candidate)) {
        const relFromReal = path.relative(this.realRoot, candidate);
        candidate = path.resolve(this.root, relFromReal);
      } else {
        outsideWorkspace = true;
      }
    }

    // Check realpath of the deepest existing ancestor to detect symlink escapes
    let probe = candidate;
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }

    if (!outsideWorkspace && fs.existsSync(probe)) {
      const realProbe = fs.realpathSync(probe);
      if (!this.isSubPath(this.realRoot, realProbe)) {
        if (!this.isApprovedExternal(realProbe)) {
          throw new Error(`PathGuard blocked symlink escape outside workspace: ${targetPath}`);
        }
        outsideWorkspace = true;
      }
    }

    const relativePath = outsideWorkspace
      ? candidate
      : path.relative(this.root, candidate).replace(/\\/g, '/') || '.';
    return { absolutePath: candidate, relativePath, outsideWorkspace };
  }

  private normalizePath(p: string): string {
    const stripped = process.platform === 'win32' ? p.replace(/^\\\\\?\\/, '') : p;
    return process.platform === 'win32' ? stripped.toLowerCase() : stripped;
  }

  private isSubPath(parent: string, child: string): boolean {
    const rel = path.relative(this.normalizePath(parent), this.normalizePath(child));
    return (
      rel === '' ||
      (rel !== '..' &&
        !rel.startsWith(`..${path.sep}`) &&
        !rel.startsWith('../') &&
        !path.isAbsolute(rel))
    );
  }

  /**
   * Discovers root and nested OPENMI.md / AGENTS.md / CLAUDE.md files (up to depth 4).
   */
  discoverInstructionFiles(maxDepth = 4, maxFiles = 12): string[] {
    const found: string[] = [];
    const visit = (dir: string, depth: number) => {
      if (depth > maxDepth || found.length >= maxFiles) return;
      for (const name of INSTRUCTION_FILENAMES) {
        const candidate = path.join(dir, name);
        try {
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            const rel = path.relative(this.root, candidate).replace(/\\/g, '/');
            found.push(rel);
            if (found.length >= maxFiles) return;
          }
        } catch {
          // Ignore unreadable paths
        }
      }
      if (depth === maxDepth) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      const subdirs = entries
        .filter((e) => e.isDirectory() && !SKIP_INSTRUCTION_DIRS.has(e.name) && !e.name.startsWith('.'))
        .sort((a, b) => a.name.localeCompare(b.name));
      for (const sub of subdirs) {
        if (found.length >= maxFiles) break;
        visit(path.join(dir, sub.name), depth + 1);
      }
    };
    visit(this.root, 0);
    return found;
  }

  getWorkspaceInfo(): WorkspaceInfo {
    const instructionFiles = this.discoverInstructionFiles();
    const hasOpenmiMd = instructionFiles.some((f) => f === 'OPENMI.md' || f.endsWith('/OPENMI.md'));
    const hasAgentsMd = instructionFiles.some((f) => f === 'AGENTS.md' || f.endsWith('/AGENTS.md'));

    return {
      path: this.root,
      name: path.basename(this.root) || this.root,
      permissionMode: this.permissionMode,
      hasOpenmiMd,
      hasAgentsMd,
      instructionFiles,
    };
  }

  loadProjectInstructions(): string {
    const MAX_PER_FILE_CHARS = 24_000;
    const MAX_TOTAL_CHARS = 64_000;
    const files = this.discoverInstructionFiles();
    const chunks: string[] = [];
    let total = 0;

    for (const rel of files) {
      if (total >= MAX_TOTAL_CHARS) break;
      const filePath = path.join(this.root, rel);
      try {
        const content = fs.readFileSync(filePath, 'utf8').trim();
        if (!content) continue;
        const budget = Math.min(MAX_PER_FILE_CHARS, MAX_TOTAL_CHARS - total);
        const sliced = content.length > budget ? `${content.slice(0, budget)}\n... [truncated]` : content;
        chunks.push(`# Project Instructions (${rel})\n${sliced}`);
        total += sliced.length;
      } catch {
        // Ignore unreadable instruction file
      }
    }
    return chunks.join('\n\n');
  }
}
