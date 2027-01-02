import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { OpenmiCloudClient } from '../electron/cloud';
import { ConfigStore } from '../electron/config';
import { DesktopTelemetry } from '../electron/telemetry';

function makeTempDirs(): { root: string; userDataDir: string; configDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openmi-desktop-telemetry-'));
  const userDataDir = path.join(root, 'userdata');
  const configDir = path.join(root, 'dot-openmi');
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  return { root, userDataDir, configDir };
}

test('DesktopTelemetry: tracks Cloud vs BYOK vs Ollama, turn outcomes, quota_hit, and respects opt-out', async (t) => {
  const { root, userDataDir, configDir } = makeTempDirs();
  const originalFetch = globalThis.fetch;
  const sent: Array<{ url: string; body: Record<string, unknown> }> = [];

  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    sent.push({ url: String(url), body });
    return new Response(JSON.stringify({ ok: true }), { status: 202 });
  }) as typeof fetch;

  t.after(() => {
    globalThis.fetch = originalFetch;
    fs.rmSync(root, { recursive: true, force: true });
  });

  const configStore = new ConfigStore(userDataDir, { configDir, safeStorage: null });
  const initial = configStore.load();
  assert.equal(initial.telemetryEnabled, true);

  const cloudClient = new OpenmiCloudClient(configStore);
  const telemetry = new DesktopTelemetry(userDataDir, configStore, cloudClient);
  telemetry.updateCloudModels([
    { id: 'openmi-free', label: 'Openmi Free', displayName: 'Openmi Free', contextWindow: 128000 },
    { id: 'claude-sonnet', label: 'Claude Sonnet', displayName: 'Claude Sonnet', contextWindow: 200000, paidOnly: true },
    { id: 'opus-ultra', label: 'Opus Ultra', displayName: 'Opus Ultra', contextWindow: 200000, ultraOnly: true },
    {
      id: 'byok:or-1',
      label: 'Custom OR',
      displayName: 'Custom OR',
      contextWindow: 128000,
      isByok: true,
      providerName: 'OpenRouter',
    },
  ]);

  assert.deepEqual(telemetry.resolveModelMeta('cloud', 'openai', 'openmi-free'), {
    modelId: 'openmi-free',
    modelTier: 'free_pool',
    modelSource: 'cloud',
  });
  assert.deepEqual(telemetry.resolveModelMeta('cloud', 'openai', 'claude-sonnet'), {
    modelId: 'claude-sonnet',
    modelTier: 'paid',
    modelSource: 'cloud',
  });
  assert.deepEqual(telemetry.resolveModelMeta('cloud', 'openai', 'opus-ultra'), {
    modelId: 'opus-ultra',
    modelTier: 'ultra',
    modelSource: 'cloud',
  });
  assert.deepEqual(telemetry.resolveModelMeta('cloud', 'openai', 'byok:or-1'), {
    modelId: 'byok:or-1',
    modelTier: 'byok',
    modelSource: 'byok',
    byokProvider: 'openrouter',
  });
  assert.deepEqual(telemetry.resolveModelMeta('byok', 'anthropic', 'claude-sonnet-4-20250514'), {
    modelId: 'claude-sonnet-4-20250514',
    modelTier: 'byok',
    modelSource: 'byok',
    byokProvider: 'anthropic',
  });
  assert.deepEqual(telemetry.resolveModelMeta('byok', 'ollama', 'qwen2.5-coder:14b'), {
    modelId: 'qwen2.5-coder:14b',
    modelTier: 'local',
    modelSource: 'local',
    byokProvider: 'ollama',
  });

  // First turn: should emit first_message_sent + model_used + reasoning_high
  telemetry.trackTurnStarted({
    turnId: 'turn_1',
    source: 'byok',
    providerId: 'openai',
    model: 'gpt-4.1',
    reasoningEffort: 'high',
  });

  telemetry.sendHeartbeat();

  // Complete turn with starter quota exhausted error
  telemetry.handleAgentEvent({
    type: 'turn/completed',
    sessionId: 'sess_1',
    turnId: 'turn_1',
    status: 'error',
    error: 'Your free starter quota is exhausted.',
    stopInfo: {
      reason: 'error',
      steps: 3,
      toolCalls: 2,
      continuations: 0,
      emptyRetries: 0,
      tokensTotal: 4200,
    },
    timestamp: new Date().toISOString(),
  });

  // Second turn: must NOT re-emit first_message_sent
  telemetry.trackTurnStarted({
    turnId: 'turn_2',
    source: 'cloud',
    providerId: 'openai',
    model: 'claude-sonnet',
    reasoningEffort: 'auto',
  });

  await new Promise((r) => setTimeout(r, 20));

  const events = sent.map((item) => item.body.event);
  assert.equal(events.filter((e) => e === 'first_message_sent').length, 1);
  assert.equal(events.filter((e) => e === 'model_used').length, 2);
  assert.ok(events.includes('heartbeat'));
  assert.ok(events.includes('turn_completed'));
  assert.ok(events.includes('quota_hit'));

  const firstModelUsed = sent.find((item) => item.body.event === 'model_used');
  assert.equal(firstModelUsed?.body.platform, 'desktop');
  assert.equal(firstModelUsed?.body.model_source, 'byok');
  assert.equal(firstModelUsed?.body.byok_provider, 'openai');
  assert.equal(firstModelUsed?.body.is_streaming, true);

  const hb = sent.find((item) => item.body.event === 'heartbeat');
  assert.equal(hb?.body.is_streaming, true);
  assert.equal(hb?.body.model_source, 'byok');

  const turnDone = sent.find((item) => item.body.event === 'turn_completed');
  assert.equal(turnDone?.body.outcome, 'quota_hit');
  assert.equal(turnDone?.body.tokens_total, 4200);
  assert.equal(turnDone?.body.steps_count, 3);
  assert.equal(turnDone?.body.is_streaming, false);

  const quotaHit = sent.find((item) => item.body.event === 'quota_hit');
  assert.equal(quotaHit?.body.outcome, 'starter_exhausted');

  // Opt out -> persists to config.toml and blocks all further telemetry
  const countBeforeOptOut = sent.length;
  const savedOff = configStore.save({ ...initial, telemetryEnabled: false });
  assert.equal(savedOff.telemetryEnabled, false);
  assert.equal(configStore.load().telemetryEnabled, false);
  telemetry.syncConfigChange(initial, savedOff);
  telemetry.sendHeartbeat();
  telemetry.track('feature_used', { feature: 'computer_use' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(sent.length, countBeforeOptOut);
});
