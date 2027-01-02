import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type DevtoolsSession, type DevtoolsUi, IN_FIREFOX, type Key, type Modifier, type Point } from "./session.ts";

// The Firefox driver for real-DevTools tests (e2e/session.ts). Puppeteer can't reach a Firefox DevTools panel, so
// this speaks WebDriver BiDi directly and runs code in the browser window itself ("chrome" scope, with system
// access), where DevTools' own modules open the toolbox and reach the panel.

const ROOT = resolve(import.meta.dirname, "..");
const DIST_FIREFOX = resolve(ROOT, "dist-firefox");
const SCREENSHOTS = resolve(import.meta.dirname, "screenshots");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Theme = "light" | "dark";
type Pref = string | number | boolean;

/**
 * The Firefox binary: E2E_BROWSER if it names one (e2e/session.ts), else stable Firefox from Puppeteer's cache
 * (installed on first use).
 */
export function firefoxExecutable(): string {
  const chosen = process.env.E2E_BROWSER;
  if (IN_FIREFOX && chosen && chosen.toLowerCase() !== "firefox") return chosen;
  const cli = resolve(ROOT, "node_modules/.bin/puppeteer");
  const output = execFileSync(cli, ["browsers", "install", "firefox@stable", "--format", "{{path}}"], {
    encoding: "utf8",
  });
  return output.trim().split("\n").at(-1) as string;
}

/** A WebDriver BiDi session over Node's built-in WebSocket. */
class Bidi {
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private readonly listeners = new Map<string, Set<(params: unknown) => void>>();
  private readonly socket: WebSocket;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id !== undefined) {
        const call = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.type === "error") call?.reject(new Error(`${message.error}: ${message.message}`));
        else call?.resolve(message.result);
      } else if (message.method) {
        for (const listener of this.listeners.get(message.method) ?? []) listener(message.params);
      }
    });
    socket.addEventListener("close", () => {
      for (const call of this.pending.values()) call.reject(new Error("BiDi connection closed"));
      this.pending.clear();
    });
  }

  static async connect(url: string): Promise<Bidi> {
    const socket = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("error", () => reject(new Error(`Can't connect to ${url}`)), { once: true });
    });
    return new Bidi(socket);
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method: string, listener: (params: unknown) => void): void {
    const set = this.listeners.get(method) ?? new Set();
    set.add(listener);
    this.listeners.set(method, set);
  }

  close(): void {
    this.socket.close();
  }
}

/** Resolves with the BiDi URL Firefox prints on stderr once it listens. */
function bidiUrl(firefox: ChildProcess, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let stderr = "";
    const timer = setTimeout(() => reject(new Error(`Firefox didn't start BiDi. Its stderr:\n${stderr}`)), timeoutMs);
    firefox.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk;
      const match = stderr.match(/WebDriver BiDi listening on (ws:\/\/\S+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1] as string);
      }
    });
    firefox.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Firefox exited (${code}) before BiDi started. Its stderr:\n${stderr}`));
    });
  });
}

/** A `user.js` line per pref. */
function userJs(prefs: Record<string, Pref>): string {
  return Object.entries(prefs)
    .map(([name, value]) => `user_pref(${JSON.stringify(name)}, ${JSON.stringify(value)});\n`)
    .join("");
}

interface EvaluateResult {
  type: "success" | "exception";
  result?: { type: string; value?: unknown };
  exceptionDetails?: { text: string };
}

/** Firefox with the built extension installed as a temporary add-on. */
export class Firefox {
  private readonly bidi: Bidi;
  private readonly process: ChildProcess;
  private readonly profile: string;
  /** The browser window (chrome scope): `gBrowser`, `Services`, `ChromeUtils`, DevTools' modules. */
  private readonly window: string;
  /** The one tab. */
  readonly tab: string;
  readonly addonId: string;

  private constructor(fields: {
    bidi: Bidi;
    process: ChildProcess;
    profile: string;
    window: string;
    tab: string;
    addonId: string;
  }) {
    this.bidi = fields.bidi;
    this.process = fields.process;
    this.profile = fields.profile;
    this.window = fields.window;
    this.tab = fields.tab;
    this.addonId = fields.addonId;
  }

  /** Launches a visible Firefox with DevTools docked to the bottom and installs `dist-firefox/`. */
  static async launch(options: { theme?: Theme; prefs?: Record<string, Pref> } = {}): Promise<Firefox> {
    const profile = mkdtempSync(join(tmpdir(), "transit-inspector-e2e-firefox-"));
    writeFileSync(
      join(profile, "user.js"),
      userJs({
        // Code in the browser window, and DevTools' modules there.
        "devtools.chrome.enabled": true,
        "devtools.toolbox.host": "bottom",
        // Half the window, as Chrome's DevTools docked at the bottom gets; the default 250px leaves the string
        // viewer no room to grow.
        "devtools.toolbox.footer.height": 500,
        "devtools.theme": options.theme ?? "light",
        // No first-run pages, default-browser prompts or telemetry notices.
        "browser.shell.checkDefaultBrowser": false,
        "browser.startup.homepage_override.mstone": "ignore",
        "browser.aboutwelcome.enabled": false,
        "datareporting.policy.dataSubmissionPolicyBypassNotification": true,
        "toolkit.telemetry.reportingpolicy.firstRun": false,
        "browser.startup.page": 0,
        ...options.prefs,
      }),
    );
    const firefox = spawn(
      firefoxExecutable(),
      [
        "--remote-debugging-port",
        "0",
        "--remote-allow-system-access",
        "--profile",
        profile,
        // No `--width 1600`: Firefox on Linux opens "1600" as a URL (http://0.0.6.64/). See `resizeTo` below.
        "--no-remote",
        "--new-instance",
      ],
      { env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" }, stdio: ["ignore", "ignore", "pipe"] },
    );
    const cleanUp = () => {
      firefox.kill();
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    };
    try {
      const bidi = await Bidi.connect(`${await bidiUrl(firefox, 30_000)}/session`);
      await bidi.send("session.new", { capabilities: {} });
      const { extension } = await bidi.send<{ extension: string }>("webExtension.install", {
        extensionData: { type: "path", path: DIST_FIREFOX },
      });
      const windows = await bidi.send<{ contexts: { context: string }[] }>("browsingContext.getTree", {
        "moz:scope": "chrome",
      });
      const tabs = await bidi.send<{ contexts: { context: string }[] }>("browsingContext.getTree");
      const browser = new Firefox({
        bidi,
        process: firefox,
        profile,
        window: (windows.contexts[0] as { context: string }).context,
        tab: (tabs.contexts[0] as { context: string }).context,
        addonId: extension,
      });
      await browser.evaluateInWindow("window.resizeTo(1600, 1000);");
      return browser;
    } catch (error) {
      cleanUp();
      throw error;
    }
  }

  async close(): Promise<void> {
    await this.bidi.send("browser.close").catch(() => {});
    this.bidi.close();
    await new Promise<void>((resolve) => {
      if (this.process.exitCode !== null) return resolve();
      const timer = setTimeout(() => {
        this.process.kill();
        resolve();
      }, 5_000);
      this.process.on("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
    rmSync(this.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }

  /**
   * Runs `body`, an async function body, in the browser window and returns what it returns, through JSON (the
   * window's objects don't serialize: "cyclic object value"). `require` loads DevTools' modules.
   */
  async evaluateInWindow<T>(body: string): Promise<T> {
    const expression = `(async () => {
      const { require } = ChromeUtils.importESModule("resource://devtools/shared/loader/Loader.sys.mjs");
      return JSON.stringify(await (async () => { ${body} })()) ?? "null";
    })()`;
    const result = await this.bidi.send<EvaluateResult>("script.evaluate", {
      expression,
      target: { context: this.window },
      awaitPromise: true,
      resultOwnership: "none",
    });
    if (result.type === "exception") throw new Error(`In the browser window: ${result.exceptionDetails?.text}`);
    return JSON.parse(String(result.result?.value)) as T;
  }

  /** Sets a pref, as about:config would: `devtools.theme` switches DevTools' theme live. */
  async setPref(name: string, value: Pref): Promise<void> {
    const setter =
      typeof value === "boolean" ? "setBoolPref" : typeof value === "number" ? "setIntPref" : "setStringPref";
    await this.evaluateInWindow(`Services.prefs.${setter}(${JSON.stringify(name)}, ${JSON.stringify(value)});`);
  }

  async navigate(url: string): Promise<void> {
    await this.bidi.send("browsingContext.navigate", { context: this.tab, url, wait: "complete" });
  }

  async reload(): Promise<void> {
    await this.bidi.send("browsingContext.reload", { context: this.tab, wait: "complete" });
  }

  /** Runs `expression` in the inspected page. */
  async evaluateInPage<T>(expression: string): Promise<T> {
    const result = await this.bidi.send<EvaluateResult>("script.evaluate", {
      expression: `(async () => JSON.stringify(await (${expression})) ?? "null")()`,
      target: { context: this.tab },
      awaitPromise: true,
      resultOwnership: "none",
    });
    if (result.type === "exception") throw new Error(`In the page: ${result.exceptionDetails?.text}`);
    return JSON.parse(String(result.result?.value)) as T;
  }

  /**
   * Opens DevTools on the tab and selects the Transit tab, then loads `url`: DevTools records network traffic
   * once open, so the page's requests on load are captured. Returns the panel.
   */
  async openPageWithTransitPanel(url: string): Promise<FirefoxPanel> {
    // The tab starts on about:blank. Loading a new site moves it to a new content process, and on CI DevTools then
    // missed the page's first requests (spec "Capture and navigation in Firefox"). So the tab is on the site first.
    await this.navigate(new URL("/blank", url).href);
    await this.evaluateInWindow(`
      const { gDevTools } = require("devtools/client/framework/devtools");
      const toolbox = await gDevTools.showToolboxForTab(gBrowser.selectedTab, { hostType: "bottom" });
      // Connect DevTools' network log for add-ons first, and wait until it is (spec "Capture and navigation in
      // Firefox", "Backfill is late"): only the first caller waits, later ones get the log while it still connects,
      // and on CI the page's requests made meanwhile were never logged.
      await toolbox.getNetMonitorAPI();
      const deadline = Date.now() + 20000;
      let tool;
      while (!(tool = toolbox.getAdditionalTools().find((t) => t.label === "Transit"))) {
        if (Date.now() > deadline) throw new Error("No Transit tab in DevTools");
        await new Promise((r) => setTimeout(r, 100));
      }
      await toolbox.selectTool(tool.id);
    `);
    const panel = await FirefoxPanel.attach(this);
    await this.navigate(url);
    await this.focusPanel();
    return panel;
  }

  /**
   * Focuses the browser window, then the panel's frame, so keys reach the panel as after a click in it. The
   * panel is a remote `<browser>` in DevTools' `webext-panels.xhtml`; without this, keys sent to the window
   * reach neither (the panel's `document.hasFocus()` stays false).
   */
  async focusPanel(): Promise<void> {
    await this.evaluateInWindow(`
      const { gDevTools } = require("devtools/client/framework/devtools");
      const toolbox = gDevTools.getToolboxForTab(gBrowser.selectedTab);
      const frame = [...toolbox.doc.querySelectorAll("iframe")].find((f) => f.id.includes("webext-devtools-panel"));
      window.focus();
      frame.contentDocument.querySelector("browser").focus();
    `);
  }

  /**
   * Switches DevTools to one of its tools, by label ("Transit") or id ("netmonitor"), as a click on its tab would.
   */
  async showDevtoolsTool(name: string): Promise<void> {
    await this.evaluateInWindow(`
      const { gDevTools } = require("devtools/client/framework/devtools");
      const toolbox = gDevTools.getToolboxForTab(gBrowser.selectedTab);
      const extra = toolbox.getAdditionalTools().find((t) => t.label === ${JSON.stringify(name)});
      await toolbox.selectTool(extra ? extra.id : ${JSON.stringify(name)});
    `);
  }

  /**
   * Presses a key in the browser window, as a user would: it goes to the focused frame, so a focused panel gets it
   * first, then DevTools' own key handling. `key` is a WebDriver key value ("\uE00C" is Escape).
   */
  async pressKey(key: string, modifiers: Modifier[] = []): Promise<void> {
    const down = modifiers.map((m) => ({ type: "keyDown", value: KEY_CODES[m] }));
    const up = [...modifiers].reverse().map((m) => ({ type: "keyUp", value: KEY_CODES[m] }));
    await this.bidi.send("input.performActions", {
      context: this.window,
      actions: [
        {
          type: "key",
          id: "keyboard",
          actions: [...down, { type: "keyDown", value: key }, { type: "keyUp", value: key }, ...up],
        },
      ],
    });
  }

  /** Where the panel's frame sits in the browser window, to turn panel coordinates into real mouse positions. */
  async panelFrameOrigin(): Promise<Point> {
    return this.evaluateInWindow(`
      const { gDevTools } = require("devtools/client/framework/devtools");
      const toolbox = gDevTools.getToolboxForTab(gBrowser.selectedTab);
      const frame = [...toolbox.doc.querySelectorAll("iframe")].find((f) => f.id.includes("webext-devtools-panel"));
      const { p1 } = frame.contentDocument.querySelector("browser").getBoxQuads({ relativeTo: document })[0];
      return { x: p1.x, y: p1.y };
    `);
  }

  /** Runs WebDriver pointer actions (a mouse) in the browser window, at coordinates in the window. */
  async pointer(actions: Record<string, unknown>[]): Promise<void> {
    await this.bidi.send("input.performActions", {
      context: this.window,
      actions: [{ type: "pointer", id: "mouse", parameters: { pointerType: "mouse" }, actions }],
    });
  }

  /** The Toolbox's split console, and whether the browser's find bar is open. */
  async devtoolsUi(): Promise<DevtoolsUi> {
    return this.evaluateInWindow(`
      const { gDevTools } = require("devtools/client/framework/devtools");
      const toolbox = gDevTools.getToolboxForTab(gBrowser.selectedTab);
      const findbar = gBrowser.getCachedFindBar();
      return { searchBar: !!findbar && !findbar.hidden, drawer: toolbox.splitConsole, commandMenu: false };
    `);
  }

  /** Saves a screenshot of the whole browser window, DevTools included, to e2e/screenshots/. */
  async screenshot(file: string): Promise<string> {
    const { data } = await this.bidi.send<{ data: string }>("browsingContext.captureScreenshot", {
      context: this.window,
    });
    mkdirSync(SCREENSHOTS, { recursive: true });
    writeFileSync(join(SCREENSHOTS, file), Buffer.from(data, "base64"));
    return `e2e/screenshots/${file}`;
  }

  /**
   * Every CSP violation in the browser console since launch, so those raised while the panel started up count
   * too: the console service keeps earlier messages. Firefox doesn't tie them to the panel's window (no window id,
   * and the source is wherever the code ran), but the test page sets no CSP, so each one comes from the extension.
   */
  async cspViolations(): Promise<string[]> {
    return this.evaluateInWindow(`
      return Services.console.getMessageArray()
        .filter((m) => m instanceof Ci.nsIScriptError && m.category.startsWith("CSP"))
        .map((m) => m.errorMessage);
    `);
  }
}

/** WebDriver key values for the keys e2e/session.ts names. */
const KEY_CODES: Record<string, string> = {
  Meta: "\uE03D",
  Control: "\uE009",
  Shift: "\uE008",
  Alt: "\uE00A",
  Enter: "\uE007",
  Escape: "\uE00C",
  Backspace: "\uE003",
  ArrowRight: "\uE014",
};

const webdriverKey = (key: Key): string => {
  const code = KEY_CODES[key];
  if (code) return code;
  if ([...key].length !== 1) throw new Error(`No WebDriver key value for ${key}`);
  return key;
};

/** The Firefox driver behind e2e/session.ts. */
export class FirefoxSession implements DevtoolsSession {
  readonly name = "firefox";
  readonly panel: FirefoxPanel;
  private readonly firefox: Firefox;

  private constructor(firefox: Firefox, panel: FirefoxPanel) {
    this.firefox = firefox;
    this.panel = panel;
  }

  static async open(url: string): Promise<FirefoxSession> {
    const firefox = await Firefox.launch();
    try {
      return new FirefoxSession(firefox, await firefox.openPageWithTransitPanel(url));
    } catch (error) {
      await firefox.close();
      throw error;
    }
  }

  evaluateInPage<T>(expression: string): Promise<T> {
    return this.firefox.evaluateInPage(expression);
  }

  reload(): Promise<void> {
    return this.firefox.reload();
  }

  focusPanel(): Promise<void> {
    return this.firefox.focusPanel();
  }

  /** Focuses the panel first: keys sent to the window reach it only then (e2e/AGENTS.md). */
  async press(...keys: Key[]): Promise<void> {
    await this.firefox.focusPanel();
    await this.firefox.pressKey(webdriverKey(keys.at(-1) as Key), keys.slice(0, -1) as Modifier[]);
  }

  async type(text: string): Promise<void> {
    await this.firefox.focusPanel();
    for (const char of text) await this.firefox.pressKey(char);
  }

  async click(point: Point, options: { count?: number } = {}): Promise<void> {
    const at = await this.inWindow(point);
    const clicks = Array.from({ length: options.count ?? 1 }, () => [
      { type: "pointerDown", button: 0 },
      { type: "pointerUp", button: 0 },
    ]).flat();
    await this.firefox.pointer([{ type: "pointerMove", ...at }, ...clicks]);
  }

  async drag(from: Point, to: Point): Promise<void> {
    const start = await this.inWindow(from);
    const end = await this.inWindow(to);
    const steps = Array.from({ length: 5 }, (_, i) => ({
      type: "pointerMove",
      x: Math.round(start.x + ((end.x - start.x) * (i + 1)) / 5),
      y: Math.round(start.y + ((end.y - start.y) * (i + 1)) / 5),
      duration: 20,
    }));
    await this.firefox.pointer([
      { type: "pointerMove", ...start },
      { type: "pointerDown", button: 0 },
      ...steps,
      { type: "pointerUp", button: 0 },
    ]);
  }

  /** WebDriver pointer positions are whole CSS pixels of the browser window. */
  private async inWindow(point: Point): Promise<Point> {
    const origin = await this.firefox.panelFrameOrigin();
    return { x: Math.round(origin.x + point.x), y: Math.round(origin.y + point.y) };
  }

  devtoolsUi(): Promise<DevtoolsUi> {
    return this.firefox.devtoolsUi();
  }

  /** The Network panel's "Persist Logs", a pref (its settings menu sets the same). */
  setNetworkKeepLog(on: boolean): Promise<void> {
    return this.firefox.setPref("devtools.netmonitor.persistlog", on);
  }

  /** DevTools' theme pref switches it live; the panel follows through `onThemeChanged`. */
  async setTheme(theme: Theme | undefined): Promise<void> {
    const value = theme ?? "light";
    await this.firefox.setPref("devtools.theme", value);
    await this.panel.waitFor<string>(`document.documentElement.dataset.theme ?? ""`, (set) => set === value);
    await sleep(300);
  }

  async screenshot(file: string): Promise<void> {
    await this.firefox.screenshot(file);
  }

  cspViolations(): Promise<string[]> {
    return this.firefox.cspViolations();
  }

  close(): Promise<void> {
    return this.firefox.close();
  }
}

/**
 * Runs code inside the real Transit panel, where `chrome.devtools.*` is available, or inside another page of the
 * add-on (`devtools.html`, which has `chrome.devtools.*` too and exists before the panel does).
 */
export class FirefoxPanel {
  private readonly firefox: Firefox;
  private readonly page: string;

  private constructor(firefox: Firefox, page: string) {
    this.firefox = firefox;
    this.page = page;
  }

  /**
   * Connects to the page through DevTools' add-on debugging (what about:debugging's "Inspect" uses): each of the
   * add-on's pages is one of its targets. BiDi can't address them, since it lists only tabs.
   */
  static async attach(firefox: Firefox, page = "panel.html"): Promise<FirefoxPanel> {
    await firefox.evaluateInWindow(`
      const { CommandsFactory } = require("devtools/shared/commands/commands-factory");
      const commands = await CommandsFactory.forAddon(${JSON.stringify(firefox.addonId)});
      await commands.targetCommand.startListening();
      const deadline = Date.now() + 10000;
      let target;
      while (!(target = commands.targetCommand.getAllTargets(commands.targetCommand.ALL_TYPES)
        .find((t) => t.url?.endsWith(${JSON.stringify(`/${page}`)})))) {
        if (Date.now() > deadline) throw new Error("No ${page} among the add-on's targets");
        await new Promise((r) => setTimeout(r, 100));
      }
      globalThis.__transitPages ??= {};
      globalThis.__transitPages[${JSON.stringify(page)}] = { commands, target };
    `);
    return new FirefoxPanel(firefox, page);
  }

  async evaluate<T>(expression: string): Promise<T> {
    // Errors are caught in the panel: a rejected promise comes back only as `topLevelAwaitRejected`, with no message.
    const inPanel = `(async () => {
      try {
        return JSON.stringify({ value: await (${expression}) });
      } catch (error) {
        // Firefox's stack has no message: both.
        return JSON.stringify({ error: String(error) + (error?.stack ? "\\n" + error.stack : "") });
      }
    })()`;
    const result = await this.firefox.evaluateInWindow<{ value?: string; exception?: string }>(`
      const { commands, target } = globalThis.__transitPages[${JSON.stringify(this.page)}];
      // \`mapped.await\`: the server awaits the returned promise. Wrapping top-level await in an async function is
      // the client's job, as the console does.
      const response = await commands.scriptCommand.execute(${JSON.stringify(inPanel)}, {
        selectedTargetFront: target,
        mapped: { await: true },
      });
      if (response.exceptionMessage) return { exception: String(response.exceptionMessage) };
      const value = response.result;
      if (typeof value !== "string" && value?.typeName !== "longstractor") {
        return { exception: "no result: " + JSON.stringify(Object.keys(response)) };
      }
      // Long strings come back as a front to read from.
      return { value: typeof value === "string" ? value : await value.string() };
    `);
    if (result.exception !== undefined) throw new Error(`In the panel: ${result.exception}`);
    const envelope = JSON.parse(result.value as string) as { value?: T; error?: string };
    if (envelope.error !== undefined) throw new Error(`In the panel: ${envelope.error}`);
    return (envelope.value ?? null) as T;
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
