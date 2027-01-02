# Transit Inspector - Spec

Source of truth for product and architecture decisions. If an implementation needs to deviate, update this file in the same change and say why.

Last updated: 2027-01-02

## Goal

A browser extension (Manifest V3) that adds a **"Transit"** tab to DevTools. It lists the page's Fetch/XHR requests and shows the Transit ones decoded as readable, Clojure-style EDN, next to the raw Transit JSON.

Primary use: open DevTools on an app that talks Transit to its backend, click a request, read the decoded request payload and response body.

## Supported browsers

- **Chrome** and **Brave**: supported. The full real-DevTools test suite passes in both (verified with Chrome for Testing 154 and Brave 154). The same build works unchanged.
- Other Chromium browsers (Edge, Vivaldi, Opera, Arc) use the same extension APIs and likely work, but are untested.
- **Firefox**: planned, in three steps ([tasks.md](tasks.md) "Firefox support"): the extension itself, then automated tests, then the first release. Decided 2026-12-29:
  - published on addons.mozilla.org (AMO), the counterpart of the Chrome Web Store, from CI behind the maintainer's approval;
  - the panel looks like Firefox DevTools in Firefox (its own measured palette), as it looks like Chrome DevTools in Chromium (see "Look and feel");
  - no Firefox release until the Firefox UI and real-DevTools tests run in CI, the same bar as Chromium.

  Step 1 is built (Firefox 162, the build needs 140 or later): what Firefox delivers is under "Capture and navigation in Firefox", its look under "Look and feel". Nothing is released for Firefox yet.
- **Safari**: not planned (requires an Xcode app wrapper and an Apple Developer account).

## Non-goals

- **Observe only.** No pausing, editing, overriding or mocking requests. That would require `chrome.debugger` (yellow "debugging this browser" bar, `debugger` permission) and is out of scope for now.
- **Not a Network panel replacement.** No headers, timings, cookies, initiators, waterfall. Use the Network panel for those.
- No WebSocket traffic.
- No `application/transit+msgpack` decoding (shown as unsupported).
- No capture while DevTools is closed.
- No self-signed `.crx`. Users install from the Chrome Web Store, or from the release zip (see "Install").
- No synced collapse/fold state between the EDN and Transit panes.

## Privacy

Binding, like the non-goals. Changing the promise, or loosening any of the enforcement below, is a spec change first. Enforced since T17.

- **Promise.** The extension makes no network requests of its own: no telemetry, analytics or crash reporting, no remote code, no third-party services, no permissions in the manifest. Captured traffic lives only in the panel's memory and is gone when DevTools closes. The only stored values are UI preferences, the view mode, the request list width and the "Keep log" checkbox, in `localStorage` (`src/ui/settings.ts`).
- **Chrome's install warning.** Chrome still lists "Read and change all your data on all websites" for the extension (Brave too). Chrome adds it to every extension with a `devtools_page`, because DevTools extensions *could* run code in inspected pages (`chrome.devtools.inspectedWindow.eval`); verified in T17 by comparing two otherwise empty manifests, with and without `devtools_page`. Transit Inspector never uses that API, and the build tripwire below keeps it that way. User-facing text must say "no permissions requested" and explain the warning, never claim "no permissions".
- **1. CSP.** `manifest.json` sets `content_security_policy.extension_pages` (applies to `devtools.html` and `panel.html`):

  `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`

  | Part | Why |
  |---|---|
  | `default-src 'none'` | Everything not listed (fonts, media, frames, workers, prefetch) is blocked. The panel uses only system fonts. |
  | `script-src 'self'` | MV3's minimum: no remote code, no `eval`. |
  | `style-src 'self' 'unsafe-inline'` | CodeMirror's `style-mod` mounts its theme as a `<style>` element on a document (constructable sheets only on shadow roots), so `'self'` alone unstyles the editor. A nonce would be a fixed string in the manifest and protect nothing. CSS can't send data here: remote `@import`, images and fonts are blocked. |
  | `img-src 'self' data:` | The `data:,` favicon in `panel.html` and CodeMirror's SVG data URIs (lint underlines, `.cm-highlightTab`). No remote images, the classic beacon. |
  | `connect-src 'none'` | Blocks fetch, XHR, WebSocket, EventSource and `sendBeacon`. `chrome.devtools.network` (`getHAR`, `getContent`) is an extension API, not a connection, so capture is unaffected. |
  | `object-src`, `base-uri`, `form-action` `'none'` | Close the remaining legacy ways to load from or submit to a URL. |
  | no `frame-ancestors` | DevTools embeds the panel in a frame. |

  `npm run dev` (panel in a normal tab, needs Vite's HMR socket) runs without this CSP; the real-DevTools e2e tests cover it. transit-js bundles Closure's debug loader (sync XHR, `eval`, script injection), but it is dead code (`var COMPILED = !0` guards it), so no CSP violations are expected.
- **2. Build tripwire** (`build/privacy.ts`). A CSP can't block everything:
  - `chrome.devtools.inspectedWindow.eval` runs code in the inspected page, under the page's CSP;
  - navigation carries data in a URL (`window.open`, `location.assign/replace/href=`, `chrome.tabs`, `chrome.windows`);
  - `chrome.runtime` messaging reaches other extensions; `chrome.scripting` injects into pages;
  - DNS prefetch and preconnect leak a hostname.

  The build fails if any JS chunk mentions one of these, so no release zip can contain them. Firefox's `browser.*` spellings count too (`browser.tabs.create`, `browser.runtime.sendMessage`, ...); they need a member after them, because CodeMirror's platform flags are an object named `browser` (`browser.windows`). Threat model: it catches accidental use by us or by a dependency, not deliberately hidden code. Network globals (`fetch`, `XMLHttpRequest`) are not on the list: the CSP covers them, and transit-js's dead loader mentions `XMLHttpRequest`.
- **3. Manifest pin** (unit test). The manifest's top-level keys are an exact allowlist (`manifest_version`, `name`, `description`, `homepage_url`, `icons`, `devtools_page`, `content_security_policy`), so adding `permissions`, `host_permissions`, `background`, `content_scripts`, `externally_connectable` or similar fails. The CSP must equal the string above. `homepage_url` must equal the repo URL: the browser opens it from the extension's menu and details page when the user clicks it, and no extension code is involved, so it can't carry data.
  - The Firefox manifest (see "Stack and tooling") has the same keys plus `browser_specific_settings`, which must equal exactly `{"gecko": {"id": "transit-inspector@tuxedocode.dk", "strict_min_version": "140.0", "data_collection_permissions": {"required": ["none"]}}}`. So its CSP is pinned too, and so is its data declaration: `"none"` tells AMO and Firefox's install dialog that the extension collects and transmits nothing.
- **4. E2E proof** (real DevTools, `e2e/devtools.e2e.ts`). The panel raises no CSP issues during normal use. From inside the panel, attempts to reach the test server (fetch, XHR, `sendBeacon`, WebSocket, an image, CSS `url()` and `@import`) never arrive, and each is reported as a CSP issue. Issues are read through the CDP `Audits` domain on the panel's target; `Audits.enable` replays issues raised before it, so violations during panel startup count too (verified: a `fetch` on panel start fails the test).

## Architecture

- `manifest.json` (MV3) declares `devtools_page: devtools.html`, and `homepage_url` for the GitHub repo: Chrome, Brave and Edge open it from the first item of the extension's menu (right-click in the toolbar or the puzzle menu) and from "Open extension website" on its details page. For the Web Store install, that menu item therefore opens the repo instead of the store listing; the details page keeps "View in Chrome Web Store". No permissions, no host permissions, no background service worker, no content scripts, and a CSP that blocks network access (see "Privacy").
- `devtools.html` registers the panel with `chrome.devtools.panels.create("Transit", ...)` pointing at `panel.html`.
- The panel reads traffic from `chrome.devtools.network` (`onRequestFinished`, `getHAR`, `request.getContent()`, `onNavigated`).
- **Data source boundary.** The UI consumes requests through a small interface with two implementations:
  - DevTools source: wraps `chrome.devtools.network`, in a Chromium and a Firefox version (see "Capture and navigation in Firefox"). The UI doesn't know which browser it runs in.
  - Sample data source: loads recorded requests from HAR files.

  The whole UI therefore runs in a normal browser tab with hot reload and is testable without DevTools. Only the DevTools source needs DevTools to test.
- **Sample data** is HAR files with content, exported from the Network panel (right-click > "Save all as HAR with content"). HAR is the same data model `chrome.devtools.network` returns, so both sources share one parser. Real traffic from an app becomes sample data in one click. Sample files live in the repo for tests and development.

### Capture and navigation (verified in T02, Chrome 154)

- Everything lives in the panel; `devtools.html` only registers the panel.
- **On panel start:** subscribe to `onRequestFinished`, then call `getHAR()` to backfill.
  - `getHAR()` returns every request DevTools has recorded since it opened, even if neither the Network panel nor our panel was open yet.
  - Its entries support `getContent()`.
  - Deduplicate entries seen by both by `startedDateTime` + method + URL; the entry from `onRequestFinished` wins.
- **`getHAR()` also returns requests still in flight** (verified in Chrome 154):
  - waiting for a response: status 0 like a failed request, but no `_error`. Not listed; it arrives through `onRequestFinished`.
  - downloading: the real status, but partial size and time. `getContent()` waits for the whole body. The entry from `onRequestFinished` replaces the row.
  - failed (network error, CORS, cancelled): status 0 with `_error` (`net::ERR_*`). `onRequestFinished` fires for these too.
- **`onRequestFinished`** delivers requests in finish order, so sort by `startedDateTime`.
- **Navigation: mirror DevTools' own log.** On `onNavigated`, re-read `getHAR()` and rebuild the list from it.
  - `onNavigated` also fires on SPA `history.pushState` and several times per reload, so it cannot mean "clear" by itself.
  - `getHAR()` keeps entries across `pushState` and drops them on a real page load, exactly like the Network panel.
  - With the Network panel's own "Keep log" on, `getHAR()` keeps every earlier page load too (verified in Chrome 154). Each entry's `pageref` names its page load; `log.pages` has one page per real load, listed newest first, and `pushState` adds none. By the time `onNavigated` fires, `getHAR()` already lists the new page. The source passes the newest page (by start time) along with the rebuilt list, and our own "Keep log" decides what to keep (see "Request capture rules").
- Request payload: `request.postData.text`. Response body: `getContent((content, encoding))`, where `encoding` is `""` for text.

### Capture and navigation in Firefox (verified in Firefox 160 and 162)

Built in `src/sources/firefox.ts` ([tasks.md](tasks.md) "Firefox support, step 1"). The facts below come from the spike and from the recorded fixtures (`src/sources/fixtures/firefox/`, made by `node e2e/record-firefox-fixtures.ts` against `e2e/test-server.ts`), and where noted from Firefox's own source (`toolbox.js`, `netmonitor/src/api.js`, `ExtensionParent.sys.mjs`).

**How the panel captures in Firefox.** Chrome's approach, rebuilding from `getHAR()` on `onNavigated`, doesn't work there (below), so the Firefox source keeps its own log and gives the store the same `add` and `replace` calls:
- `onRequestFinished` is the record: every finished request, failures included. A `getHAR()` entry never replaces one of its entries.
- `getHAR()` only backfills: on panel start, then again 250 ms, 1 s and 3 s later, because the first answer can be empty.
- A page load starts at its document request. On `onNavigated(url)`, the new page's start is the start of the document request for that URL (ignoring the hash) that began after the previous `onNavigated` arrived. It may arrive before or after the event, so the source waits up to 2 s for it; if none comes (a page restored from the back/forward cache makes no request), the event's arrival time is used. On panel start, the newest `Sec-Fetch-Dest: document` request in `getHAR()` is the current page's.
- Entries get the id of the page load they started in, and the store gets that id with the log, so its "Keep log" rules are the same as in Chrome ("Request capture rules").
- Which source runs is decided once, from the panel's URL scheme (`moz-extension:`, `src/browser.ts`): what `onNavigated` means can't be seen from any entry. Everything else is decided per entry (the filter, failures, bodies).

**What Firefox delivers:**

- **Works without the Network panel.** `onRequestFinished` fires, and `getHAR()` backfills requests made while DevTools was open but before the Transit tab was first opened. A listener added late gets no replay of earlier requests.
- **Backfill is late** (Firefox 162). Unless the Network panel is open, the first add-on call creates DevTools' network log for add-ons and connects it. A `getHAR()` right then returns nothing; the earlier requests, with bodies, arrive about 110 ms later (107 requests, 3 runs), and the same call then returns them all. They aren't replayed through `onRequestFinished`, and requests finishing during that connect are never delivered to it either (it drops events while it has no listener), so only a later `getHAR()` has them. On a slow machine (GitHub's Linux runner, 2027-01-02) a page loaded right after the Transit tab was selected lost its Fetch/XHR requests entirely: 10 s later `getHAR()` listed only its document. Firefox's `toolbox.getNetMonitorAPI()` stores the new log before awaiting its `connect()`, so only its first caller waits for the connection; the panel's `getHAR()` can answer, empty, while it still connects. The guide lists this under "Limitations"; the e2e driver calls `getNetMonitorAPI()` itself, first, before selecting the Transit tab.
- **Entries:**
  - no `_resourceType`; only `_securityState` and `_priority` are added;
  - request headers carry `Sec-Fetch-Dest`: `empty` for fetch and XHR, `document`, `image` and so on. Firefox sends it only to potentially trustworthy origins: present on `127.0.0.1`, absent on plain http to another host name.
- **Bodies:**
  - only `onRequestFinished` entries have `getContent()`, and its callback's second argument is the MIME type, not an encoding;
  - `getHAR()` entries have no `getContent()`, but carry the body in `response.content.text`. While downloading, that text is partial;
  - nothing is truncated: 2 MB and 12 MB bodies arrived whole both ways. Firefox's 1 MB `devtools.netmonitor.bodyLimit` doesn't apply to this API.
- **Failures:**
  - status 0 and no `_error`. A closed port has no MIME type or size, and `time` 0; an aborted request has size 0. `onRequestFinished` fires for both;
  - in `getHAR()`, a request still waiting for its response looks the same: status 0, `time` 0;
  - a cross-origin response blocked by CORS is reported as received, status 200 with its body (Chrome reports it as failed).
- **Navigation:**
  - `onNavigated` fires on real page loads only, not on `pushState`, and only at the top-level `dom-complete`, the page's load event (Firefox's source). The new page's first requests start before it, and often finish before it reaches the panel: after a reload, the new document started 41 ms and its fetches 26 ms before `onNavigated` arrived;
  - it may come before or after the new page's `onRequestFinished` events (both seen);
  - `getHAR()` can be staler than events already delivered. Once, a POST that had already finished with 200 was still status 0 in `getHAR()` when `onNavigated` fired, so rebuilding from it dropped the finished row. After a reload it was empty when `onNavigated` arrived. Rebuilding on `onNavigated` the Chrome way is therefore unreliable in Firefox;
  - `getHAR()` drops earlier page loads on reload. With the Network panel's "Persist Logs" on it keeps them, but lists a single page, and every entry has that page's `pageref`, so `pageref` can't tell the loads apart. That page's start time stays the first load's, so `log.pages` can't date the current load either. Page ids also change on every call;
  - `onRequestFinished` entries have no `pageref` (Firefox deletes it).
- **Theme:** `themeName` is `light` or `dark`. `onThemeChanged` exists and `setThemeChangeHandler` doesn't; the panel listens to both (`src/ui/theme.ts`), so it follows a live theme change in either browser (verified in Firefox 162, both ways).
- `panels.create` with an empty icon path works; the tab shows the extension's icon.
- **Keys** (checked with real key input, Firefox 162), unlike Chrome's "Shortcut forwarding":
  - Esc toggles the split console only when the panel calls `preventDefault()` on its `keydown`; stopping its propagation changes nothing. An Esc the panel leaves alone does nothing in DevTools. So every Esc the panel or CodeMirror handles (closing the shortcuts popover, closing the editor's find bar) also opens or closes the split console.
  - Cmd+F (Ctrl+F), Cmd+G, Cmd+Shift+F and the fold keys reach the panel, and DevTools does nothing with them, prevented or not.
  - Cmd+[ and Cmd+] (switch tool) and F1 (settings) go to DevTools before the panel sees them.
- **Clipboard:** `navigator.clipboard.writeText` works after a real click or key in the panel, and so does the `execCommand("copy")` fallback. Without user activation, both fail.
- **CSP:** the panel raises no CSP violations at startup or while idle. Violations are logged to the browser console (categories `CSP_*`) but not tied to the panel's window; a fetch and an image from the panel were blocked and logged, and never reached the server.
- **Automation** (step 2's feasibility, 5 runs in a row, about 1.2 s each):
  - Firefox runs with WebDriver BiDi and system access (`--remote-allow-system-access`). The extension is installed as a temporary add-on (`webExtension.install`).
  - Code in the browser window opens DevTools (`gDevTools.showToolboxForTab`) and selects the Transit tab.
  - The panel is reached through DevTools' own add-on debugging (`CommandsFactory.forAddon`, what about:debugging's "Inspect" uses): the panel is one of the add-on's targets, and `scriptCommand.execute` runs code in it, with `chrome.devtools` available.
  - BiDi itself can't address the panel: it lists only tabs, and the panel is a top-level frame of its own inside DevTools.
  - A JSWindowActor doesn't work either: the extension process can't load the actor's module from disk.

## Request capture rules

- **Only Fetch/XHR requests are listed** (HAR `_resourceType` is `"fetch"` or `"xhr"`; verified). Everything else is ignored entirely. Firefox has no `_resourceType` (`isFetchOrXhr` in `src/har.ts`):
  - the request's `Sec-Fetch-Dest` is `empty` (fetch, XHR, beacons);
  - without that header (Firefox sends it only to potentially trustworthy origins, so not on plain http to a host name other than localhost), any response that isn't a document, script, style or media. There an image or favicon answered with a non-image 404 is listed too (grayed).
- **Transit detection** (either is enough):
  - content type `application/transit+json` (any parameters, e.g. charset), or
  - body sniffing: valid JSON containing Transit markers (`"^ "`, `"~:"`, `"~#"`, etc.), to catch Transit served as `application/json`.

  Detection applies to the request payload and the response body independently.
- Fetch/XHR requests with no Transit in either direction are **listed grayed out and not selectable**.
- `application/transit+msgpack` is listed grayed out with the label "transit+msgpack (not supported)".
- **Order:** by request start time (browser side), like the Network panel. A request appears when it finishes, inserted at its start-time position. HAR start times have millisecond precision; requests started in the same millisecond keep the order DevTools lists them in (arrival order until the next `getHAR()` rebuild).
- **Failed requests:**
  - 4xx/5xx responses with a Transit body are decoded like any other response;
  - requests that never got a response (network error, CORS, cancelled) are listed grayed.
- **A real page load clears the list; SPA route changes do not** (see "Capture and navigation"), unless **"Keep log"** is on:
  - a toolbar checkbox named, worded, placed and drawn like the Network panel's (after the Search button, between separators; measured in Chrome 154). Off by default, and remembered (see "Privacy");
  - on: a page load drops nothing. Rows from earlier loads keep their bodies (the panel holds them), so they still open and decode after DevTools has forgotten them. The 1,000-request cap still applies, and Clear still empties the list. Requests a page load dropped while it was off don't come back when it's turned on, though DevTools may still list them (the Network panel's own "Keep log", or Firefox's log: "Capture and navigation in Firefox");
  - off: a page load keeps only the new load's requests, even when the Network panel's own "Keep log" is on. The two checkboxes are independent, like the Network and Console panels' own;
  - unchecking it drops nothing by itself; the next page load does, as in the Network panel;
  - no marker between page loads: the Network panel's request table has none either (only its timeline overview marks the loads).
- **Memory:**
  - Fetch the response body for every Fetch/XHR response whose content type is Transit, JSON-like or missing.
  - Sniff only the first few KB for Transit markers.
  - Keep the body only if it is Transit.
  - Decode only when a request is selected, or when the Search pane searches (then only the printed text is cached).
  - Cap the list (default: last 1,000 requests, oldest dropped).

## Decoding and EDN output

- Decode with the official `transit-js` library (JSON format only).
- Print our own EDN text from the decoded value, pretty-printed with indentation:
  - keywords (incl. namespaced) and symbols;
  - strings (escaped; the string viewer shows them unescaped), chars;
  - integers, including those above 2^53, shown exactly with no rounding;
  - floats, big integers, big decimals;
  - `nil`, `true`, `false`;
  - `#uuid "..."`, `#inst "..."`, URIs;
  - vectors, lists, sets, maps (including non-scalar keys);
  - tagged values from app-specific handlers as `#tag value`.
- Map entries and set elements keep their order on the wire.
- Known limit: a float sent as `1.0` (or a JVM double like `1.0E7`) prints as an integer. The JSON text does distinguish them, and JVM readers keep the difference, but transit-js parses with the browser's `JSON.parse`, which drops it before decoding. The raw pane shows the number as sent. The fix and why it isn't done: [considered.md](considered.md#faithful-numbers).
- The printer also produces a **path index**: for each printed node, its text range and its EDN path (e.g. `[:user :orders 0 :id]`). This powers the path footer.
  - Set elements use the element itself as the path step.
  - Elements inside lists use their position, even though `get-in` cannot index lists.
- **Problems are marked in place** (error underline plus a message on hover):
  - malformed Transit or invalid JSON: marked in the raw pane at the error position, and the decoded pane shows the error message;
  - unknown Transit tags: shown as `#tag value` and marked;
  - precision loss and other decoding warnings: marked at the value.
- Empty bodies, non-JSON bodies, and bodies DevTools no longer holds each get a clear empty state.

## UI

### Layout

- Left: request list. Right: detail view of the selected request.
- The list can be hidden with a toolbar toggle so the detail view gets the full width, and shown again.
- **Resizable split**, like the Network panel's (measured in Chrome 154):
  - drag the list's right border (an invisible 6px strip centered on it, `ew-resize` cursor, no keyboard control);
  - the list keeps at least 50px and the detail view at least 30px, so its Close button stays reachable;
  - the width is remembered across requests and sessions, in pixels;
  - if the panel gets too narrow for it, the list shrinks, and grows back when there is room again;
  - until the first drag, the list takes `min(280px, 35%)`.

### Request list

- Columns: Name, method, status, size, time.
- **Name** replicates the Network panel's Name column: last path segment plus query string (e.g. `orders?status=open`). Full URL in a tooltip and in the detail header.
- **Size** is the response body size.
- **Filter box:** case-insensitive substring match on the full URL (path plus query), applied as you type. Chronological order is kept.
- Auto-scroll to new requests only when already scrolled to the bottom.
- Clear button.
- "Keep log" checkbox (see "Request capture rules").
- Empty list shows "No Transit requests yet".
- When navigation or Clear empties the list, the detail view resets.

### Detail view

- **Header bar:** method, full URL, status code.
- **Switch:** "Payload" | "Response" (the Network panel's own tab names; short enough for DevTools docked to the side). Requests without a body show an empty state.
- A request is selectable if either direction is Transit. A non-Transit body in the other direction is shown in the raw pane, and the EDN pane says "Not Transit".
- **View mode:** EDN only (default) | side by side | Transit only.
  - Applies to both payload and response.
  - Remembered across requests and sessions.
  - Hiding one pane to read a single view full width is the key feature.
- **Panes** are read-only code editors (CodeMirror 6):
  - decoded EDN with Clojure/EDN highlighting;
  - raw Transit with JSON highlighting, shown exactly as received: no re-formatting, line wrapping on.
- **Default editor behavior**, with one custom click behavior (form selection, below):
  - normal mouse/keyboard selection, Cmd+A and Cmd+C, including long strings and selections larger than the screen;
  - folding arrows in the gutter of the EDN pane for maps, vectors, lists and sets, with everything unfolded by default (the raw pane has no folding since it is not re-formatted);
  - Cmd+F search within the pane (the find bar: CodeMirror's search panel with a match count, see "Find bar" below), with DevTools' own search bar kept out (see "Search" below);
  - large documents stay fast because the editor only draws the visible part.
- **Form selection** (EDN pane only), to copy a nested value out of a large body:
  - double-clicking an opening or closing bracket (`{ [ ( #{ } ] )`) selects the whole form. Natively it would select only the bracket, so nothing is lost; double-clicking anything else, including brackets inside strings, selects a word as usual;
  - Cmd+I (Ctrl+I) expands the selection to the enclosing form, repeatedly, like Calva;
  - both use the path index, not CodeMirror's syntax tree: CodeMirror parses lazily, and its own Cmd+I stopped about 3 KB into a 3 MB body. The raw pane keeps CodeMirror's Cmd+I and has no bracket double-click (its cache codes like `"^0"` make a copied subtree invalid on its own);
  - selecting a form doesn't scroll, so a big form doesn't jump the view to its far end.
- **Path footer** (EDN pane only):
  - a footer under the EDN pane shows the EDN path of the value at the cursor or selection, as a `get-in` vector (e.g. `[:user :orders 0 :id]`), from the path index;
  - it updates as the cursor moves and is empty when the cursor is not on a value;
  - a small "Copy path" button next to the path copies it;
  - no keyboard shortcut and no toolbar button;
  - in a pane narrower than 320px (side by side, DevTools docked to the side) the labels are hidden ("Path"; in the string viewer its kind and the line count), and the footer puts the path on one row and its button on the next.
- **String viewer** (EDN pane only), to read strings the EDN pane prints escaped: stack traces, SQL, and EDN or JSON stored in a string:
  - **What it shows**, decided per string (`src/ui/string-view.ts`):
    - EDN, pretty-printed by the EDN printer, when all of the string (ignoring surrounding whitespace) reads as one map, vector, list or set, possibly tagged (`#error {...}`). Read by our own EDN reader (`src/edn/read.ts`): EDN plus what Clojure prints for data (ratios, `##Inf`, hex integers, `#:ns{}` maps); reader-only syntax (`#"regex"`, `#'var`, `@`, `^`) fails the read. Floats keep their text (`1.0`), integers their digits;
    - JSON, re-indented by 2 spaces token by token, so numbers and strings keep the text they were sent with (no rounding of big integers), when the string parses as a JSON object or array. JSON is tried before EDN: some JSON also reads as EDN, wrongly (`{"a":true}` as `{"a" :true}`);
    - otherwise plain text. Also when pretty-printing would show exactly what the EDN pane shows (`[1 2]`), so it gets no `EDN` chip;
  - **Opens** from a chip before the string, or with Enter with the cursor on any string (map keys and values, elements, the value of `#tag "..."`; not `#uuid`, `#inst`, `#uri` or chars). Chips are labeled `EDN`, `JSON`, the line count for a string with a line break (e.g. `13 lines`), or the length for a single-line string over 120 characters (e.g. `719 chars`, about where a string runs past the edge of a pane); other strings get none. A "Show text" button in the path footer used to open any string; it was dropped because the chips cover every string worth opening, and Enter replaces its keyboard access;
  - the chip is placed like the Console's "Show more" button for long strings, with that button's padding and hover color, but with the fold placeholder's background: the Console button has none until hovered and reads as plain text. It sits before the opening quote, so it stays visible when the string runs past the right edge. It is a widget, not text: copy, search, paths and form selection ignore it. Clicking it puts the cursor in the string and opens the viewer; it can't be reached with the keyboard (Enter can);
  - takes the lower half of the EDN pane, between the editor and the path footer, until resized: its top border is a splitter like DevTools' drawer resizer (an invisible 6px strip centered on it, `ns-resize` cursor, no keyboard control; measured in Chrome 154). The viewer and the editor keep at least 50px each; if the panel gets too short, the viewer shrinks and grows back when there is room again. The height applies to every string and request until DevTools closes, and is not stored;
  - a header row like the path footer: the kind (`Text`, `EDN`, `JSON`), the string's path, the shown text's line count and a close button. No copy button: select and Cmd+C in the editor copies what it shows: the string unescaped, or EDN and JSON as pretty-printed;
  - a read-only editor with line numbers and its own Cmd+F search. Plain text wraps and shows control characters; EDN has the EDN pane's highlighting, folding and form selection, JSON its highlighting, and neither wraps. An empty string says so;
  - while open, it follows the cursor to other strings; on anything else it keeps the last string, whose path the header shows;
  - closes with its button, and with the body it belongs to (switching request or Payload/Response). Not remembered.
  - The EDN text stays escaped. Not done instead: printing literal newlines in strings (valid EDN, but continuation lines lose the indentation and a long trace pushes the rest of the body away), showing the string's text in an inline widget in the EDN editor (Cmd+F can't search it, and selecting in it is unreliable), a hover tooltip (can't scroll, select or copy), a switch between pretty-printed and original text (the EDN pane already shows the original; decided with the user), chips inside the viewer (strings nested in pretty-printed EDN or JSON stay escaped).
- **Search** works like the Network panel's, in three kinds (behavior measured in Chrome 154 on 2026-10-10):
  - **Filter requests:** the toolbar filter box (see "Request list").
  - **Find in a body:** Cmd+F (Ctrl+F) in a focused editor (EDN, raw or string viewer) opens that editor's find bar.
  - **Search all requests:** Cmd+F anywhere else in the panel, or the toolbar's magnifier button, opens the Search pane and focuses its query. It covers every captured request's payload and response, ignoring the URL filter, like the Network panel's.
  - DevTools' own search bar never opens from the panel. It can't search an extension panel (it only hands the query to the extension's `onSearch`), and the Network panel has its own search instead.
  - Not covered: with focus outside the panel's page, e.g. right after clicking the Transit tab, the key never reaches the panel, so DevTools' bar opens and finds nothing. Focusing the panel on `onShown` would fix that, but it also fires when keyboard users arrow through DevTools' tabs and would pull focus out of the tab strip (verified 2026-10-06 in Chrome 154), so it isn't done.
- **Search pane** (`src/ui/SearchPane.tsx`, `src/ui/search.ts`), copied from the Network panel's:
  - **Layout:** a sidebar left of the toolbar and the list, full height: a "Search" tab strip with a close button, the query row, the results, a summary line. Resizable with the same kind of splitter as the list; its width is kept in memory until the panel closes, not stored. Closing it keeps the query and results.
  - **Query:** a "Find" field with "Clear", regular expression (`.*`) and match case (`Aa`) toggles, then Refresh and "Clear search". It runs on Enter, not as you type: the first search decodes every body.
  - **What it searches:** Transit bodies as the EDN pane prints them, other kept bodies (a JSON payload, Transit that fails to decode) as received. Raw Transit would miss most matches: it sends a repeated key once and then as a cache code (`^1`). Strings match as printed, i.e. escaped, the same as Cmd+F in the EDN pane. Patterns use CodeMirror's flags (`u`, and `i` unless matching case), so the find bar accepts the same ones, and match within a line, as in DevTools.
  - **Results:** every matching request in list order, each with every match; nothing is capped. A request row shows its name (last path segment), a dash and the URL without the scheme, and its match count when collapsed. A row per match, even on a line with several, as in DevTools: the line number and the line trimmed, cut 25 characters before the match with "…", the match highlighted. A request with payload matches labels its "Payload" and "Response" parts. Only rows in view are drawn (20px rows, 28px request rows), so tens of thousands of matches scroll smoothly.
  - **Summary:** "Searching…", then "Search finished." and "Found N matches in M requests." (DevTools says "matching lines in files" while counting matches). No match shows "No matches found" in the pane, as in DevTools; an invalid pattern shows the error.
  - **Snapshot:** new requests don't change the results until Refresh. Requests that Clear or a navigation removed drop out.
  - **Clicking a match** opens its request at the match: the list row is selected and scrolled into view, the body's tab opened, the match selected and scrolled to. DevTools only opens the Response tab; selecting the match is ours. The search carries over to that editor's find bar, so Cmd+F opens it filled in and Cmd+G steps on. If the view mode hides the match's pane, it switches to side by side, which shows the match without hiding the pane the user chose.
  - **Speed:** the search yields to the panel about every 16 ms. Each body's searched text is cached (not the EDN pane's path index, to bound memory). A 3 MB body decodes and searches in about 150 ms.
  - Not done: arrow-key navigation in the results (DevTools' tree has it), searching headers and URLs (the URL filter covers URLs).
- **Find bar** (`src/ui/find-bar.ts`): CodeMirror's search panel, ported so it can show the match count like DevTools' own find bars (measured in Chrome 154 on 2026-10-21). No replace row: the editors are read-only.
  - **Count:** in DevTools' wording: "3 of 12" when a match is selected, "12 matches" or "1 match" when none is, "0 of 0" when there are none, nothing without a query. No digit grouping ("1 of 1234"). DevTools' color (`--icon`) and tabular digits, in a polite live region labeled "Shows result 3 of 12".
  - **Place:** at the bar's far end, before its close button. DevTools puts it right after its arrow buttons, which sit at its end; here the buttons come first, and at the end the count's changing width never moves them.
  - **Selected match:** typing doesn't select one, as in CodeMirror; Enter, Shift+Enter, Cmd+G and the buttons do. A match opened from the Search pane counts as selected.
  - **Exact:** counted with CodeMirror's own search cursor, so the count agrees with the highlights, "by word" and escapes like `\n`. An invalid pattern shows "0 of 0", as CodeMirror highlights nothing (DevTools searches it as plain text instead).
  - **Speed:** that cursor normalizes every character, so plain text takes about 0.4 s to count in the 3 MB sample's 5 MB of EDN, with or without matches. The count runs in 16 ms slices like the Search pane, a 64K-character chunk per cursor, so typing never waits; it shows once done, at once for bodies that count within a frame. A regular expression runs natively (5 MB in under 0.1 s) and is counted a match per step.
  - Not done: jumping to the first match while typing (DevTools does; here it would move the cursor, the path and the string viewer on every keystroke).
- **Side by side:** each pane scrolls on its own horizontally. Vertical scroll sync is a later nice-to-have.

### Keyboard shortcuts

- A "?" button at the toolbar's far right (where the Network panel keeps its settings gear) opens a popover listing the shortcuts, because they can't be found otherwise: even the author had to ask about Cmd+I. The Network panel has no such button; DevTools lists its own shortcuts in Settings > Shortcuts, which can't show an extension's. Decided with the user, over tooltips alone.
- **What it lists** (`src/ui/shortcuts.ts`, the one source): the panel's own shortcuts (Cmd+F both ways, Cmd+G and Shift+Cmd+G, Cmd+I, Enter on a string, double-clicking a bracket) and CodeMirror's keys that help when reading (fold, unfold, fold all, unfold all, the matching bracket), in the groups Search, EDN and Folding. Not CodeMirror's generic editor keys (Cmd+A, Cmd+D, select line). A unit test checks every CodeMirror key listed against the keymaps the editors load, on macOS, Windows and Linux; the EDN view binds its own keys from the same constants.
- **Keys** are written per platform, one key cap per key, as on DevTools' Shortcuts page: `⌘ ⇧ G` on macOS (`⌘` before `⌥` and `⇧`, `Ctrl` spelled out), `Ctrl Shift G` elsewhere. The Search button's tooltip names its shortcut in DevTools' tooltip wording: "Search - ⌘ F".
- **Look** (measured in Chrome 154, light and dark): DevTools' elevated surface (`--sys-color-base-container-elevated`), the Settings dialog's 8px radius and shadow (`--sys-elevation-level3`), the Shortcuts page's bold group headings and key caps (24px, 8px radius, the selected row's color, 6px apart). One grid for all groups, so the keys line up. In a small panel it stays inside and scrolls.
- **Closing:** a native `popover="auto"`: the button, a click outside, or Esc. DevTools forwards Esc (see "Shortcut forwarding"), and then the browser doesn't close the popover either, so while it is open the panel catches Esc on the document in the capture phase, closes it and keeps the key from DevTools. With it closed, Esc goes to DevTools as before.

### Look and feel

- **Feel like a built-in DevTools panel, not a separate app.** Where the Network panel has an equivalent control, copy its look and behavior:
  - filter box;
  - Search pane;
  - clear button;
  - "Keep log" checkbox;
  - row height;
  - selection highlight;
  - toolbar.
- **Minimal chrome:**
  - no logo or banner; one thin toolbar row;
  - DevTools fonts and sizes (UI about 12px system font, code in monospace);
  - plain CSS with variables, no UI component library.
- **Theme:** follow the DevTools theme. `chrome.devtools.panels.themeName` is `"default"` (light) or `"dark"`, and `chrome.devtools.panels.setThemeChangeHandler` reports live changes (both verified). With DevTools set to "System preference" this follows the OS. All colors are CSS variables with a light and a dark set.
- **Highlighting** uses DevTools' own object-viewer colors (Console/Network previews), in both themes.
- **In Firefox** the panel wears Firefox DevTools' look instead, measured from Firefox 162's Network panel on macOS, light and dark, through computed styles (the values and what each stands for are in `src/panel.css`):
  - chosen by `data-browser="firefox"` on the root, set at startup from the panel's URL scheme (`moz-extension:`; `src/browser.ts`), not the user agent or `themeName`. In `npm run dev`, `?browser=firefox` selects it, so the UI suite screenshots both looks (`e2e/screenshots/firefox-look-*.png`);
  - Firefox's palette, 11px UI font and Menlo/Consolas code font; a 29px toolbar with a flat filter box that has a focus ring inside its edge; 24px rows under a 25px header, the selected row in Firefox's blue with white text; tab strips with the selected tab's line on top; the view mode like the Network panel's type filters ("All", "HTML"); flat 2px-radius buttons; a native checkbox; the shortcuts popover with its menus' border and shadow;
  - highlighting in the Network panel's response preview and Console colors: keys blue, strings magenta, numbers and booleans green, nil gray. Tags have no equivalent there and take its highlight purple; brackets stay in the text color (its previews draw them in the object blue, which would color every bracket like a key);
  - wording: the filter box says "Filter URLs", as Firefox's does. "Keep log" keeps its name: Firefox's equivalent, "Persist Logs", is in its settings menu, not the toolbar;
  - not copied: the status column's colored badges, Firefox's search panel layout (the Search pane keeps Chrome's, in Firefox's colors and shapes).

## Stack and tooling

- `mise.toml` pins Node (`node = "24"`). No JVM, no global installs.
- npm with a committed `package-lock.json`.
- TypeScript (strict) with `@types/chrome`.
- Vite builds two HTML entry points (`devtools.html`, `panel.html`, at the project root) into `dist/` (Chromium), then copies it to `dist-firefox/` (below). No extension-specific Vite plugin.
- `package.json` holds the only version number. The source `manifest.json` (project root) has no version; a small build plugin (`build/manifest.ts`) emits it into `dist/` with the version filled in, and copies the icons it lists. The build fails if the version isn't one Chrome accepts (1-4 integers, no `-beta` suffixes).
- **One bundle, two manifests.** Once `dist/` is written, the same plugin copies it to `dist-firefox/` and replaces its manifest with the Firefox one (`firefoxManifest`): the Chromium manifest plus `browser_specific_settings.gecko`. Both browsers run the same code; `npm run build` and `npm run dev:ext` update both folders.
  - `id`: MV3 add-ons need one to be signed. It becomes permanent with the first AMO upload.
  - `strict_min_version` `140.0`: the first Firefox (an ESR) that reads `data_collection_permissions`, which new AMO listings require.
  - No `gecko_android`: Firefox for Android has no DevTools. `web-ext lint` warns that Android needs 142 for the data declaration; the AMO upload (see "Releases") must leave Android unticked.
- **Icons:** EDN map braces around a keyword colon, `{:}`, white on indigo. Sources are `icons/icon.svg` and `icons/icon-16.svg` (braces only: the colon smears at 16px). `node icons/make-icons.ts` renders the 16, 32, 48 and 128px PNGs, which are committed; the 128px one has 16px of transparent padding around a 96px icon, as the Web Store asks. A unit test checks each PNG's size against the manifest.
- Preact for UI.
- CodeMirror 6 for both panes: `@codemirror/lang-json`, `@nextjournal/lang-clojure` for EDN, fold gutter, search, read-only, lint diagnostics for problem marks. Verified to run under the extension CSP. CodeMirror's default colors are unreadable on DevTools dark, so the panes need our own theme.
- `transit-js` for decoding.
- Vitest for unit tests, Biome for lint and format.
- No Web Worker: a 3 MB Transit response decodes, prints and opens in about 100-150 ms on the main thread (measured in T10). Revisit only if real payloads feel slow.

The npm scripts are listed in [CONTRIBUTING.md "Commands"](../CONTRIBUTING.md#commands).

## Install

- **Chrome Web Store** (the main path): [Transit Inspector](https://chromewebstore.google.com/detail/transit-inspector/joifcbakodflahdjmbdjjlcolaeppehm). Brave installs from it too. Store installs update automatically once a release has been uploaded (see "Releases").
- **Release zip** (the alternative: a specific version, a build checked with its attestation, or a browser without the store): users unzip it and load it with "Load unpacked" (steps in the [README](../README.md#install)). These installs never update themselves.
- Self-signed `.crx` files are not installable on Mac/Windows Chrome without enterprise policy, so they are not used.

## Releases

- [release-please](https://github.com/googleapis/release-please) runs in CI (`release` job in `.github/workflows/ci.yml`), only on pushes to `main` and only after the `check` and `edge` jobs passed.
- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org). `feat:` bumps the minor version, `fix:` and `perf:` the patch version; while below 1.0, breaking changes (`feat!:`) bump the minor. Other types (`docs:`, `ci:`, `chore:`, ...) don't trigger a release and don't show in the changelog.
- Each push with releasable commits opens or updates a "release x.y.z" PR that bumps `package.json`/`package-lock.json` and updates `CHANGELOG.md`. Neither is edited by hand.
- Merging that PR tags `vX.Y.Z`, creates a GitHub Release whose notes are that version's changelog, and attaches `transit-inspector-<version>.zip` (built by `npm run package` in the same job).
- PRs and tags created with `GITHUB_TOKEN` don't trigger workflows, so CI doesn't run on the release PR itself; the merge commit runs `check` before anything is released.
- Dependency bumps of shipped code are `fix(deps):` commits, so they go through the same release PR (see "Dependencies and supply chain").
- To force a specific next version, add a `Release-As: x.y.z` footer to a commit message. The first release used `initial-version` in `release-please-config.json`: a manifest at `0.0.0` counts as "never released", and the node strategy would otherwise start at 1.0.0.
- Settings required: "Allow GitHub Actions to create and approve pull requests" under Actions > General, first in the Tuxedo-Code organization settings (it overrides the repo), then in the repo. Without it, the `release` job can't open the release PR.
- **Chrome Web Store:** the release zip has `manifest.json` at its root, a version Chrome accepts and the icons, so it is uploaded to the store as is.
  - `store/listing.md` holds every listing field and the privacy-practices answers; its claims must stay true, like those in `PRIVACY.md` and the README (see "Privacy").
  - The screenshots and the promo tile in `store/` come from `node store/make-images.ts`: it replays `samples/basic.har` from a local server that Chrome reaches as `app.example.com`, and captures the real panel in an undocked 800x500 DevTools window, zoomed 1.6x to the store's 1280x800 so the text is readable. Each screenshot shows a different feature. The same run makes the README's screenshot, `docs/screenshot-{light,dark}.png`, at 2x in a window about as wide as GitHub shows it. Run it on a retina Mac after UI changes, since it renders with the system fonts and needs the extra pixels for the zoom.
  - Uploads are by hand in the developer dashboard for now (see "Later").

## Dependencies and supply chain

In place since T18.

- **Dependabot** (`.github/dependabot.yml`) for npm and GitHub Actions:
  - 7-day cooldown before taking a new version (security updates aren't delayed);
  - minor and patch updates grouped (runtime, dev, actions); majors as separate PRs;
  - commit prefixes: `fix(deps):` for runtime dependencies (they ship, so they trigger a release PR), `chore(deps-dev):` for dev dependencies (no release), `ci(deps):` for actions;
  - checks monthly, for npm and actions alike (decided in T18): at most one dependency-only release a month, since unpacked installs only update on reinstall (see the note below). Security fixes don't wait: Dependabot security updates open PRs right away.
- **Merged by hand after CI, no auto-merge.** A merge done with `GITHUB_TOKEN` doesn't trigger the push CI that release-please needs (a PAT or app token would), and a human should see every change to shipped code.
- **CI gates** in the `check` job: `npm audit signatures` (registry signatures and provenance of every installed package) and `npm audit --omit=dev` (a known vulnerability in shipped code blocks the release; dev-only advisories come through Dependabot alerts so tooling advisories don't block unrelated PRs). Both call the npm registry, so a registry outage fails CI; if that becomes flaky, move them to a scheduled job.
- **No install scripts:** `.npmrc` sets `ignore-scripts=true`, against worm-style `postinstall` attacks. Only `puppeteer` has an install script, and `test:e2e` already runs `puppeteer browsers install chrome` explicitly.
- **Actions** are pinned to full commit SHAs with a version comment (Dependabot updates both), checkouts use `persist-credentials: false`, and the `check` job has no secrets: Dependabot PRs run new dependency code there.
- **Release provenance:** the release job attests the zip with `actions/attest-build-provenance`, after the upload so a failure can't leave a release without its zip (attestations need a public repo, which it is). Users verify a download with `gh attestation verify transit-inspector-<version>.zip -R Tuxedo-Code/transit-inspector`. It proves where the zip was built, not that the code is safe.
- **Repo settings:** Dependabot alerts and security updates, secret scanning with push protection, private vulnerability reporting. `SECURITY.md` says how to report.
- **Note:** unpacked installs never auto-update, so dependency releases only reach users who reinstall. Web Store installs get every release automatically once it is uploaded to the store (by hand for now, see "Releases"), which makes the manual merge more important.

## Testing

- **Unit tests (Vitest):**
  - Transit detection;
  - decoding and EDN printing (a case per type in the decoding list above);
  - path index;
  - problem marking;
  - Name column derivation;
  - filter matching;
  - ordering.
- **UI tests, automated (Puppeteer):**
  - run the panel UI in a normal Chrome tab with sample HAR data, or a Firefox tab in Firefox's look (`E2E_BROWSER=firefox`, screenshots named `in-firefox-*`). Puppeteer can't emulate the OS theme over WebDriver BiDi, so in Firefox light and dark come from the panel's `data-theme`, as in real DevTools;
  - click through it: selecting requests, switching views, the path footer, the string viewer;
  - take screenshots in light and dark to check that things are visible and correct.

  This is the main UI test layer. It is reliable because no DevTools window is involved.
- **Real DevTools tests, automated (feasible; decided in T03):**
  - Puppeteer launches a visible Chrome for Testing (DevTools does not open headless) with `dist/` loaded and DevTools docked to the bottom. Docked to the side, DevTools is too narrow and hides the Transit tab in its "»" overflow.
  - The extension is installed with `browser.installExtension()` and awaited before any DevTools window opens. Puppeteer's `launch({ enableExtensions: [path] })` doesn't await the install, which made CI flaky.
  - A local test server serves a page making Transit and non-Transit fetch/XHR calls.
  - The test clicks the Transit tab, then drives and inspects the panel through a CDP session on the panel's own target, with `chrome.devtools.*` available.
  - Passed 8 runs in a row when set up. If it becomes flaky, fix it or fall back to a short manual checklist in `CONTRIBUTING.md`.
  - **In Firefox** (`E2E_BROWSER=firefox`) the same tests run through a second driver, `e2e/firefox.ts`, behind one interface (`e2e/session.ts`): WebDriver BiDi plus DevTools' own modules in the browser window (see "Capture and navigation in Firefox", "Automation"). Tests of how the panel fits Chrome DevTools only (Esc toggling the Console drawer, the command menu) are skipped there; Firefox toggles its split console only on an Esc the panel prevents, which the shared Esc tests check. CSP violations come from the browser console, which keeps those from panel startup.
- The real DevTools tests also prove the privacy promise: no CSP violations during normal use, and nothing sent from the panel reaches a server (see "Privacy").
- Both layers run with `npm run test:e2e` (Vitest, `e2e/*.e2e.ts`). Screenshots go to `e2e/screenshots/` (gitignored) for review.
- **CI (GitHub Actions, `.github/workflows/ci.yml`):** lint, typecheck, unit and e2e on every push to `main` and every pull request. On Linux, e2e runs under `xvfb-run` because the DevTools tests need a headed browser. Screenshots are uploaded as a workflow artifact. An `edge` job runs the real-DevTools tests again in the Microsoft Edge (stable) that the runner image ships, and uploads its own screenshots, including the real DevTools window in light and dark (`devtools-<browser>-{light,dark}.png`, named after the product the browser reports). A `firefox` job runs both layers in Firefox (stable, from Puppeteer's cache) with its own screenshots. On `main`, a `release` job follows all three (see "Releases").

## Known risks

User-facing limitations are listed in [guide.md](guide.md#limitations) (the README shows the top three); keep them in sync when a decision here changes what users see.

- **Clipboard (verified):** `navigator.clipboard.writeText` fails in the panel ("Document is not focused"); `document.execCommand('copy')` with a temporary textarea works. The path footer's "Copy path" button tries the former and falls back to the latter. Native Cmd+C in the editor is unaffected.
- Bodies of old requests may be evicted by DevTools; show the "body no longer available" state.
- **Shortcut forwarding (verified):** DevTools injects a `keydown` listener on the panel's `document` (bubble phase) that forwards its global shortcuts (Cmd+F, Esc, Cmd+Shift+P...) to DevTools, without checking whether the page already handled them. Keys an editor handles are therefore stopped at the editor (`src/ui/CodeView.tsx`), and Cmd+F elsewhere (which opens the Search pane) and Esc while the shortcuts popover is open are caught on the document in the capture phase (`src/ui/App.tsx`, `src/ui/ShortcutsPopover.tsx`). Every other shortcut still reaches DevTools. Firefox DevTools instead toggles its split console on an Esc the panel *prevented* ("Capture and navigation in Firefox", "Keys"), so an Esc the panel handles is stopped but never prevented: the popover's, and the editor's, which runs CodeMirror's Esc commands itself before CodeMirror (which prevents every key it handles) sees the key.

## Later (not v1)

- Method and status filters.
- Wildcard/glob and regex URL filters.
- Toggle to hide non-Transit rows.
- Keyboard up/down navigation through requests, including while the list is hidden.
- Vertical scroll sync between EDN and Transit panes.
- Dimmed parent path next to the Name when names collide.
- Web Worker decoding.
- Upload each release zip to the Chrome Web Store from CI (Chrome Web Store API), instead of by hand (see "Releases").
- Firefox support: now planned (see "Supported browsers").
- release-please with its own GitHub App or fine-grained token instead of `GITHUB_TOKEN`, so CI really runs on release PRs (today they show a failed run with zero jobs).
- Intercept and override (requires `chrome.debugger`; see Non-goals).
- Watch a path across calls to one endpoint. With the cursor on a value, list that path's value in every captured call to the same endpoint, with changes marked; clicking one opens that request at the same path. Group `/users/42` and `/users/43` as one endpoint by treating numeric, UUID and long hex path segments as wildcards. Re-running a call after a page reload needs "Keep log" on.

Ideas that were evaluated and not built, with the reasons and what would change the verdict, are in [considered.md](considered.md). Check it before proposing a feature.
