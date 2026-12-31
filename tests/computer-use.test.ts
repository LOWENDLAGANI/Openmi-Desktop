import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyActionSensitivity,
  COMPUTER_USE_MODELS,
  ComputerUseHarness,
  denormalizeCoords,
  pruneScreenshotHistory,
  routeComputerUseModel,
  trimMessagesToTokenBudget,
  type ComputerUseActionEvent,
  type ComputerUseState,
  type CursorOverlayController,
  type ExecutionDriver,
  type NormalizedCoords,
  type ScreenCoords,
} from '../electron/computer-use';
import type { MultimodalLlmMessage, StreamTurnResult } from '../electron/agent/llm';

function createMockDriver(kind: 'os' | 'browser' = 'os'): {
  driver: ExecutionDriver;
  log: string[];
  released: () => boolean;
} {
  const log: string[] = [];
  let inputsReleased = false;
  let captureCount = 0;

  const driver: ExecutionDriver = {
    name: `MockDriver(${kind})`,
    kind,
    async getState(mode): Promise<ComputerUseState> {
      captureCount++;
      log.push(`getState:${mode}#${captureCount}`);
      return {
        mode,
        driver: kind,
        timestamp: new Date().toISOString(),
        width: 1280,
        height: 720,
        url: kind === 'browser' ? 'https://example.com/form' : undefined,
        title: kind === 'browser' ? 'Example Form' : 'Desktop',
        ...(mode === 'screen'
          ? { mimeType: 'image/jpeg', screenshotBase64: `FAKE_IMG_${captureCount}` }
          : { domTree: '[textbox] "Email" sel=#email pos=(500,300)\n[button] "Submit" sel=#submit pos=(500,820)' }),
      };
    },
    resolveScreenCoords(coords: NormalizedCoords): ScreenCoords {
      return denormalizeCoords(coords, { x: 0, y: 0, width: 1920, height: 1080 });
    },
    async click(opts) {
      log.push(`click:${opts.x},${opts.y},${opts.button ?? 'left'},${Boolean(opts.double)}`);
      return { ok: true, summary: `Clicked (${opts.x}, ${opts.y})` };
    },
    async typeText(text) {
      log.push(`type:${text}`);
      return { ok: true, summary: `Typed ${text}` };
    },
    async pressKey(keys) {
      log.push(`key:${keys.join('+')}`);
      return { ok: true, summary: `Pressed ${keys.join('+')}` };
    },
    async scroll(opts) {
      log.push(`scroll:${opts.direction}:${opts.amount}@${opts.x},${opts.y}`);
      return { ok: true, summary: `Scrolled ${opts.direction}` };
    },
    async fillDomElement(selector, value) {
      log.push(`fillDom:${selector}=${value}`);
      return { ok: true, summary: `Filled ${selector}` };
    },
    async clickDomElement(selector) {
      log.push(`clickDom:${selector}`);
      return { ok: true, summary: `Clicked ${selector}` };
    },
    async releaseAllInputs() {
      inputsReleased = true;
      log.push('releaseAllInputs');
    },
    async dispose() {
      log.push('dispose');
    },
  };

  return { driver, log, released: () => inputsReleased };
}

function createMockOverlay(): { overlay: CursorOverlayController; calls: string[] } {
  const calls: string[] = [];
  const overlay: CursorOverlayController = {
    async glideTo(coords, label) {
      calls.push(`glide:${coords.x},${coords.y}:${label}`);
    },
    async pulseClick(coords, label) {
      calls.push(`pulse:${coords.x},${coords.y}:${label}`);
    },
    async showApprovalTarget(coords, label) {
      calls.push(`approval:${coords ? `${coords.x},${coords.y}` : 'none'}:${label}`);
    },
    async hide() {
      calls.push('hide');
    },
    dispose() {
      calls.push('dispose');
    },
  };
  return { overlay, calls };
}

test('ModelRouter locks routing to the three designated Computer-Use models', () => {
  const desktop = routeComputerUseModel({
    driver: 'os',
    stateMode: 'screen',
    hasScreenshot: true,
  });
  assert.equal(desktop.model, COMPUTER_USE_MODELS.DESKTOP_VISION);
  assert.equal(desktop.model, 'DeepSeek-V4.1-Flash-1214');
  assert.equal(desktop.parallelToolCalls, true);

  const fastBrowser = routeComputerUseModel({
    driver: 'browser',
    stateMode: 'dom',
    hasScreenshot: false,
    isStructuredDomTask: false,
  });
  assert.equal(fastBrowser.model, COMPUTER_USE_MODELS.FAST_BROWSER);
  assert.equal(fastBrowser.model, 'claude-haiku-5-5');
  assert.equal(fastBrowser.reasoningEffort, 'low');
  assert.ok(fastBrowser.maxContextTokens < 100_000);

  const budgetDom = routeComputerUseModel({
    driver: 'browser',
    stateMode: 'dom',
    hasScreenshot: false,
    isStructuredDomTask: true,
  });
  assert.equal(budgetDom.model, COMPUTER_USE_MODELS.BUDGET_DOM);
  assert.equal(budgetDom.model, 'gpt-6-luna');
});

test('Coordinate denormalization and sensitive action classification', () => {
  const pt = denormalizeCoords({ x: 500, y: 500 }, { x: 100, y: 50, width: 1920, height: 1080 });
  assert.equal(pt.x, 100 + Math.round(0.5 * 1919));
  assert.equal(pt.y, 50 + Math.round(0.5 * 1079));

  const safeClick = classifyActionSensitivity({
    action: 'click',
    args: { x: 200, y: 300, target_label: 'Search bar' },
  });
  assert.equal(safeClick.sensitive, false);

  const submitClick = classifyActionSensitivity({
    action: 'click',
    args: { x: 500, y: 820, target_label: 'Submit order' },
  });
  assert.equal(submitClick.sensitive, true);

  const passwordFill = classifyActionSensitivity({
    action: 'fill_dom_element',
    args: { selector: 'input[type="password"]', value: 'secret' },
  });
  assert.equal(passwordFill.sensitive, true);

  const checkoutPage = classifyActionSensitivity({
    action: 'click',
    args: { x: 500, y: 500, target_label: 'Continue' },
    contextUrl: 'https://shop.example.com/checkout/payment',
  });
  assert.equal(checkoutPage.sensitive, true);
});

test('pruneScreenshotHistory retains only the latest 1-2 screenshots and summarizes omitted ones', () => {
  const msgs: MultimodalLlmMessage[] = [
    { role: 'system', content: 'sys' },
    {
      role: 'user',
      content: [
        { type: 'text', text: 'obs 1' },
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,IMG1' } },
      ],
    },
    {
      role: 'user',
      content: [
        { type: 'text', text: 'obs 2' },
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,IMG2' } },
      ],
    },
    {
      role: 'user',
      content: [
        { type: 'text', text: 'obs 3' },
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,IMG3' } },
      ],
    },
  ];

  const meta = new Map<number, string>([[1, 'clicked Submit at (500, 820)']]);
  const pruned = pruneScreenshotHistory(msgs, 2, meta);

  const firstParts = pruned[1].content;
  assert.ok(Array.isArray(firstParts));
  assert.equal(firstParts.some((p) => p.type === 'image_url'), false);
  assert.ok(
    firstParts.some(
      (p) => p.type === 'text' && p.text.includes('[Previous screenshot omitted: clicked Submit at (500, 820)]')
    )
  );

  // Latest two screenshots remain intact
  assert.ok(Array.isArray(pruned[2].content) && pruned[2].content.some((p) => p.type === 'image_url'));
  assert.ok(Array.isArray(pruned[3].content) && pruned[3].content.some((p) => p.type === 'image_url'));

  // Token trimmer preserves system + initial goal
  const trimmed = trimMessagesToTokenBudget(pruned, 50);
  assert.equal(trimmed[0].role, 'system');
});

test('ComputerUseHarness executes auto mode autonomously with cursor glide, pauses on sensitive action, and verifies state', async () => {
  const { driver, log, released } = createMockDriver('os');
  const { overlay, calls: overlayCalls } = createMockOverlay();
  const events: ComputerUseActionEvent[] = [];
  const approvals: string[] = [];

  let step = 0;
  const harness = new ComputerUseHarness();
  const controller = new AbortController();

  const res = await harness.run({
    goal: 'Type query and submit',
    driver,
    overlay,
    config: { approvalMode: 'auto', verifyDelayMs: 5, maxSteps: 5 },
    signal: controller.signal,
    onActionEvent: (ev) => events.push(ev),
    requestApproval: async (req) => {
      approvals.push(req.target);
      return 'approve';
    },
    llmCaller: async (): Promise<StreamTurnResult> => {
      step++;
      if (step === 1) {
        // Safe parallel batch: click -> type -> tab (no approval pause in auto mode)
        return {
          text: '',
          thinking: '',
          finishReason: 'tool_calls',
          hadThinking: false,
          toolCalls: [
            { id: 'c1', name: 'click', arguments: { x: 400, y: 200, target_label: 'Search input' } },
            { id: 'c2', name: 'type_text', arguments: { text: 'openmi', target_label: 'Search input' } },
            { id: 'c3', name: 'press_key', arguments: { keys: ['tab'] } },
          ],
        };
      }
      if (step === 2) {
        // Sensitive click: MUST pause for user approval even in auto mode
        return {
          text: '',
          thinking: '',
          finishReason: 'tool_calls',
          hadThinking: false,
          toolCalls: [
            { id: 'c4', name: 'click', arguments: { x: 500, y: 820, target_label: 'Submit payment' } },
          ],
        };
      }
      return {
        text: '',
        thinking: '',
        finishReason: 'tool_calls',
        hadThinking: false,
        toolCalls: [
          { id: 'c5', name: 'computer_use_done', arguments: { summary: 'Submitted form', status: 'completed' } },
        ],
      };
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.status, 'completed');
  assert.equal(res.model, COMPUTER_USE_MODELS.DESKTOP_VISION);
  assert.equal(res.actionsExecuted, 4);

  // Only the sensitive action triggered an approval prompt
  assert.equal(approvals.length, 1);
  assert.ok(approvals[0].includes('Submit payment'));

  // Cursor glided and pulsed before clicks, and hid on completion
  assert.ok(overlayCalls.some((c) => c.startsWith('glide:')));
  assert.ok(overlayCalls.some((c) => c.startsWith('pulse:')));
  assert.ok(overlayCalls.some((c) => c.startsWith('approval:')));
  assert.ok(overlayCalls.includes('hide'));

  // Initial capture + verification capture after batch 1 + verification capture after batch 2 = 3 captures
  assert.equal(log.filter((entry) => entry.startsWith('getState:')).length, 3);
  assert.equal(released(), true);
  assert.ok(events.some((e) => e.action === 'click' && e.status === 'done'));
});

test('ComputerUseHarness emergency stop aborts immediately and releases inputs', async () => {
  const { driver, released } = createMockDriver('os');
  const { overlay, calls: overlayCalls } = createMockOverlay();
  const harness = new ComputerUseHarness();
  const controller = new AbortController();

  const res = await harness.run({
    goal: 'Infinite task',
    driver,
    overlay,
    config: { approvalMode: 'full-auto', verifyDelayMs: 5, maxSteps: 10 },
    signal: controller.signal,
    requestApproval: async () => 'approve',
    llmCaller: async () => {
      await harness.emergencyStop();
      return {
        text: '',
        thinking: '',
        finishReason: 'tool_calls',
        hadThinking: false,
        toolCalls: [{ id: 'c1', name: 'click', arguments: { x: 100, y: 100 } }],
      };
    },
  });

  assert.equal(res.status, 'aborted');
  assert.equal(released(), true);
  assert.ok(overlayCalls.includes('hide'));
});
