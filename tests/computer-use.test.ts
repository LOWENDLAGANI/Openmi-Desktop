import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyActionSensitivity,
  COMPUTER_USE_MODELS,
  COMPUTER_USE_TOOL_NAMES,
  COMPUTER_USE_TOOLS,
  ComputerUseHarness,
  denormalizeCoords,
  fromCloudWireToolName,
  physicalBoundsToNormalized,
  physicalToLogicalCoords,
  pruneScreenshotHistory,
  resolveWinKeyCombo,
  routeComputerUseModel,
  toCloudWireToolName,
  toCloudWireTools,
  toPhysicalCoords,
  trimMessagesToTokenBudget,
  verifyElementBeforeClick,
  VK_LWIN,
  type ComputerUseActionEvent,
  type ComputerUseState,
  type CursorOverlayController,
  type ExecutionDriver,
  type NormalizedCoords,
  type ScreenCoords,
  type UiElementInfo,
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

test('Windows key mapping: maps win/meta/super to VK_LWIN with extended flag, supports combos, blocks Win+L & Ctrl+Alt+Del, rejects unknown keys', () => {
  // Win/Meta/Super alone
  for (const alias of ['win', 'meta', 'super', 'Win', 'SUPER']) {
    const res = resolveWinKeyCombo([alias]);
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.keys.length, 1);
      assert.equal(res.keys[0].vk, VK_LWIN);
      assert.equal(res.keys[0].extended, true);
    }
  }

  // Win+R and Win+D combos
  const winR = resolveWinKeyCombo(['win', 'r']);
  assert.equal(winR.ok, true);
  if (winR.ok) {
    assert.deepEqual(
      winR.keys.map((k) => ({ vk: k.vk, extended: k.extended })),
      [
        { vk: VK_LWIN, extended: true },
        { vk: 0x52, extended: false },
      ]
    );
  }

  const winD = resolveWinKeyCombo(['super', 'd']);
  assert.equal(winD.ok, true);
  if (winD.ok) {
    assert.deepEqual(
      winD.keys.map((k) => ({ vk: k.vk, extended: k.extended })),
      [
        { vk: VK_LWIN, extended: true },
        { vk: 0x44, extended: false },
      ]
    );
  }

  // Unknown keys return clear error instead of silently dropping
  const unknownSingle = resolveWinKeyCombo(['notarealkey']);
  assert.equal(unknownSingle.ok, false);
  if (!unknownSingle.ok) {
    assert.match(unknownSingle.error, /unknown key/i);
  }

  const unknownInCombo = resolveWinKeyCombo(['ctrl', 'mystery']);
  assert.equal(unknownInCombo.ok, false);
  if (!unknownInCombo.ok) {
    assert.match(unknownInCombo.error, /mystery/i);
  }

  // Blocked Win+L in any alias or order
  for (const combo of [
    ['win', 'l'],
    ['meta', 'L'],
    ['super', 'l'],
    ['l', 'win'],
  ]) {
    const blocked = resolveWinKeyCombo(combo);
    assert.equal(blocked.ok, false);
    if (!blocked.ok) {
      assert.match(blocked.error, /win\+l/i);
    }
  }

  // Blocked Ctrl+Alt+Del in any alias or order
  for (const combo of [
    ['ctrl', 'alt', 'del'],
    ['control', 'alt', 'delete'],
    ['alt', 'ctrl', 'delete'],
  ]) {
    const blocked = resolveWinKeyCombo(combo);
    assert.equal(blocked.ok, false);
    if (!blocked.ok) {
      assert.match(blocked.error, /ctrl\+alt\+del/i);
    }
  }
});

test('DPI coordinate conversion: toPhysicalCoords applies scaling exactly once and converts UIA physical bounds', () => {
  // 1920x1080 physical display at 125% scaling -> 1536x864 logical DIPs
  const bounds125 = { x: 0, y: 0, width: 1536, height: 864, scaleFactor: 1.25 };
  const mid = toPhysicalCoords({ x: 500, y: 500 }, bounds125);
  assert.equal(mid.logical.x, Math.round(0.5 * 1535));
  assert.equal(mid.logical.y, Math.round(0.5 * 863));
  assert.equal(mid.physical.x, Math.round(mid.logical.x * 1.25));
  assert.equal(mid.physical.y, Math.round(mid.logical.y * 1.25));
  // Verify not double-scaled (would be ~1200 instead of ~960)
  assert.ok(Math.abs(mid.physical.x - 960) <= 2);
  assert.ok(Math.abs(mid.physical.y - 540) <= 2);

  // 3840x2160 physical display at 200% scaling -> 1920x1080 logical DIPs
  const bounds200 = { x: 0, y: 0, width: 1920, height: 1080, scaleFactor: 2 };
  const corner = toPhysicalCoords({ x: 1000, y: 1000 }, bounds200);
  assert.equal(corner.logical.x, 1919);
  assert.equal(corner.logical.y, 1079);
  assert.equal(corner.physical.x, 3838);
  assert.equal(corner.physical.y, 2158);

  // Round-trip physical -> logical
  const back = physicalToLogicalCoords({ x: 1920, y: 1080 }, bounds200);
  assert.equal(back.x, 960);
  assert.equal(back.y, 540);

  // UIA physical rectangle -> normalized 0-1000
  const normBounds = physicalBoundsToNormalized(
    { x: 960, y: 540, width: 192, height: 108 },
    bounds125
  );
  assert.equal(normBounds.x, 500);
  assert.equal(normBounds.y, 500);
  assert.equal(normBounds.width, 100);
  assert.equal(normBounds.height, 100);
});

test('Stale element verification: clicks updated center when moved and rejects missing, renamed, disabled, or switched-window elements', () => {
  const expected: UiElementInfo = {
    id: 3,
    role: 'Button',
    name: 'Save',
    bounds: { x: 100, y: 100, width: 80, height: 40 },
    windowHandle: '1001',
    windowTitle: 'Notepad',
  };

  // Element still exists with same name & window, moved slightly -> returns NEW center
  const moved = verifyElementBeforeClick(expected, {
    exists: true,
    enabled: true,
    offscreen: false,
    name: 'Save',
    windowHandle: '1001',
    bounds: { x: 200, y: 300, width: 80, height: 40 },
  });
  assert.equal(moved.ok, true);
  if (moved.ok) {
    assert.deepEqual(moved.center, { x: 240, y: 320 });
  }

  // Missing snapshot entry
  const missing = verifyElementBeforeClick(null, { exists: true });
  assert.equal(missing.ok, false);

  // Element disappeared
  const gone = verifyElementBeforeClick(expected, { exists: false });
  assert.equal(gone.ok, false);
  if (!gone.ok) assert.match(gone.reason, /no longer exists/i);

  // Foreground window changed
  const wrongWindow = verifyElementBeforeClick(expected, {
    exists: true,
    enabled: true,
    offscreen: false,
    name: 'Save',
    windowHandle: '2002',
    bounds: expected.bounds,
  });
  assert.equal(wrongWindow.ok, false);
  if (!wrongWindow.ok) assert.match(wrongWindow.reason, /window changed/i);

  // Name changed
  const renamed = verifyElementBeforeClick(expected, {
    exists: true,
    enabled: true,
    offscreen: false,
    name: 'Delete',
    windowHandle: '1001',
    bounds: expected.bounds,
  });
  assert.equal(renamed.ok, false);
  if (!renamed.ok) assert.match(renamed.reason, /name changed/i);

  // Disabled
  const disabled = verifyElementBeforeClick(expected, {
    exists: true,
    enabled: false,
    offscreen: false,
    name: 'Save',
    windowHandle: '1001',
    bounds: expected.bounds,
  });
  assert.equal(disabled.ok, false);
});

test('click_element schema & Openmi Cloud wire name mapping', () => {
  assert.equal(COMPUTER_USE_TOOL_NAMES.has('click_element'), true);
  assert.ok(COMPUTER_USE_TOOLS.some((t) => t.function.name === 'click_element'));
  assert.equal(toCloudWireToolName('click_element'), 'mcp__cu__click_element');
  assert.equal(fromCloudWireToolName('mcp__cu__click_element'), 'click_element');
  const wire = toCloudWireTools(COMPUTER_USE_TOOLS);
  assert.ok(wire.some((t) => t.function.name === 'mcp__cu__click_element'));
});

test('Safety: real element sensitivity, unidentified click(x, y) auto approval, and parallel batch stop on foreground window change', async () => {
  // Real element name overrides benign model target_label
  const realSensitive = classifyActionSensitivity({
    action: 'click',
    args: { x: 500, y: 500, target_label: 'Next' },
    element: { name: 'Confirm Payment', role: 'Button' },
  });
  assert.equal(realSensitive.sensitive, true);

  // Password element is always sensitive
  const realPassword = classifyActionSensitivity({
    action: 'click_element',
    args: { id: 2 },
    element: { name: 'PIN', role: 'Edit', isPassword: true },
  });
  assert.equal(realPassword.sensitive, true);

  // Harness integration: unidentified click asks for approval in auto mode, and batch stops on window switch
  let activeHwnd = '1001';
  const executed: string[] = [];
  const approvals: Array<{ action: string; reason: string }> = [];

  const osDriver: ExecutionDriver = {
    name: 'MockOSDriver',
    kind: 'os',
    async getState(): Promise<ComputerUseState> {
      return {
        mode: 'screen',
        driver: 'os',
        timestamp: new Date().toISOString(),
        width: 1280,
        height: 720,
        title: activeHwnd === '1001' ? 'Editor' : 'Unexpected Dialog',
        windowHandle: activeHwnd,
        mimeType: 'image/jpeg',
        screenshotBase64: 'FAKE',
        uiElements: [
          {
            id: 1,
            role: 'Button',
            name: 'Open Dialog',
            bounds: { x: 100, y: 100, width: 80, height: 40 },
            windowHandle: activeHwnd,
          },
        ],
      };
    },
    resolveScreenCoords(c) {
      return denormalizeCoords(c, { x: 0, y: 0, width: 1280, height: 720 });
    },
    getUiElementById(id) {
      if (id === 1) {
        return {
          id: 1,
          role: 'Button',
          name: 'Open Dialog',
          bounds: { x: 100, y: 100, width: 80, height: 40 },
          windowHandle: '1001',
        };
      }
      return null;
    },
    async getElementAtPoint(coords) {
      // (300, 300) cannot be identified; (140, 120) is safe
      if (coords.x === 300 && coords.y === 300) return null;
      return {
        id: 0,
        role: 'Button',
        name: 'Search',
        bounds: { x: 100, y: 100, width: 80, height: 40 },
      };
    },
    async getForegroundWindowHandle() {
      return activeHwnd;
    },
    async clickElement(opts) {
      executed.push(`click_element:${opts.id}`);
      // Simulate clicking element #1 opening a new foreground window mid-batch
      activeHwnd = '2002';
      return { ok: true, summary: `Clicked element #${opts.id}` };
    },
    async click(opts) {
      executed.push(`click:${opts.x},${opts.y}`);
      return { ok: true, summary: `Clicked (${opts.x}, ${opts.y})` };
    },
    async typeText(text) {
      executed.push(`type:${text}`);
      return { ok: true, summary: `Typed ${text}` };
    },
    async pressKey(keys) {
      executed.push(`key:${keys.join('+')}`);
      return { ok: true, summary: `Pressed ${keys.join('+')}` };
    },
    async scroll() {
      return { ok: true, summary: 'Scrolled' };
    },
    async releaseAllInputs() {},
    async dispose() {},
  };

  const { overlay } = createMockOverlay();
  const harness = new ComputerUseHarness();
  const controller = new AbortController();
  let step = 0;

  const res = await harness.run({
    goal: 'Test unidentified click approval and batch window switch stop',
    driver: osDriver,
    overlay,
    config: { approvalMode: 'auto', verifyDelayMs: 5, maxSteps: 5 },
    signal: controller.signal,
    requestApproval: async (req) => {
      approvals.push({ action: req.action, reason: req.reason });
      return 'approve';
    },
    llmCaller: async (): Promise<StreamTurnResult> => {
      step++;
      if (step === 1) {
        // Click at unidentified point (300, 300) -> MUST ask approval in auto mode
        return {
          text: '',
          thinking: '',
          finishReason: 'tool_calls',
          hadThinking: false,
          toolCalls: [
            { id: 'u1', name: 'click', arguments: { x: 300, y: 300, target_label: 'Blank area' } },
          ],
        };
      }
      if (step === 2) {
        // Parallel batch: click_element #1 switches activeHwnd to 2002 -> type_text MUST be stopped!
        return {
          text: '',
          thinking: '',
          finishReason: 'tool_calls',
          hadThinking: false,
          toolCalls: [
            { id: 'b1', name: 'click_element', arguments: { id: 1 } },
            { id: 'b2', name: 'type_text', arguments: { text: 'should not type into wrong window' } },
          ],
        };
      }
      return {
        text: '',
        thinking: '',
        finishReason: 'tool_calls',
        hadThinking: false,
        toolCalls: [
          { id: 'd1', name: 'computer_use_done', arguments: { summary: 'Done', status: 'completed' } },
        ],
      };
    },
  });

  assert.equal(res.ok, true);
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].action, 'click');
  assert.match(approvals[0].reason, /unidentified/i);
  assert.deepEqual(executed, ['click:300,300', 'click_element:1']);
  assert.ok(res.events.some((e) => e.action === 'type_text' && e.status === 'aborted'));
});
