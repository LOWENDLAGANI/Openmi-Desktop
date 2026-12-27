import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CheckpointManager } from '../electron/agent/checkpoints';
import { reconstructMessagesFromSession } from '../electron/agent/engine';
import { PathGuard } from '../electron/agent/pathGuard';
import type { AgentEvent, SessionRecord } from '../electron/agent/types';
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
