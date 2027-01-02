import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CheckpointManager } from '../electron/agent/checkpoints';
import { computeAdaptiveBudgets, estimateTextTokens, pruneWireToolOutputs } from '../electron/agent/compaction';
import { lookupBuiltinModelSpec } from '../electron/agent/modelCatalog';
import { PathGuard } from '../electron/agent/pathGuard';
import { buildRuntimeContextSnapshot } from '../electron/agent/projectContext';
import { RollingOutputBuffer } from '../electron/agent/shellSession';
import { applyFileEdit, executeTool } from '../electron/agent/tools';
import { ConfigStore } from '../electron/config';
import { SessionStore } from '../electron/sessions';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `openmi-audit-${prefix}-`));
}

function makeToolCtx(guard: PathGuard, checkpoints: CheckpointManager, overrides?: Record<string, unknown>) {
  return {
    sessionId: 'ses_audit',
    turnId: 'turn_audit',
    itemId: 'item_audit',
    guard,
    checkpoints,
    signal: new AbortController().signal,
    onDelta: () => {},
    onDiffProposed: () => {},
    onCheckpointSaved: () => {},
    requestApproval: async () => ({ decision: 'approve' as const }),
    ...overrides,
  };
}

test('edit_file rejects duplicate exact and CRLF matches unless replace_all=true', () => {
  const dup = 'const x = 1;\nconst y = 2;\nconst x = 1;\n';
  const rejected = applyFileEdit(dup, 'const x = 1;', 'const x = 9;', false);
  assert.equal(rejected.matched, false);
  assert.equal(rejected.ambiguousMatches, 2);

  const crlfDup = 'foo\r\nbar\r\nfoo\r\n';
  const crlfRejected = applyFileEdit(crlfDup, 'foo\n', 'baz\n', false);
  assert.equal(crlfRejected.matched, false);
  assert.equal(crlfRejected.ambiguousMatches, 2);

  const all = applyFileEdit(dup, 'const x = 1;', 'const x = 9;', true);
  assert.equal(all.matched, true);
  assert.equal(all.afterText, 'const x = 9;\nconst y = 2;\nconst x = 9;\n');
});

test('search_files/grep supports regex, case sensitivity, include globs, and skips build/target/venv', async () => {
  const ws = makeTempDir('search');
  const data = makeTempDir('search-data');
  try {
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'build'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'target'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'src', 'alpha.ts'), 'export function computeTotal(a: number) { return a + 1; }\n');
    fs.writeFileSync(path.join(ws, 'src', 'notes.md'), 'computeTotal mentioned in docs\n');
    fs.writeFileSync(path.join(ws, 'build', 'generated.ts'), 'export function computeTotal() {}\n');
    fs.writeFileSync(path.join(ws, 'target', 'out.ts'), 'export function computeTotal() {}\n');

    const guard = new PathGuard(ws, 'trusted');
    const cp = new CheckpointManager(data);
    const ctx = makeToolCtx(guard, cp);

    const grepRes = await executeTool('grep', { pattern: 'function\\s+compute[A-Z]\\w+', include: '*.ts' }, ctx);
    assert.equal(grepRes.ok, true);
    assert.match(grepRes.output, /src\/alpha\.ts/);
    assert.doesNotMatch(grepRes.output, /notes\.md/);
    assert.doesNotMatch(grepRes.output, /build\/generated\.ts/);
    assert.doesNotMatch(grepRes.output, /target\/out\.ts/);

    const globRes = await executeTool('glob', { pattern: '**/*.ts' }, ctx);
    assert.equal(globRes.ok, true);
    assert.match(globRes.output, /src\/alpha\.ts/);
    assert.doesNotMatch(globRes.output, /build\/generated\.ts/);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(data, { recursive: true, force: true });
  }
});

test('read_file supports >1000 lines, UTF-16 LE BOM, and binary detection', async () => {
  const ws = makeTempDir('read');
  const data = makeTempDir('read-data');
  try {
    const bigLines = Array.from({ length: 1500 }, (_, i) => `line_${i + 1}`).join('\n');
    fs.writeFileSync(path.join(ws, 'big.txt'), bigLines, 'utf8');

    const utf16Buf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('hello utf16\nsecond line', 'utf16le')]);
    fs.writeFileSync(path.join(ws, 'utf16.txt'), utf16Buf);

    fs.writeFileSync(path.join(ws, 'raw.bin'), Buffer.from([0x00, 0x01, 0x02, 0xff, 0x00, 0x42]));

    const guard = new PathGuard(ws, 'trusted');
    const cp = new CheckpointManager(data);
    const ctx = makeToolCtx(guard, cp);

    const bigRes = await executeTool('read_file', { path: 'big.txt', limit: 1500 }, ctx);
    assert.equal(bigRes.ok, true);
    assert.match(bigRes.output, /1500: line_1500/);

    const u16Res = await executeTool('read_file', { path: 'utf16.txt' }, ctx);
    assert.equal(u16Res.ok, true);
    assert.match(u16Res.output, /hello utf16/);
    assert.match(u16Res.output, /utf-16le/);

    const binRes = await executeTool('read_file', { path: 'raw.bin' }, ctx);
    assert.equal(binRes.ok, true);
    assert.match(binRes.output, /Binary file/);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(data, { recursive: true, force: true });
  }
});

test('apply_patch, append_file, move_file, and recursive delete_file with /undo checkpoint', async () => {
  const ws = makeTempDir('fsops');
  const data = makeTempDir('fsops-data');
  try {
    fs.writeFileSync(path.join(ws, 'a.txt'), 'line1\nline2\nline3\n', 'utf8');
    fs.mkdirSync(path.join(ws, 'sub', 'inner'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'sub', 'inner', 'keep.txt'), 'precious', 'utf8');

    const guard = new PathGuard(ws, 'trusted');
    const cp = new CheckpointManager(data);
    let lastCpId = '';
    const ctx = makeToolCtx(guard, cp, {
      onCheckpointSaved: (id: string) => {
        lastCpId = id;
      },
    });

    const patchRes = await executeTool(
      'apply_patch',
      {
        patch: '*** Begin Patch\n*** Update File: a.txt\n@@\n line1\n-line2\n+line2_patched\n line3\n*** End Patch',
      },
      ctx
    );
    assert.equal(patchRes.ok, true);
    assert.equal(fs.readFileSync(path.join(ws, 'a.txt'), 'utf8'), 'line1\nline2_patched\nline3\n');

    const appendRes = await executeTool('append_file', { path: 'a.txt', content: 'line4\n' }, ctx);
    assert.equal(appendRes.ok, true);
    assert.equal(fs.readFileSync(path.join(ws, 'a.txt'), 'utf8'), 'line1\nline2_patched\nline3\nline4\n');

    const moveRes = await executeTool('move_file', { from: 'a.txt', to: 'b.txt' }, ctx);
    assert.equal(moveRes.ok, true);
    assert.equal(fs.existsSync(path.join(ws, 'a.txt')), false);
    assert.equal(fs.existsSync(path.join(ws, 'b.txt')), true);

    const delRes = await executeTool('delete_file', { path: 'sub', recursive: true }, ctx);
    assert.equal(delRes.ok, true);
    assert.equal(fs.existsSync(path.join(ws, 'sub')), false);

    // Undo recursive directory delete restores exact bytes!
    cp.undo('ses_audit', lastCpId, guard);
    assert.equal(fs.readFileSync(path.join(ws, 'sub', 'inner', 'keep.txt'), 'utf8'), 'precious');
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(data, { recursive: true, force: true });
  }
});

test('persistent shell preserves cwd and env vars, and RollingOutputBuffer preserves true tail', async () => {
  const buf = new RollingOutputBuffer(50, 100);
  buf.append('START_HEADER_'.repeat(5));
  buf.append('MIDDLE_NOISE_'.repeat(50));
  buf.append('FINAL_ERROR_TAIL_LINE_999');
  const rendered = buf.toString();
  assert.match(rendered, /START_HEADER_/);
  assert.match(rendered, /FINAL_ERROR_TAIL_LINE_999/);
  assert.match(rendered, /middle characters omitted/);

  const ws = makeTempDir('shell');
  const data = makeTempDir('shell-data');
  try {
    fs.mkdirSync(path.join(ws, 'nested'), { recursive: true });
    const guard = new PathGuard(ws, 'trusted');
    const cp = new CheckpointManager(data);
    const ctx = makeToolCtx(guard, cp, { sessionId: 'ses_persist_shell' });

    const r1 = await executeTool('run_command', { command: 'cd nested && export MY_OPENMI_VAR=hello42' }, ctx);
    assert.equal(r1.ok, true);

    const r2 = await executeTool('run_command', { command: 'pwd && echo "VAL=$MY_OPENMI_VAR"' }, ctx);
    assert.equal(r2.ok, true);
    assert.match(r2.output, /nested/);
    assert.match(r2.output, /VAL=hello42/);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(data, { recursive: true, force: true });
  }
});

test('PathGuard discovers nested instructions, supports external path approval, and project snapshot includes shell & manifests', async () => {
  const parent = makeTempDir('ext');
  const ws = path.join(parent, 'repo');
  const sibling = path.join(parent, 'sibling.txt');
  const data = makeTempDir('ext-data');
  try {
    fs.mkdirSync(path.join(ws, 'packages', 'sub'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'AGENTS.md'), 'root rule', 'utf8');
    fs.writeFileSync(path.join(ws, 'packages', 'sub', 'OPENMI.md'), 'nested rule', 'utf8');
    fs.writeFileSync(path.join(ws, 'package.json'), JSON.stringify({ scripts: { test: 'vitest' } }), 'utf8');
    fs.writeFileSync(sibling, 'sibling secret content', 'utf8');

    const guard = new PathGuard(ws, 'trusted', { allowOutsideApproval: true });
    const instructions = guard.loadProjectInstructions();
    assert.match(instructions, /root rule/);
    assert.match(instructions, /nested rule/);

    const snapshot = buildRuntimeContextSnapshot(ws);
    assert.match(snapshot, /Shell:/);
    assert.match(snapshot, /package\.json/);
    assert.match(snapshot, /test/);

    const cp = new CheckpointManager(data);
    let askedOutside = false;
    const ctx = makeToolCtx(guard, cp, {
      requestApproval: async (req: { action: string }) => {
        if (req.action === 'outside_workspace') askedOutside = true;
        return { decision: 'approve' as const };
      },
    });
    const res = await executeTool('read_file', { path: sibling }, ctx);
    assert.equal(res.ok, true);
    assert.equal(askedOutside, true);
    assert.match(res.output, /sibling secret content/);
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
    fs.rmSync(data, { recursive: true, force: true });
  }
});

test('SessionStore persists encrypted wire history, ConfigStore saves dynamic models.dev providers, and compaction scales by context window', () => {
  const data = makeTempDir('wire-data');
  const cfgDir = makeTempDir('wire-cfg');
  try {
    const store = new SessionStore(data);
    store.ensureSession('ses_wire', '/tmp/ws', 'Wire Test');
    store.saveWireHistory('ses_wire', [
      { role: 'user', content: 'Inspect foo.ts' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ id: 'tc1', type: 'function', function: { name: 'read_file', arguments: '{"path":"foo.ts"}' } }],
      },
      { role: 'tool', tool_call_id: 'tc1', name: 'read_file', content: '1: export const a = 1;' },
    ]);
    const loaded = store.loadWireHistory('ses_wire');
    assert.ok(loaded);
    assert.equal(loaded.length, 3);
    assert.equal(loaded[1].tool_calls?.[0].function.name, 'read_file');
    assert.equal(loaded[2].content, '1: export const a = 1;');

    const configStore = new ConfigStore(data, { configDir: cfgDir, safeStorage: null });
    const cfg = configStore.load();
    cfg.providers['mistral'] = {
      id: 'mistral',
      name: 'Mistral AI',
      enabled: true,
      apiKey: 'sk-mistral-secret',
      baseUrl: 'https://api.mistral.ai/v1',
      defaultModel: 'mistral-large-latest',
      models: ['mistral-large-latest'],
      modelContextWindows: { 'mistral-large-latest': 128_000 },
    };
    configStore.save(cfg);
    const reloaded = configStore.load();
    assert.equal(reloaded.providers['mistral']?.apiKey, 'sk-mistral-secret');
    assert.equal(reloaded.providers['mistral']?.modelContextWindows?.['mistral-large-latest'], 128_000);

    // Code-aware token estimation & adaptive budgets
    const codeTokens = estimateTextTokens('{"a":[1,2,3],"b":{"c":true,"d":false}}');
    const proseTokens = estimateTextTokens('this is simple english prose text here');
    assert.ok(codeTokens > proseTokens, 'JSON/code should estimate more tokens per char than plain prose');

    assert.equal(computeAdaptiveBudgets(16_000).currentTurnCap, 8_000);
    assert.equal(computeAdaptiveBudgets(200_000).currentTurnCap, 64_000);
    assert.equal(lookupBuiltinModelSpec('claude-sonnet-4-20250514')?.contextWindow, 200_000);

    const pruned = pruneWireToolOutputs(
      [{ role: 'tool', tool_call_id: '1', name: 'read_file', content: '1: const foo = 1;\n' + 'x'.repeat(500) }],
      1
    );
    assert.equal(pruned.prunedCount, 1);
    assert.match(pruned.messages[0].content, /read_file/);
  } finally {
    fs.rmSync(data, { recursive: true, force: true });
    fs.rmSync(cfgDir, { recursive: true, force: true });
  }
});
