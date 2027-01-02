import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CheckpointFileEntry, CheckpointRecord } from './types';
import { PathGuard } from './pathGuard';

interface StoredFileSnapshot {
  relativePath: string;
  existed: boolean;
  changeType: 'created' | 'modified' | 'deleted';
  blobName?: string;
}

interface StoredCheckpointMeta extends CheckpointRecord {
  workspaceRoot: string;
  snapshots: StoredFileSnapshot[];
}

/**
 * Exact-byte /undo checkpoint manager.
 * Snapshots original file bytes into %APPDATA%/Openmi/checkpoints/<sessionId>/
 * before any file mutation, and restores exact bytes without touching Git.
 */
export class CheckpointManager {
  private readonly baseDir: string;

  constructor(userDataDir: string) {
    this.baseDir = path.join(userDataDir, 'checkpoints');
    fs.mkdirSync(this.baseDir, { recursive: true });
  }

  private sessionDir(sessionId: string): string {
    const safe = sessionId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const dir = path.join(this.baseDir, safe);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  captureBeforeMutation(
    sessionId: string,
    guard: PathGuard,
    files: Array<{ targetPath: string; changeType: 'created' | 'modified' | 'deleted' }>,
    summary: string
  ): CheckpointRecord {
    const checkpointId = `cp_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const cpDir = path.join(this.sessionDir(sessionId), checkpointId);
    const blobsDir = path.join(cpDir, 'blobs');
    fs.mkdirSync(blobsDir, { recursive: true });

    const snapshots: StoredFileSnapshot[] = [];
    const entries: CheckpointFileEntry[] = [];
    const relativePaths: string[] = [];

    const expandedFiles: Array<{ targetPath: string; changeType: 'created' | 'modified' | 'deleted' }> = [];
    for (const item of files) {
      const { absolutePath, relativePath } = guard.resolveInside(item.targetPath);
      if (item.changeType === 'deleted' && fs.existsSync(absolutePath) && fs.statSync(absolutePath).isDirectory()) {
        const collectDirFiles = (dir: string) => {
          for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
              collectDirFiles(full);
            } else if (entry.isFile()) {
              const rel = path.relative(guard.root, full).replace(/\\/g, '/');
              expandedFiles.push({ targetPath: rel, changeType: 'deleted' });
            }
          }
        };
        collectDirFiles(absolutePath);
      } else {
        expandedFiles.push({ targetPath: relativePath, changeType: item.changeType });
      }
    }

    for (let i = 0; i < expandedFiles.length; i++) {
      const { absolutePath, relativePath } = guard.resolveInside(expandedFiles[i].targetPath);
      const existed = fs.existsSync(absolutePath) && fs.statSync(absolutePath).isFile();
      let blobName: string | undefined;

      if (existed) {
        blobName = `${i}_${crypto.createHash('sha256').update(relativePath).digest('hex').slice(0, 12)}.bin`;
        const rawBytes = fs.readFileSync(absolutePath);
        fs.writeFileSync(path.join(blobsDir, blobName), rawBytes);
      }

      const changeType = !existed ? 'created' : expandedFiles[i].changeType;
      snapshots.push({ relativePath, existed, changeType, blobName });
      entries.push({ relativePath, changeType });
      relativePaths.push(relativePath);
    }

    const meta: StoredCheckpointMeta = {
      checkpointId,
      sessionId,
      timestamp: new Date().toISOString(),
      summary,
      files: relativePaths,
      entries,
      workspaceRoot: guard.root,
      snapshots,
      undone: false,
    };

    fs.writeFileSync(path.join(cpDir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');

    return {
      checkpointId: meta.checkpointId,
      sessionId: meta.sessionId,
      timestamp: meta.timestamp,
      summary: meta.summary,
      files: meta.files,
      entries: meta.entries,
      workspaceRoot: meta.workspaceRoot,
      undone: false,
    };
  }

  list(sessionId: string): CheckpointRecord[] {
    const dir = this.sessionDir(sessionId);
    if (!fs.existsSync(dir)) return [];

    const records: CheckpointRecord[] = [];
    for (const name of fs.readdirSync(dir)) {
      const metaPath = path.join(dir, name, 'meta.json');
      if (!fs.existsSync(metaPath)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as StoredCheckpointMeta;
        records.push({
          checkpointId: parsed.checkpointId,
          sessionId: parsed.sessionId,
          timestamp: parsed.timestamp,
          summary: parsed.summary,
          files: parsed.files,
          entries: parsed.entries,
          workspaceRoot: parsed.workspaceRoot,
          undone: Boolean(parsed.undone),
        });
      } catch {
        // Ignore corrupt checkpoint metadata
      }
    }

    return records.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  }

  undo(sessionId: string, checkpointId: string, guard: PathGuard): { restoredFiles: string[] } {
    const cpDir = path.join(this.sessionDir(sessionId), checkpointId);
    const metaPath = path.join(cpDir, 'meta.json');
    if (!fs.existsSync(metaPath)) {
      throw new Error(`Checkpoint not found: ${checkpointId}`);
    }

    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as StoredCheckpointMeta;
    if (meta.workspaceRoot && !sameWorkspaceRoot(meta.workspaceRoot, guard.root)) {
      throw new Error(
        `This checkpoint belongs to a different folder (${meta.workspaceRoot}). Switch back to that workspace before undoing.`
      );
    }

    const blobsDir = path.join(cpDir, 'blobs');
    const restoredFiles: string[] = [];

    for (const snap of meta.snapshots) {
      const { absolutePath, relativePath } = guard.resolveInside(snap.relativePath);
      if (snap.existed && snap.blobName) {
        const blobPath = path.join(blobsDir, snap.blobName);
        if (!fs.existsSync(blobPath)) {
          throw new Error(`Checkpoint blob missing for ${relativePath}`);
        }
        fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
        fs.writeFileSync(absolutePath, fs.readFileSync(blobPath));
        restoredFiles.push(relativePath);
      } else {
        // File did not exist before this checkpoint -> remove it cleanly
        if (fs.existsSync(absolutePath)) {
          fs.unlinkSync(absolutePath);
        }
        restoredFiles.push(relativePath);
      }
    }

    meta.undone = true;
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8');
    return { restoredFiles };
  }
}

function sameWorkspaceRoot(a: string, b: string): boolean {
  const normA = path.resolve(a);
  const normB = path.resolve(b);
  if (process.platform === 'win32') {
    return normA.toLowerCase() === normB.toLowerCase();
  }
  return normA === normB;
}
