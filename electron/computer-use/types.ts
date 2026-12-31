export type ComputerUseApprovalMode = 'suggest' | 'auto' | 'full-auto';

export type ComputerUseDriverKind = 'browser' | 'os';

export type ComputerUseStateMode = 'dom' | 'screen';

export type ComputerUseActionName =
  | 'get_state'
  | 'click'
  | 'click_element'
  | 'type_text'
  | 'press_key'
  | 'scroll'
  | 'fill_dom_element'
  | 'click_dom_element'
  | 'computer_use_done';

export type ComputerUseActionStatus =
  | 'pending'
  | 'awaiting_approval'
  | 'running'
  | 'done'
  | 'rejected'
  | 'error'
  | 'aborted';

export interface NormalizedCoords {
  /** Normalized horizontal coordinate in the 0-1000 range. */
  x: number;
  /** Normalized vertical coordinate in the 0-1000 range. */
  y: number;
}

export interface ScreenCoords {
  x: number;
  y: number;
}

export interface UiElementBounds {
  /** Normalized 0-1000 left coordinate on the primary display. */
  x: number;
  /** Normalized 0-1000 top coordinate on the primary display. */
  y: number;
  /** Normalized 0-1000 width on the primary display. */
  width: number;
  /** Normalized 0-1000 height on the primary display. */
  height: number;
}

export interface UiElementInfo {
  /** 1-based numbered ID from the latest get_state UI Automation snapshot. */
  id: number;
  /** UI Automation control type / role (e.g. "Button", "Edit", "MenuItem"). */
  role: string;
  /** Accessible element name (never includes password values). */
  name: string;
  /** Normalized 0-1000 bounding box on the primary display. */
  bounds: UiElementBounds;
  /** Foreground window title at capture time. */
  windowTitle?: string;
  /** Foreground window handle (HWND) string at capture time. */
  windowHandle?: string;
  /** True when UI Automation reports IsPassword on the element. */
  isPassword?: boolean;
}

export interface ComputerUseActionEvent {
  id: string;
  action: ComputerUseActionName | 'emergency_stop';
  target: string;
  coords?: NormalizedCoords;
  status: ComputerUseActionStatus;
  timestamp: string;
  driver?: ComputerUseDriverKind;
  model?: string;
  detail?: string;
  sensitive?: boolean;
}

export interface ComputerUseState {
  mode: ComputerUseStateMode;
  driver: ComputerUseDriverKind;
  timestamp: string;
  screenshotBase64?: string;
  mimeType?: 'image/jpeg' | 'image/png';
  width?: number;
  height?: number;
  domTree?: string;
  /** Numbered visible, enabled, interactive elements in the foreground window (OS driver). */
  uiElements?: UiElementInfo[];
  /** Foreground window handle (HWND) string captured with state (OS driver). */
  windowHandle?: string;
  url?: string;
  title?: string;
}

export interface ClickOptions {
  x: number;
  y: number;
  button?: 'left' | 'right';
  double?: boolean;
}

export interface ClickElementOptions {
  id: number;
  button?: 'left' | 'right';
  double?: boolean;
}

export interface ScrollOptions {
  x: number;
  y: number;
  direction: 'up' | 'down' | 'left' | 'right';
  amount: number;
}

export interface DriverActionResult {
  ok: boolean;
  summary: string;
  detail?: string;
  /** Resolved logical screen coordinates (used by the visual AI cursor overlay). */
  screenCoords?: ScreenCoords;
}

/**
 * Layer 4: Pluggable OS / Browser execution driver interface.
 * Coordinates passed to click/scroll are normalized 0-1000.
 */
export interface ExecutionDriver {
  readonly name: string;
  readonly kind: ComputerUseDriverKind;

  getState(mode: ComputerUseStateMode): Promise<ComputerUseState>;
  click(options: ClickOptions): Promise<DriverActionResult>;
  typeText(text: string): Promise<DriverActionResult>;
  pressKey(keys: string[]): Promise<DriverActionResult>;
  scroll(options: ScrollOptions): Promise<DriverActionResult>;

  /** OS-driver UI Automation click by numbered element ID (re-verifies before clicking). */
  clickElement?(options: ClickElementOptions): Promise<DriverActionResult>;
  /** Look up a cached interactive UI element from the latest OS state snapshot. */
  getUiElementById?(id: number): UiElementInfo | null;
  /** Look up the interactive UI element at normalized 0-1000 screen coordinates (OS driver). */
  getElementAtPoint?(coords: NormalizedCoords): Promise<UiElementInfo | null>;
  /** Return the current foreground window handle/identity (OS driver). */
  getForegroundWindowHandle?(): Promise<string | null>;

  /** Browser-driver-only structured DOM actions. */
  fillDomElement?(selector: string, value: string): Promise<DriverActionResult>;
  clickDomElement?(selector: string): Promise<DriverActionResult>;

  /** Resolve normalized 0-1000 coords to logical screen coordinates for the visual cursor overlay. */
  resolveScreenCoords?(coords: NormalizedCoords): ScreenCoords | null;

  /** Immediately release any held modifier keys or mouse buttons (used by kill-switch). */
  releaseAllInputs(): Promise<void>;

  /** Clean up background processes, browser handles, or resources. */
  dispose(): Promise<void>;
}

export interface ComputerUseConfig {
  enabled: boolean;
  approvalMode: ComputerUseApprovalMode;
  killSwitchAccelerator: string;
  cdpEndpoint: string;
  verifyDelayMs: number;
  maxSteps: number;
}

export const DEFAULT_COMPUTER_USE_CONFIG: ComputerUseConfig = {
  enabled: true,
  approvalMode: 'auto',
  killSwitchAccelerator: 'CommandOrControl+Shift+Escape',
  cdpEndpoint: '',
  verifyDelayMs: 500,
  maxSteps: 25,
};

export interface ComputerUseStatus {
  enabled: boolean;
  running: boolean;
  approvalMode: ComputerUseApprovalMode;
  activeDriver: ComputerUseDriverKind | null;
  activeModel: string | null;
  killSwitchAccelerator: string;
  killSwitchRegistered: boolean;
  lastError?: string;
}

export interface SensitivityCheckResult {
  sensitive: boolean;
  reason?: string;
}
