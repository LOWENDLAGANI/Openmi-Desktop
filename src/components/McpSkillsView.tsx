import React, { useEffect, useState } from "react";
import { BookOpen, Plus, Save, Server } from "lucide-react";
import { ipc, SkillFileItem } from "../lib/ipc";

export const McpSkillsView: React.FC = () => {
  const [subTab, setSubTab] = useState<"mcp" | "skills">("mcp");
  const [mcpScope, setMcpScope] = useState<"global" | "project">("project");
  const [globalJson, setGlobalJson] = useState("");
  const [projectJson, setProjectJson] = useState("");
  const [globalPath, setGlobalPath] = useState("");
  const [projectPath, setProjectPath] = useState("");

  const [skills, setSkills] = useState<SkillFileItem[]>([]);
  const [activeSkillPath, setActiveSkillPath] = useState<string | null>(null);
  const [skillContent, setSkillContent] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  const loadAll = async () => {
    try {
      const [mcp, skillList] = await Promise.all([ipc.mcpGetConfig(), ipc.skillsList()]);
      setGlobalJson(mcp.global_json);
      setProjectJson(mcp.project_json);
      setGlobalPath(mcp.global_path);
      setProjectPath(mcp.project_path);
      setSkills(skillList);
    } catch (e) {
      setNotice(String(e));
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const saveMcp = async () => {
    try {
      const content = mcpScope === "global" ? globalJson : projectJson;
      await ipc.mcpSaveConfig(mcpScope, content);
      setNotice(`Saved ${mcpScope} MCP configuration.`);
    } catch (e) {
      setNotice(String(e));
    }
  };

  const openSkill = async (path: string) => {
    setActiveSkillPath(path);
    try {
      const text = await ipc.workspaceReadFile(path);
      setSkillContent(text);
    } catch {
      setSkillContent(`# ${path}\n\nDescribe instructions or skill workflow here.\n`);
    }
  };

  const saveSkill = async () => {
    if (!activeSkillPath) return;
    try {
      await ipc.workspaceWriteFile(activeSkillPath, skillContent);
      setNotice(`Saved ${activeSkillPath}`);
      await loadAll();
    } catch (e) {
      setNotice(String(e));
    }
  };

  const createSkill = async () => {
    const raw = window.prompt("New skill filename (e.g. deploy.md):");
    if (!raw?.trim()) return;
    const name = raw.trim().endsWith(".md") ? raw.trim() : `${raw.trim()}.md`;
    const path = `.openmi/skills/${name}`;
    const starter = `---\nname: ${name.replace(/\.md$/, "")}\ndescription: Custom workspace skill\n---\n\n# Instructions\n`;
    await ipc.workspaceWriteFile(path, starter);
    await loadAll();
    await openSkill(path);
  };

  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      <div className="flex items-center gap-2 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-xs">
        <button
          type="button"
          onClick={() => setSubTab("mcp")}
          className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium cursor-pointer ${
            subTab === "mcp"
              ? "bg-[var(--primary)] text-[var(--primary-fg)]"
              : "text-[var(--text-muted)] hover:text-[var(--text)]"
          }`}
        >
          <Server className="h-3.5 w-3.5" /> MCP Servers
        </button>
        <button
          type="button"
          onClick={() => setSubTab("skills")}
          className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium cursor-pointer ${
            subTab === "skills"
              ? "bg-[var(--primary)] text-[var(--primary-fg)]"
              : "text-[var(--text-muted)] hover:text-[var(--text)]"
          }`}
        >
          <BookOpen className="h-3.5 w-3.5" /> Skills & Instructions
        </button>
        {notice && <span className="ml-auto text-[var(--primary)]">{notice}</span>}
      </div>

      {subTab === "mcp" ? (
        <div className="flex flex-1 flex-col p-4 gap-3 min-h-0">
          <div className="flex items-center justify-between text-xs">
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setMcpScope("project")}
                className={`rounded-lg border px-3 py-1 cursor-pointer ${
                  mcpScope === "project"
                    ? "border-[var(--primary)] bg-[var(--primary)]/15 text-[var(--primary)]"
                    : "border-[var(--border)] text-[var(--text-muted)]"
                }`}
              >
                Project (.openmi/mcp.json)
              </button>
              <button
                type="button"
                onClick={() => setMcpScope("global")}
                className={`rounded-lg border px-3 py-1 cursor-pointer ${
                  mcpScope === "global"
                    ? "border-[var(--primary)] bg-[var(--primary)]/15 text-[var(--primary)]"
                    : "border-[var(--border)] text-[var(--text-muted)]"
                }`}
              >
                Global (~/.config/openmi/mcp.json)
              </button>
            </div>
            <button
              type="button"
              onClick={saveMcp}
              className="flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-3 py-1.5 font-semibold text-[var(--primary-fg)] cursor-pointer"
            >
              <Save className="h-3.5 w-3.5" /> Validate & Save
            </button>
          </div>
          <p className="text-[11px] font-mono text-[var(--text-muted)]">
            {mcpScope === "global" ? globalPath : projectPath}
          </p>
          <textarea
            value={mcpScope === "global" ? globalJson : projectJson}
            onChange={(e) =>
              mcpScope === "global"
                ? setGlobalJson(e.target.value)
                : setProjectJson(e.target.value)
            }
            className="flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 font-mono text-xs outline-none focus:border-[var(--primary)]"
          />
        </div>
      ) : (
        <div className="flex flex-1 min-h-0">
          <div className="w-64 shrink-0 border-r border-[var(--border)] bg-[var(--surface)] p-3 space-y-1.5 overflow-y-auto">
            <button
              type="button"
              onClick={createSkill}
              className="mb-2 flex w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--primary)] px-3 py-1.5 text-xs font-semibold text-[var(--primary-fg)] cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" /> New Skill (.md)
            </button>
            {skills.map((s) => (
              <button
                key={s.path}
                type="button"
                onClick={() => openSkill(s.path)}
                className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs cursor-pointer ${
                  activeSkillPath === s.path
                    ? "bg-[var(--primary)]/20 text-[var(--primary)]"
                    : "hover:bg-[var(--surface-elevated)]"
                }`}
              >
                <span className="truncate font-mono">{s.name}</span>
                <span className="text-[10px] text-[var(--text-muted)]">{s.scope}</span>
              </button>
            ))}
          </div>
          <div className="flex flex-1 flex-col p-4 gap-3 min-w-0">
            {activeSkillPath ? (
              <>
                <div className="flex items-center justify-between text-xs">
                  <span className="font-mono font-semibold">{activeSkillPath}</span>
                  <button
                    type="button"
                    onClick={saveSkill}
                    className="flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-3 py-1.5 font-semibold text-[var(--primary-fg)] cursor-pointer"
                  >
                    <Save className="h-3.5 w-3.5" /> Save
                  </button>
                </div>
                <textarea
                  value={skillContent}
                  onChange={(e) => setSkillContent(e.target.value)}
                  className="flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 font-mono text-xs outline-none focus:border-[var(--primary)]"
                />
              </>
            ) : (
              <div className="flex flex-1 items-center justify-center text-xs text-[var(--text-muted)]">
                Select OPENMI.md, AGENTS.md, or a `.openmi/skills/*.md` file to edit.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
