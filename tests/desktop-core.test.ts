import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CheckpointManager } from '../electron/agent/checkpoints';
import {
  OpenmiAgentEngine,
  reconstructMessagesFromSession,
  sanitizeToolCallHistory,
} from '../electron/agent/engine';
import {
  buildAnthropicMessages,
  computeRetryWaitSecs,
  estimateQueuePosition,
  isPermanentQuotaOrAuthError,
  isRetryable429,
  parseRetryAfterSec,
  parseToolArguments,
  streamLlmStep,
} from '../electron/agent/llm';
import type { QueueWaitInfo } from '../electron/agent/types';
import { McpManager } from '../electron/agent/mcp';
import { PathGuard } from '../electron/agent/pathGuard';
import {
  AGENT_TOOLS,
  applyFileEdit,
  assertSafeWebFetchUrl,
  executeTool,
  isPrivateOrLocalIp,
  parseRequestedCommandTimeoutMs,
  TASK_COMPLETE_TOOL_NAME,
} from '../electron/agent/tools';
import type { AgentEvent, SessionRecord } from '../electron/agent/types';
import { OpenmiCloudClient } from '../electron/cloud';
import { ConfigStore } from '../electron/config';
import { SecretBox } from '../electron/cryptoBox';
import {
  isRequestAuthorized,
  issueSessionToken,
  PairingCodeStore,
  SESSION_TTL_SECONDS,
  verifySessionToken,
} from '../electron/remote/auth';
import { RemoteControlServer } from '../electron/remote/server';
import { SessionStore } from '../electron/sessions';
import {
  formatCloudError,
  formatProviderHttpError,
  sanitizeDesktopErrorMessage,
} from '../electron/errorMessages';
import { formatDesktopUiError } from '../src/lib/errorFormat';
import { filterSidebarSessions, findReusableEmptySession } from '../src/lib/sessionReuse';
import {
  evaluateAuthenticodeStatus,
  isTrustedDownloadUrl,
  OpenmiDesktopUpdater,
  parseChecksumFile,
  verifyFileSha256,
} from '../electron/updater';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `openmi-test-${prefix}-`));
}

test('Remote Auth: enforces session token expiration and one-time pairing codes', () => {
  const password = 'super-secret-remote-password-1234';
  const issuedAt = 1_700_000_000_000;
  const token = issueSessionToken(password, issuedAt);

  // Valid right after issuance
  assert.equal(verifySessionToken(token, password, issuedAt + 60_000), true);

  // Valid just before expiry
  assert.equal(
    verifySessionToken(token, password, issuedAt + (SESSION_TTL_SECONDS - 10) * 1000),
    true
  );

  // Rejected after expiry
  assert.equal(
    verifySessionToken(token, password, issuedAt + (SESSION_TTL_SECONDS + 10) * 1000),
    false
  );

  // Rejected with wrong password or tampered signature
  assert.equal(verifySessionToken(token, 'wrong-password', issuedAt + 1000), false);
  assert.equal(verifySessionToken(`${token}x`, password, issuedAt + 1000), false);

  // Authorization header respects expiration
  const basic = Buffer.from(`openmi:${token}`).toString('base64');
  const fakeReq = { headers: { authorization: `Basic ${basic}` } } as http.IncomingMessage;
  assert.equal(isRequestAuthorized(fakeReq, password, issuedAt + 1000), true);
  assert.equal(
    isRequestAuthorized(fakeReq, password, issuedAt + (SESSION_TTL_SECONDS + 60) * 1000),
    false
  );

  // One-time pairing code cannot be reused
  const pairing = new PairingCodeStore();
  const { code } = pairing.issue();
  assert.equal(pairing.consume(code), true);
  assert.equal(pairing.consume(code), false);
});

test('ConfigStore: encrypts BYOK API keys, scrubs config.toml, and defaults remote bindHost to 127.0.0.1', () => {
  const userDataDir = makeTempDir('userdata');
  const configDir = makeTempDir('config');
  try {
    const store = new ConfigStore(userDataDir, { configDir, safeStorage: null });
    const cfg = store.load();
    assert.equal(cfg.remote.bindHost, '127.0.0.1');
    assert.equal(cfg.remote.allowTerminal, false);
    assert.equal(cfg.remote.allowFileWrite, false);
    assert.equal(cfg.remote.allowPermissionElevation, false);
    assert.equal(cfg.remote.allowMcpControl, false);

    cfg.providers.openai.apiKey = 'sk-live-secret-openai-key-9999';
    cfg.providers.openai.enabled = true;
    store.save(cfg);

    // Raw config.toml must NOT contain the plaintext API key
    const rawToml = fs.readFileSync(store.configPath, 'utf8');
    assert.equal(rawToml.includes('sk-live-secret-openai-key-9999'), false);

    // Reloading decrypts the key transparently
    const reloaded = store.load();
    assert.equal(reloaded.providers.openai.apiKey, 'sk-live-secret-openai-key-9999');

    // Legacy plaintext migration: write plaintext key into config.toml and reload
    fs.writeFileSync(
      store.configPath,
      `[providers.anthropic]\nenabled = true\napi_key = "sk-ant-legacy-plain-1234"\n`,
      'utf8'
    );
    const migrated = store.load();
    assert.equal(migrated.providers.anthropic.apiKey, 'sk-ant-legacy-plain-1234');
    const scrubbedToml = fs.readFileSync(store.configPath, 'utf8');
    assert.equal(scrubbedToml.includes('sk-ant-legacy-plain-1234'), false);
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(configDir, { recursive: true, force: true });
  }
});

test('SessionStore: encrypts logs at rest and coalesces streaming item/delta chunks', () => {
  const userDataDir = makeTempDir('sessions');
  try {
    const secretBox = new SecretBox(userDataDir, null);
    const store = new SessionStore(userDataDir, { secretBox, flushIntervalMs: 5000 });
    const summary = store.createSession('/workspace/app', 'Secret Project');

    store.appendEvent(summary.sessionId, {
      type: 'turn/started',
      sessionId: summary.sessionId,
      turnId: 'turn_1',
      prompt: 'Fix the SUPER_SECRET_TOKEN_XYZ leak',
      model: 'gpt-4.1',
      timestamp: new Date().toISOString(),
    });

    store.appendEvent(summary.sessionId, {
      type: 'item/started',
      sessionId: summary.sessionId,
      turnId: 'turn_1',
      itemId: 'item_1',
      itemType: 'assistant',
      timestamp: new Date().toISOString(),
    });

    // Emit 100 tiny streaming deltas — they should coalesce into a single encrypted line!
    for (let i = 0; i < 100; i++) {
      store.appendEvent(summary.sessionId, {
        type: 'item/delta',
        sessionId: summary.sessionId,
        turnId: 'turn_1',
        itemId: 'item_1',
        chunk: `word${i} `,
      });
    }

    store.appendEvent(summary.sessionId, {
      type: 'item/completed',
      sessionId: summary.sessionId,
      turnId: 'turn_1',
      itemId: 'item_1',
      status: 'done',
    });

    // Raw file on disk must be encrypted (no plaintext secrets) and have far fewer lines than 100
    const rawFile = fs.readFileSync(path.join(store.sessionsDir, `${summary.sessionId}.jsonl`), 'utf8');
    assert.equal(rawFile.includes('SUPER_SECRET_TOKEN_XYZ'), false);
    assert.equal(rawFile.includes('word50'), false);
    const lines = rawFile.trim().split('\n');
    // meta + turn/started + item/started + 1 coalesced item/delta + item/completed = 5 lines
    assert.equal(lines.length, 5);

    // Loading decrypts all events and preserves the full concatenated text
    const loaded = store.loadSession(summary.sessionId);
    assert.ok(loaded);
    const deltaEvents = loaded.events.filter((e) => e.type === 'item/delta');
    assert.equal(deltaEvents.length, 1);
    assert.equal(deltaEvents[0].chunk.includes('word0 '), true);
    assert.equal(deltaEvents[0].chunk.includes('word99 '), true);
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('CheckpointManager: prevents cross-folder undo and restores exact bytes in matching folder', () => {
  const userDataDir = makeTempDir('cp-data');
  const folderA = makeTempDir('folderA');
  const folderB = makeTempDir('folderB');
  try {
    const fileA = path.join(folderA, 'index.ts');
    const fileB = path.join(folderB, 'index.ts');
    fs.writeFileSync(fileA, 'original A content', 'utf8');
    fs.writeFileSync(fileB, 'important B content', 'utf8');

    const guardA = new PathGuard(folderA, 'ask');
    const guardB = new PathGuard(folderB, 'ask');
    const manager = new CheckpointManager(userDataDir);

    const cp = manager.captureBeforeMutation(
      'ses_1',
      guardA,
      [{ targetPath: 'index.ts', changeType: 'modified' }],
      'Edit index.ts'
    );
    assert.equal(cp.workspaceRoot, guardA.root);

    // Mutate fileA
    fs.writeFileSync(fileA, 'modified A content', 'utf8');

    // Attempting to undo while switched to Folder B MUST fail and leave Folder B untouched
    assert.throws(
      () => manager.undo('ses_1', cp.checkpointId, guardB),
      /belongs to a different folder/i
    );
    assert.equal(fs.readFileSync(fileB, 'utf8'), 'important B content');

    // Undoing back in Folder A succeeds and restores exact bytes
    const res = manager.undo('ses_1', cp.checkpointId, guardA);
    assert.deepEqual(res.restoredFiles, ['index.ts']);
    assert.equal(fs.readFileSync(fileA, 'utf8'), 'original A content');
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(folderA, { recursive: true, force: true });
    fs.rmSync(folderB, { recursive: true, force: true });
  }
});

test('Agent Memory: reconstructMessagesFromSession restores prior turns when reopening a chat', () => {
  const record: SessionRecord = {
    sessionId: 'ses_mem',
    summary: {
      sessionId: 'ses_mem',
      title: 'Memory Test',
      workspacePath: '/repo',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:05:00Z',
      eventCount: 6,
      checkpointCount: 0,
    },
    events: [
      {
        type: 'turn/started',
        sessionId: 'ses_mem',
        turnId: 'turn_1',
        prompt: 'My favorite language is Rust.',
        model: 'gpt-4.1',
        timestamp: '2026-01-01T00:00:00Z',
      },
      {
        type: 'item/started',
        sessionId: 'ses_mem',
        turnId: 'turn_1',
        itemId: 'a_1',
        itemType: 'assistant',
        timestamp: '2026-01-01T00:00:01Z',
      },
      {
        type: 'item/delta',
        sessionId: 'ses_mem',
        turnId: 'turn_1',
        itemId: 'a_1',
        chunk: 'Got it, you love Rust!',
      },
      {
        type: 'item/completed',
        sessionId: 'ses_mem',
        turnId: 'turn_1',
        itemId: 'a_1',
        status: 'done',
      },
      {
        type: 'turn/completed',
        sessionId: 'ses_mem',
        turnId: 'turn_1',
        status: 'success',
        timestamp: '2026-01-01T00:00:02Z',
      },
    ],
  };

  const messages = reconstructMessagesFromSession(record, 'System prompt');
  assert.equal(messages.length, 3);
  assert.equal(messages[0].role, 'system');
  assert.equal(messages[1].role, 'user');
  assert.equal(messages[1].content, 'My favorite language is Rust.');
  assert.equal(messages[2].role, 'assistant');
  assert.equal(messages[2].content, 'Got it, you love Rust!');
});

test('Updater: fails closed on missing SHA-256, validates hosts, and never silently auto-installs', async () => {
  const dir = makeTempDir('updater');
  try {
    const sampleFile = path.join(dir, 'setup.exe');
    const payload = Buffer.from('openmi-installer-bytes');
    fs.writeFileSync(sampleFile, payload);
    const validHash = crypto.createHash('sha256').update(payload).digest('hex');

    // Fail closed when expectedSha256 is null or malformed
    assert.equal(await verifyFileSha256(sampleFile, null), false);
    assert.equal(await verifyFileSha256(sampleFile, 'not-a-hash'), false);
    assert.equal(await verifyFileSha256(sampleFile, '0'.repeat(64)), false);
    assert.equal(await verifyFileSha256(sampleFile, `sha256:${validHash}`), true);

    // Checksum file parsing
    assert.equal(parseChecksumFile(`${validHash}  Openmi-Setup.exe\n`, 'Openmi-Setup.exe'), validHash);

    // Trusted download URL checks
    assert.equal(
      isTrustedDownloadUrl('https://github.com/LOWENDLAGANI/Openmi-Desktop/releases/download/v2.0.0/setup.exe'),
      true
    );
    assert.equal(
      isTrustedDownloadUrl('http://github.com/LOWENDLAGANI/Openmi-Desktop/releases/download/v2.0.0/setup.exe'),
      false
    );
    assert.equal(isTrustedDownloadUrl('https://evil.example.com/setup.exe'), false);

    // Authenticode status policy: allow Valid and unsigned CI builds (NotSigned), reject tampered/invalid signatures
    assert.equal(evaluateAuthenticodeStatus('Valid').valid, true);
    assert.equal(evaluateAuthenticodeStatus('NotSigned', 'Not digitally signed').valid, true);
    assert.equal(evaluateAuthenticodeStatus('HashMismatch', 'File modified').valid, false);
    assert.equal(evaluateAuthenticodeStatus('NotTrusted', 'Untrusted cert').valid, false);
    assert.equal(evaluateAuthenticodeStatus('').valid, false);

    // Mandatory update on launch MUST wait for user consent (status === 'available', never 'downloading'/'installing')
    const states: string[] = [];
    const updater = new OpenmiDesktopUpdater(
      {
        checkClientVersion: async () => ({
          allowed: false,
          minVersion: '2.0.0',
          forceUpdate: true,
          downloadUrl: 'https://www.openmi.space/download',
          message: 'Please update',
        }),
      },
      (s) => states.push(s.status),
      {
        updatesDir: dir,
        fetchRelease: async () => ({
          version: '2.0.0',
          tagName: 'v2.0.0',
          title: 'v2.0.0',
          notes: 'Security release',
          htmlUrl: 'https://github.com/LOWENDLAGANI/Openmi-Desktop/releases/tag/v2.0.0',
          assetName: 'Openmi-Setup-2.0.0.exe',
          downloadUrl: 'https://github.com/LOWENDLAGANI/Openmi-Desktop/releases/download/v2.0.0/Openmi-Setup-2.0.0.exe',
          assetSize: 1024,
          sha256: validHash,
          publishedAt: '2026-12-01T00:00:00Z',
        }),
      }
    );

    const afterLaunch = await updater.checkOnLaunch();
    assert.equal(afterLaunch.mandatory, true);
    assert.equal(afterLaunch.status, 'available');
    assert.equal(states.includes('downloading'), false);
    assert.equal(states.includes('installing'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('RemoteControlServer: gates dangerous endpoints by default and streams live SSE events', async () => {
  const userDataDir = makeTempDir('remote-data');
  const configDir = makeTempDir('remote-cfg');
  const workspaceDir = makeTempDir('remote-ws');
  const outsideDir = makeTempDir('remote-outside');
  const configStore = new ConfigStore(userDataDir, { configDir, safeStorage: null });
  const cfg = configStore.load();
  cfg.remote.port = 0; // ephemeral port
  cfg.remote.bindHost = '127.0.0.1';
  cfg.remote.tunnelEnabled = false;
  configStore.save(cfg);

  const sessionStore = new SessionStore(userDataDir, { secretBox: configStore.secretBox });
  let currentMode: 'read-only' | 'ask' | 'trusted' = 'ask';

  const fakeEngine = {
    getWorkspace: () => ({
      path: workspaceDir,
      name: path.basename(workspaceDir),
      permissionMode: currentMode,
      hasOpenmiMd: false,
      hasAgentsMd: false,
      instructionFiles: [],
    }),
    openWorkspace: () => fakeEngine.getWorkspace(),
    setPermissionMode: (m: 'read-only' | 'ask' | 'trusted') => {
      currentMode = m;
      return fakeEngine.getWorkspace();
    },
    getActiveTurn: () => null,
    getPendingApprovals: () => [],
    respondApproval: () => true,
  };

  const server = new RemoteControlServer({
    configStore,
    cloudClient: { getModels: async () => ({ models: [], freePoolAvailabilityPct: null }) } as never,
    sessionStore,
    mcpManager: { getStatuses: () => [], syncServers: async () => [] } as never,
    agentEngine: fakeEngine as never,
    onStatusChanged: () => {},
    onDesktopStateChanged: () => {},
  });

  try {
    const status = await server.start();
    assert.equal(status.bindHost, '127.0.0.1');
    const baseUrl = `http://127.0.0.1:${status.port}`;

    // Pair to obtain a valid session token
    const pairing = await server.createPairing();
    const pairRes = await fetch(`${baseUrl}/auth/connect/${encodeURIComponent(pairing.code)}`);
    assert.equal(pairRes.status, 200);
    const { token } = (await pairRes.json()) as { token: string };
    const authHeader = `Basic ${Buffer.from(`openmi:${token}`).toString('base64')}`;

    // Least-privilege defaults block PTY, direct file writes, MCP control, trusted elevation, and arbitrary directories
    const ptyRes = await fetch(`${baseUrl}/api/pty`, {
      method: 'POST',
      headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(ptyRes.status, 403);

    const writeRes = await fetch(`${baseUrl}/api/experimental/fs/write?path=test.txt`, {
      method: 'POST',
      headers: { Authorization: authHeader },
      body: 'hello',
    });
    assert.equal(writeRes.status, 403);

    const mcpRes = await fetch(`${baseUrl}/api/experimental/mcp/demo/connect`, {
      method: 'POST',
      headers: { Authorization: authHeader },
    });
    assert.equal(mcpRes.status, 403);

    const trustRes = await fetch(`${baseUrl}/api/session/ses_1/agent`, {
      method: 'POST',
      headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({ agent: 'trusted' }),
    });
    assert.equal(trustRes.status, 403);
    assert.equal(currentMode, 'ask');

    const outsideRes = await fetch(
      `${baseUrl}/api/fs/list?location[directory]=${encodeURIComponent(outsideDir)}`,
      { headers: { Authorization: authHeader } }
    );
    assert.equal(outsideRes.status, 403);

    // CORS does not emit wildcard for untrusted web origins
    const corsRes = await fetch(`${baseUrl}/health`, {
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(corsRes.headers.get('access-control-allow-origin'), null);

    // Verify live SSE stream receives AgentEvents forwarded via handleAgentEvent
    const sseReceived = await new Promise<string>((resolve, reject) => {
      const req = http.get(
        `${baseUrl}/api/event`,
        { headers: { Authorization: authHeader } },
        (res) => {
          let buf = '';
          res.on('data', (chunk: Buffer) => {
            buf += chunk.toString('utf8');
            if (buf.includes('hello from desktop')) {
              req.destroy();
              resolve(buf);
            }
          });
        }
      );
      req.on('error', (err) => {
        if ((err as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(err);
      });

      setTimeout(() => {
        const events: AgentEvent[] = [
          {
            type: 'turn/started',
            sessionId: 'ses_live',
            turnId: 'turn_live',
            prompt: 'hi',
            model: 'gpt-4.1',
            timestamp: new Date().toISOString(),
          },
          {
            type: 'item/started',
            sessionId: 'ses_live',
            turnId: 'turn_live',
            itemId: 'item_live',
            itemType: 'assistant',
            timestamp: new Date().toISOString(),
          },
          {
            type: 'item/delta',
            sessionId: 'ses_live',
            turnId: 'turn_live',
            itemId: 'item_live',
            chunk: 'hello from desktop',
          },
        ];
        for (const ev of events) server.handleAgentEvent(ev);
      }, 60);
    });

    assert.equal(sseReceived.includes('session.text.delta'), true);
    assert.equal(sseReceived.includes('hello from desktop'), true);
  } finally {
    await server.stop();
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(configDir, { recursive: true, force: true });
    fs.rmSync(workspaceDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('edit_file: preserves $&, $\', $`, $1, and $$ replacement patterns literally', async () => {
  const userDataDir = makeTempDir('edit-data');
  const workspaceDir = makeTempDir('edit-ws');
  try {
    const targetFile = path.join(workspaceDir, 'price.ts');
    fs.writeFileSync(targetFile, 'const template = "PLACEHOLDER";\n', 'utf8');

    const guard = new PathGuard(workspaceDir, 'trusted');
    const checkpoints = new CheckpointManager(userDataDir);
    const controller = new AbortController();

    const replacement = 'cost=$& after=$\' before=$` group=$1 literal=$$';
    const res = await executeTool(
      'edit_file',
      { path: 'price.ts', old_text: 'PLACEHOLDER', new_text: replacement },
      {
        sessionId: 'ses_edit',
        guard,
        checkpoints,
        signal: controller.signal,
        onDelta: () => {},
        onDiffProposed: () => {},
        onCheckpointSaved: () => {},
        requestApproval: async () => 'approve',
      }
    );

    assert.equal(res.ok, true);
    const updated = fs.readFileSync(targetFile, 'utf8');
    assert.equal(updated, `const template = "${replacement}";\n`);
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test('SessionStore: preserves strict event ordering across timed flushes and immediate events', async () => {
  const userDataDir = makeTempDir('sessions-order');
  try {
    const secretBox = new SecretBox(userDataDir, null);
    const store = new SessionStore(userDataDir, { secretBox, flushIntervalMs: 10 });
    const summary = store.createSession('/workspace/app', 'Ordering Test');

    store.appendEvent(summary.sessionId, {
      type: 'item/started',
      sessionId: summary.sessionId,
      turnId: 'turn_1',
      itemId: 'item_1',
      itemType: 'assistant',
      timestamp: new Date().toISOString(),
    });
    store.appendEvent(summary.sessionId, {
      type: 'item/delta',
      sessionId: summary.sessionId,
      turnId: 'turn_1',
      itemId: 'item_1',
      chunk: 'first-part ',
    });

    // Wait for timed flush to run
    await new Promise((r) => setTimeout(r, 40));

    store.appendEvent(summary.sessionId, {
      type: 'item/delta',
      sessionId: summary.sessionId,
      turnId: 'turn_1',
      itemId: 'item_1',
      chunk: 'second-part',
    });
    store.appendEvent(summary.sessionId, {
      type: 'item/completed',
      sessionId: summary.sessionId,
      turnId: 'turn_1',
      itemId: 'item_1',
      status: 'done',
    });

    const loaded = store.loadSession(summary.sessionId);
    assert.ok(loaded);
    assert.deepEqual(
      loaded.events.map((e) => e.type),
      ['item/started', 'item/delta', 'item/delta', 'item/completed']
    );
    const deltas = loaded.events.filter((e) => e.type === 'item/delta');
    assert.equal(deltas[0].chunk, 'first-part ');
    assert.equal(deltas[1].chunk, 'second-part');
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('web_fetch: blocks localhost, private IPs, cloud metadata, and IPv6 local addresses', async () => {
  assert.equal(isPrivateOrLocalIp('127.0.0.1'), true);
  assert.equal(isPrivateOrLocalIp('10.0.0.1'), true);
  assert.equal(isPrivateOrLocalIp('172.16.5.4'), true);
  assert.equal(isPrivateOrLocalIp('192.168.1.1'), true);
  assert.equal(isPrivateOrLocalIp('169.254.169.254'), true);
  assert.equal(isPrivateOrLocalIp('0.0.0.0'), true);
  assert.equal(isPrivateOrLocalIp('::1'), true);
  assert.equal(isPrivateOrLocalIp('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateOrLocalIp('::ffff:7f00:1'), true);
  assert.equal(isPrivateOrLocalIp('::ffff:169.254.169.254'), true);
  assert.equal(isPrivateOrLocalIp('fc00::1'), true);
  assert.equal(isPrivateOrLocalIp('fe80::1'), true);
  assert.equal(isPrivateOrLocalIp('8.8.8.8'), false);
  assert.equal(isPrivateOrLocalIp('2606:4700:4700::1111'), false);

  const blockedUrls = [
    'http://localhost:8080/secret',
    'http://sub.localhost/secret',
    'http://127.0.0.1:3000/',
    'http://169.254.169.254/latest/meta-data/',
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://[::1]:8080/',
    'http://[::ffff:127.0.0.1]/',
    'http://10.0.0.5/',
    'http://192.168.0.1/',
    'file:///etc/passwd',
  ];

  for (const raw of blockedUrls) {
    await assert.rejects(() => assertSafeWebFetchUrl(new URL(raw)));
  }

  const userDataDir = makeTempDir('fetch-data');
  const workspaceDir = makeTempDir('fetch-ws');
  try {
    const guard = new PathGuard(workspaceDir, 'trusted');
    const checkpoints = new CheckpointManager(userDataDir);
    const res = await executeTool(
      'web_fetch',
      { url: 'http://127.0.0.1:1/test' },
      {
        sessionId: 'ses_fetch',
        guard,
        checkpoints,
        signal: new AbortController().signal,
        onDelta: () => {},
        onDiffProposed: () => {},
        onCheckpointSaved: () => {},
        requestApproval: async () => 'approve',
      }
    );
    assert.equal(res.ok, false);
    assert.match(res.output, /blocked access/i);
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test('OpenmiCloudClient: accepts Supabase PKCE callback without state and rejects mismatched state', async () => {
  const userDataDir = makeTempDir('oauth-data');
  const configDir = makeTempDir('oauth-cfg');
  const originalFetch = globalThis.fetch;
  try {
    const configStore = new ConfigStore(userDataDir, { configDir, safeStorage: null });
    const client = new OpenmiCloudClient(configStore);

    // Mismatched state parameter must be rejected
    client.beginOAuth('google');
    await assert.rejects(
      () => client.handleOAuthCallback('openmi://auth-callback?code=valid_code_123&state=wrong_state'),
      /OAuth state mismatch/i
    );

    // Unsolicited callback without an active pending PKCE session must be rejected
    await assert.rejects(
      () => client.handleOAuthCallback('openmi://auth-callback?code=valid_code_123'),
      /OAuth session expired/i
    );

    // Standard Supabase PKCE callback (?code=... without state) must exchange with code_verifier
    let exchangedBody: Record<string, unknown> | null = null;
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
      exchangedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          access_token: 'tok_access',
          refresh_token: 'tok_refresh',
          expires_in: 3600,
          user: { id: 'user_1', email: 'dev@openmi.space' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    client.beginOAuth('github');
    const session = await client.handleOAuthCallback('openmi://auth-callback?code=valid_code_123');
    assert.equal(session.accessToken, 'tok_access');
    assert.equal(session.email, 'dev@openmi.space');
    assert.equal(exchangedBody?.auth_code, 'valid_code_123');
    assert.equal(typeof exchangedBody?.code_verifier, 'string');
    assert.ok(String(exchangedBody?.code_verifier).length > 20);
  } finally {
    globalThis.fetch = originalFetch;
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(configDir, { recursive: true, force: true });
  }
});

test('RemoteControlServer: blocks symlink escapes on read/write and blocks workspace switch during active turn', async () => {
  const userDataDir = makeTempDir('remote-sec-data');
  const configDir = makeTempDir('remote-sec-cfg');
  const workspaceA = makeTempDir('remote-ws-a');
  const workspaceB = makeTempDir('remote-ws-b');
  const outsideDir = makeTempDir('remote-sec-outside');

  const secretFile = path.join(outsideDir, 'secret.txt');
  fs.writeFileSync(secretFile, 'TOP_SECRET_OUTSIDE', 'utf8');
  fs.symlinkSync(secretFile, path.join(workspaceA, 'escape-read.txt'));
  fs.symlinkSync(path.join(outsideDir, 'new-outside.txt'), path.join(workspaceA, 'escape-dangling.txt'));

  const configStore = new ConfigStore(userDataDir, { configDir, safeStorage: null });
  const cfg = configStore.load();
  cfg.remote.port = 0;
  cfg.remote.bindHost = '127.0.0.1';
  cfg.remote.tunnelEnabled = false;
  cfg.remote.allowFileWrite = true;
  cfg.recentWorkspaces = [workspaceA, workspaceB];
  configStore.save(cfg);

  const sessionStore = new SessionStore(userDataDir, { secretBox: configStore.secretBox });
  let activeWorkspace = workspaceA;
  let activeTurn: { sessionId: string; turnId: string; paused: boolean } | null = null;
  let openWorkspaceCalls = 0;

  const fakeEngine = {
    getWorkspace: () => ({
      path: activeWorkspace,
      name: path.basename(activeWorkspace),
      permissionMode: 'ask' as const,
      hasOpenmiMd: false,
      hasAgentsMd: false,
      instructionFiles: [],
    }),
    openWorkspace: (dir: string) => {
      openWorkspaceCalls++;
      activeWorkspace = dir;
      return fakeEngine.getWorkspace();
    },
    setPermissionMode: () => fakeEngine.getWorkspace(),
    getActiveTurn: () => activeTurn,
    getPendingApprovals: () => [],
    respondApproval: () => true,
  };

  const server = new RemoteControlServer({
    configStore,
    cloudClient: { getModels: async () => ({ models: [], freePoolAvailabilityPct: null }) } as never,
    sessionStore,
    mcpManager: { getStatuses: () => [], syncServers: async () => [] } as never,
    agentEngine: fakeEngine as never,
    onStatusChanged: () => {},
    onDesktopStateChanged: () => {},
  });

  try {
    const status = await server.start();
    const baseUrl = `http://127.0.0.1:${status.port}`;
    const pairing = await server.createPairing();
    const pairRes = await fetch(`${baseUrl}/auth/connect/${encodeURIComponent(pairing.code)}`);
    const { token } = (await pairRes.json()) as { token: string };
    const authHeader = `Basic ${Buffer.from(`openmi:${token}`).toString('base64')}`;

    // Symlink pointing outside workspace must be blocked on read
    const readEscape = await fetch(`${baseUrl}/api/fs/read/escape-read.txt`, {
      headers: { Authorization: authHeader },
    });
    assert.equal(readEscape.status, 404);

    // Symlink pointing outside workspace must be blocked on write
    const writeEscape = await fetch(`${baseUrl}/api/experimental/fs/write?path=escape-read.txt`, {
      method: 'POST',
      headers: { Authorization: authHeader },
      body: 'OVERWRITTEN',
    });
    assert.equal(writeEscape.status, 403);
    assert.equal(fs.readFileSync(secretFile, 'utf8'), 'TOP_SECRET_OUTSIDE');

    // Dangling symlink pointing outside workspace must also be blocked on write
    const writeDangling = await fetch(`${baseUrl}/api/experimental/fs/write?path=escape-dangling.txt`, {
      method: 'POST',
      headers: { Authorization: authHeader },
      body: 'CREATED_OUTSIDE',
    });
    assert.equal(writeDangling.status, 403);
    assert.equal(fs.existsSync(path.join(outsideDir, 'new-outside.txt')), false);

    // Workspace switch while a turn is running must fail with 409 and NOT call openWorkspace
    activeTurn = { sessionId: 'ses_busy', turnId: 'turn_busy', paused: false };
    const switchDuringTurn = await fetch(
      `${baseUrl}/api/location?location[directory]=${encodeURIComponent(workspaceB)}`,
      { headers: { Authorization: authHeader } }
    );
    assert.equal(switchDuringTurn.status, 409);
    assert.equal(openWorkspaceCalls, 0);
    assert.equal(activeWorkspace, workspaceA);

    // Once turn finishes, workspace switch succeeds
    activeTurn = null;
    const switchAfterTurn = await fetch(
      `${baseUrl}/api/location?location[directory]=${encodeURIComponent(workspaceB)}`,
      { headers: { Authorization: authHeader } }
    );
    assert.equal(switchAfterTurn.status, 200);
    assert.equal(openWorkspaceCalls, 1);
    assert.equal(activeWorkspace, workspaceB);
  } finally {
    await server.stop();
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(configDir, { recursive: true, force: true });
    fs.rmSync(workspaceA, { recursive: true, force: true });
    fs.rmSync(workspaceB, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('LLM Streaming (Openmi Cloud): detects premature stream close as interrupted and retries transient errors + queue handoffs', async () => {
  let attempt = 0;
  let lastQueueTicketHeader: string | undefined;

  const mockServer = http.createServer((req, res) => {
    attempt++;
    lastQueueTicketHeader = req.headers['x-openmi-queue-ticket'] as string | undefined;

    if (attempt === 1) {
      // Transient 429 burst -> should retry
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '1' });
      res.end(JSON.stringify({ error: { code: 'rate_limited_burst', message: 'Slow down' } }));
      return;
    }

    if (attempt === 2) {
      // Transient 503 -> should retry
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'upstream_error', message: 'Bad gateway' } }));
      return;
    }

    if (attempt === 3) {
      // Queue handoff -> should wait and send X-Openmi-Queue-Ticket on next request
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ type: 'queue', ticket_id: 'ticket_abc' })}\n\n`);
      res.write(`data: ${JSON.stringify({ type: 'queue_handoff', ticket_id: 'ticket_abc', retry_after: 1 })}\n\n`);
      res.end();
      return;
    }

    if (attempt === 4) {
      // Transient SSE error before any output -> should retry
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ type: 'error', code: 'upstream_timeout', message: 'Upstream timed out' })}\n\n`);
      res.end();
      return;
    }

    if (attempt === 5) {
      // Stream emits partial text then closes WITHOUT a done event -> must report interrupted
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ type: 'text_delta', text: 'Halfway through writing ' })}\n\n`);
      res.end();
      return;
    }

    // Attempt 6: normal completion with done event
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ type: 'text_delta', text: 'Completed!' })}\n\n`);
    res.write(`data: ${JSON.stringify({ type: 'done', finish_reason: 'stop', prompt_tokens: 42 })}\n\n`);
    res.end();
  });

  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const addr = mockServer.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const fakeCloudClient = {
    ensureValidSession: async () => ({
      accessToken: 'test-token',
      refreshToken: 'test-refresh',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    }),
  } as unknown as OpenmiCloudClient;

  try {
    const controller = new AbortController();
    const res1 = await streamLlmStep({
      source: 'cloud',
      model: 'openmi-default',
      cloudClient: fakeCloudClient,
      messages: [{ role: 'user', content: 'Build app' }],
      includeTools: false,
      cloudBaseUrl: baseUrl,
      retryDelayUnitMs: 5,
      callbacks: {
        signal: controller.signal,
        onThinkingDelta: () => {},
        onTextDelta: () => {},
      },
    });

    assert.equal(attempt, 5);
    assert.equal(lastQueueTicketHeader, 'ticket_abc');
    assert.equal(res1.text, 'Halfway through writing ');
    assert.equal(res1.finishReason, 'interrupted');

    const res2 = await streamLlmStep({
      source: 'cloud',
      model: 'openmi-default',
      cloudClient: fakeCloudClient,
      messages: [{ role: 'user', content: 'Continue' }],
      includeTools: false,
      cloudBaseUrl: baseUrl,
      retryDelayUnitMs: 5,
      callbacks: {
        signal: controller.signal,
        onThinkingDelta: () => {},
        onTextDelta: () => {},
      },
    });
    assert.equal(res2.text, 'Completed!');
    assert.equal(res2.finishReason, 'stop');
    assert.equal(res2.promptTokens, 42);
  } finally {
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  }
});

test('LLM Streaming (BYOK): drops truncated tool call JSON on premature close and marks interrupted', async () => {
  const mockServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    // Stream a partial tool call whose JSON arguments get cut off mid-stream without [DONE]
    res.write(
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_cut',
                  function: { name: 'write_file', arguments: '{"path":"src/app.ts","content":"unterminated' },
                },
              ],
            },
          },
        ],
      })}\n\n`
    );
    res.end();
  });

  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const addr = mockServer.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const controller = new AbortController();
    const result = await streamLlmStep({
      source: 'byok',
      model: 'gpt-4.1',
      provider: {
        id: 'openai',
        name: 'OpenAI',
        baseUrl,
        apiKey: 'sk-test',
        defaultModel: 'gpt-4.1',
        enabled: true,
      },
      cloudClient: {} as OpenmiCloudClient,
      messages: [{ role: 'user', content: 'Write file' }],
      includeTools: false,
      retryDelayUnitMs: 5,
      callbacks: {
        signal: controller.signal,
        onThinkingDelta: () => {},
        onTextDelta: () => {},
      },
    });

    assert.equal(result.toolCalls.length, 0);
    assert.equal(result.finishReason, 'interrupted');
  } finally {
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  }
});

test('LLM Streaming (Openmi Cloud): idle timeout after partial text recovers as interrupted instead of hanging', async () => {
  const mockServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ type: 'text_delta', text: 'Partial before stall' })}\n\n`);
    // Intentionally keep socket open without sending anything else
  });

  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const addr = mockServer.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const fakeCloudClient = {
    ensureValidSession: async () => ({
      accessToken: 'test-token',
      refreshToken: 'test-refresh',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    }),
  } as unknown as OpenmiCloudClient;

  try {
    const controller = new AbortController();
    const result = await streamLlmStep({
      source: 'cloud',
      model: 'openmi-default',
      cloudClient: fakeCloudClient,
      messages: [{ role: 'user', content: 'Hello' }],
      includeTools: false,
      cloudBaseUrl: baseUrl,
      streamIdleTimeoutMs: 60,
      retryDelayUnitMs: 5,
      callbacks: {
        signal: controller.signal,
        onThinkingDelta: () => {},
        onTextDelta: () => {},
      },
    });

    assert.equal(result.text, 'Partial before stall');
    assert.equal(result.finishReason, 'interrupted');
  } finally {
    mockServer.closeAllConnections();
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  }
});

test('Anthropic messages: merges consecutive tool results and user prompts into alternating user turns', () => {
  const built = buildAnthropicMessages([
    { role: 'system', content: 'System' },
    { role: 'user', content: 'Inspect files' },
    {
      role: 'assistant',
      content: '',
      tool_calls: [
        { id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.ts"}' } },
        { id: 'c2', type: 'function', function: { name: 'read_file', arguments: '{"path":"b.ts"}' } },
      ],
    },
    { role: 'tool', tool_call_id: 'c1', name: 'read_file', content: 'A' },
    { role: 'tool', tool_call_id: 'c2', name: 'read_file', content: 'B' },
    { role: 'user', content: 'Continue' },
  ]);

  assert.equal(built.length, 3);
  assert.equal(built[0].role, 'user');
  assert.equal(built[1].role, 'assistant');
  assert.equal(built[2].role, 'user');
  const blocks = built[2].content as Array<Record<string, unknown>>;
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0].type, 'tool_result');
  assert.equal(blocks[1].type, 'tool_result');
  assert.equal(blocks[2].type, 'text');
});

test('run_command: resolves promptly when build fails even if a grandchild keeps stdout open', async () => {
  const userDataDir = makeTempDir('cmd-stuck-data');
  const workspaceDir = makeTempDir('cmd-stuck-ws');
  try {
    const guard = new PathGuard(workspaceDir, 'trusted');
    const checkpoints = new CheckpointManager(userDataDir);

    const startedAt = Date.now();
    // Spawn a background sleep that inherits stdout/stderr, then exit with build failure code 1
    const res = await executeTool(
      'run_command',
      { command: 'sleep 15 & echo "Build failed: syntax error" >&2; exit 1', timeout_ms: 10_000 },
      {
        sessionId: 'ses_stuck',
        turnId: 'turn_stuck',
        itemId: 'item_stuck',
        guard,
        checkpoints,
        signal: new AbortController().signal,
        onDelta: () => {},
        onDiffProposed: () => {},
        onCheckpointSaved: () => {},
        requestApproval: async () => 'approve',
      }
    );
    const elapsedMs = Date.now() - startedAt;

    assert.equal(res.ok, false);
    assert.match(res.output, /Build failed: syntax error/);
    assert.equal(res.summary, 'Exit code 1');
    assert.ok(elapsedMs < 3_000, `Expected prompt exit drain (<3000ms), took ${elapsedMs}ms`);
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test('run_command: stops immediately when AbortSignal fires and honors AI-chosen timeout parsing', async () => {
  assert.equal(parseRequestedCommandTimeoutMs({ timeout_ms: 180_000 }), 180_000);
  assert.equal(parseRequestedCommandTimeoutMs({ timeout_sec: 90 }), 90_000);
  assert.equal(parseRequestedCommandTimeoutMs({ timeout: 45 }), 45_000);
  assert.equal(parseRequestedCommandTimeoutMs({ timeout: 120_000 }), 120_000);
  assert.equal(parseRequestedCommandTimeoutMs({ timeout_ms: 500 }), 2_000);
  assert.equal(parseRequestedCommandTimeoutMs({ timeout_ms: 999_999 }), 600_000);

  const userDataDir = makeTempDir('cmd-abort-data');
  const workspaceDir = makeTempDir('cmd-abort-ws');
  try {
    const guard = new PathGuard(workspaceDir, 'trusted');
    const checkpoints = new CheckpointManager(userDataDir);
    const controller = new AbortController();

    const startedAt = Date.now();
    setTimeout(() => controller.abort(), 150);

    const res = await executeTool(
      'run_command',
      { command: 'sleep 20', timeout_ms: 30_000 },
      {
        sessionId: 'ses_abort',
        turnId: 'turn_abort',
        itemId: 'item_abort',
        guard,
        checkpoints,
        signal: controller.signal,
        onDelta: () => {},
        onDiffProposed: () => {},
        onCheckpointSaved: () => {},
        requestApproval: async () => 'approve',
      }
    );
    const elapsedMs = Date.now() - startedAt;

    assert.equal(res.ok, false);
    assert.equal(res.summary, 'Stopped');
    assert.ok(elapsedMs < 2_500, `Expected immediate stop (<2500ms), took ${elapsedMs}ms`);
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});

test('LLM Streaming: keeps retrying slow providers across 408/500/524/headers timeout and emits status updates', async () => {
  let attempt = 0;
  const statuses: Array<string | null> = [];

  const mockServer = http.createServer((_req, res) => {
    attempt++;
    if (attempt === 1) {
      res.writeHead(408, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Request Timeout' } }));
      return;
    }
    if (attempt === 2) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Temporary internal error' } }));
      return;
    }
    if (attempt === 3) {
      res.writeHead(524, { 'Content-Type': 'text/plain' });
      res.end('A timeout occurred');
      return;
    }
    if (attempt === 4) {
      // Simulate slow provider hanging before sending response headers -> headersTimeout triggers retry
      setTimeout(() => {
        if (!res.writableEnded) res.destroy();
      }, 400);
      return;
    }
    if (attempt === 5) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Service Unavailable' } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ type: 'text_delta', text: 'Recovered after 5 slow failures!' })}\n\n`);
    res.write(`data: ${JSON.stringify({ type: 'done', finish_reason: 'stop' })}\n\n`);
    res.end();
  });

  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const addr = mockServer.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const fakeCloudClient = {
    ensureValidSession: async () => ({
      accessToken: 'test-token',
      refreshToken: 'test-refresh',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    }),
  } as unknown as OpenmiCloudClient;

  try {
    const res = await streamLlmStep({
      source: 'cloud',
      model: 'openmi-default',
      cloudClient: fakeCloudClient,
      messages: [{ role: 'user', content: 'Hello' }],
      includeTools: false,
      cloudBaseUrl: baseUrl,
      fetchHeadersTimeoutMs: 60,
      retryDelayUnitMs: 5,
      callbacks: {
        signal: new AbortController().signal,
        onThinkingDelta: () => {},
        onTextDelta: () => {},
        onStatus: (msg) => statuses.push(msg),
      },
    });

    assert.equal(attempt, 6);
    assert.equal(res.text, 'Recovered after 5 slow failures!');
    assert.equal(res.finishReason, 'stop');
    assert.ok(statuses.some((s) => typeof s === 'string' && s.includes('Queue #')));
    assert.ok(statuses.every((s) => s === null || !/provider|rate limit|timed out|busy|http|retrying|waited|~\d+s/i.test(s)));
    assert.equal(statuses[statuses.length - 1], null);
  } finally {
    mockServer.closeAllConnections();
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  }
});

test('edit_file: matches Windows CRLF files with LF old_text, preserves CRLF, supports trailing-ws fallback and param aliases', async () => {
  const workspace = makeTempDir('edit-crlf');
  const userDataDir = makeTempDir('edit-crlf-data');
  try {
    const targetFile = path.join(workspace, 'app.ts');
    fs.writeFileSync(targetFile, 'const a = 1;   \r\nconst b = 2;\r\nconst c = 3;\r\n', 'utf8');

    // Direct helper check for CRLF preservation
    const crlfRes = applyFileEdit('line1\r\nline2\r\nline3\r\n', 'line1\nline2', 'line1_new\nline2_new');
    assert.equal(crlfRes.matched, true);
    assert.equal(crlfRes.matchMode, 'eol_normalized');
    assert.equal(crlfRes.afterText, 'line1_new\r\nline2_new\r\nline3\r\n');

    const guard = new PathGuard(workspace, 'trusted');
    const checkpoints = new CheckpointManager(userDataDir);

    // Edit via executeTool using LF + parameter aliases (file_path, old_string, new_string) and trailing whitespace mismatch
    const res = await executeTool(
      'edit_file',
      {
        file_path: 'app.ts',
        old_string: 'const a = 1;\nconst b = 2;',
        new_string: 'const a = 10;\nconst b = 20;',
      },
      {
        sessionId: 'ses_crlf',
        turnId: 'turn_1',
        itemId: 'item_1',
        guard,
        checkpoints,
        signal: new AbortController().signal,
        onDelta: () => {},
        onDiffProposed: () => {},
        onCheckpointSaved: () => {},
        requestApproval: async () => 'approve',
      }
    );

    assert.equal(res.ok, true);
    const updated = fs.readFileSync(targetFile, 'utf8');
    assert.equal(updated, 'const a = 10;\r\nconst b = 20;\r\nconst c = 3;\r\n');
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('executeTool & PathGuard: never throws uncaught on outside paths, missing write_file content, list_dir on file, or ..filename', async () => {
  const workspace = makeTempDir('tool-safety');
  const userDataDir = makeTempDir('tool-safety-data');
  try {
    fs.writeFileSync(path.join(workspace, 'keep.txt'), 'do not wipe me', 'utf8');
    fs.writeFileSync(path.join(workspace, '..env'), 'DOTDOT=1', 'utf8');

    const guard = new PathGuard(workspace, 'trusted');
    const checkpoints = new CheckpointManager(userDataDir);
    const baseCtx = {
      sessionId: 'ses_safe',
      turnId: 'turn_1',
      itemId: 'item_1',
      guard,
      checkpoints,
      signal: new AbortController().signal,
      onDelta: () => {},
      onDiffProposed: () => {},
      onCheckpointSaved: () => {},
      requestApproval: async () => 'approve' as const,
    };

    // Outside-workspace path returns rejected result instead of throwing
    const outside = await executeTool('edit_file', { path: '../outside.txt', old_text: 'a', new_text: 'b' }, baseCtx);
    assert.equal(outside.ok, false);
    assert.equal(outside.rejected, true);
    assert.match(outside.output, /PathGuard blocked/i);

    // Missing content in write_file returns error and does NOT wipe existing file
    const missingContent = await executeTool('write_file', { path: 'keep.txt' }, baseCtx);
    assert.equal(missingContent.ok, false);
    assert.equal(fs.readFileSync(path.join(workspace, 'keep.txt'), 'utf8'), 'do not wipe me');

    // list_dir on a file returns clean error instead of throwing ENOTDIR
    const listFile = await executeTool('list_dir', { path: 'keep.txt' }, baseCtx);
    assert.equal(listFile.ok, false);
    assert.match(listFile.output, /Not a directory/i);

    // Files starting with ".." inside workspace are allowed by PathGuard
    const dotdot = guard.resolveInside('..env');
    assert.equal(dotdot.relativePath, '..env');
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('parseToolArguments & sanitizeToolCallHistory: handles double-encoded JSON, parse errors, and dangling tool calls', () => {
  const doubleEncoded = parseToolArguments(JSON.stringify(JSON.stringify({ path: 'src/App.tsx' })));
  assert.equal(doubleEncoded.parseError, undefined);
  assert.deepEqual(doubleEncoded.arguments, { path: 'src/App.tsx' });

  const broken = parseToolArguments('{"path":"src/App.tsx",');
  assert.ok(broken.parseError);

  const repaired = sanitizeToolCallHistory([
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'edit files' },
    {
      role: 'assistant',
      content: '',
      tool_calls: [
        { id: 'call_1', type: 'function', function: { name: 'edit_file', arguments: '{}' } },
        { id: 'call_2', type: 'function', function: { name: 'edit_file', arguments: '{}' } },
      ],
    },
    { role: 'tool', tool_call_id: 'call_1', name: 'edit_file', content: 'ok' },
    // call_2 missing (e.g. cancelled mid-turn), plus an orphaned tool message later
    { role: 'user', content: 'try again' },
    { role: 'tool', tool_call_id: 'orphan_99', name: 'read_file', content: 'stale' },
  ]);

  assert.equal(repaired.length, 6);
  assert.equal(repaired[3].role, 'tool');
  assert.equal(repaired[3].tool_call_id, 'call_1');
  assert.equal(repaired[4].role, 'tool');
  assert.equal(repaired[4].tool_call_id, 'call_2');
  assert.equal(repaired[5].role, 'user');
});

test('OpenmiAgentEngine: switching PathGuard mode to trusted auto-approves pending approval and emits approval/resolved', () => {
  const userDataDir = makeTempDir('engine-apr-data');
  const configDir = makeTempDir('engine-apr-cfg');
  const workspace = makeTempDir('engine-apr-ws');
  try {
    const configStore = new ConfigStore(userDataDir, { configDir, safeStorage: null });
    const cloudClient = new OpenmiCloudClient(configStore);
    const sessionStore = new SessionStore(userDataDir, { secretBox: configStore.secretBox });
    const checkpoints = new CheckpointManager(userDataDir);
    const mcpManager = new McpManager();
    const emitted: AgentEvent[] = [];

    const engine = new OpenmiAgentEngine(
      configStore,
      cloudClient,
      sessionStore,
      checkpoints,
      mcpManager,
      (ev) => emitted.push(ev)
    );
    engine.openWorkspace(workspace, 'ask');

    let resolvedDecision: 'approve' | 'reject' | null = null;
    const pendingMap = (engine as unknown as {
      pendingApprovals: Map<string, { request: AgentEvent; resolve: (d: 'approve' | 'reject') => void }>;
    }).pendingApprovals;
    pendingMap.set('apr_test_1', {
      request: {
        type: 'approval/request',
        sessionId: 'ses_1',
        requestId: 'apr_test_1',
        action: 'file_edit',
        target: 'index.ts',
        reason: 'Apply edit to index.ts',
      },
      resolve: (d) => {
        resolvedDecision = d;
      },
    });

    const ws = engine.setPermissionMode('trusted');
    assert.equal(ws?.permissionMode, 'trusted');
    assert.equal(resolvedDecision, 'approve');
    assert.equal(engine.getPendingApprovals().length, 0);
    assert.ok(
      emitted.some(
        (ev) =>
          ev.type === 'approval/resolved' &&
          ev.requestId === 'apr_test_1' &&
          ev.decision === 'approve'
      )
    );
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(configDir, { recursive: true, force: true });
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test('OpenmiAgentEngine: surfaces stopInfo for no-tool-call stop, malformed_function_call retry, content_filter, and exhausted continuations', async () => {
  let reqIndex = 0;
  let scenario:
    | 'tool_then_stop'
    | 'tool_then_task_complete'
    | 'premature_stop_then_resume'
    | 'tool_fail_defers_task_complete'
    | 'malformed_then_stop'
    | 'content_filter'
    | 'exhaust_length' = 'tool_then_stop';

  const server = http.createServer((req, res) => {
    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      req.resume();
      req.on('end', () => {
        reqIndex++;
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        if (scenario === 'tool_then_stop') {
          if (reqIndex === 1) {
            res.write(
              `data: ${JSON.stringify({
                choices: [
                  {
                    delta: {
                      content: 'Checking directory.',
                      tool_calls: [
                        {
                          index: 0,
                          id: 'call_ls_1',
                          type: 'function',
                          function: { name: 'list_dir', arguments: '{"path":"."}' },
                        },
                      ],
                    },
                    finish_reason: null,
                  },
                ],
              })}\n\n`
            );
            res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
            res.write('data: [DONE]\n\n');
            res.end();
            return;
          }
          res.write(
            `data: ${JSON.stringify({
              choices: [{ delta: { content: 'Let me check more files next.' }, finish_reason: null }],
            })}\n\n`
          );
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        if (scenario === 'tool_then_task_complete') {
          if (reqIndex === 1) {
            res.write(
              `data: ${JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: 'call_ls_tc',
                          type: 'function',
                          function: { name: 'list_dir', arguments: '{"path":"."}' },
                        },
                      ],
                    },
                    finish_reason: null,
                  },
                ],
              })}\n\n`
            );
            res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
            res.write('data: [DONE]\n\n');
            res.end();
            return;
          }
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_done_1',
                        type: 'function',
                        function: {
                          name: TASK_COMPLETE_TOOL_NAME,
                          arguments: '{"status":"completed","summary":"Checked workspace."}',
                        },
                      },
                    ],
                  },
                  finish_reason: null,
                },
              ],
            })}\n\n`
          );
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        if (scenario === 'premature_stop_then_resume') {
          if (reqIndex === 1) {
            res.write(
              `data: ${JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: 'call_ls_resume',
                          type: 'function',
                          function: { name: 'list_dir', arguments: '{"path":"."}' },
                        },
                      ],
                    },
                    finish_reason: null,
                  },
                ],
              })}\n\n`
            );
            res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
            res.write('data: [DONE]\n\n');
            res.end();
            return;
          }
          if (reqIndex === 2) {
            res.write(
              `data: ${JSON.stringify({
                choices: [{ delta: { content: 'Now I will read hello.txt.' }, finish_reason: 'stop' }],
              })}\n\n`
            );
            res.write('data: [DONE]\n\n');
            res.end();
            return;
          }
          if (reqIndex === 3) {
            res.write(
              `data: ${JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: 'call_read_resume',
                          type: 'function',
                          function: { name: 'read_file', arguments: '{"path":"hello.txt"}' },
                        },
                      ],
                    },
                    finish_reason: null,
                  },
                ],
              })}\n\n`
            );
            res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
            res.write('data: [DONE]\n\n');
            res.end();
            return;
          }
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    content: 'Read hello.txt and verified contents.',
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_done_resume',
                        type: 'function',
                        function: { name: 'task_complete', arguments: '{"status":"completed"}' },
                      },
                    ],
                  },
                  finish_reason: null,
                },
              ],
            })}\n\n`
          );
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        if (scenario === 'tool_fail_defers_task_complete') {
          if (reqIndex === 1) {
            res.write(
              `data: ${JSON.stringify({
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: 'call_read_missing',
                          type: 'function',
                          function: { name: 'read_file', arguments: '{"path":"missing.txt"}' },
                        },
                        {
                          index: 1,
                          id: 'call_done_premature',
                          type: 'function',
                          function: { name: 'task_complete', arguments: '{"status":"completed"}' },
                        },
                      ],
                    },
                    finish_reason: null,
                  },
                ],
              })}\n\n`
            );
            res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
            res.write('data: [DONE]\n\n');
            res.end();
            return;
          }
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_done_blocked',
                        type: 'function',
                        function: {
                          name: 'task_complete',
                          arguments: '{"status":"blocked","summary":"missing.txt does not exist."}',
                        },
                      },
                    ],
                  },
                  finish_reason: null,
                },
              ],
            })}\n\n`
          );
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        if (scenario === 'malformed_then_stop') {
          if (reqIndex === 1) {
            res.write(
              `data: ${JSON.stringify({
                choices: [{ delta: { content: 'Calling tool...' }, finish_reason: 'malformed_function_call' }],
              })}\n\n`
            );
            res.write('data: [DONE]\n\n');
            res.end();
            return;
          }
          res.write(
            `data: ${JSON.stringify({
              choices: [{ delta: { content: 'Recovered after malformed call.' }, finish_reason: 'stop' }],
            })}\n\n`
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        if (scenario === 'content_filter') {
          res.write(
            `data: ${JSON.stringify({
              choices: [{ delta: { content: 'Partial output' }, finish_reason: 'content_filter' }],
            })}\n\n`
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }

        // exhaust_length: always returns length with no tool calls
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: `Chunk ${reqIndex}` }, finish_reason: 'length' }],
          })}\n\n`
        );
        res.write('data: [DONE]\n\n');
        res.end();
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  const userDataDir = makeTempDir('engine-stop-data');
  const configDir = makeTempDir('engine-stop-cfg');
  const workspace = makeTempDir('engine-stop-ws');
  fs.writeFileSync(path.join(workspace, 'hello.txt'), 'hi', 'utf8');

  try {
    const configStore = new ConfigStore(userDataDir, { configDir, safeStorage: null });
    const cfg = configStore.load();
    cfg.activeSource = 'byok';
    cfg.activeProvider = 'custom';
    cfg.activeModel = 'test-model';
    cfg.providers.custom = {
      ...cfg.providers.custom,
      name: 'MockProvider',
      enabled: true,
      apiKey: 'sk-test',
      baseUrl: `http://127.0.0.1:${port}/v1`,
      defaultModel: 'test-model',
      models: ['test-model'],
    };
    configStore.save(cfg);

    const cloudClient = new OpenmiCloudClient(configStore);
    const sessionStore = new SessionStore(userDataDir, { secretBox: configStore.secretBox });
    const checkpoints = new CheckpointManager(userDataDir);
    const mcpManager = new McpManager();

    const runScenario = async (
      nextScenario: typeof scenario,
      sessionId: string
    ): Promise<{ completed: Extract<AgentEvent, { type: 'turn/completed' }>; events: AgentEvent[] }> => {
      scenario = nextScenario;
      reqIndex = 0;
      const emitted: AgentEvent[] = [];
      let resolveDone!: (ev: Extract<AgentEvent, { type: 'turn/completed' }>) => void;
      const donePromise = new Promise<Extract<AgentEvent, { type: 'turn/completed' }>>((r) => {
        resolveDone = r;
      });
      const engine = new OpenmiAgentEngine(
        configStore,
        cloudClient,
        sessionStore,
        checkpoints,
        mcpManager,
        (ev) => {
          emitted.push(ev);
          if (ev.type === 'turn/completed') resolveDone(ev);
        }
      );
      engine.openWorkspace(workspace, 'trusted');
      await engine.startTurn({ sessionId, prompt: 'Test prompt' });
      const completed = await donePromise;
      return { completed, events: emitted };
    };

    const { completed: stopEv } = await runScenario('tool_then_stop', 'ses_stop_1');
    assert.equal(stopEv.status, 'error');
    assert.equal(stopEv.stopInfo?.reason, 'no_tool_calls');
    assert.equal(stopEv.stopInfo?.rawFinishReason, 'stop');
    assert.equal(stopEv.stopInfo?.sawDone, true);
    assert.equal(stopEv.stopInfo?.steps, 4);
    assert.equal(stopEv.stopInfo?.toolCalls, 1);
    assert.equal(stopEv.stopInfo?.completionNudges, 2);
    assert.equal(stopEv.stopInfo?.provider, 'MockProvider');

    assert.match(
      TASK_COMPLETE_TOOL_NAME,
      /^mcp__[A-Za-z0-9_-]+__[A-Za-z0-9_-]+$/,
      'TASK_COMPLETE_TOOL_NAME must use mcp__<ns>__<tool> naming so Openmi Cloud /functions/v1/chat forwards it'
    );
    assert.ok(
      AGENT_TOOLS.some((t) => t.function.name === TASK_COMPLETE_TOOL_NAME),
      'AGENT_TOOLS must expose TASK_COMPLETE_TOOL_NAME'
    );

    const { completed: tcEv, events: tcEvents } = await runScenario('tool_then_task_complete', 'ses_stop_tc');
    assert.equal(tcEv.status, 'success');
    assert.equal(tcEv.stopInfo?.reason, 'completed');
    assert.equal(tcEv.stopInfo?.completionStatus, 'completed');
    assert.equal(tcEv.stopInfo?.steps, 2);
    assert.equal(tcEv.stopInfo?.toolCalls, 1);
    assert.ok(
      tcEvents.some((ev) => ev.type === 'item/delta' && ev.chunk === 'Checked workspace.'),
      'Expected task_complete summary to be emitted when no assistant text was streamed'
    );

    const { completed: resumeEv } = await runScenario('premature_stop_then_resume', 'ses_stop_resume');
    assert.equal(resumeEv.status, 'success');
    assert.equal(resumeEv.stopInfo?.reason, 'completed');
    assert.equal(resumeEv.stopInfo?.completionStatus, 'completed');
    assert.equal(resumeEv.stopInfo?.completionNudges, 1);
    assert.equal(resumeEv.stopInfo?.toolCalls, 2);
    assert.equal(resumeEv.stopInfo?.steps, 4);

    const { completed: deferredEv } = await runScenario('tool_fail_defers_task_complete', 'ses_stop_defer');
    assert.equal(deferredEv.status, 'success');
    assert.equal(deferredEv.stopInfo?.reason, 'completed');
    assert.equal(deferredEv.stopInfo?.completionStatus, 'blocked');
    assert.equal(deferredEv.stopInfo?.steps, 2);
    assert.equal(deferredEv.stopInfo?.toolCalls, 1);

    const { completed: malformedEv } = await runScenario('malformed_then_stop', 'ses_stop_2');
    assert.equal(malformedEv.status, 'success');
    assert.equal(malformedEv.stopInfo?.continuations, 1);
    assert.equal(malformedEv.stopInfo?.steps, 2);

    const { completed: filterEv } = await runScenario('content_filter', 'ses_stop_3');
    assert.equal(filterEv.status, 'error');
    assert.equal(filterEv.stopInfo?.reason, 'content_filter');
    assert.equal(filterEv.stopInfo?.finishReason, 'content_filter');

    const { completed: lengthEv } = await runScenario('exhaust_length', 'ses_stop_4');
    assert.equal(lengthEv.status, 'error');
    assert.equal(lengthEv.stopInfo?.reason, 'length_limit');
    assert.equal(lengthEv.stopInfo?.continuations, 12);
    assert.match(lengthEv.error ?? '', /12 automatic continuations/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(configDir, { recursive: true, force: true });
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test('LLM Streaming (BYOK): surfaces mid-stream SSE error details as interrupted', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Working...' }, finish_reason: null }] })}\n\n`);
        res.write(
          `data: ${JSON.stringify({
            error: { code: 'upstream_timeout', message: 'Upstream provider timed out mid-stream' },
          })}\n\n`
        );
        res.end();
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const userDataDir = makeTempDir('llm-sse-err-data');
  const configDir = makeTempDir('llm-sse-err-cfg');
  try {
    const configStore = new ConfigStore(userDataDir, { configDir, safeStorage: null });
    const cloudClient = new OpenmiCloudClient(configStore);
    const result = await streamLlmStep({
      source: 'byok',
      model: 'test-model',
      provider: {
        id: 'custom',
        name: 'MockOpenAI',
        enabled: true,
        apiKey: 'sk-test',
        baseUrl: `http://127.0.0.1:${port}/v1`,
        defaultModel: 'test-model',
        models: ['test-model'],
      },
      cloudClient,
      messages: [{ role: 'user', content: 'hi' }],
      includeTools: false,
      retryDelayUnitMs: 1,
      callbacks: {
        signal: new AbortController().signal,
        onThinkingDelta: () => {},
        onTextDelta: () => {},
      },
    });
    assert.equal(result.finishReason, 'interrupted');
    assert.match(result.stopDetail ?? '', /upstream_timeout/);
    assert.equal(result.providerLabel, 'MockOpenAI');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(configDir, { recursive: true, force: true });
  }
});

test('findReusableEmptySession: reuses active or existing empty session for workspace without spamming blank threads', () => {
  const now = new Date().toISOString();
  const sessions = [
    {
      sessionId: 'ses_used',
      title: 'Fix login bug',
      workspacePath: 'C:\\Projects\\App',
      createdAt: now,
      updatedAt: now,
      eventCount: 4,
      checkpointCount: 1,
    },
    {
      sessionId: 'ses_empty_a',
      title: 'Session · App',
      workspacePath: 'C:\\Projects\\App\\',
      createdAt: now,
      updatedAt: now,
      eventCount: 0,
      checkpointCount: 0,
    },
    {
      sessionId: 'ses_empty_other',
      title: 'Session · Other',
      workspacePath: 'C:\\Projects\\Other',
      createdAt: now,
      updatedAt: now,
      eventCount: 0,
      checkpointCount: 0,
    },
  ];

  // 1. Reuses currently active empty session (normalizing Windows slashes/casing)
  assert.equal(
    findReusableEmptySession({
      sessions,
      workspacePath: 'c:/projects/app',
      activeSessionId: 'ses_empty_a',
      activeSessionHasTurns: false,
      runningSessionId: null,
    })?.sessionId,
    'ses_empty_a'
  );

  // 2. When active session is used, still reuses an existing empty session for the same workspace
  assert.equal(
    findReusableEmptySession({
      sessions,
      workspacePath: 'C:\\Projects\\App',
      activeSessionId: 'ses_used',
      activeSessionHasTurns: true,
      runningSessionId: null,
    })?.sessionId,
    'ses_empty_a'
  );

  // 3. Never treats a running session or a session with in-memory turns as empty
  assert.equal(
    findReusableEmptySession({
      sessions,
      workspacePath: 'C:\\Projects\\App',
      activeSessionId: 'ses_empty_a',
      activeSessionHasTurns: true,
      runningSessionId: null,
    }),
    null
  );
  assert.equal(
    findReusableEmptySession({
      sessions,
      workspacePath: 'C:\\Projects\\App',
      activeSessionId: 'ses_empty_a',
      activeSessionHasTurns: false,
      runningSessionId: 'ses_empty_a',
    }),
    null
  );

  // 4. Does not reuse an empty session from a different workspace
  assert.equal(
    findReusableEmptySession({
      sessions,
      workspacePath: 'C:\\Projects\\BrandNew',
      activeSessionId: 'ses_empty_a',
      activeSessionHasTurns: false,
      runningSessionId: null,
    }),
    null
  );
});

test('Desktop error messages: strips CLI commands, hides prices, and directs billing/plan issues to openmi.space', () => {
  // 1. CLI login / upgrade / compact instructions are rewritten for Desktop
  const authErr = formatCloudError({
    status: 401,
    code: 'unauthorized',
    message: 'Your session expired. Run `openmi login` in your terminal to sign in again.',
  });
  assert.equal(authErr.includes('openmi login'), false);
  assert.equal(authErr.includes('terminal'), false);
  assert.equal(authErr.includes('Settings → Openmi Cloud'), true);

  const versionErr = formatCloudError({
    status: 426,
    code: 'version_outdated',
    message: 'Your Openmi CLI version is outdated. Run `openmi upgrade`.',
  });
  assert.equal(versionErr.includes('openmi upgrade'), false);
  assert.equal(versionErr.includes('Openmi CLI'), false);
  assert.equal(versionErr.includes('Openmi Desktop'), true);
  assert.equal(versionErr.includes('https://www.openmi.space/download'), true);

  const largeErr = formatCloudError({
    status: 413,
    code: 'payload_too_large',
    message: 'Request too large. Run /compact or remove large attachments.',
  });
  assert.equal(largeErr.includes('/compact'), false);
  assert.equal(largeErr.includes('new thread'), true);

  // 2. Pricing / currency figures are NEVER revealed; users are directed to openmi.space
  const creditErr = formatCloudError({
    status: 402,
    code: 'insufficient_credits',
    message: 'Out of credits! Top up starting at RM 10 or upgrade to Pro ($19.99/mo) at https://www.openmi.space/pay.',
  });
  assert.equal(/RM\s*\d|\$\d|MYR|USD|\/mo/i.test(creditErr), false);
  assert.equal(creditErr.includes('https://www.openmi.space'), true);

  const planErr = formatCloudError({
    status: 403,
    code: 'plan_required',
    message: 'This model requires Ultra plan (RM49/month). Upgrade now!',
  });
  assert.equal(/RM\s*\d|\$\d|49/i.test(planErr), false);
  assert.equal(planErr.includes('https://www.openmi.space'), true);

  const dailyErr = formatCloudError({
    status: 429,
    code: 'daily_limit_exceeded',
    message: 'Daily limit reached. Upgrade for RM19/mo at https://www.openmi.space/pay.',
  });
  assert.equal(/RM\s*\d|19\/mo/i.test(dailyErr), false);
  assert.equal(dailyErr.includes('https://www.openmi.space'), true);

  const sanitizedPricing = sanitizeDesktopErrorMessage(
    'Upgrade your plan for only RM 19.90/month or $5/mo! Run `openmi login` in your terminal.'
  );
  assert.equal(/RM\s*\d|\$\d|openmi login|terminal/i.test(sanitizedPricing), false);
  assert.equal(sanitizedPricing.includes('https://www.openmi.space'), true);

  // 3. Context length error remains detectable by compaction while clean for Desktop
  const ctxErr = formatCloudError({
    status: 400,
    code: 'context_length_exceeded',
    message: 'maximum context length exceeded. Run /compact.',
  });
  assert.equal(ctxErr.includes('/compact'), false);
  assert.equal(ctxErr.toLowerCase().includes('context length'), true);

  // 4. BYOK provider JSON errors are cleanly extracted
  const byokErr = formatProviderHttpError(
    'OpenAI',
    401,
    JSON.stringify({ error: { message: 'Incorrect API key provided', code: 'invalid_api_key' } })
  );
  assert.equal(byokErr.includes('{'), false);
  assert.equal(byokErr.includes('Settings → Local BYOK'), true);

  // 5. Renderer helper strips Electron IPC wrapper, CLI references, and prices
  const ipcWrapped = new Error(
    "Error invoking remote method 'cloud/signInEmail': Error: Openmi CLI error: Upgrade for RM25/mo or run `openmi login`."
  );
  const uiMsg = formatDesktopUiError(ipcWrapped, 'Fallback');
  assert.equal(uiMsg.includes('Error invoking remote method'), false);
  assert.equal(uiMsg.includes('Openmi CLI'), false);
  assert.equal(uiMsg.includes('openmi login'), false);
  assert.equal(/RM\s*\d/i.test(uiMsg), false);
  assert.equal(uiMsg.includes('https://www.openmi.space'), true);
});

test('filterSidebarSessions: hides empty threads until a prompt/event or active run exists', () => {
  const now = new Date().toISOString();
  const sessions = [
    {
      sessionId: 'ses_used',
      title: 'Implement auth',
      workspacePath: 'C:\\Projects\\App',
      createdAt: now,
      updatedAt: now,
      eventCount: 2,
      checkpointCount: 0,
    },
    {
      sessionId: 'ses_blank',
      title: 'Session · App',
      workspacePath: 'C:\\Projects\\App',
      createdAt: now,
      updatedAt: now,
      eventCount: 0,
      checkpointCount: 0,
    },
    {
      sessionId: 'ses_starting',
      title: 'First prompt',
      workspacePath: 'C:\\Projects\\App',
      createdAt: now,
      updatedAt: now,
      eventCount: 0,
      checkpointCount: 0,
    },
  ];

  assert.deepEqual(
    filterSidebarSessions(sessions, null).map((s) => s.sessionId),
    ['ses_used']
  );

  assert.deepEqual(
    filterSidebarSessions(sessions, 'ses_starting').map((s) => s.sessionId),
    ['ses_used', 'ses_starting']
  );
});

test('ConfigStore persists and normalizes reasoningEffort (auto, low, medium, high)', () => {
  const userDataDir = makeTempDir('cfg-effort-data');
  const configDir = makeTempDir('cfg-effort-dir');
  try {
    const store = new ConfigStore(userDataDir, { configDir, safeStorage: null });
    const initial = store.load();
    assert.equal(initial.reasoningEffort, 'auto');

    store.save({ ...initial, reasoningEffort: 'high' });
    assert.equal(store.load().reasoningEffort, 'high');

    store.save({ ...initial, reasoningEffort: 'medium' });
    assert.equal(store.load().reasoningEffort, 'medium');

    store.save({ ...initial, reasoningEffort: 'low' });
    assert.equal(store.load().reasoningEffort, 'low');

    // Invalid value in config.toml falls back to 'auto'
    const raw = fs
      .readFileSync(store.configPath, 'utf8')
      .replace('reasoning_effort = "low"', 'reasoning_effort = "invalid"');
    fs.writeFileSync(store.configPath, raw, 'utf8');
    assert.equal(store.load().reasoningEffort, 'auto');
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(configDir, { recursive: true, force: true });
  }
});

test('streamLlmStep sends reasoning_effort only when non-auto for cloud and OpenAI-compatible BYOK', async () => {
  const receivedBodies: Array<{ path: string; body: Record<string, unknown> }> = [];

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
    receivedBodies.push({ path: req.url ?? '', body });

    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (req.url?.includes('/functions/v1/chat')) {
      res.write(`data: ${JSON.stringify({ type: 'text_delta', text: 'ok' })}\n\n`);
      res.write(`data: ${JSON.stringify({ type: 'done', finish_reason: 'stop' })}\n\n`);
    } else {
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }],
        })}\n\n`
      );
      res.write('data: [DONE]\n\n');
    }
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const userDataDir = makeTempDir('llm-effort-data');
  const configDir = makeTempDir('llm-effort-cfg');
  try {
    const configStore = new ConfigStore(userDataDir, { configDir, safeStorage: null });
    configStore.saveCloudSession({
      accessToken: 'tok-test',
      refreshToken: 'ref-test',
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
    });
    const cloudClient = new OpenmiCloudClient(configStore);
    const noopCallbacks = {
      signal: new AbortController().signal,
      onThinkingDelta: () => {},
      onTextDelta: () => {},
    };

    // Cloud: auto omits reasoning_effort
    await streamLlmStep({
      source: 'cloud',
      model: 'cloud-model',
      cloudClient,
      cloudBaseUrl: `http://127.0.0.1:${port}`,
      messages: [{ role: 'user', content: 'hi' }],
      reasoningEffort: 'auto',
      includeTools: false,
      callbacks: noopCallbacks,
    });
    // Cloud: high includes reasoning_effort: "high"
    await streamLlmStep({
      source: 'cloud',
      model: 'cloud-model',
      cloudClient,
      cloudBaseUrl: `http://127.0.0.1:${port}`,
      messages: [{ role: 'user', content: 'hi' }],
      reasoningEffort: 'high',
      includeTools: false,
      callbacks: noopCallbacks,
    });
    // BYOK OpenAI-compatible: medium includes reasoning_effort: "medium"
    await streamLlmStep({
      source: 'byok',
      model: 'o4-mini',
      provider: {
        id: 'openai',
        name: 'MockOpenAI',
        enabled: true,
        apiKey: 'sk-test',
        baseUrl: `http://127.0.0.1:${port}/v1`,
        defaultModel: 'o4-mini',
        models: ['o4-mini'],
      },
      cloudClient,
      messages: [{ role: 'user', content: 'hi' }],
      reasoningEffort: 'medium',
      includeTools: false,
      callbacks: noopCallbacks,
    });

    assert.equal(receivedBodies.length, 3);
    assert.equal('reasoning_effort' in receivedBodies[0].body, false);
    assert.equal(receivedBodies[1].body.reasoning_effort, 'high');
    assert.equal(receivedBodies[2].body.reasoning_effort, 'medium');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(configDir, { recursive: true, force: true });
  }
});

test('LLM Streaming (persistentRetry): parses Retry-After, estimates queue position, retries past normal caps, and emits QueueWaitInfo', async () => {
  // Helper unit checks
  assert.equal(isRetryable429('rate_limit_exceeded', 'Free model busy, retry in 45s'), true);
  assert.equal(isRetryable429('insufficient_quota', 'Daily token limit reached'), false);
  assert.equal(isPermanentQuotaOrAuthError(402, 'insufficient_credits', 'Not enough credits'), true);
  assert.equal(parseRetryAfterSec(null, { retry_after: 75 }, ''), 75);
  assert.equal(parseRetryAfterSec(null, { error: { retry_after_ms: 4500 } }, ''), 5);
  assert.equal(parseRetryAfterSec(null, null, 'Rate limited. Please try again in 1m 30s.'), 90);
  assert.equal(parseRetryAfterSec(null, null, 'Please wait 45 seconds before retrying'), 45);
  assert.equal(computeRetryWaitSecs(1, 120, 20, true, true), 120);
  assert.equal(computeRetryWaitSecs(10, null, 20, true, true), 60);
  assert.equal(computeRetryWaitSecs(10, null, 15, false, true), 30);
  assert.equal(estimateQueuePosition(5, 20, 2), 4);
  assert.equal(estimateQueuePosition(2, 20, 5), 1);

  // Live persistentRetry test: exceed maxTransientRetries=2 with 429s + queue_handoff and still succeed
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openmi-persist-ud-'));
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openmi-persist-cfg-'));
  const configStore = new ConfigStore(userDataDir, configDir);
  const cloudClient = new OpenmiCloudClient(configStore);
  (cloudClient as unknown as { ensureValidSession: () => Promise<unknown> }).ensureValidSession = async () => ({
    accessToken: 'test-token',
    refreshToken: 'test-refresh',
    email: 'test@example.com',
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
  });

  let callNum = 0;
  const server = http.createServer((_req, res) => {
    callNum++;
    if (callNum <= 3) {
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '1' });
      res.end(JSON.stringify({ error: { code: 'rate_limit_exceeded', message: 'Free model busy' } }));
      return;
    }
    if (callNum === 4) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ type: 'queue_handoff', ticket_id: 'tk_99', position: 3, estimated_wait_sec: 12, retry_after: 1, tier: 'free' })}\n\n`);
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ type: 'text_delta', text: 'Recovered!' })}\n\n`);
    res.write(`data: ${JSON.stringify({ type: 'done', finish_reason: 'stop' })}\n\n`);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as { port: number };

  const seenQueueWaits: Array<QueueWaitInfo | null | undefined> = [];
  try {
    const res = await streamLlmStep({
      source: 'cloud',
      model: 'openmi-free',
      cloudClient,
      cloudBaseUrl: `http://127.0.0.1:${port}`,
      messages: [{ role: 'user', content: 'hello' }],
      includeTools: false,
      retryDelayUnitMs: 1,
      maxTransientRetries: 1,
      persistentRetry: true,
      callbacks: {
        onThinkingDelta: () => {},
        onTextDelta: () => {},
        onStatus: (_msg, qw) => {
          seenQueueWaits.push(qw);
        },
        signal: new AbortController().signal,
      },
    });

    assert.equal(res.text, 'Recovered!');
    assert.equal(callNum, 5);
    const nonNullWaits = seenQueueWaits.filter((q): q is QueueWaitInfo => Boolean(q));
    assert.ok(nonNullWaits.length >= 4);
    assert.equal(nonNullWaits[0].isEstimatedPosition, true);
    assert.ok(nonNullWaits[0].position >= 1);
    assert.ok(nonNullWaits.every((q) => q.reason === 'In queue'));
    const serverHandoffWait = nonNullWaits.find((q) => !q.isEstimatedPosition);
    assert.ok(serverHandoffWait);
    assert.equal(serverHandoffWait.position, 3);
    assert.equal(seenQueueWaits[seenQueueWaits.length - 1], null);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(configDir, { recursive: true, force: true });
  }
});




