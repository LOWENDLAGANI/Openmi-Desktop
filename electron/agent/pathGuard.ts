import fs from 'node:fs';
import path from 'node:path';
import type { PermissionMode, WorkspaceInfo } from './types';

export class PathGuard {
  public readonly root: string;
  public readonly realRoot: string;
  public permissionMode: PermissionMode;

  constructor(workspacePath: string, permissionMode: PermissionMode = 'ask') {
    const resolved = path.resolve(workspacePath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`Workspace path does not exist or is not a directory: ${resolved}`);
    }
    this.root = resolved;
    this.realRoot = fs.realpathSync(resolved);
    this.permissionMode = permissionMode;
  }

  /**
   * Resolves a user/model-supplied path and guarantees it stays strictly
   * inside the locked workspace root (preventing `..` and symlink escapes).
   */
  resolveInside(targetPath: string): { absolutePath: string; relativePath: string } {
    if (typeof targetPath !== 'string' || !targetPath.trim()) {
      throw new Error('PathGuard: target path is required');
    }

    const trimmed = targetPath.trim();
    let candidate = path.isAbsolute(trimmed)
      ? path.resolve(trimmed)
      : path.resolve(this.root, trimmed);

    if (!this.isSubPath(this.root, candidate)) {
      if (this.isSubPath(this.realRoot, candidate)) {
        const relFromReal = path.relative(this.realRoot, candidate);
        candidate = path.resolve(this.root, relFromReal);
      } else {
        throw new Error(`PathGuard blocked access outside workspace: ${targetPath}`);
      }
    }

    // Check realpath of the deepest existing ancestor to block symlink escapes
    let probe = candidate;
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }

    if (fs.existsSync(probe)) {
      const realProbe = fs.realpathSync(probe);
      if (!this.isSubPath(this.realRoot, realProbe)) {
        throw new Error(`PathGuard blocked symlink escape outside workspace: ${targetPath}`);
      }
    }

    const relativePath = path.relative(this.root, candidate).replace(/\\/g, '/') || '.';
    return { absolutePath: candidate, relativePath };
  }

  private isSubPath(parent: string, child: string): boolean {
    const normalize = (p: string) => {
      const stripped = process.platform === 'win32' ? p.replace(/^\\\\\?\\/, '') : p;
      return process.platform === 'win32' ? stripped.toLowerCase() : stripped;
    };
    const rel = path.relative(normalize(parent), normalize(child));
    return (
      rel === '' ||
      (rel !== '..' &&
        !rel.startsWith(`..${path.sep}`) &&
        !rel.startsWith('../') &&
        !path.isAbsolute(rel))
    );
  }

  getWorkspaceInfo(): WorkspaceInfo {
    const openmiMd = path.join(this.root, 'OPENMI.md');
    const agentsMd = path.join(this.root, 'AGENTS.md');
    const hasOpenmiMd = fs.existsSync(openmiMd);
    const hasAgentsMd = fs.existsSync(agentsMd);
    const instructionFiles: string[] = [];
    if (hasOpenmiMd) instructionFiles.push('OPENMI.md');
    if (hasAgentsMd) instructionFiles.push('AGENTS.md');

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
    const MAX_RULES_CHARS = 32_000;
    const chunks: string[] = [];
    for (const filename of ['OPENMI.md', 'AGENTS.md']) {
      const filePath = path.join(this.root, filename);
      if (fs.existsSync(filePath)) {
        try {
          const content = fs.readFileSync(filePath, 'utf8').trim();
          if (content) {
            chunks.push(`# Project Instructions (${filename})\n${content.slice(0, MAX_RULES_CHARS)}`);
          }
        } catch {
          // Ignore unreadable instruction file
        }
      }
    }
    return chunks.join('\n\n');
  }
}
