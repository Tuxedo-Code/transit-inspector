import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import puppeteer, { type Browser, type CDPSession, type KeyInput, type Page, type Protocol } from "puppeteer";
import { type DevtoolsSession, type DevtoolsUi, type Key, MOD, type Point, type Theme } from "./session.ts";

export { MOD };

const DIST = resolve(import.meta.dirname, "..", "dist");
const SCREENSHOTS = resolve(import.meta.dirname, "screenshots");

/**
 * Launches a visible Chrome for Testing with the built extension (DevTools does not open in headless mode).
 * Set E2E_BROWSER to another Chromium browser's executable (e.g. Brave) to run the same tests there.
 * Uses a throwaway profile with DevTools docked to the bottom: docked to the side, DevTools is too narrow
 * and moves the Transit tab into the hidden "»" overflow, where it can't be clicked.
 * `dock: "undocked"` opens DevTools in a window of its own instead (store/ sizes it for screenshots).
 */
export async function launchWithExtension(
  options: { dock?: "bottom" | "undocked"; args?: string[] } = {},
): Promise<{ browser: Browser; close: () => Promise<void> }> {
  const profile = mkdtempSync(join(tmpdir(), "transit-inspector-e2e-"));
  mkdirSync(join(profile, "Default"));
  writeFileSync(
    join(profile, "Default", "Preferences"),
    JSON.stringify({ devtools: { preferences: { currentDockState: JSON.stringify(options.dock ?? "bottom") } } }),
  );
  const browser = await puppeteer.launch({
    headless: false,
    // No `devtools: true`: it opens a second DevTools for every tab. With two, the one under test sometimes
    // renders no frames on Linux (Xvfb), so the Transit tab never reaches its DOM (~8% of CI runs).
    pipe: true,
    enableExtensions: true,
    defaultViewport: null,
    userDataDir: profile,
    args: ["--window-size=1600,1000", ...(options.args ?? [])],
    ...(process.env.E2E_BROWSER ? { executablePath: process.env.E2E_BROWSER } : {}),
  });
  const close = async () => {
    await browser.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  };
  try {
    // Not `enableExtensions: [DIST]`: Puppeteer 25 doesn't await that install (`Promise.all([paths.map(...)])`),
    // so on slow machines DevTools could open before the extension existed and never show the Transit tab.
    await step("Installing the extension", 15_000, browser.installExtension(DIST));
  } catch (error) {
    await close();
    throw error;
  }
  return { browser, close };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Every setup step together stays under this, so a stuck one fails with its own error, not a bare hook timeout. */
export const SETUP_TIMEOUT_MS = 180_000;

/**
 * Awaits one setup step, failing with its name if it takes longer than `ms`. Puppeteer calls such as
 * `openDevTools` have no timeout of their own, so a browser that stops responding would otherwise hang the run
 * until the test runner gives up, without saying which step got stuck (seen on CI, in Edge under Xvfb).
 * When `screenshotOf` is given, a timeout also saves a screenshot of it.
 */
async function step<T>(name: string, ms: number, promise: Promise<T>, screenshotOf?: Page): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), ms);
  });
  try {
    const result = await Promise.race([promise.then((value) => ({ value })), timeout]);
    if (result !== "timeout") return result.value;
  } finally {
    clearTimeout(timer);
  }
  const screenshot = screenshotOf ? ` Screenshot: ${await saveScreenshot(screenshotOf, "setup-timeout.png")}` : "";
  throw new Error(`${name} timed out after ${ms}ms.${screenshot}`);
}

/** Saves a screenshot to e2e/screenshots/ for a failure message. Gives up after a few seconds: a stuck window may render no frames. */
async function saveScreenshot(page: Page, file: string): Promise<string> {
  mkdirSync(SCREENSHOTS, { recursive: true });
  const taken = page.screenshot({ path: join(SCREENSHOTS, file) }).then(
    () => `e2e/screenshots/${file}`,
    (error: Error) => `none (${error.message})`,
  );
  return step("Screenshot", 5_000, taken).catch(() => "none (timed out)");
}

/**
 * Opens DevTools on the browser's one tab and switches it to the Transit tab. Call once per launch: DevTools must
 * open only after the extension installed, and exactly one DevTools may be open (see `launchWithExtension`).
 * The page navigates only once its DevTools shows the Transit tab: DevTools then records network traffic, so the
 * page's requests on load are captured even on slow machines.
 */
export async function openPageWithTransitPanel(
  browser: Browser,
  url: string,
): Promise<{ page: Page; devtools: Page; panel: Panel }> {
  const page = (await browser.pages())[0] ?? (await browser.newPage());
  const devtools = await step("Opening DevTools", 15_000, page.openDevTools(), page);
  await emulateFocus(await devtools.createCDPSession());
  await waitForTransitTab(browser, devtools, false);
  await step(`Loading ${url}`, 15_000, page.goto(url), devtools);
  await waitForTransitTab(browser, devtools, true);
  const target = await browser.waitForTarget((t) => t.url().endsWith("/panel.html"), { timeout: 10_000 });
  const session = await step("Attaching to the Transit panel", 10_000, target.createCDPSession(), devtools);
  return { page, devtools, panel: await step("Starting the panel's CSP log", 10_000, Panel.create(session), devtools) };
}

/**
 * Makes a target behave as if its window had focus. macOS doesn't let a newly launched browser take focus from the
 * app in use, so with another app in front `document.hasFocus()` was false in every frame and focus-dependent
 * checks failed (reproduced by activating Finder during a run). The panel is a frame of its own (a separate
 * target), so it needs this too. Keys sent with Puppeteer reach the focused frame either way.
 */
async function emulateFocus(session: CDPSession): Promise<void> {
  await session.send("Emulation.setFocusEmulationEnabled", { enabled: true });
}

/**
 * Presses a shortcut as a user would, through the DevTools window: the browser routes it to the focused frame,
 * so a focused panel gets it first, then DevTools' own key forwarding.
 */
export async function pressShortcut(devtools: Page, ...keys: KeyInput[]): Promise<void> {
  const key = keys.at(-1) as KeyInput;
  const modifiers = keys.slice(0, -1);
  for (const modifier of modifiers) await devtools.keyboard.down(modifier);
  await devtools.keyboard.press(key);
  for (const modifier of modifiers.reverse()) await devtools.keyboard.up(modifier);
}

/**
 * DevTools builds its UI from nested shadow roots. Puppeteer's `>>>` combinator matches inside all of them, so
 * `selector` is a plain CSS selector.
 */
const deep = (selector: string) => `>>> ${selector}`;

/** The trimmed text of each visible element in DevTools that matches `selector`. */
function visibleTexts(devtools: Page, selector: string): Promise<string[]> {
  return devtools.$$eval(deep(selector), (elements) =>
    elements
      .filter((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      })
      .map((el) => el.textContent?.trim() ?? ""),
  );
}

/** What DevTools itself shows around the panel: its search bar, the Console drawer, the command menu. */
export async function devtoolsUi(devtools: Page): Promise<DevtoolsUi> {
  const [searchBars, tabs, commandMenus] = await Promise.all([
    visibleTexts(devtools, ".search-bar"),
    visibleTexts(devtools, '[role="tab"]'),
    visibleTexts(devtools, ".filtered-list-widget"),
  ]);
  return {
    searchBar: searchBars.length > 0,
    // The drawer adds a second Console tab next to the main one.
    drawer: tabs.filter((tab) => tab === "Console").length > 1,
    commandMenu: commandMenus.length > 0,
  };
}

async function waitForTransitTab(browser: Browser, devtools: Page, click: boolean): Promise<void> {
  // A deadline rather than a number of attempts: when DevTools is slow to answer, each attempt takes longer.
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const found = await step("Looking for the Transit tab", 5_000, findTransitTab(devtools, click)).catch(() => false);
    if (found) return;
    await sleep(250);
  }
  // Say why, so a flaky failure on CI can be diagnosed from its log and screenshot alone.
  const screenshot = await saveScreenshot(devtools, "devtools-without-transit-tab.png");
  const ui = await step(
    "Reading the DevTools UI",
    5_000,
    Promise.all([
      devtools.$$eval(deep('[role="tab"]'), (els) => els.map((el) => el.textContent?.trim() ?? "")),
      devtools.evaluate(() => ({ width: innerWidth, readyState: document.readyState })),
    ]),
  ).then(
    ([tabs, state]) => `DevTools tabs: ${JSON.stringify(tabs)}, width ${state.width}px, document ${state.readyState}`,
    (error: Error) => `DevTools doesn't respond (${error.message})`,
  );
  const extensionPages = browser
    .targets()
    .map((target) => target.url())
    .filter((url) => url.startsWith("chrome-extension://"));
  throw new Error(
    `Transit tab not found in DevTools. ${ui}; extension pages: ${JSON.stringify(extensionPages)}. ` +
      `Screenshot: ${screenshot}`,
  );
}

/** Whether the DevTools window has the Transit tab; clicks it if `click` is set. */
function findTransitTab(devtools: Page, click: boolean): Promise<boolean> {
  return findTab(devtools, "Transit", click);
}

/** Switches DevTools to one of its tabs (e.g. "Network"), as a click on the tab would. */
export async function showDevtoolsTab(devtools: Page, name: string): Promise<void> {
  if (!(await findTab(devtools, name, true))) throw new Error(`No ${name} tab in DevTools`);
}

/**
 * Turns the Network panel's own "Keep log" on or off. Show the Network tab first: DevTools creates the panel's
 * toolbar the first time it is shown.
 */
export async function setNetworkKeepLog(devtools: Page, on: boolean): Promise<void> {
  const found = await devtools.$$eval(
    deep("devtools-checkbox"),
    (checkboxes, on) => {
      const checkbox = checkboxes.find(
        (el) => el.shadowRoot?.textContent?.includes("Keep log") && el.getBoundingClientRect().width > 0,
      );
      const input = checkbox?.shadowRoot?.querySelector("input");
      if (input && input.checked !== on) input.click();
      return input?.checked === on;
    },
    on,
  );
  if (!found) throw new Error("No Keep log checkbox in the Network panel");
}

function findTab(devtools: Page, name: string, click: boolean): Promise<boolean> {
  return devtools.$$eval(
    deep('[role="tab"]'),
    (tabs, name, click) => {
      const tab = tabs.find((el) => el.textContent?.trim() === name);
      if (!(tab instanceof HTMLElement)) return false;
      if (click) {
        tab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        tab.click();
      }
      return true;
    },
    name,
    click,
  );
}

/** Where the panel's frame sits in the DevTools window, to turn panel coordinates into real mouse positions. */
async function panelFrameOrigin(devtools: Page): Promise<Point> {
  const frame = await devtools.evaluate(() => {
    const find = (root: Document | ShadowRoot): HTMLIFrameElement | null => {
      for (const el of root.querySelectorAll("iframe")) if (el.src.endsWith("/panel.html")) return el;
      for (const el of root.querySelectorAll("*")) {
        const found = el.shadowRoot && find(el.shadowRoot);
        if (found) return found;
      }
      return null;
    };
    const rect = find(document)?.getBoundingClientRect();
    return rect && { x: rect.x, y: rect.y };
  });
  if (!frame) throw new Error("No Transit panel frame in DevTools");
  return frame;
}

/** The Chromium driver behind e2e/session.ts. */
export class ChromiumSession implements DevtoolsSession {
  readonly name: string;
  readonly panel: Panel;
  private readonly page: Page;
  private readonly devtools: Page;
  private readonly closeBrowser: () => Promise<void>;

  private constructor(fields: {
    name: string;
    panel: Panel;
    page: Page;
    devtools: Page;
    closeBrowser: () => Promise<void>;
  }) {
    this.name = fields.name;
    this.panel = fields.panel;
    this.page = fields.page;
    this.devtools = fields.devtools;
    this.closeBrowser = fields.closeBrowser;
  }

  static async open(url: string): Promise<ChromiumSession> {
    const { browser, close } = await launchWithExtension();
    try {
      const { page, devtools, panel } = await openPageWithTransitPanel(browser, url);
      // "Chrome/154.0...", "HeadlessChrome/...", "Edg/...": the product name.
      const product = (await browser.version()).replace(/\/.*/, "").toLowerCase();
      const name = product === "edg" ? "edge" : product;
      return new ChromiumSession({ name, panel, page, devtools, closeBrowser: close });
    } catch (error) {
      await close();
      throw error;
    }
  }

  async evaluateInPage<T>(expression: string): Promise<T> {
    const json = await this.page.evaluate(`(async () => JSON.stringify(await (${expression})) ?? "null")()`);
    return JSON.parse(json as string) as T;
  }

  async reload(): Promise<void> {
    await this.page.reload();
  }

  /** Nothing to do: the panel's target emulates focus (see `emulateFocus`), and keys go to the focused frame. */
  async focusPanel(): Promise<void> {}

  press(...keys: Key[]): Promise<void> {
    return pressShortcut(this.devtools, ...(keys as KeyInput[]));
  }

  type(text: string): Promise<void> {
    return this.devtools.keyboard.type(text);
  }

  async click(point: Point, options: { count?: number } = {}): Promise<void> {
    const frame = await panelFrameOrigin(this.devtools);
    await this.devtools.mouse.click(frame.x + point.x, frame.y + point.y, { count: options.count ?? 1 });
  }

  async drag(from: Point, to: Point): Promise<void> {
    const frame = await panelFrameOrigin(this.devtools);
    await this.devtools.mouse.move(frame.x + from.x, frame.y + from.y);
    await this.devtools.mouse.down();
    await this.devtools.mouse.move(frame.x + to.x, frame.y + to.y, { steps: 5 });
    await this.devtools.mouse.up();
  }

  devtoolsUi(): Promise<DevtoolsUi> {
    return devtoolsUi(this.devtools);
  }

  async setNetworkKeepLog(on: boolean): Promise<void> {
    await showDevtoolsTab(this.devtools, "Network");
    try {
      // DevTools creates the Network panel's toolbar the first time it is shown.
      const deadline = Date.now() + 5_000;
      for (;;) {
        try {
          await setNetworkKeepLog(this.devtools, on);
          break;
        } catch (error) {
          if (Date.now() > deadline) throw error;
          await sleep(100);
        }
      }
    } finally {
      await showDevtoolsTab(this.devtools, "Transit");
    }
  }

  /** DevTools follows the OS theme, which Puppeteer emulates on the DevTools page; the panel follows live. */
  async setTheme(theme: Theme | undefined): Promise<void> {
    if (!theme) return this.devtools.emulateMediaFeatures();
    await this.devtools.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }]);
    await this.panel.waitFor<boolean>(`matchMedia("(prefers-color-scheme: ${theme})").matches`, Boolean);
    // The panel repaints in the next frames.
    await sleep(300);
  }

  async screenshot(file: string): Promise<void> {
    mkdirSync(SCREENSHOTS, { recursive: true });
    await this.devtools.screenshot({ path: join(SCREENSHOTS, file) });
  }

  async cspViolations(): Promise<string[]> {
    return this.panel.cspIssues.map((issue) => `${issue.violatedDirective} ${issue.blockedURL ?? ""}`.trim());
  }

  close(): Promise<void> {
    return this.closeBrowser();
  }
}

/** Runs code inside the real Transit panel, where `chrome.devtools.*` is available. */
export class Panel {
  /** Every CSP violation in the panel since it loaded (see docs/spec.md "Privacy"). */
  readonly cspIssues: Protocol.Audits.ContentSecurityPolicyIssueDetails[] = [];
  // A plain field, not a parameter property, so Node can run this file without a build (see store/).
  private readonly session: CDPSession;

  private constructor(session: CDPSession) {
    this.session = session;
  }

  static async create(session: CDPSession): Promise<Panel> {
    const panel = new Panel(session);
    session.on("Audits.issueAdded", ({ issue }) => {
      const details = issue.details.contentSecurityPolicyIssueDetails;
      if (details) panel.cspIssues.push(details);
    });
    // Replays the issues raised before this, so violations while the panel started up count too.
    await session.send("Audits.enable");
    await emulateFocus(session);
    return panel;
  }

  async evaluate<T>(expression: string): Promise<T> {
    const result = await this.session.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    }
    return result.result.value as T;
  }

  /** Polls until the panel's visible text contains `text`. */
  async waitForText(text: string, timeoutMs = 5_000): Promise<string> {
    return this.waitFor<string>('document.body?.innerText ?? ""', (body) => body.includes(text), timeoutMs);
  }

  /** Polls `expression` until `done` accepts its value; returns that value. */
  async waitFor<T>(expression: string, done: (value: T) => boolean, timeoutMs = 5_000): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    let value = await this.evaluate<T>(expression);
    while (!done(value)) {
      if (Date.now() > deadline)
        throw new Error(`Timed out waiting on ${expression}. Last value: ${JSON.stringify(value)}`);
      await sleep(100);
      value = await this.evaluate<T>(expression);
    }
    return value;
  }
}
