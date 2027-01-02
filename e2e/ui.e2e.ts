// The panel UI in a normal headless tab with the sample data (src/sources/dev-samples.ts). Runs in Chrome for
// Testing, or in Firefox with E2E_BROWSER naming it (e2e/session.ts), there in Firefox's look.
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { EditorView } from "@codemirror/view";
import puppeteer, { type Browser, type KeyInput, type Page } from "puppeteer";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { firefoxExecutable } from "./firefox";
import { IN_FIREFOX } from "./session";

const ROOT = resolve(import.meta.dirname, "..");
const SCREENSHOTS = resolve(ROOT, "e2e", "screenshots");

let vite: ViteDevServer;
let browser: Browser;
let panelUrl: string;
let page: Page;

beforeAll(async () => {
  vite = await createServer({
    root: ROOT,
    configFile: resolve(ROOT, "vite.config.ts"),
    server: { port: 0 },
    logLevel: "error",
  });
  await vite.listen();
  panelUrl = new URL(IN_FIREFOX ? "panel.html?browser=firefox" : "panel.html", vite.resolvedUrls?.local[0]).href;
  browser = await puppeteer.launch(
    IN_FIREFOX ? { browser: "firefox", headless: true, executablePath: firefoxExecutable() } : { headless: true },
  );
  await mkdir(SCREENSHOTS, { recursive: true });
});

afterAll(async () => {
  await browser?.close();
  await vite?.close();
});

beforeEach(async () => {
  shotPrefix = BASE_PREFIX;
  await page?.close();
  page = await browser.newPage();
  // 2x like a Retina display, so screenshots show what users see.
  await page.setViewport({ width: 1300, height: 650, deviceScaleFactor: 2 });
  await page.goto(panelUrl);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForSelector(".request-list tbody tr");
});

const rowNames = () =>
  page.$$eval(".request-list tbody tr", (rows) =>
    rows.map((row) => (row as HTMLTableRowElement).cells[0]?.textContent),
  );

async function selectRow(name: string): Promise<void> {
  const rows = await page.$$(".request-list tbody tr");
  for (const row of rows) {
    if ((await row.$eval("td", (cell) => cell.textContent)) === name) {
      await row.click();
      // CodeMirror mounts in an effect after the detail view renders.
      await page.waitForSelector(".detail .pane .cm-content, .detail .pane .message");
      return;
    }
  }
  throw new Error(`No row named ${name}`);
}

type Look = "chromium" | "firefox";
/** The look the panel loads with: Firefox's in Firefox, as the extension there has. */
const BASE_LOOK: Look = IN_FIREFOX ? "firefox" : "chromium";
/** The looks to screenshot: in Chrome both, so each is reviewed; in Firefox its own. */
const LOOKS: Look[] = IN_FIREFOX ? ["firefox"] : ["chromium", "firefox"];
/** Screenshots taken in Firefox start with `in-firefox-`, so they don't overwrite Chrome's. */
const BASE_PREFIX = IN_FIREFOX ? "in-firefox-" : "";

/** Prefixes the review screenshots of Firefox's look (see `showLook`). */
let shotPrefix = BASE_PREFIX;

const shotPath = (name: string) => resolve(SCREENSHOTS, `${shotPrefix}${name}.png`);

/**
 * Shows the panel in Chromium's look or Firefox's (spec "Look and feel"), and names the screenshots after it: in
 * Chrome, Firefox's start with `firefox-look-`.
 */
async function showLook(look: Look): Promise<void> {
  if (look === BASE_LOOK) return;
  shotPrefix = "firefox-look-";
  await page.goto(`${panelUrl}?browser=firefox`);
  await page.waitForSelector("[data-browser=firefox] .request-list tbody tr");
}

/**
 * Light or dark. Chrome emulates the OS setting. Puppeteer can't over WebDriver BiDi, so Firefox sets what real
 * DevTools sets, the panel's `data-theme` (src/ui/theme.ts).
 */
async function setScheme(scheme: "light" | "dark"): Promise<void> {
  if (!IN_FIREFOX) return page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: scheme }]);
  await page.evaluate((scheme) => {
    document.documentElement.dataset.theme = scheme;
  }, scheme);
}

/**
 * Saves a screenshot for review. Headless Chrome at deviceScaleFactor 2 paints row hover at the wrong position (the
 * DOM's :hover is right), so the mouse first leaves the page.
 */
async function screenshot(name: string): Promise<void> {
  await mouseAway();
  await settled();
  await page.screenshot({ path: shotPath(name) });
}

/**
 * Waits two frames, so CodeMirror has measured what it drew: before that it places line numbers by estimated line
 * heights, and Firefox can capture that first frame.
 */
const settled = () =>
  page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

/**
 * Moves the mouse where it hovers nothing: off the page in Chrome. Firefox refuses moves outside the viewport, so
 * there it goes to the bottom left corner, below the request list's rows.
 */
async function mouseAway(): Promise<void> {
  if (!IN_FIREFOX) return page.mouse.move(-1, -1);
  const height = page.viewport()?.height ?? 0;
  await page.mouse.move(0, height - 1);
}

/** A mouse position clamped to the viewport in Firefox, which refuses moves outside it (Chrome allows them). */
function reachable(x: number, y: number): { x: number; y: number } {
  if (!IN_FIREFOX) return { x, y };
  const { width = 0, height = 0 } = page.viewport() ?? {};
  return { x: Math.max(0, Math.min(x, width - 1)), y: Math.max(0, Math.min(y, height - 1)) };
}

/**
 * What a copy in `selector` puts on the clipboard, read from a synthetic copy event (the real clipboard is shared with
 * the OS). Read from the event's own `clipboardData`: Firefox's constructor copies the one passed in.
 */
const copyFrom = (selector: string) =>
  page.$eval(selector, (content) => {
    const event = new ClipboardEvent("copy", { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
    content.dispatchEvent(event);
    return event.clipboardData?.getData("text/plain") ?? "";
  });

const listPaneBox = () =>
  page.$eval(".list-pane", (pane) => {
    const { width, right } = pane.getBoundingClientRect();
    return { width, right };
  });

/** The splitter between the request list and the detail view (`vertical`), or the text viewer's (`horizontal`). */
async function splitterBox(orientation: "vertical" | "horizontal" = "vertical") {
  const box = await (await page.$(`.splitter[aria-orientation=${orientation}]`))?.boundingBox();
  if (!box) throw new Error(`No ${orientation} splitter`);
  return box;
}

/** Drags the splitter between the request list and the detail view to `x`. */
async function dragSplitter(x: number): Promise<void> {
  const box = await splitterBox();
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  const to = reachable(x, y);
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
}

/** Drags the splitter above the text viewer to `y`. */
async function dragViewerSplitter(y: number): Promise<void> {
  const box = await splitterBox("horizontal");
  const x = box.x + box.width / 2;
  await page.mouse.move(x, box.y + box.height / 2);
  await page.mouse.down();
  const to = reachable(x, y);
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
}

/** The heights of the EDN editor and the string viewer under it, and the viewer's top. */
const viewerBoxes = () =>
  page.$eval(".pane", (pane) => {
    const editor = (pane.querySelector(":scope > .code-view") as HTMLElement).getBoundingClientRect();
    const viewer = (pane.querySelector(".string-viewer") as HTMLElement).getBoundingClientRect();
    return { editor: editor.height, viewer: viewer.height, top: viewer.top };
  });

/** CodeMirror links its view from the content DOM; tests read the editor's state through it. */
type ViewDom = { cmTile: { root: { view: EditorView } } };

/** The EDN pane's selection, document and its length. */
const ednSelection = () =>
  page.$eval(".pane .cm-content", (content) => {
    const { state } = (content as unknown as ViewDom).cmTile.root.view;
    const { from, to } = state.selection.main;
    return { from, to, text: state.sliceDoc(from, to), doc: state.doc.toString(), length: state.doc.length };
  });

/** The string viewer's header texts (kind, path, line count) and its document. */
const viewer = () =>
  page.$eval(".string-viewer", (viewer) => {
    const content = viewer.querySelector(".cm-content") as unknown as ViewDom;
    return {
      header: [...viewer.querySelectorAll(".string-viewer-header .path, .string-viewer-header .label")].map(
        (element) => element.textContent,
      ),
      text: content.cmTile.root.view.state.doc.toString(),
    };
  });

/** The EDN pane's string chips: each label and the text right after it. */
const chips = () =>
  page.$$eval(".pane .cm-string-chip", (chips) =>
    chips.map((chip) => {
      const { view } = (chip.closest(".cm-content") as unknown as ViewDom).cmTile.root;
      const at = view.posAtDOM(chip);
      return { label: (chip as HTMLElement).dataset.text, next: view.state.sliceDoc(at, at + 11) };
    }),
  );

/** Double-clicks the character at `offset` in the EDN pane, on its left or right half. */
async function doubleClickEdn(offset: number, half: "left" | "right"): Promise<void> {
  const point = await page.$eval(
    ".pane .cm-content",
    (content, offset, half) => {
      const { view } = (content as unknown as ViewDom).cmTile.root;
      const start = view.coordsAtPos(offset, 1);
      const end = view.coordsAtPos(offset + 1, -1);
      if (!start || !end) return null;
      const quarter = (end.right - start.left) / 4;
      return { x: half === "left" ? start.left + quarter : end.right - quarter, y: (start.top + start.bottom) / 2 };
    },
    offset,
    half,
  );
  if (!point) throw new Error(`Offset ${offset} isn't drawn`);
  await page.mouse.click(point.x, point.y, { count: 2 });
}

/** Presses Cmd+`key` (Ctrl+`key` on Linux and Windows). */
async function pressMod(key: KeyInput): Promise<void> {
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  await page.keyboard.down(mod);
  await page.keyboard.press(key);
  await page.keyboard.up(mod);
}

const ednText = () =>
  // biome-ignore lint/performance/useDomNodeTextContent: the rendered text, with line breaks between CodeMirror's lines
  page.$eval(".pane .cm-content", (content) => (content as HTMLElement).innerText);
const pressedViewMode = () => page.$eval(".segmented button.selected", (button) => button.textContent);

/** Clicks on the first occurrence of `text` inside the EDN pane, placing the cursor there. */
async function clickInEdn(text: string): Promise<void> {
  const box = await page.evaluate((needle) => {
    const content = document.querySelector(".pane .cm-content");
    const walker = document.createTreeWalker(content as Node, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(needle) ?? -1;
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 1);
      const rect = range.getBoundingClientRect();
      return { x: rect.left + 1, y: rect.top + rect.height / 2 };
    }
    return null;
  }, text);
  if (!box) throw new Error(`${text} not visible in the EDN pane`);
  await page.mouse.click(box.x, box.y);
}

describe("request list", () => {
  it("lists Fetch/XHR requests in start order, without other resource types", async () => {
    const names = await rowNames();
    expect(names.slice(0, 3)).toEqual(["42", "orders", "feed?page=2&size=20"]);
    expect(names).not.toContain("logo.png");
  });

  it("grays out requests without Transit and labels msgpack", async () => {
    const disabled = await page.$$eval(".request-list tr[aria-disabled=true]", (rows) =>
      rows.map((row) => (row as HTMLTableRowElement).cells[0]?.textContent),
    );
    expect(disabled).toEqual(["config", "health", "archive transit+msgpack (not supported)", "stream"]);
    const rows = await page.$$(".request-list tr[aria-disabled=true]");
    await rows[0]?.click();
    expect(await page.$(".detail")).toBeNull();
  });

  it("filters by a case-insensitive URL substring", async () => {
    await page.type(".filter input", "USERS");
    expect(await rowNames()).toEqual(["42", "999"]);
    await page.type(".filter input", "-nothing");
    await page.waitForSelector(".empty");
    expect(await page.$eval(".empty", (empty) => empty.textContent)).toBe("No requests match the filter");
  });

  it("clears the list and resets the detail view", async () => {
    await selectRow("42");
    await page.click("button[aria-label=Clear]");
    await page.waitForSelector(".empty");
    expect(await page.$eval(".empty", (empty) => empty.textContent)).toBe("No Transit requests yet");
    expect(await page.$(".detail")).toBeNull();
  });

  it("remembers the Keep log checkbox", async () => {
    const keepLog = () => page.$eval(".checkbox input", (input) => (input as HTMLInputElement).checked);
    expect(await page.$eval(".checkbox", (label) => label.textContent)).toBe("Keep log");
    expect(await keepLog()).toBe(false);
    await page.click(".checkbox");
    expect(await keepLog()).toBe(true);
    await page.reload();
    await page.waitForSelector(".request-list tbody tr");
    expect(await keepLog()).toBe(true);
    await page.click(".checkbox input");
    await page.reload();
    await page.waitForSelector(".request-list tbody tr");
    expect(await keepLog()).toBe(false);
  });
});

describe("detail view", () => {
  it("shows the decoded response as EDN with the request in the header", async () => {
    await selectRow("42");
    expect(await page.$eval(".summary", (summary) => summary.textContent)).toBe(
      "GEThttps://app.example.com/api/users/42200 OK",
    );
    const edn = await ednText();
    expect(edn).toContain(':user/id #uuid "550e8400-e29b-41d4-a716-446655440000"');
    expect(edn).toContain(":user/roles #{:admin :dev}");
    expect(edn).toContain(":user/big-id 9007199254740993");
  });

  it("switches between request payload and response body", async () => {
    await selectRow("orders");
    expect(await ednText()).toContain(":order/id 1004");
    await page.click("[role=tab]::-p-text(Payload)");
    await page.waitForFunction(() =>
      document.querySelector(".pane .cm-content")?.textContent?.includes(":order/items"),
    );
    expect(await ednText()).toBe('{:order/items [{:item/sku "A-1" :item/qty 2}]}');
  });

  it("opens the side that carries Transit and says when the other side isn't", async () => {
    await selectRow("events");
    expect(await ednText()).toBe("{:ok? true}");
    await page.click("[role=tab]::-p-text(Payload)");
    await page.waitForSelector(".message");
    expect(await page.$eval(".message", (message) => message.textContent)).toBe("Not Transit");
  });

  it("switches view modes and remembers the choice", async () => {
    await selectRow("42");
    const editors = (count: number) =>
      page.waitForFunction((n) => document.querySelectorAll(".cm-editor").length === n, {}, count);
    expect(await pressedViewMode()).toBe("EDN");
    await editors(1);
    await page.click(".segmented button:nth-child(2)");
    await editors(2);
    await page.click(".segmented button:nth-child(3)");
    await editors(1);
    expect(await page.$eval(".cm-content", (content) => content.textContent)).toContain('"~:user/id"');
    await page.reload();
    await page.waitForSelector(".request-list tbody tr");
    await selectRow("42");
    expect(await pressedViewMode()).toBe("Transit");
  });

  it("selects a whole form by double-clicking either of its brackets", async () => {
    await selectRow("42");
    const { doc } = await ednSelection();
    const orders = doc.indexOf("[{:order/id");
    const order = orders + 1;
    const path = () => page.$eval(".path-footer .path", (element) => element.textContent);

    // `[{` sit side by side: each half picks its own bracket's form.
    await doubleClickEdn(order, "left");
    const map = await ednSelection();
    expect(map.from).toBe(order);
    expect(map.text.startsWith("{:order/id 1001")).toBe(true);
    expect(map.text.endsWith(":item/price 9.99M}]}")).toBe(true);
    expect(await path()).toBe("[:user/orders 0]");

    await doubleClickEdn(orders, "right");
    const vector = await ednSelection();
    expect(vector.from).toBe(orders);
    expect(vector.text.endsWith("}]")).toBe(true);
    expect(await path()).toBe("[:user/orders]");

    // The closing bracket selects the same form as the opening one.
    await doubleClickEdn(map.to - 1, "left");
    expect(await ednSelection()).toMatchObject({ from: map.from, to: map.to });

    // Elsewhere, double-click selects a word as usual.
    await doubleClickEdn(doc.indexOf("order/total") + 1, "left");
    expect((await ednSelection()).text).toBe("order");
  });

  it("expands the selection form by form with Cmd+I, up to the whole multi-MB body", async () => {
    await selectRow("large");
    await clickInEdn(":row/id");
    const sizes: number[] = [];
    for (let press = 0; press < 8; press++) {
      await pressMod("i");
      const { from, to } = await ednSelection();
      if (to - from === sizes.at(-1)) break;
      sizes.push(to - from);
    }
    const { length } = await ednSelection();
    // The keyword, its row map, the 20,000-row vector, then the whole document.
    expect(sizes.at(-1)).toBe(length);
    expect(sizes.at(-2)).toBe(length - "{:report/rows ".length - "}".length);
  });

  it("shows decode errors and marks them in the raw body", async () => {
    await selectRow("broken");
    await page.click(".segmented button:nth-child(2)");
    expect(await page.$eval(".message.error", (message) => message.textContent)).toContain("Could not decode Transit");
    await page.waitForSelector(".cm-lintRange-error");
  });

  it("marks unknown tags", async () => {
    await selectRow("search?q=transit&limit=50");
    await page.waitForSelector(".cm-lintRange-warning");
    expect(await page.$eval(".cm-lintRange-warning", (mark) => mark.textContent)).toContain("#money/amount");
  });

  it("shows and copies the path of the value at the cursor", async () => {
    await selectRow("42");
    expect(await page.$eval(".path-footer", (footer) => footer.textContent)).toBe(
      "Place the cursor on a value to see its path",
    );
    // The highlighter puts a string's quotes in separate text nodes, so look for the contents.
    await clickInEdn("C-3");
    await page.waitForSelector(".path-footer .path");
    expect(await page.$eval(".path-footer .path", (path) => path.textContent)).toBe(
      "[:user/orders 2 :order/items 0 :item/sku]",
    );
    await page.click(".path-footer button::-p-text(Copy path)");
    await page.waitForFunction(() => document.querySelector(".path-footer button")?.textContent === "Copied");
  });

  it("opens a string with Enter, as plain text, and follows the cursor from string to string", async () => {
    await selectRow("payments");
    // Nothing on anything but a string, and no button in the footer: chips and Enter open strings.
    await clickInEdn(":error/code");
    await page.keyboard.press("Enter");
    expect(await page.$(".string-viewer")).toBeNull();
    expect(await page.$$eval(".path-footer button", (buttons) => buttons.map((button) => button.textContent))).toEqual([
      "Copy path",
    ]);
    await clickInEdn("clojure.lang.ExceptionInfo");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".string-viewer .cm-content");
    const trace = await viewer();
    expect(trace.header).toEqual(["Text", "[:error/stacktrace]", "13 lines"]);
    expect(trace.text.split("\n").slice(0, 2)).toEqual([
      'clojure.lang.ExceptionInfo: Card declined: "insufficient_funds" {:payment/amount 10.00M, :payment/currency :EUR}',
      "\tat shop.payments.gateway$charge_BANG_.invokeStatic(gateway.clj:88)",
    ]);

    // Select all and copy gives the string itself, not its escaped EDN form.
    await page.click(".string-viewer .cm-content");
    await pressMod("a");
    expect(await copyFrom(".string-viewer .cm-content")).toBe(trace.text);

    // Follows the cursor onto another string, and keeps it when the cursor leaves strings.
    await clickInEdn("Card declined");
    // The editor gets its new document in an effect, after the header.
    await page.waitForFunction(() => document.querySelector(".string-viewer .cm-content")?.textContent?.length === 35);
    expect(await viewer()).toEqual({
      header: ["Text", "[:error/message]", "1 line"],
      text: 'Card declined: "insufficient_funds"',
    });
    await clickInEdn(":error/code");
    expect(await page.$eval(".path-footer .path", (path) => path.textContent)).toBe("[:error/code]");
    expect((await viewer()).header[1]).toBe("[:error/message]");

    // Cmd+F in the viewer searches the viewer.
    await page.click(".string-viewer .cm-content");
    await pressMod("f");
    await page.waitForSelector(".string-viewer .cm-search");
    expect(await page.$$(".cm-search")).toHaveLength(1);

    await page.click("button[aria-label='Close string']");
    expect(await page.$(".string-viewer")).toBeNull();

    // Closes with the body it belongs to.
    await page.click(".cm-string-chip");
    await page.waitForSelector(".string-viewer");
    await page.click("[role=tab]::-p-text(Payload)");
    await page.waitForFunction(() => !document.querySelector(".string-viewer"));
  });

  it("marks strings with line breaks with a chip that opens them", async () => {
    await selectRow("payments");
    // One chip, right before the stack trace's opening quote; none for short single-line strings.
    expect(await chips()).toEqual([{ label: "13 lines", next: '"clojure.la' }]);

    // Not part of the text: neither drawn as text nor copied.
    expect(await ednText()).not.toContain("13 lines");
    await page.click(".pane .cm-content");
    await pressMod("a");
    expect(await copyFrom(".pane .cm-content")).toBe((await ednSelection()).doc);

    // Opens the viewer on its string, with the cursor in it.
    await page.click(".cm-string-chip");
    await page.waitForSelector(".string-viewer .cm-content");
    expect(await page.$eval(".string-viewer-header .path", (path) => path.textContent)).toBe("[:error/stacktrace]");
    expect(await page.$eval(".path-footer .path", (path) => path.textContent)).toBe("[:error/stacktrace]");

    // With the viewer showing another string, switches back to the chip's.
    await clickInEdn("Card declined");
    await page.waitForFunction(
      () => document.querySelector(".string-viewer-header .path")?.textContent === "[:error/message]",
    );
    await page.click(".cm-string-chip");
    await page.waitForFunction(
      () => document.querySelector(".string-viewer-header .path")?.textContent === "[:error/stacktrace]",
    );
  });

  it("marks EDN, JSON and long strings, and opens EDN and JSON pretty-printed", async () => {
    await selectRow("17");
    const labels = (await chips()).map(({ label }) => label);
    expect(labels).toEqual(["EDN", "JSON", "131 chars"]);

    // EDN: printed like the EDN pane, with folding and form selection, numbers as written.
    await page.click(".cm-string-chip[data-text=EDN]");
    await page.waitForSelector(".string-viewer .cm-content");
    expect(await viewer()).toEqual({
      header: ["EDN", "[:job/payload]", "8 lines"],
      text: [
        '{:email/to "ada@example.com"',
        " :email/template :receipt",
        " :email/vars {:order/id 1004",
        "              :order/total 19.98M",
        '              :order/items [{:item/sku "A-1" :item/qty 2 :item/price 9.99M}]}',
        " :email/tags #{:transactional :receipt}",
        ' :email/send-at #inst "2026-10-05T10:00:00.000-00:00"',
        " :email/backoff 1.0}",
      ].join("\n"),
    });
    expect(await page.$(".string-viewer .cm-foldGutter")).not.toBeNull();
    await screenshot("string-viewer-edn");

    // JSON: indented, every number as sent.
    await page.click(".cm-string-chip[data-text=JSON]");
    await page.waitForFunction(() => document.querySelector(".string-viewer-header .label")?.textContent === "JSON");
    // The editor gets its new document in an effect, after the header.
    await page.waitForFunction(() =>
      document.querySelector(".string-viewer .cm-content")?.textContent?.includes('"event"'),
    );
    expect(await viewer()).toEqual({
      header: ["JSON", "[:job/webhook]", "10 lines"],
      text: [
        "{",
        '  "event": "payment.succeeded",',
        '  "id": 12345678901234567890,',
        '  "amount": 12.50,',
        '  "currency": "EUR",',
        '  "metadata": {',
        '    "order_id": 1004,',
        '    "tags": []',
        "  }",
        "}",
      ].join("\n"),
    });

    // Long single-line text: wrapped in the viewer.
    await page.click(".cm-string-chip[data-text='131 chars']");
    await page.waitForSelector(".string-viewer .cm-lineWrapping");
    expect((await viewer()).header).toEqual(["Text", "[:job/callback]", "1 line"]);

    // Brackets alone don't make EDN.
    await clickInEdn("[retry]");
    await page.waitForFunction(
      () => document.querySelector(".string-viewer-header .path")?.textContent === "[:job/note]",
    );
    expect((await viewer()).header[0]).toBe("Text");
  });

  it("fits the string viewer in a narrow panel, side by side", async () => {
    await page.setViewport({ width: 560, height: 650, deviceScaleFactor: 2 });
    await selectRow("payments");
    await page.click(".segmented button:nth-child(2)");
    await page.waitForFunction(() => document.querySelectorAll(".cm-editor").length === 2);
    // The stack trace's text starts past the pane's edge, after its chip; the message's is in view.
    await clickInEdn("Card");
    await page.waitForSelector(".path-footer .path");
    await screenshot("path-footer-narrow");
    await page.click(".cm-string-chip");
    await page.waitForSelector(".string-viewer .cm-content");
    const overflow = await page.$eval(".string-viewer-header", (header) =>
      [...header.children].map((child) => child.getBoundingClientRect().right - header.getBoundingClientRect().right),
    );
    expect(Math.max(...overflow)).toBeLessThanOrEqual(0);
    await screenshot("string-viewer-narrow");
  });

  it("resizes the string viewer by dragging its top border, keeping the height for other strings and requests", async () => {
    const openTrace = async () => {
      await page.click(".cm-string-chip");
      await page.waitForSelector(".string-viewer .cm-content");
    };
    // An odd height splits the space into half pixels, as on CI's Linux runners: dragging rounds to whole pixels.
    await page.setViewport({ width: 1300, height: 651, deviceScaleFactor: 2 });
    await selectRow("payments");
    await openTrace();
    const before = await viewerBoxes();
    // Half the space at first, with the splitter centered on the viewer's border, like DevTools' drawer resizer.
    expect(Math.abs(before.viewer - before.editor)).toBeLessThanOrEqual(1);
    const splitter = await splitterBox("horizontal");
    expect(splitter.y + splitter.height / 2).toBe(before.top);
    await dragViewerSplitter(before.top - 150);
    const resized = await viewerBoxes();
    expect(resized.viewer).toBe(Math.round(before.viewer + 150));
    await screenshot("string-viewer-resized");

    // Kept for another string, after closing, and for another request.
    await clickInEdn("Card declined");
    await page.waitForFunction(
      () => document.querySelector(".string-viewer-header .path")?.textContent === "[:error/message]",
    );
    expect((await viewerBoxes()).viewer).toBe(resized.viewer);
    await page.click("button[aria-label='Close string']");
    await openTrace();
    expect((await viewerBoxes()).viewer).toBe(resized.viewer);
    await selectRow("42");
    await selectRow("payments");
    await openTrace();
    expect((await viewerBoxes()).viewer).toBe(resized.viewer);

    // Either pane keeps 50px at the edges.
    await dragViewerSplitter(0);
    expect((await viewerBoxes()).editor).toBe(50);
    await dragViewerSplitter(5000);
    expect((await viewerBoxes()).viewer).toBe(50);

    // A shorter panel shrinks a tall viewer down to the editor's minimum; it grows back when there is room again.
    await dragViewerSplitter(0);
    const tall = await viewerBoxes();
    await page.setViewport({ width: 1300, height: 400, deviceScaleFactor: 2 });
    expect((await viewerBoxes()).editor).toBe(50);
    expect((await viewerBoxes()).viewer).toBeLessThan(tall.viewer);
    await page.setViewport({ width: 1300, height: 651, deviceScaleFactor: 2 });
    expect(await viewerBoxes()).toEqual(tall);
  });

  it("copies a whole multi-MB body with select all, although only visible lines are drawn", async () => {
    await selectRow("large");
    await page.click(".pane .cm-content");
    await pressMod("a");
    const copied = await copyFrom(".pane .cm-content");
    expect(copied.length).toBeGreaterThan(5_000_000);
    expect(copied.startsWith("{:report/rows [{:row/id 0")).toBe(true);
    expect(copied.endsWith(":row/amount 19999.50M}]}")).toBe(true);
  });

  it("hides the request list to give the detail view the full width", async () => {
    await selectRow("42");
    await page.click("button[aria-label='Hide request list']");
    expect(await page.$(".request-list")).toBeNull();
    await page.click("button[aria-label='Show request list']");
    expect(await page.$(".request-list")).not.toBeNull();
  });

  it("resizes the request list by dragging the splitter on its border, and remembers the width", async () => {
    await selectRow("42");
    const before = await listPaneBox();
    const splitter = await splitterBox();
    // Centered on the list's border, like the Network panel's.
    expect(splitter.x + splitter.width / 2).toBe(before.right);
    await dragSplitter(before.right + 150);
    expect((await listPaneBox()).width).toBe(before.width + 150);
    await page.reload();
    await page.waitForSelector(".request-list tbody tr");
    await selectRow("42");
    expect((await listPaneBox()).width).toBe(before.width + 150);
  });

  it("keeps both panes usable when the splitter is dragged to either edge", async () => {
    await selectRow("42");
    await dragSplitter(0);
    expect((await listPaneBox()).width).toBe(50);
    await dragSplitter(5000);
    expect(1300 - (await listPaneBox()).right).toBe(30);
    await page.click("button[aria-label=Close]");
    expect(await page.$(".detail")).toBeNull();
  });

  it("shrinks a wide list to fit a narrower panel, and restores it when there is room again", async () => {
    await selectRow("42");
    await dragSplitter(1000);
    await page.setViewport({ width: 560, height: 650, deviceScaleFactor: 2 });
    expect((await listPaneBox()).width).toBe(530);
    await page.setViewport({ width: 1300, height: 650, deviceScaleFactor: 2 });
    expect((await listPaneBox()).width).toBe(1000);
  });

  it("fits the detail controls in a narrow panel (DevTools docked to the side)", async () => {
    await page.setViewport({ width: 560, height: 650, deviceScaleFactor: 2 });
    await selectRow("42");
    const overflow = await page.$eval(".segmented button:last-child", (button) => {
      const { right } = button.getBoundingClientRect();
      return right - window.innerWidth;
    });
    expect(overflow).toBeLessThanOrEqual(0);
    await screenshot("narrow");
  });

  it("closes the detail view", async () => {
    await selectRow("42");
    await page.click("button[aria-label=Close]");
    expect(await page.$(".detail")).toBeNull();
  });
});

describe("find bar", () => {
  /** The match count in the find bar under `scope`: its text, and its label for screen readers. */
  const findCount = (scope: string) =>
    page.$eval(`${scope} .cm-search-count`, (count) => ({
      text: count.textContent,
      label: count.getAttribute("aria-label"),
    }));
  /** Waits for the count to read `text`; on a timeout, the error says what the query and the count were. */
  async function waitForCount(scope: string, text: string, timeout?: number): Promise<void> {
    try {
      await page.waitForFunction(
        (scope, text) => document.querySelector(`${scope} .cm-search-count`)?.textContent === text,
        timeout === undefined ? {} : { timeout },
        scope,
        text,
      );
    } catch (error) {
      const state = await page.$eval(`${scope} .cm-search`, (bar) => ({
        query: (bar.querySelector("input[name=search]") as HTMLInputElement).value,
        count: bar.querySelector(".cm-search-count")?.textContent,
      }));
      throw new Error(`Expected the count "${text}", got ${JSON.stringify(state)}`, { cause: error });
    }
  }

  /** Puts the cursor at the start of the editor under `scope` and opens its find bar. */
  async function openFindBar(scope: string): Promise<void> {
    await page.$eval(`${scope} .cm-content`, (content) => {
      const { view } = (content as unknown as ViewDom).cmTile.root;
      view.dispatch({ selection: { anchor: 0 } });
      view.focus();
    });
    await pressMod("f");
    await page.waitForSelector(`${scope} .cm-search input[name=search]`);
  }

  /** Replaces the query in the find bar under `scope`. Cmd+A doesn't select a plain field's text in headless Chrome. */
  async function typeQuery(scope: string, text: string): Promise<void> {
    await page.click(`${scope} .cm-search input[name=search]`, { count: 3 });
    if (text === "") await page.keyboard.press("Backspace");
    else await page.keyboard.type(text);
  }

  it("counts the matches and tells which one is selected, in DevTools' wording", async () => {
    await selectRow("42");
    await openFindBar(".pane");
    expect(await findCount(".pane")).toEqual({ text: "", label: null });

    await page.keyboard.type(":item/sku");
    await waitForCount(".pane", "3 matches");
    expect((await findCount(".pane")).label).toBe("3 matches");
    await page.keyboard.press("Enter");
    await waitForCount(".pane", "1 of 3");
    expect((await findCount(".pane")).label).toBe("Shows result 1 of 3");
    await page.keyboard.press("Enter");
    await waitForCount(".pane", "2 of 3");
    await page.keyboard.down("Shift");
    await page.keyboard.press("Enter");
    await page.keyboard.up("Shift");
    await waitForCount(".pane", "1 of 3");
    // Moving the cursor off the match.
    await clickInEdn(":user/name");
    await waitForCount(".pane", "3 matches");

    await typeQuery(".pane", ":ITEM/SKU");
    await waitForCount(".pane", "3 matches");
    await page.click(".pane .cm-search input[name=case]");
    await waitForCount(".pane", "0 of 0");
    expect((await findCount(".pane")).label).toBe("Shows result 0 of 0");
    await page.click(".pane .cm-search input[name=case]");

    await page.click(".pane .cm-search input[name=re]");
    await typeQuery(".pane", ":item/(sku|qty)");
    await waitForCount(".pane", "6 matches");
    // An invalid pattern finds nothing.
    await typeQuery(".pane", ":item/(sku");
    await waitForCount(".pane", "0 of 0");
    await typeQuery(".pane", "");
    await waitForCount(".pane", "");
  });

  it("shows a selection over a match in the selection color, but the current match in its own", async () => {
    /** The color painted behind the character at `offset` of the EDN pane, and the color of each CSS variable. */
    const painted = (offset: number) =>
      page.$eval(
        ".pane .cm-content",
        (content, offset) => {
          const { view } = (content as unknown as ViewDom).cmTile.root;
          const coords = view.coordsAtPos(offset, 1);
          if (!coords) throw new Error(`Offset ${offset} isn't drawn`);
          let element = document.elementFromPoint(coords.left + 2, (coords.top + coords.bottom) / 2);
          // The first background up from the text; the selection layer under the text doesn't count.
          while (element && getComputedStyle(element).backgroundColor === "rgba(0, 0, 0, 0)") {
            element = element.parentElement;
          }
          const color = (name: string) => {
            const probe = document.createElement("div");
            probe.style.backgroundColor = `var(${name})`;
            document.body.append(probe);
            const value = getComputedStyle(probe).backgroundColor;
            probe.remove();
            return value;
          };
          return {
            at: element ? getComputedStyle(element).backgroundColor : null,
            selection: color("--selection"),
            current: color("--search-match-current"),
          };
        },
        offset,
      );
    const coordsOf = (offset: number) =>
      page.$eval(
        ".pane .cm-content",
        (content, offset) => {
          const coords = (content as unknown as ViewDom).cmTile.root.view.coordsAtPos(offset, 1);
          if (!coords) throw new Error(`Offset ${offset} isn't drawn`);
          return { x: coords.left + 1, y: (coords.top + coords.bottom) / 2 };
        },
        offset,
      );

    await selectRow("42");
    await openFindBar(".pane");
    await page.keyboard.type(":item/sku");
    await waitForCount(".pane", "3 matches");
    const { doc } = await ednSelection();
    const first = doc.indexOf(":item/sku");
    // Selecting with the mouse from before the match into its middle.
    const start = await coordsOf(first - 2);
    const end = await coordsOf(first + 5);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 5 });
    await page.mouse.up();
    let colors = await painted(first + 2);
    expect(colors.at).toBe(colors.selection);

    // Stepping to a match selects it, and it keeps the current match's color.
    await pressMod("g");
    await waitForCount(".pane", "2 of 3");
    colors = await painted(doc.indexOf(":item/sku", first + 1) + 2);
    expect(colors.at).toBe(colors.current);
  });

  it("agrees with the Search pane, and counts a result opened from it", async () => {
    await page.click("button[aria-label=Search]");
    await page.keyboard.type(":item/sku");
    await page.keyboard.press("Enter");
    await page.waitForSelector(".search-match");
    // 42 comes first: its match rows run up to the next request's row.
    const rows42 = await page.$$eval(".search-results-content > *", (items) => {
      const next = items.findIndex((item, i) => i > 0 && item.classList.contains("search-request"));
      return items.slice(1, next).filter((item) => item.classList.contains("search-match")).length;
    });
    expect(rows42).toBe(3);
    await page.click(".search-match");
    await page.waitForFunction(() => document.querySelector(".summary .url")?.textContent?.endsWith("/users/42"));
    await page.waitForSelector(".pane .cm-content");
    // Focusing the editor keeps its selection, unlike a click.
    await page.focus(".pane .cm-content");
    await pressMod("f");
    await waitForCount(".pane", "1 of 3");
  });

  it("fits a narrow pane, side by side, clear of its close button", async () => {
    await page.setViewport({ width: 560, height: 650, deviceScaleFactor: 2 });
    await selectRow("42");
    await page.click(".segmented button:nth-child(2)");
    await page.waitForFunction(() => document.querySelectorAll(".cm-editor").length === 2);
    // Wider fonts (Linux) give the field a wider minimum size, which ran under the button. A bigger font does the same
    // on macOS, where the system font is narrow enough to hide it.
    await page.addStyleTag({ content: ".cm-panel.cm-search input[name=search] { font-size: 16px !important }" });
    await openFindBar(".pane");
    await page.keyboard.type("order");
    await waitForCount(".pane", "16 matches");
    const edges = await page.$eval(".pane .cm-search", (bar) => {
      const box = (selector: string) => (bar.querySelector(selector) as HTMLElement).getBoundingClientRect();
      return {
        field: box("input[name=search]").right,
        close: box("[name=close]").left,
        count: box(".cm-search-count").right,
        bar: bar.getBoundingClientRect().right,
      };
    });
    expect(edges.field).toBeLessThanOrEqual(edges.close);
    expect(edges.count).toBeLessThanOrEqual(edges.bar);
  });

  it("counts in the string viewer's find bar too", async () => {
    await selectRow("payments");
    await page.click(".cm-string-chip");
    await page.waitForSelector(".string-viewer .cm-content");
    await openFindBar(".string-viewer");
    await page.keyboard.type("at ");
    const expected = ((await viewer()).text.toLowerCase().match(/at /g) ?? []).length;
    expect(expected).toBeGreaterThan(1);
    await waitForCount(".string-viewer", `${expected} matches`);
    // The EDN pane's own find bar isn't open.
    expect(await page.$$(".cm-search")).toHaveLength(1);
  });

  it("counts a multi-MB body in slices, without blocking typing", async () => {
    await selectRow("large");
    await openFindBar(".pane");
    await page.evaluate(() => {
      const durations: number[] = [];
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) durations.push(entry.duration);
      }).observe({ type: "longtask" });
      (window as unknown as { longTasks: number[] }).longTasks = durations;
    });
    // 5 MB of EDN takes a few hundred ms to count (src/ui/find-bar.ts); a new query drops the count in progress.
    await page.keyboard.type("e");
    await page.keyboard.type("zzz");
    await waitForCount(".pane", "0 of 0");
    await typeQuery(".pane", "e");
    await waitForCount(".pane", "200001 matches", 10_000);
    // Counted in one go, it takes one task of about 260 ms (measured on an M-series Mac); in slices, no task reaches
    // the 50 ms that makes a long task.
    const longest = await page.evaluate(() => Math.max(0, ...(window as unknown as { longTasks: number[] }).longTasks));
    expect(longest).toBeLessThan(100);
  });
});

describe("search all requests", () => {
  const searchFocused = () => page.evaluate(() => document.activeElement?.matches(".search-field input"));
  const summary = () => page.$eval(".search-summary", (element) => element.textContent);

  /** Types a query into the Search pane, replacing the last one, and waits for the search to finish. */
  async function searchAll(text: string): Promise<void> {
    await page.click(".search-field input", { count: 3 });
    await page.keyboard.type(text);
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => {
      const summary = document.querySelector(".search-summary")?.textContent ?? "";
      return (
        summary.startsWith("Search finished.") ||
        document.querySelector(".search-summary .error, .search-empty[role=status]") !== null
      );
    });
  }
  const noMatches = () => page.$eval(".search-empty[role=status]", (element) => element.textContent);

  /** The result rows in view: `# name` for a request, `## label` for Payload/Response, `line: text` for a match. */
  const results = () =>
    page.$$eval(".search-results-content > *", (items) =>
      items.map((item) => {
        if (item.classList.contains("search-request"))
          return `# ${item.querySelector(".name")?.firstChild?.textContent}`;
        if (item.classList.contains("search-label")) return `## ${item.textContent}`;
        const line = item.querySelector(".line-number")?.textContent;
        return `${line}: ${item.querySelector(".content")?.textContent}`;
      }),
    );

  it("opens with Cmd+F outside the editors, and leaves Cmd+F in an editor to its find bar", async () => {
    // Nothing open, focus on the page.
    await page.click(".request-list th.name");
    await pressMod("f");
    await page.waitForSelector(".search-sidebar:not([hidden])");
    expect(await searchFocused()).toBe(true);

    // A request open, focus on its header.
    await selectRow("42");
    await page.click(".summary .url");
    await pressMod("f");
    expect(await searchFocused()).toBe(true);
    expect(await page.$(".cm-search")).toBeNull();

    // In an editor: the editor's own find bar.
    await page.click(".pane .cm-content");
    await pressMod("f");
    await page.waitForSelector(".pane .cm-search");
    expect(await page.evaluate(() => document.activeElement?.matches(".cm-search input[name=search]"))).toBe(true);
  });

  it("opens and closes with the toolbar button, keeping the results", async () => {
    await page.click("button[aria-label=Search]");
    expect(await searchFocused()).toBe(true);
    expect(await page.$eval(".search-empty", (element) => element.textContent)).toBe(
      "No search resultsType and press ↩ to search",
    );
    await searchAll(":item/sku");
    await page.click("button[aria-label='Close search']");
    expect(await page.$(".search-sidebar[hidden]")).not.toBeNull();
    expect(await page.$eval("button[aria-label=Search]", (button) => button.ariaPressed)).toBe("false");
    await page.click("button[aria-label=Search]");
    expect((await results())[0]).toBe("# 42");
  });

  it("lists every match in every request, grouped by request, payload before response", async () => {
    await page.click("button[aria-label=Search]");
    await searchAll(":item/sku");
    // Transit sends a repeated key once and then as a cache code, so the raw body of 42 has one of the three.
    expect(await results()).toEqual([
      "# 42",
      '18: :order/items [{:item/sku "A-1" :item/qty 2 :item/price 9.99M}]}',
      '22: :order/items [{:item/sku "B-7" :item/qty 2 :item/price 9.99M}]}',
      '26: :order/items [{:item/sku "C-3" :item/qty 2 :item/price 9.99M}]}]}',
      "# orders",
      "## Payload",
      '1: {:order/items [{:item/sku "A-1" :item/qty 2}]}',
      "## Response",
      '4: :order/items [{:item/sku "A-1" :item/qty 2 :item/price 9.99M}]}',
      "# feed",
      '4: :order/items [{:item/sku "Z-9" :item/qty 2 :item/price 9.99M}]}',
      '8: :order/items [{:item/sku "Z-8" :item/qty 2 :item/price 9.99M}]}]',
      "# 17",
      expect.stringMatching(/^3: …l 19\.98M, :order\/items \[\{:item\/sku \\"A-1\\"/),
    ]);
    expect(await summary()).toBe("Search finished.Found 8 matches in 4 requests.");
  });

  it("opens a result's request at the match, and carries the search to the pane's find bar", async () => {
    await page.click("button[aria-label=Search]");
    await searchAll(":item/sku");
    // The payload match under "orders".
    await page.click(".search-label + .search-match");
    await page.waitForSelector("[role=tab][aria-selected=true]::-p-text(Payload)");
    await page.waitForFunction(() =>
      document.querySelector(".pane .cm-content")?.textContent?.includes(":order/items"),
    );
    expect(await page.$eval(".request-list tr.selected td", (cell) => cell.textContent)).toBe("orders");
    expect((await ednSelection()).text).toBe(":item/sku");

    await page.click(".pane .cm-content");
    await pressMod("f");
    await page.waitForSelector(".pane .cm-search");
    expect(await page.$eval(".cm-search input[name=search]", (input) => (input as HTMLInputElement).value)).toBe(
      ":item/sku",
    );
  });

  it("steps to the next match in the body with Cmd+G, without opening the find bar", async () => {
    await page.click("button[aria-label=Search]");
    await searchAll(":item/sku");
    // The first of the three matches in 42.
    await page.click(".search-match");
    await page.waitForFunction(() => document.querySelector(".summary .url")?.textContent?.endsWith("/users/42"));
    await page.waitForSelector(".pane .cm-content");
    const first = await ednSelection();
    expect(first.text).toBe(":item/sku");
    // Focusing the editor keeps its selection, unlike a click.
    await page.focus(".pane .cm-content");
    await pressMod("g");
    const next = await ednSelection();
    expect(next.text).toBe(":item/sku");
    expect(next.from).toBe(first.doc.indexOf(":item/sku", first.to));
    expect(await page.$(".cm-search")).toBeNull();
  });

  it("switches to side by side when the view mode hides the match", async () => {
    await selectRow("42");
    await page.click(".segmented button:nth-child(3)");
    await page.click("button[aria-label=Search]");
    await searchAll(":item/sku");
    await page.click(".search-match");
    await page.waitForFunction(() => document.querySelectorAll(".cm-editor").length === 2);
    expect(await pressedViewMode()).toBe("Side by side");
    expect((await ednSelection()).text).toBe(":item/sku");
  });

  it("matches case and regular expressions when asked, and reports an invalid pattern", async () => {
    await page.click("button[aria-label=Search]");
    await searchAll("ITEM/SKU");
    const ignoringCase = await summary();
    expect(ignoringCase).toMatch(/^Search finished\.Found \d+ matches in 4 requests\.$/);

    await page.click("button[aria-label='Enable case sensitive search']");
    await searchAll("ITEM/SKU");
    expect(await noMatches()).toBe("No matches foundNothing matched your search query");
    expect(await page.$(".search-summary")).toBeNull();
    await page.click("button[aria-label='Enable case sensitive search']");

    await page.click("button[aria-label='Enable regular expressions']");
    await searchAll(":item/(sku|qty)");
    const count = (text: string | null) => Number(/Found ([\d,]+)/.exec(text ?? "")?.[1]?.replace(",", ""));
    expect(count(await summary())).toBeGreaterThan(count(ignoringCase));

    await searchAll("(");
    expect(await page.$eval(".search-summary .error", (element) => element.textContent)).toMatch(/Invalid regular/);
  });

  it("drops requests that Clear removed from the results", async () => {
    await page.click("button[aria-label=Search]");
    await searchAll(":item/sku");
    await page.click("button[aria-label=Clear]");
    await page.waitForSelector(".search-empty[role=status]");
    expect(await noMatches()).toBe("No matches foundNothing matched your search query");
  });

  it("lists all matches of a multi-MB body, drawing only the rows in view", async () => {
    await page.click("button[aria-label=Search]");
    await searchAll(":row/id");
    expect(await summary()).toBe("Search finished.Found 20,000 matches in 1 request.");
    expect((await results()).length).toBeLessThan(100);

    await page.$eval(".search-results", (element) => {
      element.scrollTop = element.scrollHeight;
    });
    await page.waitForFunction(() =>
      document.querySelector(".search-match:last-child")?.textContent?.includes("19999"),
    );
    await page.click(".search-match:last-child");
    await page.waitForFunction(() => document.querySelector(".pane .cm-content") !== null);
    const selection = await ednSelection();
    expect(selection.text).toBe(":row/id");
    expect(selection.from).toBe(selection.doc.lastIndexOf(":row/id"));
    // Scrolled to the match: it is drawn, inside the editor's visible area.
    await page.waitForSelector(".pane .cm-selectionBackground");
    const inView = await page.$eval(".pane .cm-selectionBackground", (match) => {
      const box = match.getBoundingClientRect();
      const scroller = match.closest(".cm-scroller")?.getBoundingClientRect();
      return !!scroller && box.top >= scroller.top && box.bottom <= scroller.bottom;
    });
    expect(inView).toBe(true);
  });

  it("scrolls to a match in the request already open", async () => {
    await selectRow("large");
    await page.click("button[aria-label=Search]");
    await searchAll(":row/id");
    await page.$eval(".search-results", (element) => {
      element.scrollTop = element.scrollHeight;
    });
    await page.waitForFunction(() =>
      document.querySelector(".search-match:last-child")?.textContent?.includes("19999"),
    );
    await page.click(".search-match:last-child");
    await page.waitForFunction(() => document.querySelector(".pane .cm-selectionBackground"));
    const inView = await page.$eval(".pane .cm-selectionBackground", (match) => {
      const box = match.getBoundingClientRect();
      const scroller = match.closest(".cm-scroller")?.getBoundingClientRect();
      return !!scroller && box.top >= scroller.top && box.bottom <= scroller.bottom;
    });
    expect(inView).toBe(true);
  });

  it("resizes by dragging its border", async () => {
    await page.click("button[aria-label=Search]");
    const width = () => page.$eval(".search-sidebar", (element) => element.getBoundingClientRect().width);
    const before = await width();
    // The first vertical splitter is the Search pane's.
    await dragSplitter(before + 100);
    expect(await width()).toBe(before + 100);
  });
});

describe("keyboard shortcuts", () => {
  const MAC = process.platform === "darwin";
  const isOpen = () => page.$eval(".shortcuts", (popover) => popover.matches(":popover-open"));
  /** Each row of the popover: its action and its key caps (or the mouse action), as shown. */
  const rows = () =>
    page.$$eval(".shortcuts dl > div", (rows) =>
      rows.map((row) => ({
        action: row.querySelector("dt")?.textContent,
        keys: [...(row.querySelector("dd")?.querySelectorAll("kbd") ?? [])].map((kbd) => kbd.textContent),
        text: row.querySelector("dd")?.textContent,
      })),
    );

  it("lists the shortcuts with the platform's keys, from the toolbar's ? button", async () => {
    expect(await isOpen()).toBe(false);
    await page.click("button[aria-label='Keyboard shortcuts']");
    expect(await isOpen()).toBe(true);
    const shown = await rows();
    expect(shown).toContainEqual({
      action: "Expand the selection to the enclosing form",
      keys: MAC ? ["⌘", "I"] : ["Ctrl", "I"],
      text: MAC ? "⌘I" : "CtrlI",
    });
    expect(shown).toContainEqual({
      action: "Fold",
      keys: MAC ? ["⌘", "⌥", "["] : ["Ctrl", "Shift", "["],
      text: MAC ? "⌘⌥[" : "CtrlShift[",
    });
    expect(shown).toContainEqual({ action: "Select a form", keys: [], text: "Double-click a bracket" });
    expect(await page.$$eval(".shortcuts h2", (headings) => headings.map((h) => h.textContent))).toEqual([
      "Search",
      "EDN",
      "Folding",
    ]);
    // The Search button's tooltip names its shortcut, like DevTools' own tooltips.
    expect(await page.$eval("button[aria-label=Search]", (button) => button.title)).toBe(
      MAC ? "Search - ⌘ F" : "Search - Ctrl F",
    );
  });

  it("closes with the button, a click outside, or Esc, which never reaches DevTools", async () => {
    const button = "button[aria-label='Keyboard shortcuts']";
    await page.click(button);
    await page.click(button);
    expect(await isOpen()).toBe(false);

    await page.click(button);
    await page.mouse.click(400, 400);
    expect(await isOpen()).toBe(false);

    // DevTools listens for Esc on the panel's document, in the bubble phase (docs/spec.md "Shortcut forwarding").
    await page.evaluate(() => {
      const seen: string[] = [];
      (window as unknown as { escapes: string[] }).escapes = seen;
      document.addEventListener("keydown", (event) => event.key === "Escape" && seen.push("Escape"));
    });
    await page.click(button);
    await page.keyboard.press("Escape");
    expect(await isOpen()).toBe(false);
    expect(await page.evaluate(() => (window as unknown as { escapes: string[] }).escapes)).toEqual([]);
    // With the popover closed, Esc goes on to DevTools as before.
    await page.keyboard.press("Escape");
    expect(await page.evaluate(() => (window as unknown as { escapes: string[] }).escapes)).toEqual(["Escape"]);
  });

  it("stays inside a small panel, scrolling its list", async () => {
    await page.setViewport({ width: 320, height: 300, deviceScaleFactor: 2 });
    await page.click("button[aria-label='Keyboard shortcuts']");
    const box = await page.$eval(".shortcuts", (popover) => {
      const { left, right, top, bottom } = popover.getBoundingClientRect();
      return { left, right, top, bottom, scrolls: popover.scrollHeight > popover.clientHeight };
    });
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(320);
    expect(box.top).toBeGreaterThan(27);
    expect(box.bottom).toBeLessThanOrEqual(300);
    expect(box.scrolls).toBe(true);
  });
});

describe.each(LOOKS)("screenshots for review (%s look)", (look) => {
  beforeEach(() => showLook(look));

  for (const scheme of ["light", "dark"] as const) {
    it(`renders the keyboard shortcuts (${scheme})`, async () => {
      await setScheme(scheme);
      await selectRow("42");
      await page.click("button[aria-label='Keyboard shortcuts']");
      await screenshot(`shortcuts-${scheme}`);
      await page.setViewport({ width: 560, height: 400, deviceScaleFactor: 2 });
      await screenshot(`shortcuts-narrow-${scheme}`);
    });
  }

  for (const scheme of ["light", "dark"] as const) {
    it(`renders the Keep log checkbox off, on, hovered and focused (${scheme})`, async () => {
      await setScheme(scheme);
      const clip = { x: 0, y: 0, width: 520, height: look === "firefox" ? 30 : 28 };
      const shot = (state: string) => page.screenshot({ path: shotPath(`keep-log-${state}-${scheme}`), clip });
      await mouseAway();
      await shot("off");
      await page.click(".checkbox input");
      await mouseAway();
      await shot("on");
      await page.hover(".checkbox input");
      await shot("hover");
      await mouseAway();
      // Keyboard focus: Tab from the Search button lands on the checkbox.
      await page.focus("button[aria-label=Search]");
      await page.keyboard.press("Tab");
      await shot("focus");
    });

    it(`renders the main states (${scheme})`, async () => {
      await setScheme(scheme);
      await screenshot(`list-${scheme}`);
      await selectRow("42");
      await doubleClickEdn((await ednSelection()).doc.indexOf("{:order/id"), "left");
      await screenshot(`form-select-${scheme}`);
      await clickInEdn(":order/status");
      await screenshot(`edn-${scheme}`);
      await pressMod("f");
      await page.keyboard.type("order");
      await screenshot(`search-${scheme}`);
      // A selection that starts and ends inside matches, over the ones between.
      await page.$eval(".pane .cm-content", (content) => {
        const { view } = (content as unknown as ViewDom).cmTile.root;
        const doc = view.state.doc.toString();
        view.dispatch({ selection: { anchor: doc.indexOf(":order/id") + 3, head: doc.indexOf(":order/status") + 4 } });
      });
      await screenshot(`search-select-${scheme}`);
      await page.keyboard.press("Escape");
      // The find bar side by side in a narrow panel, with a match selected.
      await page.setViewport({ width: 560, height: 650, deviceScaleFactor: 2 });
      await page.click(".segmented button:nth-child(2)");
      await page.waitForFunction(() => document.querySelectorAll(".cm-editor").length === 2);
      await page.focus(".pane .cm-content");
      await pressMod("f");
      await page.waitForSelector(".pane .cm-search");
      await page.keyboard.type("order");
      await page.keyboard.press("Enter");
      await screenshot(`search-narrow-${scheme}`);
      await page.keyboard.press("Escape");
      await page.click(".segmented button:nth-child(1)");
      await page.setViewport({ width: 1300, height: 650, deviceScaleFactor: 2 });
      await selectRow("payments");
      await screenshot(`string-chip-${scheme}`);
      await page.hover(".cm-string-chip");
      await page.screenshot({
        path: shotPath(`string-chip-hover-${scheme}`),
        clip: { x: 430, y: 110, width: 500, height: 60 },
      });
      await page.click(".cm-string-chip");
      await page.waitForSelector(".string-viewer .cm-content");
      await screenshot(`string-viewer-${scheme}`);
      await selectRow("17");
      await page.click(".cm-string-chip[data-text=EDN]");
      await page.waitForSelector(".string-viewer .cm-content");
      await screenshot(`string-viewer-edn-${scheme}`);

      await page.click("button[aria-label=Search]");
      await screenshot(`search-all-empty-${scheme}`);
      await page.keyboard.type(":item/sku");
      await page.keyboard.press("Enter");
      await page.waitForSelector(".search-match");
      await page.click(".search-label + .search-match");
      await page.waitForFunction(() =>
        document.querySelector(".pane .cm-content")?.textContent?.includes(":order/items"),
      );
      await screenshot(`search-all-${scheme}`);
      await page.setViewport({ width: 560, height: 650, deviceScaleFactor: 2 });
      await screenshot(`search-all-narrow-${scheme}`);
      await page.setViewport({ width: 1300, height: 650, deviceScaleFactor: 2 });
      await page.click(".search-field input", { count: 3 });
      await page.keyboard.type("nothing like this");
      await page.keyboard.press("Enter");
      await page.waitForSelector(".search-empty[role=status]");
      await screenshot(`search-all-no-matches-${scheme}`);
      await page.click("button[aria-label='Close search']");

      await page.click(".segmented button:nth-child(2)");
      await selectRow("search?q=transit&limit=50");
      await screenshot(`split-${scheme}`);
      await dragSplitter(600);
      await screenshot(`wide-list-${scheme}`);
    });
  }
});
