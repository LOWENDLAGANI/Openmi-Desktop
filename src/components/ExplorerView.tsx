import React, { useCallback, useEffect, useMemo, useState } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { oneDark } from "@codemirror/theme-one-dark";
import { javascript } from "@codemirror/lang-javascript";
import { rust } from "@codemirror/lang-rust";
import { python } from "@codemirror/lang-python";
import { json } from "@codemirror/lang-json";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { markdown } from "@codemirror/lang-markdown";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  Archive,
  ArchiveRestore,
  ChevronRight,
  File as FileIcon,
  FilePlus,
  Folder,
  FolderOpen,
  FolderPlus,
  Save,
  Search,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { DirEntryItem, ipc } from "../lib/ipc";
import { useAppStore } from "../store/appStore";
import { SelectPopover } from "./Dropdown";

function languageExtensionFor(path: string) {
  const lower = path.toLowerCase();
  if (lower.endsWith(".ts") || lower.endsWith(".tsx")) return javascript({ jsx: true, typescript: true });
  if (lower.endsWith(".js") || lower.endsWith(".jsx")) return javascript({ jsx: true });
  if (lower.endsWith(".rs")) return rust();
  if (lower.endsWith(".py")) return python();
  if (lower.endsWith(".json")) return json();
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return html();
  if (lower.endsWith(".css")) return css();
  if (lower.endsWith(".md")) return markdown();
  return [];
}

export const ExplorerView: React.FC = () => {
  const { workspace, setWorkspace } = useAppStore();
  const [relDir, setRelDir] = useState("");
  const [entries, setEntries] = useState<DirEntryItem[]>([]);
  const [filter, setFilter] = useState("");
  const [sortBy, setSortBy] = useState<"name" | "size" | "modified">("name");
  const [openFile, setOpenFile] = useState<string | null>(null);
  const [editorContent, setEditorContent] = useState("");
  const [dirty, setDirty] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const loadDir = useCallback(async (dir: string) => {
    try {
      const list = await ipc.workspaceListDir(dir || undefined);
      setEntries(list);
      setRelDir(dir);
    } catch (e) {
      setStatusMsg(String(e));
    }
  }, []);

  useEffect(() => {
    loadDir("");
  }, [workspace?.root, loadDir]);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const list = entries.filter((e) => !q || e.name.toLowerCase().includes(q));
    return [...list].sort((a, b) => {
      if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
      if (sortBy === "size") return b.size - a.size;
      if (sortBy === "modified") return b.modified_ms - a.modified_ms;
      return a.name.localeCompare(b.name);
    });
  }, [entries, filter, sortBy]);

  const breadcrumbs = relDir ? relDir.split("/").filter(Boolean) : [];

  const handleOpenFile = async (relPath: string) => {
    try {
      const content = await ipc.workspaceReadFile(relPath);
      setOpenFile(relPath);
      setEditorContent(content);
      setDirty(false);
      setStatusMsg(null);
    } catch (e) {
      setStatusMsg(String(e));
    }
  };

  const handleSave = async () => {
    if (!openFile) return;
    try {
      await ipc.workspaceWriteFile(openFile, editorContent);
      setDirty(false);
      setStatusMsg(`Saved ${openFile}`);
    } catch (e) {
      setStatusMsg(String(e));
    }
  };

  const handleCreate = async (isDir: boolean) => {
    const name = window.prompt(isDir ? "New folder name:" : "New file name:");
    if (!name?.trim()) return;
    const rel = relDir ? `${relDir}/${name.trim()}` : name.trim();
    try {
      await ipc.workspaceCreateEntry(rel, isDir);
      await loadDir(relDir);
      if (!isDir) await handleOpenFile(rel);
    } catch (e) {
      setStatusMsg(String(e));
    }
  };

  const handleDelete = async (rel: string) => {
    if (!window.confirm(`Delete "${rel}"?`)) return;
    try {
      await ipc.workspaceDeleteEntry(rel);
      if (openFile === rel) {
        setOpenFile(null);
        setEditorContent("");
      }
      await loadDir(relDir);
    } catch (e) {
      setStatusMsg(String(e));
    }
  };

  const handleBackupZip = async () => {
    try {
      const dest = await saveDialog({
        defaultPath: `${workspace?.name || "workspace"}-backup.zip`,
        filters: [{ name: "ZIP Archive", extensions: ["zip"] }],
      });
      if (!dest) return;
      const count = await ipc.workspaceBackupZip(dest);
      setStatusMsg(`Backed up ${count} files to ${dest}`);
    } catch (e) {
      setStatusMsg(String(e));
    }
  };

  const handleRestoreZip = async () => {
    try {
      const src = await openDialog({
        multiple: false,
        filters: [{ name: "ZIP Archive", extensions: ["zip"] }],
      });
      if (!src || Array.isArray(src)) return;
      const count = await ipc.workspaceRestoreZip(src);
      setStatusMsg(`Safely restored ${count} files from ZIP`);
      await loadDir(relDir);
    } catch (e) {
      setStatusMsg(String(e));
    }
  };

  const handleSwitchFolder = async () => {
    try {
      const chosen = await openDialog({ directory: true, multiple: false });
      if (!chosen || Array.isArray(chosen)) return;
      const info = await ipc.workspaceSetRoot(chosen);
      setWorkspace(info);
      setOpenFile(null);
      setRelDir("");
    } catch (e) {
      setStatusMsg(String(e));
    }
  };

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[var(--bg)]">
      {/* Trust banner */}
      {workspace && !workspace.trusted && (
        <div className="flex items-center justify-between border-b border-[var(--accent-amber)]/35 bg-[var(--accent-amber)]/10 px-4 py-2 text-xs">
          <span className="text-[var(--text)]">
            Workspace <strong className="font-mono">{workspace.name}</strong> is untrusted. Project
            hooks and auto-allow rules are disabled.
          </span>
          <button
            type="button"
            onClick={async () => {
              await ipc.workspaceTrustCurrent();
              setWorkspace({ ...workspace, trusted: true });
            }}
            className="flex items-center gap-1 rounded-md bg-[var(--accent-amber)] px-2.5 py-1 text-[11px] font-semibold text-black cursor-pointer"
          >
            <ShieldCheck className="h-3.5 w-3.5" /> Trust Workspace
          </button>
        </div>
      )}

      {/* Flat Action Toolbar */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs">
        <button
          type="button"
          onClick={handleSwitchFolder}
          className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11px] text-[var(--text)] hover:border-[var(--border-strong)] transition cursor-pointer"
        >
          <FolderOpen className="h-3.5 w-3.5 text-[var(--text-muted)]" /> Switch Project
        </button>
        <button
          type="button"
          onClick={() => ipc.workspaceRevealInExplorer(openFile || relDir || undefined)}
          className="rounded-md border border-[var(--border)] px-2.5 py-1 text-[11px] text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text)] transition cursor-pointer"
        >
          Reveal in Explorer
        </button>
        <button
          type="button"
          onClick={handleBackupZip}
          className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] px-2.5 py-1 text-[11px] text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text)] transition cursor-pointer"
        >
          <Archive className="h-3.5 w-3.5" /> ZIP Backup
        </button>
        <button
          type="button"
          onClick={handleRestoreZip}
          className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] px-2.5 py-1 text-[11px] text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text)] transition cursor-pointer"
        >
          <ArchiveRestore className="h-3.5 w-3.5" /> Restore ZIP
        </button>
        {statusMsg && (
          <span className="ml-auto truncate max-w-xs font-mono text-[11px] text-[var(--accent)]">
            {statusMsg}
          </span>
        )}
      </div>

      <div className="flex flex-1 min-h-0">
        {/* Left file tree */}
        <div className="flex w-72 shrink-0 flex-col border-r border-[var(--border)] bg-[var(--surface)]">
          {/* Breadcrumbs */}
          <div className="flex items-center gap-1 overflow-x-auto border-b border-[var(--border)] px-2.5 py-1.5 text-[11px] font-mono">
            <button
              type="button"
              onClick={() => loadDir("")}
              className="font-medium text-[var(--text)] hover:underline cursor-pointer"
            >
              {workspace?.name || "root"}
            </button>
            {breadcrumbs.map((seg, idx) => {
              const target = breadcrumbs.slice(0, idx + 1).join("/");
              return (
                <React.Fragment key={target}>
                  <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-subtle)]" />
                  <button
                    type="button"
                    onClick={() => loadDir(target)}
                    className="text-[var(--text-muted)] hover:text-[var(--text)] hover:underline cursor-pointer"
                  >
                    {seg}
                  </button>
                </React.Fragment>
              );
            })}
          </div>

          {/* Search + sort + create */}
          <div className="flex items-center gap-1 border-b border-[var(--border)] p-2">
            <div className="flex flex-1 items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1">
              <Search className="h-3 w-3 text-[var(--text-subtle)]" />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter..."
                className="w-full bg-transparent text-xs text-[var(--text)] placeholder:text-[var(--text-subtle)] outline-none"
              />
            </div>

            <SelectPopover
              value={sortBy}
              onChange={(v) => setSortBy(v as "name" | "size" | "modified")}
              options={[
                { value: "name", label: "Name" },
                { value: "size", label: "Size" },
                { value: "modified", label: "Date" },
              ]}
              align="right"
              menuWidthClassName="w-28"
              triggerClassName="border border-[var(--border)] bg-[var(--bg)] text-[11px] text-[var(--text-muted)] hover:text-[var(--text)]"
            />

            <button
              type="button"
              onClick={() => handleCreate(false)}
              className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)] cursor-pointer"
              title="New file"
            >
              <FilePlus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => handleCreate(true)}
              className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)] cursor-pointer"
              title="New folder"
            >
              <FolderPlus className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Directory entries */}
          <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5 text-xs">
            {filtered.map((item) => (
              <div
                key={item.rel_path}
                onClick={() =>
                  item.is_dir ? loadDir(item.rel_path) : handleOpenFile(item.rel_path)
                }
                className={`group flex items-center justify-between gap-2 rounded-md px-2 py-1.5 cursor-pointer transition ${
                  openFile === item.rel_path
                    ? "bg-[var(--surface-elevated)] text-[var(--text)]"
                    : "text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  {item.is_dir ? (
                    <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                  ) : (
                    <FileIcon className="h-3.5 w-3.5 shrink-0 text-[var(--text-subtle)]" />
                  )}
                  <span className="truncate font-mono text-[11.5px]">{item.name}</span>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleDelete(item.rel_path);
                  }}
                  className="opacity-0 group-hover:opacity-100 rounded p-0.5 text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* Right CodeMirror editor */}
        <div className="flex flex-1 flex-col min-w-0 bg-[var(--bg)]">
          {openFile ? (
            <>
              <div className="flex h-9 items-center justify-between border-b border-[var(--border)] bg-[var(--surface)] px-3 text-xs">
                <span className="font-mono text-[11.5px] truncate text-[var(--text)]">
                  {openFile}
                  {dirty && <span className="ml-1.5 text-[var(--accent-amber)]">●</span>}
                </span>
                <button
                  type="button"
                  disabled={!dirty}
                  onClick={handleSave}
                  className="inline-flex items-center gap-1 rounded-md bg-[var(--primary)] px-2.5 py-1 text-[11px] font-medium text-[var(--primary-fg)] disabled:opacity-35 cursor-pointer"
                >
                  <Save className="h-3 w-3" /> Save
                </button>
              </div>
              <div className="flex-1 overflow-auto">
                <CodeMirror
                  value={editorContent}
                  height="100%"
                  theme={oneDark}
                  extensions={[languageExtensionFor(openFile)]}
                  onChange={(val) => {
                    setEditorContent(val);
                    setDirty(true);
                  }}
                />
              </div>
            </>
          ) : (
            <div className="flex flex-1 items-center justify-center text-xs text-[var(--text-subtle)]">
              Select a file from the workspace explorer to edit inline.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
