// One interface over the real-DevTools drivers, so e2e/devtools.e2e.ts keeps one copy of each test:
// Chromium (e2e/devtools.ts, Puppeteer) and Firefox (e2e/firefox.ts, WebDriver BiDi).
import { basename } from "node:path";

/**
 * Whether the real-DevTools tests run in Firefox: `E2E_BROWSER=firefox` (Firefox from Puppeteer's cache), or
 * `E2E_BROWSER` set to a Firefox executable. Anything else is a Chromium executable, or Chrome for Testing if unset.
 */
export const IN_FIREFOX = /firefox/i.test(basename(process.env.E2E_BROWSER ?? ""));

/** Cmd on macOS, Ctrl elsewhere: the modifier of DevTools' and CodeMirror's shortcuts. */
export const MOD = process.platform === "darwin" ? "Meta" : "Control";

export type Modifier = "Meta" | "Control" | "Shift" | "Alt";
/** A key as Puppeteer names it: a modifier, one of these, or a single character. */
export type Key = Modifier | "Enter" | "Escape" | "Backspace" | "ArrowRight" | (string & {});

export interface Point {
  x: number;
  y: number;
}

export type Theme = "light" | "dark";

/** Code run inside the real Transit panel, where `chrome.devtools.*` is available. */
export interface PanelHandle {
  /** Evaluates `expression` in the panel (awaiting a promise) and returns its value, through JSON. */
  evaluate<T>(expression: string): Promise<T>;
  /** Polls until the panel's visible text contains `text`. */
  waitForText(text: string, timeoutMs?: number): Promise<string>;
  /** Polls `expression` until `done` accepts its value; returns that value. */
  waitFor<T>(expression: string, done: (value: T) => boolean, timeoutMs?: number): Promise<T>;
}

/** What DevTools itself shows around the panel. In Firefox, the split console stands in for the Console drawer. */
export interface DevtoolsUi {
  /** DevTools' own search bar (Chromium), or the browser's find bar (Firefox). */
  searchBar: boolean;
  /** The Console drawer (Chromium) or the split console (Firefox). */
  drawer: boolean;
  /** The command menu (Chromium only). */
  commandMenu: boolean;
}

/** A browser with the extension, DevTools open on the test page and the Transit tab selected. */
export interface DevtoolsSession {
  /** The browser's name, lowercase ("chrome", "brave", "edge", "firefox"), for screenshot names. */
  readonly name: string;
  readonly panel: PanelHandle;
  /** Evaluates `expression` in the inspected page and returns its value, through JSON. */
  evaluateInPage<T>(expression: string): Promise<T>;
  reload(): Promise<void>;
  /** Gives the panel's frame focus, as a click in it would: keys go to the focused frame. */
  focusPanel(): Promise<void>;
  /** Presses a shortcut as a user would: the last key, with the ones before it held down. */
  press(...keys: Key[]): Promise<void>;
  /** Types `text` key by key. */
  type(text: string): Promise<void>;
  /** Clicks with the real mouse at a point in the panel's coordinates; `count: 2` double-clicks. */
  click(point: Point, options?: { count?: number }): Promise<void>;
  /** Drags with the real mouse between two points in the panel's coordinates. */
  drag(from: Point, to: Point): Promise<void>;
  devtoolsUi(): Promise<DevtoolsUi>;
  /** Turns the Network panel's own log keeping on or off ("Keep log" in Chromium, "Persist Logs" in Firefox). */
  setNetworkKeepLog(on: boolean): Promise<void>;
  /** Switches DevTools to `theme` and waits until the panel has it; `undefined` goes back to the default. */
  setTheme(theme: Theme | undefined): Promise<void>;
  /** Saves a screenshot of the DevTools window to e2e/screenshots/. */
  screenshot(file: string): Promise<void>;
  /** Every CSP violation in the panel since it loaded, one line each, with the blocked URL. */
  cspViolations(): Promise<string[]>;
  close(): Promise<void>;
}

/** Launches the browser the environment selects (see `IN_FIREFOX`) and opens `url` with the Transit panel. */
export async function openDevtoolsSession(url: string): Promise<DevtoolsSession> {
  if (IN_FIREFOX) return (await import("./firefox.ts")).FirefoxSession.open(url);
  return (await import("./devtools.ts")).ChromiumSession.open(url);
}
