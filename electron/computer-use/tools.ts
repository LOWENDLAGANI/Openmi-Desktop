import type { ToolDefinition } from '../agent/tools';
import type {
  ComputerUseActionName,
  NormalizedCoords,
  ScreenCoords,
  SensitivityCheckResult,
  UiElementInfo,
} from './types';

export const COMPUTER_USE_DONE_TOOL = 'computer_use_done';
export const CLOUD_CU_TOOL_PREFIX = 'mcp__cu__';

export function toCloudWireToolName(name: string): string {
  return name.startsWith(CLOUD_CU_TOOL_PREFIX) ? name : `${CLOUD_CU_TOOL_PREFIX}${name}`;
}

export function fromCloudWireToolName(name: string): string {
  return name.startsWith(CLOUD_CU_TOOL_PREFIX)
    ? name.slice(CLOUD_CU_TOOL_PREFIX.length)
    : name;
}

export function toCloudWireTools(tools: ToolDefinition[]): ToolDefinition[] {
  return tools.map((t) => ({
    ...t,
    function: {
      ...t.function,
      name: toCloudWireToolName(t.function.name),
    },
  }));
}

export const COMPUTER_USE_TOOL_NAMES = new Set<string>([
  'get_state',
  'click',
  'click_element',
  'type_text',
  'press_key',
  'scroll',
  'fill_dom_element',
  'click_dom_element',
  COMPUTER_USE_DONE_TOOL,
]);

/**
 * Layer 3: OS-agnostic JSON tool definitions for the Computer-Use harness.
 * Coordinates are strictly normalized to 0-1000 on both X and Y axes.
 */
export const COMPUTER_USE_TOOLS: ToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'get_state',
      description:
        'Capture the current UI state. Use mode="dom" for a simplified accessibility/DOM tree in browser tasks, or mode="screen" for a downscaled screenshot (normalized 0-1000 coordinate space) plus numbered foreground interactive UI elements on desktop.',
      parameters: {
        type: 'object',
        properties: {
          mode: {
            type: 'string',
            enum: ['dom', 'screen'],
            description: 'Capture mode: "dom" for structured browser tree or "screen" for screenshot.',
          },
        },
        required: ['mode'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'click',
      description:
        'Fallback coordinate click at normalized coordinates (x: 0-1000, y: 0-1000) where (0,0) is top-left and (1000,1000) is bottom-right. Prefer click_element(id) on OS tasks when a numbered element is available.',
      parameters: {
        type: 'object',
        properties: {
          x: { type: 'number', minimum: 0, maximum: 1000, description: 'Normalized X coordinate (0-1000)' },
          y: { type: 'number', minimum: 0, maximum: 1000, description: 'Normalized Y coordinate (0-1000)' },
          button: {
            type: 'string',
            enum: ['left', 'right'],
            description: 'Mouse button (default: "left")',
          },
          double: {
            type: 'boolean',
            description: 'Whether to double-click (default: false)',
          },
          target_label: {
            type: 'string',
            description: 'Short human-readable description of the UI element being clicked (e.g. "Search input", "Submit button")',
          },
        },
        required: ['x', 'y'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'click_element',
      description:
        'OS driver: click a numbered interactive UI element from the latest get_state element list. Re-verifies that the element still exists with the same name and window before clicking its current center; returns a stale error if the UI changed.',
      parameters: {
        type: 'object',
        properties: {
          id: {
            type: 'integer',
            minimum: 1,
            description: '1-based element ID from the latest get_state UI Automation element list',
          },
          button: {
            type: 'string',
            enum: ['left', 'right'],
            description: 'Mouse button (default: "left")',
          },
          double: {
            type: 'boolean',
            description: 'Whether to double-click (default: false)',
          },
        },
        required: ['id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'type_text',
      description:
        'Type text into the currently focused input element. Long strings automatically use clipboard paste fallback to avoid dropped characters.',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Text to enter' },
          target_label: {
            type: 'string',
            description: 'Short label of the field being typed into (optional)',
          },
        },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'press_key',
      description:
        'Press a single key or key combination, e.g. ["ctrl", "a"], ["enter"], ["tab"], ["alt", "f4"].',
      parameters: {
        type: 'object',
        properties: {
          keys: {
            type: 'array',
            items: { type: 'string' },
            minItems: 1,
            description: 'Ordered list of keys to press together (modifiers first, e.g. ["ctrl", "c"])',
          },
        },
        required: ['keys'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'scroll',
      description:
        'Scroll at normalized coordinates (0-1000) in the specified direction.',
      parameters: {
        type: 'object',
        properties: {
          x: { type: 'number', minimum: 0, maximum: 1000, description: 'Normalized X coordinate (0-1000)' },
          y: { type: 'number', minimum: 0, maximum: 1000, description: 'Normalized Y coordinate (0-1000)' },
          direction: {
            type: 'string',
            enum: ['up', 'down', 'left', 'right'],
            description: 'Scroll direction',
          },
          amount: {
            type: 'number',
            minimum: 1,
            maximum: 20,
            description: 'Scroll notch count (default: 3)',
          },
        },
        required: ['x', 'y', 'direction', 'amount'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fill_dom_element',
      description:
        'Browser driver only: directly fill a form input/textarea/select using a CSS or Playwright selector without guessing pixels.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS or Playwright selector for the form element' },
          value: { type: 'string', description: 'Value to fill into the element' },
        },
        required: ['selector', 'value'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'click_dom_element',
      description:
        'Browser driver only: directly click a DOM element using a CSS or Playwright selector without guessing pixels.',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS or Playwright selector for the clickable element' },
        },
        required: ['selector'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: COMPUTER_USE_DONE_TOOL,
      description:
        'Call this once the computer-use goal is completed, blocked, or requires user input.',
      parameters: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: 'Concise summary of what was accomplished or observed' },
          status: {
            type: 'string',
            enum: ['completed', 'needs_input', 'blocked'],
            description: 'Final outcome status',
          },
        },
        required: ['summary', 'status'],
      },
    },
  },
];

export function clampNormalized(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1000, Math.round(value)));
}

export function normalizeCoords(x: number, y: number): NormalizedCoords {
  return {
    x: clampNormalized(x),
    y: clampNormalized(y),
  };
}

/**
 * Translate normalized 0-1000 coordinates into logical screen pixels within display bounds.
 */
export function denormalizeCoords(
  coords: NormalizedCoords,
  bounds: { x: number; y: number; width: number; height: number }
): ScreenCoords {
  const nx = clampNormalized(coords.x);
  const ny = clampNormalized(coords.y);
  const maxX = Math.max(1, bounds.width - 1);
  const maxY = Math.max(1, bounds.height - 1);
  return {
    x: bounds.x + Math.round((nx / 1000) * maxX),
    y: bounds.y + Math.round((ny / 1000) * maxY),
  };
}

const SENSITIVE_ACTION_PATTERN =
  /\b(submit|pay|payment|checkout|purchase|buy\s*now|place\s*order|confirm|authorize|transfer|send\s*money|wire|delete\s*account|remove\s*permanently|sign\s*in|log\s*in|login|password|passcode|otp|2fa|two[- ]factor|credit\s*card|cvv|billing)\b/i;

const SENSITIVE_URL_PATTERN =
  /(\/checkout|\/pay|\/payment|\/billing|\/login|\/signin|\/sign-in|\/auth|\/oauth|\/password|\/confirm|stripe\.com|paypal\.com|accounts\.google\.com)/i;

const SENSITIVE_SELECTOR_PATTERN =
  /(type\s*=\s*["']?password|type\s*=\s*["']?submit|name\s*=\s*["']?(pass|pwd|otp|cc-|card|cvv)|checkout|pay|confirm|delete)/i;

/**
 * Detects whether a computer-use action is sensitive and must pause for user approval
 * in `auto` mode (Submit/Pay/Confirm, passwords, login/checkout screens, etc.).
 */
export function classifyActionSensitivity(params: {
  action: ComputerUseActionName;
  args: Record<string, unknown>;
  contextUrl?: string;
  contextTitle?: string;
  contextDomSnippet?: string;
  /** Resolved real UI Automation element metadata (name, role, isPassword). */
  element?: Pick<UiElementInfo, 'name' | 'role' | 'isPassword'> | null;
}): SensitivityCheckResult {
  const { action, args, contextUrl, contextTitle, element } = params;

  if (action === 'get_state' || action === 'scroll' || action === 'computer_use_done') {
    return { sensitive: false };
  }

  // Always check real UI Automation element metadata first (never rely solely on model target_label)
  if (element) {
    const elName = (element.name ?? '').trim();
    const elRole = (element.role ?? '').trim();
    const elDescriptor = elRole && elName ? `${elRole} "${elName}"` : elName || elRole;

    if (element.isPassword || /password/i.test(elRole)) {
      return {
        sensitive: true,
        reason: `Sensitive password UI element detected (${elDescriptor.slice(0, 80)})`,
      };
    }

    if (
      (elName && SENSITIVE_ACTION_PATTERN.test(elName)) ||
      (elDescriptor && SENSITIVE_ACTION_PATTERN.test(elDescriptor))
    ) {
      return {
        sensitive: true,
        reason: `Sensitive UI element detected (${elDescriptor.slice(0, 80)})`,
      };
    }
  }

  const label = typeof args.target_label === 'string' ? args.target_label : '';
  const selector = typeof args.selector === 'string' ? args.selector : '';
  const text = typeof args.text === 'string' ? args.text : '';
  const value = typeof args.value === 'string' ? args.value : '';

  if (label && SENSITIVE_ACTION_PATTERN.test(label)) {
    return {
      sensitive: true,
      reason: `Sensitive UI target detected ("${label.slice(0, 80)}")`,
    };
  }

  if (selector && (SENSITIVE_SELECTOR_PATTERN.test(selector) || SENSITIVE_ACTION_PATTERN.test(selector))) {
    return {
      sensitive: true,
      reason: `Sensitive DOM selector detected ("${selector.slice(0, 80)}")`,
    };
  }

  if (contextUrl && SENSITIVE_URL_PATTERN.test(contextUrl)) {
    if (
      action === 'click' ||
      action === 'click_element' ||
      action === 'click_dom_element' ||
      action === 'type_text' ||
      action === 'fill_dom_element' ||
      action === 'press_key'
    ) {
      return {
        sensitive: true,
        reason: `Action on sensitive login/checkout page (${contextUrl.slice(0, 90)})`,
      };
    }
  }

  if (contextTitle && SENSITIVE_ACTION_PATTERN.test(contextTitle)) {
    if (
      action === 'click' ||
      action === 'click_element' ||
      action === 'click_dom_element' ||
      action === 'type_text' ||
      action === 'fill_dom_element'
    ) {
      return {
        sensitive: true,
        reason: `Action inside sensitive screen ("${contextTitle.slice(0, 80)}")`,
      };
    }
  }

  if (action === 'press_key') {
    const keys = Array.isArray(args.keys) ? args.keys.map((k) => String(k).toLowerCase()) : [];
    const joined = keys.join('+');
    if (
      joined === 'alt+f4' ||
      joined === 'ctrl+shift+delete' ||
      (joined === 'enter' && Boolean(contextUrl && SENSITIVE_URL_PATTERN.test(contextUrl)))
    ) {
      return {
        sensitive: true,
        reason: `Sensitive keyboard shortcut (${joined})`,
      };
    }
  }

  // Heuristic for password/secret-like input when typing into unlabeled sensitive fields
  if ((action === 'type_text' || action === 'fill_dom_element') && (text || value)) {
    const fieldHint = `${label} ${selector} ${element?.name ?? ''} ${element?.role ?? ''}`;
    if (/\b(pass|pwd|secret|token|pin|cvv|card)\b/i.test(fieldHint)) {
      return {
        sensitive: true,
        reason: `Entering credentials or sensitive data into "${fieldHint.trim().slice(0, 60)}"`,
      };
    }
  }

  return { sensitive: false };
}

export function formatActionTarget(
  action: ComputerUseActionName,
  args: Record<string, unknown>,
  element?: Pick<UiElementInfo, 'name' | 'role'> | null
): string {
  switch (action) {
    case 'get_state':
      return `Capture ${String(args.mode ?? 'screen')} state`;
    case 'click': {
      const x = clampNormalized(Number(args.x ?? 0));
      const y = clampNormalized(Number(args.y ?? 0));
      const btn = args.button === 'right' ? 'Right-click' : args.double ? 'Double-click' : 'Click';
      const resolvedLabel =
        element && (element.name || element.role)
          ? `${element.role ? `${element.role} ` : ''}${element.name ? `"${element.name}"` : ''}`.trim()
          : '';
      const label =
        resolvedLabel ||
        (typeof args.target_label === 'string' && args.target_label.trim()
          ? args.target_label.trim()
          : '');
      return `${btn} ${label ? `${label} ` : ''}at (${x}, ${y})`;
    }
    case 'click_element': {
      const id = Number(args.id ?? 0);
      const btn = args.button === 'right' ? 'Right-click' : args.double ? 'Double-click' : 'Click';
      const desc =
        element && (element.name || element.role)
          ? ` (${[element.role, element.name ? `"${element.name}"` : ''].filter(Boolean).join(' ')})`
          : '';
      return `${btn} element #${id}${desc}`;
    }
    case 'type_text': {
      const raw = String(args.text ?? '');
      const preview = raw.length > 48 ? `${raw.slice(0, 45)}…` : raw;
      const label = typeof args.target_label === 'string' && args.target_label.trim()
        ? ` into ${args.target_label.trim()}`
        : '';
      return `Type "${preview}"${label}`;
    }
    case 'press_key': {
      const keys = Array.isArray(args.keys) ? args.keys.map(String).join('+') : '';
      return `Press ${keys || 'key'}`;
    }
    case 'scroll': {
      const x = clampNormalized(Number(args.x ?? 500));
      const y = clampNormalized(Number(args.y ?? 500));
      const dir = String(args.direction ?? 'down');
      const amt = Number(args.amount ?? 3);
      return `Scroll ${dir} (${amt}) at (${x}, ${y})`;
    }
    case 'fill_dom_element': {
      const sel = String(args.selector ?? '');
      const val = String(args.value ?? '');
      const preview = val.length > 36 ? `${val.slice(0, 33)}…` : val;
      return `Fill ${sel} = "${preview}"`;
    }
    case 'click_dom_element':
      return `Click DOM ${String(args.selector ?? '')}`;
    case 'computer_use_done':
      return String(args.summary ?? 'Completed computer-use task');
  }
}
