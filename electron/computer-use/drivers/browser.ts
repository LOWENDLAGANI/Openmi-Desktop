import type { Browser, BrowserContext, Page } from 'playwright-core';
import { clampNormalized, denormalizeCoords } from '../tools';
import type {
  ClickOptions,
  ComputerUseState,
  ComputerUseStateMode,
  DriverActionResult,
  ExecutionDriver,
  NormalizedCoords,
  ScreenCoords,
  ScrollOptions,
} from '../types';

export interface BrowserDriverOptions {
  /** Optional Chrome DevTools Protocol HTTP endpoint, e.g. http://127.0.0.1:9222 */
  cdpEndpoint?: string;
  /** Optional initial URL to open when launching a fresh browser page */
  initialUrl?: string;
  /** Run browser headless (default: false so user can watch and supervise) */
  headless?: boolean;
  /** Viewport dimensions (default 1280x720 for clean 0-1000 scaling) */
  viewport?: { width: number; height: number };
}

const DEFAULT_VIEWPORT = { width: 1280, height: 720 };
const MAX_DOM_TREE_CHARS = 24_000;

const KEY_ALIASES: Record<string, string> = {
  ctrl: 'Control',
  control: 'Control',
  cmd: 'Meta',
  command: 'Meta',
  meta: 'Meta',
  win: 'Meta',
  super: 'Meta',
  alt: 'Alt',
  option: 'Alt',
  shift: 'Shift',
  enter: 'Enter',
  return: 'Enter',
  tab: 'Tab',
  esc: 'Escape',
  escape: 'Escape',
  space: 'Space',
  backspace: 'Backspace',
  delete: 'Delete',
  del: 'Delete',
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
};

function normalizePlaywrightKey(key: string): string {
  const trimmed = key.trim();
  const mapped = KEY_ALIASES[trimmed.toLowerCase()];
  if (mapped) return mapped;
  if (trimmed.length === 1) return trimmed;
  return trimmed;
}

/**
 * Layer 4a: BrowserDriver using playwright-core over CDP or system Chrome/Edge.
 * Inspects simplified accessibility/DOM trees and fills/clicks forms directly without guessing pixels.
 */
export class BrowserDriver implements ExecutionDriver {
  readonly name = 'BrowserDriver (Playwright/CDP)';
  readonly kind = 'browser' as const;

  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private connectedOverCdp = false;
  private readonly heldKeys = new Set<string>();
  private readonly viewport: { width: number; height: number };

  constructor(private readonly options: BrowserDriverOptions = {}) {
    this.viewport = options.viewport ?? DEFAULT_VIEWPORT;
  }

  private async ensurePage(): Promise<Page> {
    if (this.page && !this.page.isClosed()) {
      return this.page;
    }

    const pw = await import('playwright-core');
    const cdp = this.options.cdpEndpoint?.trim();

    if (!this.browser || !this.browser.isConnected()) {
      if (cdp) {
        this.browser = await pw.chromium.connectOverCDP(cdp);
        this.connectedOverCdp = true;
      } else {
        this.browser = await this.launchSystemBrowser(pw.chromium);
        this.connectedOverCdp = false;
      }
    }

    const existingContexts = this.browser.contexts();
    this.context =
      existingContexts[0] ??
      (await this.browser.newContext({
        viewport: this.viewport,
      }));

    const existingPages = this.context.pages().filter((p) => !p.isClosed());
    this.page = existingPages[0] ?? (await this.context.newPage());

    if (!this.connectedOverCdp) {
      await this.page.setViewportSize(this.viewport).catch(() => {});
    }

    if (this.options.initialUrl && this.page.url() === 'about:blank') {
      await this.page.goto(this.options.initialUrl, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    }

    return this.page;
  }

  private async launchSystemBrowser(chromium: typeof import('playwright-core').chromium): Promise<Browser> {
    const headless = this.options.headless ?? false;
    const channels: Array<'chrome' | 'msedge' | undefined> =
      process.platform === 'win32'
        ? ['msedge', 'chrome', undefined]
        : ['chrome', 'msedge', undefined];

    let lastErr: unknown;
    for (const channel of channels) {
      try {
        return await chromium.launch({
          headless,
          ...(channel ? { channel } : {}),
          args: [
            `--window-size=${this.viewport.width},${this.viewport.height}`,
            '--disable-blink-features=AutomationControlled',
          ],
        });
      } catch (err) {
        lastErr = err;
      }
    }
    throw new Error(
      `Failed to launch system Chrome/Edge via playwright-core. Configure a CDP endpoint (e.g. http://127.0.0.1:9222) or install Chrome/Edge. Detail: ${
        lastErr instanceof Error ? lastErr.message : String(lastErr)
      }`
    );
  }

  async navigate(url: string): Promise<DriverActionResult> {
    const page = await this.ensurePage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25_000 });
    return {
      ok: true,
      summary: `Navigated to ${page.url()}`,
    };
  }

  async getState(mode: ComputerUseStateMode): Promise<ComputerUseState> {
    const page = await this.ensurePage();
    const url = page.url();
    const title = await page.title().catch(() => '');
    const vp = page.viewportSize() ?? this.viewport;

    if (mode === 'dom') {
      const domTree = await this.captureSimplifiedDom(page);
      return {
        mode: 'dom',
        driver: 'browser',
        timestamp: new Date().toISOString(),
        url,
        title,
        width: vp.width,
        height: vp.height,
        domTree,
      };
    }

    const buf = await page.screenshot({
      type: 'jpeg',
      quality: 72,
      fullPage: false,
    });

    return {
      mode: 'screen',
      driver: 'browser',
      timestamp: new Date().toISOString(),
      url,
      title,
      width: vp.width,
      height: vp.height,
      mimeType: 'image/jpeg',
      screenshotBase64: buf.toString('base64'),
    };
  }

  private async captureSimplifiedDom(page: Page): Promise<string> {
    const domSnapshotScript = `(() => {
      const interactiveSelector = [
        'a[href]',
        'button',
        'input',
        'textarea',
        'select',
        '[role="button"]',
        '[role="link"]',
        '[role="textbox"]',
        '[role="checkbox"]',
        '[role="radio"]',
        '[role="combobox"]',
        '[role="menuitem"]',
        '[role="tab"]',
        '[contenteditable="true"]',
      ].join(',');

      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 720;

      const buildSelector = (el) => {
        if (el.id) return '#' + CSS.escape(el.id);
        const testId = el.getAttribute('data-testid');
        if (testId) return '[data-testid="' + testId.replace(/"/g, '\\\\"') + '"]';
        const name = el.getAttribute('name');
        if (name) return el.tagName.toLowerCase() + '[name="' + name.replace(/"/g, '\\\\"') + '"]';
        const aria = el.getAttribute('aria-label');
        if (aria) return el.tagName.toLowerCase() + '[aria-label="' + aria.replace(/"/g, '\\\\"') + '"]';
        const placeholder = el.getAttribute('placeholder');
        if (placeholder) {
          return el.tagName.toLowerCase() + '[placeholder="' + placeholder.replace(/"/g, '\\\\"') + '"]';
        }
        const tag = el.tagName.toLowerCase();
        const siblings = Array.from((el.parentElement && el.parentElement.children) || []).filter(
          (c) => c.tagName === el.tagName
        );
        const idx = siblings.indexOf(el) + 1;
        return siblings.length > 1 ? tag + ':nth-of-type(' + idx + ')' : tag;
      };

      const nodes = Array.from(document.querySelectorAll(interactiveSelector));
      const lines = [];
      lines.push('URL: ' + location.href);
      lines.push('Title: ' + document.title);
      lines.push('--- Interactive Elements ---');

      let count = 0;
      for (const el of nodes) {
        if (count >= 160) break;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        const style = window.getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') continue;

        const cx = Math.round(((rect.left + rect.width / 2) / vw) * 1000);
        const cy = Math.round(((rect.top + rect.height / 2) / vh) * 1000);
        const tag = el.tagName.toLowerCase();
        const role = el.getAttribute('role') || tag;
        const type = el.getAttribute('type') || '';
        const text = (
          el.getAttribute('aria-label') ||
          el.placeholder ||
          el.textContent ||
          ''
        )
          .replace(/\\s+/g, ' ')
          .trim()
          .slice(0, 80);
        const rawVal =
          tag === 'input' || tag === 'textarea' || tag === 'select'
            ? type === 'password'
              ? '***'
              : (el.value || '').slice(0, 60)
            : '';
        const sel = buildSelector(el);
        const parts = [
          '[' + role + (type ? ':' + type : '') + ']',
          text ? '"' + text + '"' : '',
          rawVal ? 'val="' + rawVal + '"' : '',
          'sel=' + sel,
          'pos=(' + Math.max(0, Math.min(1000, cx)) + ',' + Math.max(0, Math.min(1000, cy)) + ')',
        ].filter(Boolean);
        lines.push(parts.join(' '));
        count++;
      }

      const bodyText = ((document.body && document.body.innerText) || '')
        .replace(/\\n{3,}/g, '\\n\\n')
        .trim()
        .slice(0, 4000);
      if (bodyText) {
        lines.push('--- Visible Text Excerpt ---');
        lines.push(bodyText);
      }

      return lines.join('\\n');
    })()`;

    const snapshot = await page.evaluate<string>(domSnapshotScript);

    return snapshot.length > MAX_DOM_TREE_CHARS
      ? `${snapshot.slice(0, MAX_DOM_TREE_CHARS)}\n...[DOM tree truncated]`
      : snapshot;
  }

  resolveScreenCoords(coords: NormalizedCoords): ScreenCoords | null {
    const vp = this.page?.viewportSize() ?? this.viewport;
    return denormalizeCoords(coords, { x: 0, y: 0, width: vp.width, height: vp.height });
  }

  async click(options: ClickOptions): Promise<DriverActionResult> {
    const page = await this.ensurePage();
    const vp = page.viewportSize() ?? this.viewport;
    const pt = denormalizeCoords(
      { x: clampNormalized(options.x), y: clampNormalized(options.y) },
      { x: 0, y: 0, width: vp.width, height: vp.height }
    );
    const button = options.button === 'right' ? 'right' : 'left';

    if (options.double) {
      await page.mouse.dblclick(pt.x, pt.y, { button });
    } else {
      await page.mouse.click(pt.x, pt.y, { button });
    }

    return {
      ok: true,
      summary: `${options.double ? 'Double-clicked' : button === 'right' ? 'Right-clicked' : 'Clicked'} (${options.x}, ${options.y})`,
      screenCoords: pt,
    };
  }

  async typeText(text: string): Promise<DriverActionResult> {
    const page = await this.ensurePage();
    // Use insertText for long/multiline/non-ASCII strings to prevent dropped keystrokes
    if (text.length > 24 || /[\n\r\t]|[^\x20-\x7E]/.test(text)) {
      await page.keyboard.insertText(text);
    } else {
      await page.keyboard.type(text, { delay: 18 });
    }
    return {
      ok: true,
      summary: `Typed ${text.length} character${text.length === 1 ? '' : 's'}`,
    };
  }

  async pressKey(keys: string[]): Promise<DriverActionResult> {
    const page = await this.ensurePage();
    const normalized = keys.map(normalizePlaywrightKey).filter(Boolean);
    if (normalized.length === 0) {
      return { ok: false, summary: 'No keys specified' };
    }
    const combo = normalized.join('+');
    await page.keyboard.press(combo);
    return {
      ok: true,
      summary: `Pressed ${combo}`,
    };
  }

  async scroll(options: ScrollOptions): Promise<DriverActionResult> {
    const page = await this.ensurePage();
    const vp = page.viewportSize() ?? this.viewport;
    const pt = denormalizeCoords(
      { x: clampNormalized(options.x), y: clampNormalized(options.y) },
      { x: 0, y: 0, width: vp.width, height: vp.height }
    );
    const amount = Math.max(1, Math.min(20, Number(options.amount) || 3));
    const pixels = amount * 120;
    const deltaX =
      options.direction === 'left' ? -pixels : options.direction === 'right' ? pixels : 0;
    const deltaY =
      options.direction === 'up' ? -pixels : options.direction === 'down' ? pixels : 0;

    await page.mouse.move(pt.x, pt.y);
    await page.mouse.wheel(deltaX, deltaY);

    return {
      ok: true,
      summary: `Scrolled ${options.direction} (${amount}) at (${options.x}, ${options.y})`,
      screenCoords: pt,
    };
  }

  async fillDomElement(selector: string, value: string): Promise<DriverActionResult> {
    const page = await this.ensurePage();
    const locator = page.locator(selector).first();
    await locator.waitFor({ state: 'visible', timeout: 8_000 });
    await locator.fill(value, { timeout: 8_000 });
    return {
      ok: true,
      summary: `Filled DOM element ${selector}`,
    };
  }

  async clickDomElement(selector: string): Promise<DriverActionResult> {
    const page = await this.ensurePage();
    const locator = page.locator(selector).first();
    await locator.waitFor({ state: 'visible', timeout: 8_000 });
    await locator.click({ timeout: 8_000 });
    return {
      ok: true,
      summary: `Clicked DOM element ${selector}`,
    };
  }

  async releaseAllInputs(): Promise<void> {
    if (!this.page || this.page.isClosed()) return;
    const keysToRelease = Array.from(
      new Set([...this.heldKeys, 'Control', 'Shift', 'Alt', 'Meta'])
    );
    for (const key of keysToRelease) {
      await this.page.keyboard.up(key).catch(() => {});
    }
    await this.page.mouse.up({ button: 'left' }).catch(() => {});
    await this.page.mouse.up({ button: 'right' }).catch(() => {});
    this.heldKeys.clear();
  }

  async dispose(): Promise<void> {
    await this.releaseAllInputs().catch(() => {});
    if (this.browser) {
      if (this.connectedOverCdp) {
        // Do not close the user's external CDP browser; only disconnect
        await this.browser.close().catch(() => {});
      } else {
        await this.browser.close().catch(() => {});
      }
    }
    this.browser = null;
    this.context = null;
    this.page = null;
    this.connectedOverCdp = false;
  }
}
