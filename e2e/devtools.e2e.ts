// The extension in real DevTools, against e2e/test-server.ts. Opens a visible browser window: Chrome for Testing,
// or the browser E2E_BROWSER names (another Chromium browser, or Firefox: see e2e/session.ts).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SETUP_TIMEOUT_MS } from "./devtools";
import { type DevtoolsSession, IN_FIREFOX, MOD, openDevtoolsSession, type PanelHandle, type Point } from "./session";
import { IN_FLIGHT_MS, startTestServer, type TestServer, TRANSIT_BODY } from "./test-server";

let server: TestServer;
let session: DevtoolsSession;
let panel: PanelHandle;

const ROW_NAMES = `[...document.querySelectorAll(".request-list tbody tr")].map((tr) => tr.cells[0].textContent)`;
const sameList = (expected: string[]) => (names: string[]) => JSON.stringify(names) === JSON.stringify(expected);
const ON_LOAD = ["transit", "transit-as-json", "plain", "echo"];

/** The center of the first element matching `selector`, in the panel's coordinates. */
const centerOf = (selector: string) =>
  panel.evaluate<Point>(`(() => {
    const { x, y, width, height } = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
  })()`);

beforeAll(async () => {
  server = await startTestServer();
  session = await openDevtoolsSession(server.url);
  panel = session.panel;
}, SETUP_TIMEOUT_MS);

afterAll(async () => {
  await session?.close();
  await server?.close();
});

describe("the Transit panel in real DevTools", () => {
  it("lists Fetch/XHR requests made before it was opened, in start order", async () => {
    await panel.waitFor(ROW_NAMES, sameList(ON_LOAD), 10_000).catch(async (error: Error) => {
      // Say whether DevTools recorded them at all, so a CI failure can be diagnosed from its log.
      const logged = await panel.evaluate<string[]>(
        `new Promise((resolve) => chrome.devtools.network.getHAR((log) => resolve(log.entries.map((e) => e.request.url))))`,
      );
      throw new Error(
        `${error.message}. DevTools' log now: ${JSON.stringify(logged)}; the server got: ${JSON.stringify(server.requests)}`,
      );
    });
  });

  it("grays out non-Transit requests", async () => {
    const disabled = await panel.evaluate<string[]>(
      `[...document.querySelectorAll(".request-list tr[aria-disabled=true]")].map((tr) => tr.cells[0].textContent)`,
    );
    expect(disabled).toEqual(["plain"]);
  });

  it("decodes a Transit response into EDN", async () => {
    await panel.evaluate(
      `[...document.querySelectorAll(".request-list tbody tr")].find((tr) => tr.cells[0].textContent === "transit").click()`,
    );
    const edn = await panel.waitFor<string>(`document.querySelector(".cm-content")?.innerText ?? ""`, (text) =>
      text.includes(":user/id"),
    );
    expect(edn).toContain(':user/id #uuid "550e8400-e29b-41d4-a716-446655440000"');
    expect(edn).toContain(':tags #{"a" "b"}');
  });

  // Not compared to anything: these show how the panel sits in this browser's own DevTools theme (CI runs Edge and
  // Firefox too).
  it("takes screenshots of the real DevTools window in light and dark", async () => {
    for (const theme of ["light", "dark"] as const) {
      await session.setTheme(theme);
      await session.screenshot(`devtools-${session.name}-${theme}.png`);
    }
    await session.setTheme(undefined);
  });

  it("shows the path at the cursor and copies it", async () => {
    // Move the cursor one character in, onto the first key, with CodeMirror's own key handling.
    await panel.evaluate(`(() => {
      const content = document.querySelector(".cm-content");
      content.focus();
      content.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", code: "ArrowRight", keyCode: 39, bubbles: true }));
    })()`);
    await panel.waitFor<string>(
      `document.querySelector(".path-footer .path")?.textContent ?? ""`,
      (path) => path === "[:user/id]",
    );
    expect(await panel.evaluate<string>(`document.querySelector(".path-footer button").textContent`)).toBe("Copy path");
    // With a real key: Firefox lets a page write to the clipboard only on real user activation.
    await panel.evaluate(`document.querySelector(".path-footer button").focus()`);
    await session.press("Enter");
    await panel.waitFor<string>(
      `document.querySelector(".path-footer button").textContent`,
      (label) => label === "Copied",
    );
  });

  it("opens a string with Enter, and resizes its viewer", async () => {
    await panel.evaluate(`(() => {
      const { view } = document.querySelector(".cm-content").cmTile.root;
      view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf('"a"') + 1 } });
      view.focus();
    })()`);
    // Keys reach the panel only once its frame has focus.
    await session.focusPanel();
    await panel.waitFor<boolean>(`document.hasFocus() && !!document.activeElement?.matches(".cm-content")`, Boolean);
    await session.press("Enter");
    const text = await panel.waitFor<string>(
      `document.querySelector(".string-viewer .cm-content")?.textContent ?? ""`,
      (content) => content !== "",
    );
    expect(text).toBe("a");

    // Resizes by dragging its top border with the real mouse.
    const viewerHeight = `document.querySelector(".string-viewer").getBoundingClientRect().height`;
    const before = await panel.evaluate<number>(viewerHeight);
    const splitter = await centerOf(".splitter[aria-orientation=horizontal]");
    // DevTools docked at the bottom leaves the pane short, so a small drag; heights are rounded to whole pixels.
    await session.drag(splitter, { x: splitter.x, y: splitter.y - 20 });
    await panel.waitFor<number>(viewerHeight, (height) => Math.abs(height - (before + 20)) <= 1);

    await panel.evaluate(`document.querySelector("button[aria-label='Close string']").click()`);
    await panel.waitFor<boolean>(`!document.querySelector(".string-viewer")`, Boolean);
  });

  it("selects a whole form by double-clicking its bracket", async () => {
    // The set's `{`, in the panel's coordinates, read from CodeMirror's view (linked from its DOM).
    const bracket = await panel.evaluate<Point>(`(() => {
      const { view } = document.querySelector(".pane .cm-content").cmTile.root;
      const offset = view.state.doc.toString().indexOf("#{") + 1;
      const start = view.coordsAtPos(offset, 1);
      const end = view.coordsAtPos(offset + 1, -1);
      return { x: (start.left + end.right) / 2, y: (start.top + start.bottom) / 2 };
    })()`);
    await session.click(bracket, { count: 2 });
    await panel.waitFor<string>(
      `(() => { const { state } = document.querySelector(".pane .cm-content").cmTile.root.view;
        return state.sliceDoc(state.selection.main.from, state.selection.main.to); })()`,
      (text) => text === '#{"a" "b"}',
    );
    await panel.waitFor<string>(
      `document.querySelector(".path-footer .path")?.textContent ?? ""`,
      (path) => path === "[:tags]",
    );
  });

  describe("Cmd+F", () => {
    const CM_SEARCH_OPEN = `!!document.querySelector(".cm-search")`;
    const CM_SEARCH_FOCUSED = `!!document.activeElement?.matches(".cm-search input[name=search]")`;
    const SEARCH_FOCUSED = `!!document.activeElement?.matches(".search-field input")`;
    const settle = () => new Promise((r) => setTimeout(r, 500));
    // Focus stays in the panel's frame, on no control in particular.
    const blurPanel = () => panel.evaluate(`document.activeElement?.blur()`);

    it("in the editor opens only the editor's search", async () => {
      await panel.evaluate(`document.querySelector(".cm-content").focus()`);
      await session.press(MOD, "f");
      await panel.waitFor<boolean>(CM_SEARCH_FOCUSED, Boolean);
      await settle();
      expect(await session.devtoolsUi()).toMatchObject({ searchBar: false });
      expect(await panel.evaluate<boolean>(CM_SEARCH_FOCUSED)).toBe(true);
    });

    it("Esc closes the editor's search without toggling the Console drawer", async () => {
      await session.press("Escape");
      await panel.waitFor<boolean>(CM_SEARCH_OPEN, (open) => !open);
      await settle();
      expect(await session.devtoolsUi()).toMatchObject({ drawer: false });
    });

    it("elsewhere in the panel opens the Search pane, which searches every request", async () => {
      await blurPanel();
      await session.press(MOD, "f");
      await panel.waitFor<boolean>(SEARCH_FOCUSED, Boolean);
      await settle();
      expect(await session.devtoolsUi()).toMatchObject({ searchBar: false });
      expect(await panel.evaluate<boolean>(CM_SEARCH_OPEN)).toBe(false);

      await session.type(":user/id");
      await session.press("Enter");
      const summary = await panel.waitFor<string>(
        `document.querySelector(".search-summary")?.textContent ?? ""`,
        (text) => text.startsWith("Search finished."),
      );
      // /api/transit, /api/transit-as-json and /api/echo carry the same body; /api/echo in both directions.
      expect(summary).toBe("Search finished.Found 4 matches in 3 requests.");
      await panel.evaluate(`document.querySelector(".search-match").click()`);
      // The EDN pane's selection, read through CodeMirror's view (internal, test only).
      await panel.waitFor<string>(
        `(() => {
          const view = document.querySelector(".pane .cm-content")?.cmTile?.root.view;
          return view ? view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to) : "";
        })()`,
        (selected) => selected === ":user/id",
      );
      await panel.evaluate(`document.querySelector("button[aria-label='Close search']").click()`);
    });

    it("with no request open opens the Search pane too", async () => {
      await panel.evaluate(`document.querySelector(".detail button[aria-label=Close]").click()`);
      await blurPanel();
      await session.press(MOD, "f");
      await panel.waitFor<boolean>(SEARCH_FOCUSED, Boolean);
      await settle();
      expect(await session.devtoolsUi()).toMatchObject({ searchBar: false });
      await panel.evaluate(`document.querySelector("button[aria-label='Close search']").click()`);
    });

    // Chromium only: Firefox DevTools does nothing with an Esc the panel leaves alone, and has no command menu
    // (spec "Capture and navigation in Firefox", "Keys").
    it.skipIf(IN_FIREFOX)("leaves DevTools shortcuts the panel doesn't use to DevTools", async () => {
      await blurPanel();
      await session.press("Escape");
      await vi.waitFor(async () => expect(await session.devtoolsUi()).toMatchObject({ drawer: true }));
      await session.press("Escape");
      await vi.waitFor(async () => expect(await session.devtoolsUi()).toMatchObject({ drawer: false }));
      await blurPanel();
      await session.press(MOD, "Shift", "p");
      await vi.waitFor(async () => expect(await session.devtoolsUi()).toMatchObject({ commandMenu: true }));
      await session.press("Escape");
      await vi.waitFor(async () => expect(await session.devtoolsUi()).toMatchObject({ commandMenu: false }));
    });
  });

  it("opens the keyboard shortcuts from the ? button; Esc closes them without toggling the Console drawer", async () => {
    const OPEN = `document.querySelector(".shortcuts").matches(":popover-open")`;
    await session.click(await centerOf("button[aria-label='Keyboard shortcuts']"));
    await panel.waitFor<boolean>(OPEN, Boolean);
    await session.press("Escape");
    await panel.waitFor<boolean>(OPEN, (open) => !open);
    await new Promise((r) => setTimeout(r, 500));
    expect(await session.devtoolsUi()).toMatchObject({ drawer: false });
  });

  it("keeps the list across an SPA route change and adds new requests", async () => {
    await session.evaluateInPage("window.spa()");
    await session.evaluateInPage("window.later()");
    await panel.waitFor(ROW_NAMES, sameList([...ON_LOAD, "later"]));
  });

  it("shows requests in flight during an SPA route change with their final status, size and time", async () => {
    await panel.evaluate(`document.querySelector(".detail button[aria-label=Close]")?.click()`);
    await session.evaluateInPage("window.spaThenSlow()");
    await session.evaluateInPage("window.dripThenSpa()");
    // Rows read from DevTools' log while these were in flight said "(failed)" (slow) and had a partial size (drip).
    const cells = `[...document.querySelectorAll(".request-list tbody tr")]
      .filter((tr) => ["slow", "drip"].includes(tr.cells[0].textContent))
      .map((tr) => [...tr.cells].map((td) => td.textContent))`;
    const expected = [
      ["slow", "POST", "200", `${TRANSIT_BODY.length} B`],
      ["drip", "GET", "200", `${TRANSIT_BODY.length} B`],
    ];
    const rows = await panel.waitFor<string[][]>(cells, (rows) =>
      sameList(expected.map(String))(rows.map((r) => String(r.slice(0, 4)))),
    );
    // The final time, about IN_FLIGHT_MS, not the partial one read mid-flight. Not "x.xx s": Node's timers can fire
    // up to 1 ms early, so the time can show as "1000 ms".
    for (const [, , , , time = ""] of rows) {
      const ms = time.endsWith(" ms") ? Number.parseFloat(time) : Number.parseFloat(time) * 1000;
      expect(ms).toBeGreaterThan(IN_FLIGHT_MS / 2);
    }

    await panel.evaluate(
      `[...document.querySelectorAll(".request-list tbody tr")].find((tr) => tr.cells[0].textContent === "slow").click()`,
    );
    await panel.evaluate(
      `[...document.querySelectorAll(".detail [role=tab]")].find((tab) => tab.textContent === "Response").click()`,
    );
    await panel.waitFor<string>(`document.querySelector(".cm-content")?.innerText ?? ""`, (text) =>
      text.includes(":user/id"),
    );
  });

  it("clears the list on a real page load", async () => {
    await session.reload();
    // Requests started within the same millisecond may swap places here (they arrive in finish order
    // before DevTools' own log is re-read), so compare membership; start order is covered above.
    const sorted = [...ON_LOAD].sort();
    await panel.waitFor<string[]>(ROW_NAMES, (names) => sameList(sorted)([...names].sort()));
    const detailOpen = await panel.evaluate<boolean>(`Boolean(document.querySelector(".detail"))`);
    expect(detailOpen).toBe(false);
  });

  it("keeps the earlier page load with Keep log on, and its requests still open and decode", async () => {
    await panel.evaluate(`document.querySelector(".checkbox input").click()`);
    await session.reload();
    const twice = [...ON_LOAD, ...ON_LOAD].sort();
    await panel.waitFor<string[]>(ROW_NAMES, (names) => sameList(twice)([...names].sort()));
    // The first "transit" row is the earlier load's (rows are in start order); DevTools itself no longer has it.
    await panel.evaluate(
      `[...document.querySelectorAll(".request-list tbody tr")].find((tr) => tr.cells[0].textContent === "transit").click()`,
    );
    await panel.waitFor<string>(`document.querySelector(".cm-content")?.innerText ?? ""`, (text) =>
      text.includes(":user/id"),
    );
    await panel.evaluate(`document.querySelector(".detail button[aria-label=Close]")?.click()`);
  });

  it("with Keep log off, clears on a page load even when the Network panel keeps its log", async () => {
    await panel.evaluate(`document.querySelector(".checkbox input").click()`);
    await session.setNetworkKeepLog(true);
    try {
      await session.reload();
      const sorted = [...ON_LOAD].sort();
      await panel.waitFor<string[]>(ROW_NAMES, (names) => sameList(sorted)([...names].sort()));
      // DevTools' own log does keep the earlier load, so the panel left it out itself.
      const transitCalls = await panel.evaluate<number>(
        `new Promise((resolve) => chrome.devtools.network.getHAR((log) =>
          resolve(log.entries.filter((e) => e.request.url.endsWith("/api/transit")).length)))`,
      );
      expect(transitCalls).toBeGreaterThan(1);
    } finally {
      await session.setNetworkKeepLog(false);
    }
  });

  // After the tests above, so everything they did ran under the CSP.
  it("runs with no CSP violations", async () => {
    expect(await session.cspViolations()).toEqual([]);
  });

  it("can't send anything to a server (docs/spec.md 'Privacy')", async () => {
    const leak = (kind: string) => `${server.url}leak/${kind}`;
    const failures = await panel.evaluate<{ fetch: string; xhr: string }>(`(async () => {
      const fetchResult = await fetch(${JSON.stringify(leak("fetch"))}).then(() => "sent", (e) => e.name);
      const xhrResult = await new Promise((resolve) => {
        const xhr = new XMLHttpRequest();
        xhr.onload = () => resolve("sent");
        xhr.onerror = () => resolve("error");
        try {
          xhr.open("GET", ${JSON.stringify(leak("xhr"))});
          xhr.send();
        } catch (e) {
          resolve(e.name);
        }
      });
      navigator.sendBeacon(${JSON.stringify(leak("beacon"))});
      try {
        new WebSocket(${JSON.stringify(leak("ws").replace("http:", "ws:"))});
      } catch {}
      new Image().src = ${JSON.stringify(leak("img"))};
      for (const css of [
        "@import url(${leak("import")});",
        "body { background-image: url(${leak("css-url")}); }",
      ]) {
        const style = document.createElement("style");
        style.className = "leak-probe";
        style.textContent = css;
        document.head.append(style);
      }
      getComputedStyle(document.body).backgroundImage;
      return { fetch: fetchResult, xhr: xhrResult };
    })()`);
    expect(failures.fetch).not.toBe("sent");
    expect(failures.xhr).not.toBe("sent");

    // Each attempt is reported as blocked by the CSP: proof it was the CSP, not some other failure.
    const kinds = ["fetch", "xhr", "beacon", "ws", "img", "import", "css-url"];
    const blocked = async () => {
      const found = (await session.cspViolations()).map((line) => line.match(/\/leak\/([\w-]+)/)?.[1]);
      return [...new Set(found.filter((kind) => kind !== undefined))].sort();
    };
    await vi.waitFor(async () => expect(await blocked()).toEqual([...kinds].sort()), { timeout: 5_000 });
    await panel.evaluate(`document.querySelectorAll(".leak-probe").forEach((style) => style.remove())`);
    expect(server.requests.filter((path) => path.startsWith("/leak/"))).toEqual([]);
  });
});
