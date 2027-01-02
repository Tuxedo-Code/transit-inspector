# Tasks

Implementation plan for [spec.md](spec.md). The spec is the source of truth; tasks only split it into work.

Status markers: `[ ]` todo, `[~]` in progress, `[x]` done, `[-]` dropped (say why).

Each task lists what it depends on and when it counts as done. When finishing a task, add a short note under it with anything the next task needs to know (decisions made, gotchas). Keep notes brief.

## Phase 0 - Setup and de-risking

### [x] T01 Project scaffold
Depends on: -

- `mise.toml`, `package.json`, `tsconfig.json` (strict), Vite config with `devtools.html` and `panel.html` entries, `manifest.json`, Biome, Vitest, `.gitignore`.
- The build writes the `package.json` version into `dist/manifest.json` (single version source).
- npm scripts from the spec (`dev` may be a stub until T04, `test:e2e` until T03).
- `devtools.html` registers an empty "Transit" panel.
- Add the real commands to `AGENTS.md`.

Done when:
- `npm run build`, `npm run lint` and `npm test` pass;
- `dist/` loads unpacked in Chrome;
- an empty "Transit" tab appears in DevTools.

Notes:
- Tool versions at setup: TypeScript 7, Vite 8, Vitest 5, Biome 2.5, Node 24. Vitest config lives in `vite.config.ts` (import `defineConfig` from `vitest/config`).
- `manifest.json` and the HTML entries sit at the project root (not `public/`) so the build plugin can emit the versioned manifest without clashing with copied public files.
- Verified with a throwaway Puppeteer script (Chrome for Testing 154): `enableExtensions: [dist]` with `pipe: true` loads the extension, but only after launch. DevTools windows opened before that have no Transit tab, so open DevTools on a tab created afterwards. The DevTools tab strip is in shadow DOM; tabs are `[role="tab"]` elements. Useful for T03.

### [x] T02 Spike: verify risky DevTools behavior
Depends on: T01

Check in real Chrome DevTools, with throwaway code:
1. Capture timing: do `getHAR()` entries support `getContent()`? Does buffering in the devtools page work? Pick one (spec "Capture timing").
2. HAR resource type field for fetch/XHR (`_resourceType`?).
3. Clipboard from the panel: `navigator.clipboard.writeText` vs the `execCommand('copy')` fallback.
4. `chrome.devtools.panels.themeName` values, and whether theme changes reach an open panel.
5. CodeMirror 6 runs under the extension's CSP.
6. `onNavigated` fires for reloads and SPA navigations, or only for full loads.

Done when:
- findings are written into spec.md (open question resolved, risks updated);
- throwaway code is removed.

Notes:
- All six questions answered; see spec "Capture and navigation", "Look and feel" (theme), "Stack" (CodeMirror) and "Known risks" (clipboard).
- Biggest finding: `onNavigated` fires on SPA `pushState`, so the list is rebuilt from `getHAR()` on navigation rather than cleared.
- CodeMirror packages (`codemirror`, `@codemirror/lang-json`, `@nextjournal/lang-clojure`) are installed for T10.
- For T03: the panel is a CDP target of type `other` (URL ends in `/panel.html`). `target.createCDPSession()` + `Runtime.evaluate` runs code inside it with `chrome.devtools.*` available, which is the reliable way to drive and inspect the real panel. Clicking the DevTools tab works via `[role="tab"]` in shadow DOM, but pick the DevTools window opened after the extension was installed.

### [x] T03 End-to-end harness
Depends on: T01

- Puppeteer + Chrome for Testing.
- A local test server with a test page making Transit (`application/transit+json` and Transit-as-`application/json`) and plain JSON fetch/XHR calls.
- Feasibility first: can a script load `dist/` unpacked, open DevTools, switch to the Transit tab and read its content reliably?
- If yes: a real DevTools smoke test behind `npm run test:e2e`.
- If flaky across 5 runs: a short manual checklist in the README instead. Record the outcome in spec "Testing".
- Either way, set up the UI test layer: Puppeteer driving the panel UI in a normal tab (sample data arrives in T04), with screenshots.

Done when:
- the outcome is recorded in spec "Testing";
- whichever automated tests exist pass 5 runs in a row.

Notes:
- Real DevTools automation is feasible: 8/8 runs passed. Helpers in `e2e/devtools.ts` (`launchWithExtension`, `openPageWithTransitPanel`, `Panel.evaluate` / `Panel.waitForText`). Test page and server in `e2e/test-server.ts`.
- DevTools must be docked to the bottom (throwaway profile preference), otherwise the Transit tab is hidden in the overflow.
- The UI layer (`e2e/ui.e2e.ts`) starts the Vite dev server and opens `panel.html` in headless Chrome, with screenshots in light and dark. T04 should switch it to sample data.
- npm blocks Puppeteer's install script, so `test:e2e` runs `puppeteer browsers install chrome` explicitly.

## Phase 1 - v1

### [x] T04 Data source interface and sample data source
Depends on: T01

- Request model and data source interface (spec "Architecture").
- HAR parser shared by both sources.
- Sample data source reading HAR files with content.
- Sample HAR files covering: Transit payload and response, Transit-as-JSON, plain JSON, non-JSON, msgpack, 4xx/5xx Transit errors, failed requests, one large body.
- `npm run dev` serves the panel UI in a normal tab with hot reload.

Done when: the panel runs in a normal tab and receives the sample requests.

Notes:
- `src/sources/source.ts` (interface), `har-file.ts` (HAR files), `dev-samples.ts` (dev only: `samples/basic.har` plus a generated 3 MB response; excluded from the extension build by `import.meta.env.DEV`).
- `src/har.ts` converts entries to rows for both sources; `src/store.ts` holds them (ordering, dedupe, cap, clear).

### [x] T05 Transit detection
Depends on: T04

- Content-type check plus body sniffing, per direction.
- msgpack flagged unsupported.

Done when: unit tests cover transit content type, Transit-as-JSON, plain JSON, non-JSON, empty and msgpack.

### [x] T06 Decoder, EDN printer, path index, problems
Depends on: T04

- `transit-js` decoding.
- EDN pretty-printer covering every type in spec "Decoding and EDN output".
- Path index (text range to EDN path).
- Problem list with positions.

Done when: unit tests pass for every listed type, big integers, non-scalar map keys, unknown tags, malformed input, and path lookups (map, vector, list, set, nested).

Notes:
- `src/transit/decode.ts` converts transit-js output into our own `EdnNode` tree (`src/edn/ast.ts`), using custom map/set/list builders so wire order is kept, and a `c` handler so chars aren't turned into strings.
- `src/edn/print.ts`: `printEdn` returns `{ text, index, marks }`; `pathAt(index, offset)` + `formatPath` power the path footer. A cursor right after a value counts as on it.
- Sample data: `samples/basic.har`, regenerated by `node samples/make-sample-har.ts` (uses transit-js's writer, so bodies have real key caching).

### [x] T07 DevTools data source
Depends on: T02, T04, T05

- Wrap `chrome.devtools.network` as in spec "Capture and navigation": subscribe, backfill with `getHAR()`, deduplicate, rebuild from `getHAR()` on `onNavigated`.
- Fetch/XHR only, start-time order, 1,000-request cap, bodies fetched only for Transit candidates.

Done when: in real DevTools the panel lists the test page's requests in the right order, including ones made before the panel was first opened; an SPA route change keeps the list; a reload clears it.

Notes:
- `src/sources/devtools.ts`. Requests finishing while a `getHAR()` rebuild is in flight are re-added to it.
- HAR start times have millisecond precision and simultaneous requests often tie. Ties keep arrival order, and every `getHAR()` rebuild re-adopts DevTools' order (start order). Right after a reload, tied requests may briefly show in finish order.

### [x] T08 Request list UI
Depends on: T04, T05

- Name, method, status, size and time columns.
- Grayed, unselectable non-Transit rows; msgpack label.
- Grayed rows for failed requests (no response).
- Selection, filter box, clear button.
- Empty state "No Transit requests yet".
- Auto-scroll only when at the bottom.
- Hide/show list toggle.

Done when: it matches the Network panel's look side by side in light and dark (check screenshots).

### [x] T09 Detail view shell
Depends on: T08

- Header bar.
- Payload/response switch.
- View mode switch (EDN | side by side | Transit), remembered across requests and sessions.
- Empty and error states, including "Not Transit" for a non-Transit direction.
- Detail view resets when the list is cleared.

Done when: all modes and states work against the sample data.

### [x] T10 Editor panes
Depends on: T06, T09

- CodeMirror 6 read-only panes with EDN and JSON highlighting.
- Fold gutter in the EDN pane, everything unfolded by default.
- Raw pane shows the body exactly as received, with line wrapping, no folding.
- Search.
- Problem marks as lint diagnostics.
- Independent horizontal scroll.
- Highlight colors match DevTools in both themes.

Done when: a multi-MB sample opens and scrolls smoothly, and Cmd+A / Cmd+C and mouse selection copy a long string and a multi-screen selection completely.

Notes:
- `src/ui/CodeView.tsx`. Measured on the 3 MB sample: decode ~95 ms, print ~60 ms, open ~100 ms in any view mode, scroll to middle ~5 ms. No Web Worker needed.
- Token colors are CSS variables in `src/panel.css` with DevTools' own values (measured from Chrome 154).

### [x] T11 Path footer
Depends on: T06, T10, T02 (clipboard finding)

- Footer under the EDN pane showing the EDN path at the cursor or selection, via the path index.
- Updates as the cursor moves; empty when not on a value.
- "Copy" button next to the path. No keyboard shortcut, no toolbar button.

Done when: unit-tested lookups pass and the Copy button works inside real DevTools.

### [x] T12 Theme and look-and-feel pass
Depends on: T07, T08, T09, T10

- Theme from `themeName`.
- Pixel check against the Network panel, light and dark, docked bottom and right.
- Fix anything that looks off.

Done when: screenshots in both themes and both dock positions look native.

Notes:
- Checked in real DevTools (bottom dock) in dark and light, including a live theme switch (`setThemeChangeHandler`).
- Docked right was checked as a narrow panel (560px) in the UI tests, since the dock-right DevTools tab can't be reliably selected by automation. That found clipped controls: fixed by naming the tabs "Payload" / "Response" (as in the Network panel), a 35%-max compact list, and a scrolling tab bar. Covered by a UI test.

### [x] T13 v1 end-to-end test
Depends on: T03, T07, T10, T11

Cover with UI tests on sample data (and the real DevTools smoke test, if T03 found it feasible):
- list contents and order;
- grayed rows;
- selecting a request;
- decoded EDN content;
- payload/response switch;
- view modes;
- path footer and its Copy button;
- screenshots in light and dark.

Done when: it passes 5 runs in a row.

Notes:
- `e2e/devtools.e2e.ts` (real DevTools: capture before the panel opened, order, grayed rows, decoding, path footer and Copy, SPA route change, reload) and `e2e/ui.e2e.ts` (sample data: everything else, plus screenshots in `e2e/screenshots/`).

### [x] T14 Packaging and README
Depends on: T01

- `npm run package` zip.
- README with what it does, install via Load unpacked, update and share.

Done when: a fresh clone, then `mise install && npm ci && npm run package`, produces a zip that installs and works.

Notes:
- Verified with a copy of exactly the files git would track (no commits exist yet): the zip (~170 kB) loads unpacked in Chrome for Testing and decodes in real DevTools.

### [x] T15 Open-source release
Depends on: T14

- MIT `LICENSE`; repo metadata in `package.json` (stays `private`: not published to npm).
- The build emits `THIRD_PARTY_LICENSES.md` into `dist/` for the bundled dependencies.
- README: screenshot, clone URL, Contributing, License.
- GitHub Actions CI: lint, typecheck, unit and e2e (xvfb on Linux).

Done when: all checks pass locally and in a Linux container that mirrors CI; the zip contains `THIRD_PARTY_LICENSES.md`.

Notes:
- Repo: github.com/Tuxedo-Code/transit-inspector. The first real CI run happens on the first push.
- Linux e2e was verified in Docker (`node:24-bookworm`, amd64, `xvfb-run`, `--security-opt seccomp=unconfined` so Chrome's sandbox works), 3 runs in a row. It exposed a race: the page used to load after a fixed 1 s sleep, before DevTools recorded traffic. `e2e/devtools.ts` now uses `page.openDevTools()` and waits for the Transit tab first.
- The README screenshot (`docs/screenshot-{light,dark}.png`) now comes from `store/make-images.ts`, in real DevTools.
- transit-js's Closure loader triggers rolldown `EVAL` warnings; `vite.config.ts` filters only those.

### [x] T16 Automated releases
Depends on: T15

- release-please in CI: pushes to `main` keep a release PR up to date; merging it tags `vX.Y.Z` and publishes a GitHub Release with the changelog and `transit-inspector-<version>.zip` attached.
- The release only runs after the `check` job passed on that commit.
- The build rejects versions Chrome (and the Web Store) won't accept.
- README install from Releases; spec "Releases" section.

Done when: a release PR merged to `main` produces a GitHub Release whose zip loads unpacked and decodes in real DevTools.

Notes:
- `.release-please-manifest.json` starts at `0.0.0` with `bootstrap-sha` at the last pre-release-please commit. Without `initial-version: "0.1.0"`, release-please treats 0.0.0 as "never released" and the node strategy proposes 1.0.0.
- Verified with v0.1.0: the release zip is identical to a local `npm run build` and passes `e2e/devtools.e2e.ts` when loaded as `dist/`.
- "Allow GitHub Actions to create and approve pull requests" had to be enabled for the Tuxedo-Code org before the repo setting could be turned on.
- The first CI run exposed an e2e race: Puppeteer's `launch({ enableExtensions: [path] })` doesn't await the install. `e2e/devtools.ts` now calls `browser.installExtension()` itself.

### [x] T17 Privacy guarantees
Depends on: T15

Enforce spec "Privacy" (the decisions, CSP string and reasons are there; don't re-derive them):
- Add the CSP to `manifest.json` (`content_security_policy.extension_pages`).
- Build tripwire `build/privacy.ts`, same pattern as `build/manifest.ts`:
  - `findForbiddenApis(code): string[]`: plain substring checks for `inspectedWindow`, `chrome.tabs`, `chrome.windows`, `chrome.runtime`, `chrome.scripting`, `window.open`, `location.assign`, `location.replace`, `location.href=`, `dns-prefetch`, `preconnect`, each with a one-line reason;
  - `privacyPlugin()` (`apply: "build"`) runs it on every JS chunk in `generateBundle` and calls `this.error()` with the chunk, the API and "see docs/spec.md Privacy"; register it next to `manifestPlugin` in `vite.config.ts`;
  - `build/privacy.test.ts`: each API is caught; current-style code (`chrome.devtools.network.getHAR`, `chrome.devtools.panels.create`) passes.
- Manifest pin in `build/manifest.test.ts`: read the root `manifest.json`; top-level keys exactly as listed in the spec; CSP equals the spec string. Failure message: "Privacy is binding (docs/spec.md 'Privacy'); change the spec first."
- E2E in real DevTools:
  - `e2e/test-server.ts`: log every request path on `TestServer.requests`; nothing legitimate uses `/leak/`.
  - `e2e/devtools.ts`: a `Panel.create(session)` that enables the CDP `Audits` domain (it replays issues raised before it was enabled, so panel startup is covered) and collects `ContentSecurityPolicyIssue`s. Confirm the replay on the first run; if it doesn't happen, use `Log.enable`, which also replays.
  - `e2e/devtools.e2e.ts`: "loads with no CSP violations", asserted after the existing tests so the whole UI ran under the CSP; then, last, "can't send anything to a server": from inside the panel try fetch, XHR, `sendBeacon`, `new WebSocket`, `new Image().src`, and an injected `<style>` with `@import` and `url()`, each to `/leak/<kind>`. Assert fetch/XHR reject, the server logged no `/leak/` path, and every attempt raised a CSP issue (proves the CSP blocked it, not some other failure).
- `vite.config.ts`: the comment on the transit-js `EVAL` filter says a feature probe runs; it doesn't (`var COMPILED = !0` in `node_modules/transit-js/transit.js`; the probe at line 990 is inside `if (!COMPILED)`). Correct it.
- `AGENTS.md`, one bullet: privacy is binding (spec "Privacy"); never loosen the CSP or the tripwire to make something work.
- Commit: `feat: block network access from the extension with a strict CSP`.

Done when:
- lint, typecheck, unit and e2e tests pass, the real-DevTools tests also in Brave (`E2E_BROWSER`);
- screenshots in light and dark look unchanged (missing CodeMirror colors, fold gutter or lint underlines are the first sign of a CSP mistake);
- three negative checks fail as expected and are reverted: `"permissions": ["storage"]` in the manifest fails the unit test, `chrome.devtools.inspectedWindow.eval("1")` in `src/` fails `npm run build`, a `fetch("https://example.com")` on panel start fails e2e;
- the `npm run package` zip loads unpacked with no "Errors" button and no permissions, decodes on a real Transit app, and the panel's own console (right-click > Inspect) shows no CSP errors.

Notes:
- Verified: lint, typecheck, unit tests; `npm run test:e2e` 3 runs in a row (28 tests) and the real-DevTools tests in Brave; the three negative checks; the zip's `manifest.json` carries the CSP. A dark-theme screenshot of the real panel under the CSP looks right (CodeMirror's single `<style>` tag mounts, colors and gutter render).
- Released in v0.3.0 (CSP) and v0.3.1. The v0.3.1 release zip was checked unpacked in Chrome for Testing:
  - `chrome.developerPrivate.getExtensionInfo` (what the extension card shows) reports no runtime errors, manifest errors or install warnings;
  - with `samples/basic.har`'s traffic replayed by a local server (the stand-in for a real Transit app), every selectable request opens, with zero CSP issues;
  - light and dark screenshots of the real panel look right.
- Chrome still shows "Read and change all your data on all websites": every extension with a `devtools_page` gets it, regardless of the CSP or manifest. Recorded in spec "Privacy"; T19 has to explain it in the README.
- `Audits.enable` on the panel's CDP session does replay earlier issues: a `fetch` on panel start shows up in `panel.cspIssues`.
- Not caused by the CSP, found while checking: CodeMirror's search panel (Cmd+F) used its light-only default field and button styles, unreadable in dark. Fixed in `src/ui/CodeView.tsx` (filter box and pill buttons from `panel.css`); `e2e/ui.e2e.ts` now saves `search-light/dark.png`.

### [x] T18 Dependency and supply-chain security
Depends on: T15

Implement spec "Dependencies and supply chain":
- First settle the open question with the user: runtime dependency updates weekly or monthly. Each `fix(deps)` merge leads to a release, and unpacked installs only get it on reinstall, so weekly mostly adds changelog noise. Monthly suggested. Record the answer in the spec.
- `.github/dependabot.yml`: npm and github-actions, `cooldown` 7 days, groups and `commit-message` prefixes (`prefix: fix`, `prefix-development: chore`, `include: scope`; actions `ci`) as in the spec. All `@codemirror/*` packages must land in the same group (duplicates break CodeMirror; the e2e tests would catch it).
- `.github/workflows/ci.yml`:
  - pin every action to a full commit SHA with a `# vX.Y.Z` comment;
  - `persist-credentials: false` on both checkouts;
  - in `check`, after `npm ci`: `npm audit signatures` and `npm audit --omit=dev`;
  - in `release`, after the zip upload: `actions/attest-build-provenance` on the zip, with `id-token: write` and `attestations: write` on that job only.
- `.npmrc` with `ignore-scripts=true`; check that a clean install still builds and runs e2e.
- `SECURITY.md`: report privately through GitHub's "Report a vulnerability"; only the latest release is supported; link the README privacy section.
- Repo settings through `gh api`, asking the user before each: Dependabot alerts (`PUT /repos/{owner}/{repo}/vulnerability-alerts`), security updates (`PUT .../automated-security-fixes`), private vulnerability reporting (`PUT .../private-vulnerability-reporting`), secret scanning and push protection (`PATCH /repos/{owner}/{repo}` `security_and_analysis`).
- Commits: `ci:` for workflow and Dependabot, `build:` for `.npmrc`, `docs:` for `SECURITY.md`.

Done when:
- `rm -rf node_modules && npm ci`, then lint, typecheck, unit and e2e pass locally, and CI is green;
- `actionlint` is clean;
- after push, Insights > Dependency graph > Dependabot shows the config parsed, and the first Dependabot PRs carry `fix(deps)` / `chore(deps-dev)` / `ci(deps)` titles;
- the next release has an attestation and `gh attestation verify` passes on its zip;
- the repo settings are confirmed on.

Notes:
- Verified: clean `npm ci` with `ignore-scripts`, both audit gates (0 vulnerabilities, 32 packages with attestations), lint, typecheck, unit and e2e tests, `actionlint` (`mise exec actionlint@1.7.12 -- actionlint`), CI green. Dependabot's first npm and actions update jobs succeeded; its first PR was `chore(deps-dev): bump @types/node ... to 26`. All repo settings are on: alerts, security updates, secret scanning and push protection, private vulnerability reporting.
- Monthly for npm and actions (user's choice). `@types/node` majors are ignored: they must match the Node major in `mise.toml`, so bump them together by hand. PR #5 was closed for that reason.
- Attestation verified on v0.3.2, which was forced with a `Release-As: 0.3.2` footer since nothing user-visible had changed. `gh attestation verify` on the downloaded zip passes; the signer is `ci.yml@refs/heads/main` at the release commit. The `fix(deps)` / `ci(deps)` titles will show up once there are updates (none were pending).
- Found while checking CI, fixed separately: a real-DevTools e2e flake (about 8% of CI runs). `launch({ devtools: true })` opened a second DevTools, and the one under test then sometimes rendered no frames under Xvfb, so the Transit tab never reached its DOM. Now one DevTools is opened on the initial tab: 80/80 parallel CI runs passed. On failure, `waitForTransitTab` now reports the DevTools tabs, width and extension pages, and saves a screenshot.
- Also seen: CI runs on release-please PRs show as failed with zero jobs (GitHub creates a run for the bot's `GITHUB_TOKEN` event but runs nothing). Harmless, but it puts a red X on every release PR. Planned under "Phase 2 - Later" (release-please with its own token).

### [x] T19 README: privacy and security breakdown
Depends on: T17, T18

- A short "Privacy and security" section in `README.md`, right after the feature bullets. Plain language, about 6-8 bullets, each claim true of what T17 and T18 shipped:
  - no network requests, no tracking, no third parties, no permissions requested; captured traffic stays in DevTools memory; only the view mode and list width are saved;
  - why Chrome still shows "Read and change all your data on all websites" (every DevTools extension gets it; see spec "Privacy", "Chrome's install warning"), and that the build refuses the API behind it;
  - the CSP blocks all connections, and how to check it yourself (`manifest.json` in the zip, `connect-src 'none'`);
  - the build refuses APIs that could leak data some other way;
  - CI proves from inside DevTools that nothing reaches a server;
  - dependencies are updated by Dependabot, reviewed by hand, and audited in CI;
  - how to verify a downloaded zip (`gh attestation verify ...`);
  - how to report a vulnerability (`SECURITY.md`).
- Link spec "Privacy" for details instead of repeating them. The section doubles as the privacy-policy link for a future Web Store listing.
- Commit: `docs:`.

Done when: every claim matches the shipped code and settings, and the section reads well rendered on GitHub.

Notes:
- The section sits right after the screenshot rather than between the feature bullets and the screenshot, so the screenshot stays near the top.
- Each claim was checked against the code and the v0.3.2 release. Rendered through GitHub's Markdown API: six bullets, with the verify command as a code block inside its bullet.
- Found while checking: the list width (resizable list) is also stored in `localStorage`. The spec "Privacy" promise used to name only the view mode; it now names both. Any new stored value has to update spec, README and this promise together.

## Phase 2 - Later

From spec "Later". Not to be started until v1 is done:

- [x] Keep log (was "Preserve log"; Chrome 154 renamed the Network panel's checkbox)
  - A remembered toolbar checkbox, independent of the Network panel's (user's choice). `getHAR()` does keep earlier loads when the Network panel's "Keep log" is on, so the source now passes the current page (`pageref`) and `RequestStore.replace` decides; facts in spec "Capture and navigation".
  - Covered by store unit tests, a UI test (remembered), real-DevTools tests (rows survive a reload and still decode; with ours off the list clears even when the Network panel keeps its log) and `keep-log-*` screenshots. Helpers `showDevtoolsTab` and `setNetworkKeepLog` are in `e2e/devtools.ts`.
- [ ] Method and status filters
- [ ] Wildcard/glob and regex filters
- [ ] Hide non-Transit rows toggle
- [ ] Keyboard navigation through requests
  - Why: rows in `src/ui/RequestList.tsx` can't be focused and have no key handling, so a request can't be opened without a mouse. The Network panel's request list works from the keyboard.
  - How: follow the Network panel wherever it has an equivalent. Measure it first with Puppeteer (Chrome 154), as for the Search pane: how the list gets focus (one tab stop or one per row), which keys move the selection (Up/Down, Home/End, PageUp/PageDown), whether moving the selection opens the request at once, the focus ring and the selected and focused row colors in both themes, and the ARIA roles. Our own additions: skip grayed (unselectable) rows. Spec "Later" also asks for this "while the list is hidden": settle with the user what that means first, since arrow keys in an editor must keep moving the cursor.
  - Update spec "Request list" and guide "Using the panel", and remove the item from spec "Later".
  - Done when: unit and e2e tests (Chrome and Brave) cover the keys and focus; screenshots of the focused list in light and dark look like the Network panel's; the panel can be used with the keyboard alone in real DevTools.
- [ ] Watch a path across calls to one endpoint (see spec "Later"; the reload workflow needs "Keep log", now built)
- [x] Resizable list/detail split
  - `src/ui/Splitter.tsx`; behavior measured from the Network panel's own splitter, see spec "Layout". Covered by UI tests; the drag (pointer capture across the CodeMirror panes) and persistence were also checked once in real DevTools.
- [x] Cmd+F searches the open pane, never DevTools' bar:
  - Bug: in an editor, Cmd+F opened CodeMirror's search and DevTools' own bar, which took focus and can't search extension panels (DevTools only sends the query to the extension's `onSearch`). From the request list, Cmd+F opened only that useless bar.
  - Cmd+F anywhere in the panel opens CodeMirror's search in the visible pane (filter box when nothing is selected); keys the editor handles never reach DevTools. See spec "Search" and "Known risks".
  - Clicking a row leaves focus on `<body>`, so key events from the list never pass through `.app`: the Cmd+F handler has to listen on `document` (capture phase, ahead of DevTools' forwarder).
  - Tried and dropped: focusing the panel on `panel.onShown`. It fixes Cmd+F right after clicking the tab, but arrowing through DevTools' tabs then loses focus to the panel.
  - Real-DevTools tests press keys through the DevTools window (`pressShortcut`) and read DevTools' own UI (`devtoolsUi`: search bar, Console drawer, command menu) in `e2e/devtools.ts`.
- [x] Double-click a bracket in the EDN pane to select the whole form; Cmd+I / Ctrl+I expands the selection (spec "Form selection")
  - `formAt` and `enclosingForm` in `src/edn/print.ts` work on the path index; collection nodes record their opening delimiter's length (`open`).
  - CodeMirror's own Cmd+I stopped 3,007 characters into the 3 MB sample (lazy parse), so the EDN pane binds its own ahead of the default keymap.
  - UI tests read CodeMirror's state through `.cm-content`'s `cmTile.root.view` (internal, test only) and click by document offset (`doubleClickEdn`).
- [x] Text viewer for EDN strings (spec "Text viewer")
  - Why: strings print escaped, so stack traces, SQL and embedded JSON read as one line of `\n`, `\t` and `\"`.
  - How: a "13 lines" chip before each string with a line break, and "Show text" in the path footer for any string, open a plain-text editor under the EDN editor that follows the cursor; copying from it gives the unescaped string. The EDN text stays escaped.
  - Done when: unit and e2e tests pass; screenshots in light and dark, wide and narrow (560px), EDN-only and side by side, look native; the viewer works in real DevTools.
  - The viewer had a Copy button at first; removed at the user's request (select and Cmd+C does the same). The path footer's button is now "Copy path", so it can't be mistaken for copying the value.
  - `src/ui/TextViewer.tsx`; string nodes in the path index carry their text (`PathNode.text`, `nodeAt` in `src/edn/print.ts`); `CodeView` has a plain `text` language. Sample data: `/api/payments` returns a stack trace and a message with quotes.
  - Side by side at 560px the EDN pane is about 180px wide, which squeezed the path out of the footer. Panes are now CSS size containers. Below 320px the footer and viewer labels are hidden, and the footer wraps: the path on one row, its buttons on the next.
  - The chips came after the footer button alone proved undiscoverable. `StringChips` in `CodeView.tsx` (a widget decoration), `multiLineStrings` in `print.ts`. DevTools' Console "Show more" is `button.expandable-inline-button` with its label in `::after { content: attr(data-text) }`, so it's invisible to `textContent` searches; the chip uses the same trick to stay out of the editor's text.
  - A viewer that changes string updates its header before its editor (CodeView swaps documents in an effect), so tests wait for the editor's content.
  - Verified: lint, typecheck, unit, UI and real-DevTools e2e (Chrome and Brave; the CSP check runs after the viewer test).
  - Two flakes found while re-testing, both reproduced with every CPU core busy (`yes > /dev/null` per core):
    - "Copy path" sometimes snapped back from "Copied": an effect reset the label on path change, and Preact runs effects after the next frame, so a click right after a cursor move was undone. `PathFooter` now remembers the copied path instead. Also a real bug for quick clicks.
    - The in-flight test expected times as "x.xx s", but Node's timers fire up to 1 ms early (about 1 in 100), so a request held for `IN_FLIGHT_MS` can show "1000 ms". It now checks the time as a number.
- [x] String viewer: resizable, EDN and JSON strings pretty-printed, chips instead of "Show text" (spec "String viewer")
  - Why: the viewer's fixed half pane is too small for long strings; strings holding EDN or JSON (job payloads, webhook bodies) read as one escaped line; "Show text" offered a raw dump rather than a readable view.
  - How: a splitter above the viewer, its height kept in memory for the panel's lifetime; our own EDN reader (`src/edn/read.ts`) and a number-preserving JSON re-indenter; chips on strings with line breaks, EDN, JSON, or over 120 characters; Enter opens the string at the cursor. The footer's "Show text" is gone.
  - Done when: unit and e2e tests pass (Chrome and Brave); screenshots in light and dark, wide and narrow, look native; store screenshots regenerated.
  - `Splitter` now takes an axis, so the list and the viewer share it. DevTools' drawer resizer (measured): 6px, `ns-resize`, centered on the border, transparent. The viewer's height lives in `App` state, not `settings.ts`, so nothing new is stored.
  - Chip rules and detection: `src/ui/string-view.ts`; the reader: `src/edn/read.ts`. A collection that would print exactly as the EDN pane shows it (`[1 2]`) stays text, so short brackets get no chip. JSON wins over EDN because `{"a":true}` also reads as EDN. Clojure's `#object[Foo 0x1a2b ...]` needs hex integers, kept as written.
  - Chips for 40,000 strings, half of them JSON to parse and format, take about 34 ms; plain strings only pay a first-character check.
  - The viewer's header updates before its editor (CodeView swaps documents in an effect), so tests wait for the editor's content or classes, never just the header.
  - Tools that write files may decode `é` written in source; `read.test.ts` builds its `\u` escapes from a constant.
  - Verified: lint, typecheck, unit, UI and real-DevTools e2e in Chrome and Brave; screenshots in light and dark, wide and 560px; store screenshots regenerated (screenshot 3 is now `screenshot-3-string.png`, the EDN payload).
  - Two flakes seen once each and not reproduced (about 48 full Chrome runs and 22 Brave runs, also with every core busy): in Chrome, the real-DevTools Enter test timed out once before it waited for the panel's focus (output not kept); in Brave, "in the editor opens only the editor's search" failed once at 517 ms, after its 500 ms settle. If either comes back, keep the log.
- [x] Search all requests, with Cmd+F routed like the Network panel (spec "Search", "Search pane")
  - Why: finding which call carried a value (an order id, an error message) meant opening requests one by one.
  - How: a Search pane on the left, like the Network panel's: query with regex and match case, run on Enter, results grouped by request with every matching line; clicking a line opens the request at the match. Cmd+F outside the editors opens it; in an editor it stays that editor's find bar. The URL filter is unchanged.
  - Done when: unit and e2e tests pass (Chrome and Brave); screenshots in light and dark, wide and narrow, look native next to the Network panel's Search pane; store screenshots regenerated.
  - The Network panel's behavior and styles were measured with Puppeteer before building (Chrome 154): a row per match, not per line; 25 characters kept before a match; the highlight is the CSS Custom Highlight API, so it isn't in the DOM (its colors are `--search-match`); the empty and no-match states; the 2px inset focus ring; a toggled button's own color (`--toggled`). DevTools' Search pane DOM is in nested shadow roots: walk them, as `e2e/devtools.ts` does.
  - `src/ui/search.ts` (pure, unit tested) searches; `SearchPane.tsx` draws only the rows in view, so 20,000 matches in the 3 MB sample stay fast (about 150 ms to search, including the decode).
  - A clicked result reaches the editor as a `Reveal` through `App` and `DetailView`; `CodeView` applies each one once (a `WeakSet`), after its document effect, so remounting a pane doesn't jump back to it.
  - Tests that read the editor right after opening a request must wait for `.cm-content`: CodeMirror mounts in an effect.
  - `store/make-images.ts` now moves the mouse away first: the real system pointer over the visible window gave a row its hover color. Screenshot 5 shows the Search pane instead of the find bar.
  - Verified: lint, typecheck, unit, UI and real-DevTools e2e in Chrome and Brave; the new UI tests also pass with every CPU core busy.
- [x] Match count in the editors' find bar (spec "Find bar")
  - Why: CodeMirror's find bar highlights matches but never says how many there are or which one is selected; DevTools' own find bars do ("3 of 12").
  - How: our own port of CodeMirror's search panel, with the count in DevTools' wording, counted with CodeMirror's own search cursor.
  - Done when: unit and e2e tests pass (Chrome and Brave); find bar screenshots in light and dark, wide and narrow, look native next to DevTools' find bar.
  - DevTools' wording and styles come from its `SearchableView` (`devtools://devtools/bundled/ui/legacy/legacy.js`, read from a DevTools page with `fetch`) and from Puppeteer in the Elements panel's find bar, which is the same component as Sources' and Network's.
  - CodeMirror's `SearchPanel` isn't exported, so `FindBar` ports it (no replace row). Its count can't come from one cursor over the whole body: a plain-text `next()` that finds nothing scans the whole 5 MB of EDN in one call (about 0.4 s), so `MatchCounter` gives each cursor a 64K-character chunk. Chunk edges are subtle: a chunk resumes at the last match's end, its cursor reaches past the chunk by twice the normalized query, and by word a chunk ends after a non-word character, because CodeMirror's word test reads the characters around a match from the cursor's own text. `find-bar.test.ts` compares chunks of every size with one whole-body cursor; keep it that way.
  - The UI test for the 3 MB sample checks that no long task (50 ms or more, `PerformanceObserver`) comes near 100 ms; counted in one go it was one task of about 260 ms.
  - Found in CI's Linux screenshots, older than this change: in a narrow pane, the field ran under the close button. A field's minimum size is about 20 characters of its font, and Linux fonts are wider; `min-width: 0` lets it shrink. The UI test enlarges the field's font so it fails on macOS too. Look at CI's screenshots (`e2e-screenshots` artifact) after layout changes: macOS fonts hide some overflows.
  - Cmd+A doesn't select a plain `<input>`'s text in headless Chrome on macOS (CodeMirror handles it in the editor itself), so tests replace a find bar query with a triple-click. `e2e/ui.e2e.ts` now has one `pressMod(key)` for Cmd/Ctrl shortcuts.
  - Verified: lint, typecheck, unit, UI and real-DevTools e2e in Chrome and Brave; the find bar UI tests 3 runs in a row with every core busy; screenshots `search-{light,dark}` and the new `search-narrow-{light,dark}` (560px, side by side, where the count takes a row of its own). The store screenshots don't show the find bar, so they weren't regenerated.
- [ ] Vertical scroll sync between panes
- [ ] Dimmed parent path for colliding names
- [ ] Web Worker decoding (only if measured need)
- [x] Custom extension icons
  - `{:}` on indigo; sources and sizes in spec "Stack and tooling" ("Icons"). Checked at real size on `chrome://extensions` and on light and dark backgrounds.
  - `e2e/devtools.ts` no longer uses a TypeScript parameter property, so plain `node` can import it (`store/make-images.ts` does).
- [ ] release-please with its own token:
  - Why: PRs opened with `GITHUB_TOKEN` trigger no workflows, so every release PR shows a failed CI run with zero jobs, and CI never checks the release PR itself.
  - How: a GitHub App (preferred: scoped, short-lived tokens via `actions/create-github-app-token`) or a fine-grained PAT with contents and pull-requests write, passed as `token:` to `release-please-action`. Keep the secret out of the `check` job.
  - Done when: a release PR shows a real, green CI run, and merging it still releases with the zip and its attestation.
- [x] Chrome Web Store listing: icons (128px), listing assets, first upload by hand from a release zip
  - Done in the repo: icons, `store/listing.md` (every field and the privacy answers), screenshots and promo tile (spec "Releases").
  - Done by the user: developer account and the first upload. The listing is live (link in spec "Install"); README "Install" puts the store first, the zip second. The CI upload is its own task below.
  - `make-images.ts` needs `--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable`: Chrome 154 blocks plain http to a public host name (`ERR_BLOCKED_BY_CLIENT`), even when `--host-resolver-rules` maps it to localhost.
  - Screenshots are zoomed 1.6x (DevTools at 800x500) since 1x text was unreadable in the store. There are 5, one feature each: EDN with the path, side by side, a string as text, a lint tooltip, search. The lint tooltip closes when the theme changes, so set the theme before hovering. The string chip opens on mousedown, so use the real mouse rather than `.click()`.
- [ ] Upload each release to the Chrome Web Store from CI (spec "Later")
  - Why: every release is uploaded by hand in the developer dashboard, so store users fall behind the GitHub releases. Store installs update automatically, so this is how fixes reach most users.
  - How: a step in the `release` job, after the attestation and only when a release was created, that uploads the same zip through the Chrome Web Store API and submits it for review. Prefer a service account if the API takes one, otherwise an OAuth refresh token. The credentials live in a GitHub environment that only the `release` job uses, never in `check`, which runs Dependabot's dependency code.
  - Update spec "Releases" and "Later", and `store/listing.md` "Package".
  - Done when: merging a release PR puts that version into store review with no manual step, and the GitHub Release still gets its zip and attestation.
- [x] Merge Dependabot PR #19 (dev group)
  - Why: open since 2026-11-01. Its `check` job fails at lint: Biome 2.5.15 -> 2.6.3 formats 5 files differently, so unit and e2e never ran on it. It also bumps puppeteer 25.12 -> 25.16, vite, vitest, `@types/chrome` and `@types/node`.
  - How: on the PR branch, `npm run format` and check the diff is formatting only; commit it as `chore(deps-dev):`; then lint, typecheck, unit and e2e locally (Chrome and Brave). Merge by hand once CI is green (spec "Dependencies and supply chain").
  - Done when: merged with CI green.
  - Merged 2026-11-26 with CI green. Later dev-group bumps (#28) came through the usual Dependabot flow.
- [x] Firefox support, step 1: the extension works in Firefox (spec "Supported browsers")
  - Why: Transit apps are debugged in Firefox too. Decided 2026-12-29: AMO listing, Firefox DevTools' own look, and no Firefox release until step 2 is done. This step is merged, but nothing reaches Firefox users yet.
  - What Firefox delivers, verified in the spike: spec "Capture and navigation in Firefox".
  - Start here (handover, 2027-01-02). The items below are numbered by topic; this order avoids throwaway work:
    1. Build (7): `dist-firefox/` with the gecko id, spec "Privacy" and the manifest pin first. Everything in Firefox needs it.
    2. Firefox launch and panel helpers in `e2e/`, from the recipe in step 2.1: the first version of step 2.2's Firefox driver, not spike code. Use them for the three checks left from the spike (1).
    3. The fixture recorder (1), on the same helpers.
    4. Filter (2) and capture (3), test first on the fixtures.
    5. Theme (5), then look (6), then docs (8) and the manual checklist.
  - Read in Firefox's source and docs only, not yet checked in a browser:
    - Requests are filtered with `ACCESS_WITHOUT_HOST_PERMISSIONS`, so no host permissions are needed. Restricted domains (AMO and similar) stay hidden.
    - Manifest: MV3 signing requires `browser_specific_settings.gecko.id`. New AMO listings (since 2025-11-03) require `gecko.data_collection_permissions`; `{"required": ["none"]}` matches our promise. Chrome ignores the key. Our CSP is accepted as is. `devtools_page` shows an install warning about developer tools.
  - How:
    1. **Spike** (like T02, throwaway code): done 2027-01-02, with step 2's feasibility check. Findings in spec "Capture and navigation in Firefox". Left from it:
       - Still to check: the clipboard fallback, which keys Firefox DevTools forwards from an extension panel (Esc toggles its split console; Cmd+F?; compare with spec "Shortcut forwarding"), and CSP violations at panel startup. They need real input or the browser console: check them with the first version of the Firefox driver (step 2.2).
       - Write a script that records real `onRequestFinished` and `getHAR()` payloads into test fixtures. It drives Firefox the way the spike did (spec, "Automation"). The fixtures can be re-recorded with it and are never hand-edited. It records only traffic to `e2e/test-server.ts`, so no real cookies or headers from the maintainer's browsing end up in the repo. Cases: load, `pushState`, reload, a request waiting and one downloading during `getHAR()`, a closed port, an aborted request, a CORS-blocked response, "Persist Logs" on, and a plain-http host without `Sec-Fetch-Dest`.
    2. **Fetch/XHR filter without `_resourceType`** (spec "Request capture rules"):
       - Recommended rule: `Sec-Fetch-Dest: empty` on the request (fetch, XHR, beacon).
       - Verified: `empty` on fetch and XHR, `document` and `image` on the rest. It's absent on plain http to a host name other than localhost. There, fall back to content type: skip documents, scripts, styles and media.
       - Put the rule in spec "Request capture rules".
    3. **Capture** ([src/har.ts](../src/har.ts), [src/sources/devtools.ts](../src/sources/devtools.ts)):
       - Branch on what an entry or API provides, never on the user agent.
       - Rules that differ, from the spike:
         - Keep our own list from `onRequestFinished`. A `getHAR()` entry never replaces a row that event delivered, because `getHAR()` can be staler.
         - Backfill from `getHAR()` once, on panel start. Bodies come from `content.text`, since its entries have no `getContent()`.
         - Don't list status-0 entries from `getHAR()`: waiting and failed look alike there. Failures arrive through `onRequestFinished`.
         - `onNavigated` means a real page load, but it can arrive after the new page's first requests. So on it, drop only rows that started before the new page did (`log.pages` start time), unless our "Keep log" is on.
         - `pageref` can't tell page loads apart with Firefox's "Persist Logs" on, so compare start times instead.
         - Ignore `getContent()`'s second argument in Firefox: it's the MIME type, not an encoding.
       - `src/sources/source.ts` stays as it is, so the UI doesn't know which browser it is in.
       - `HarEntry` in `src/har.ts` says it is "as Chrome produces it": mark `_resourceType` and `_error` as Chrome only.
       - Unit tests run on the recorded Firefox fixtures.
    4. ~~Truncated bodies~~: dropped. The spike found no truncation: 2 MB and 12 MB bodies arrived whole through both APIs.
    5. **Theme:** [src/ui/theme.ts](../src/ui/theme.ts) also listens to `onThemeChanged`.
    6. **Firefox look:**
       - Measure Firefox's Network panel (colors, fonts, row height, toolbar, filter box, how it shows its persist-logs setting) through computed styles in the browser window's context. CDP can't do this, so use the Firefox helpers from "Start here".
       - Add a Firefox palette to [src/panel.css](../src/panel.css), chosen by a `data-browser` attribute set at startup.
       - The attribute comes from `location.protocol`: `moz-extension:` or `chrome-extension:`. `chrome.runtime.getManifest()` is out (the privacy tripwire forbids `chrome.runtime`), so is the user agent (see 3), and `themeName` can't tell the browsers apart in dark mode.
       - Where the panel copies Network panel wording ("Keep log"), use Firefox's wording in Firefox, if the measurement shows a toolbar equivalent.
       - In `npm run dev`, a query parameter selects the Firefox palette, so the UI suite can screenshot it.
       - Update spec "Look and feel".
    7. **Build:**
       - One bundle, two manifests from the one source manifest:
         - Vite builds `dist/` (Chromium) as today, with its single `outDir`.
         - A small step after it copies `dist/` to `dist-firefox/` and writes the Firefox manifest there, so both get the same code.
         - [build/manifest.ts](../build/manifest.ts) gets `firefoxManifest(manifest)`, unit-tested like `manifestWithVersion`.
         - `npm run build` makes both folders, so e2e and `package` find them.
       - The Firefox manifest adds `browser_specific_settings.gecko` (`id`, `strict_min_version`, `data_collection_permissions`). The minimum version is the first one with `data_collection_permissions` (140, ESR; check).
       - Desktop only: no `gecko_android` key, since Firefox for Android has no DevTools. Check that AMO doesn't offer it on Android.
       - `npm run package` makes both zips. Release asset names must not collide: the `store` job (PR #35) downloads `transit-inspector-*.zip` into one file, and a Firefox zip on the same release would match too. Keep the Chrome zip's name and narrow that pattern to the exact `transit-inspector-$VERSION.zip`. Name the new zip `transit-inspector-firefox-<version>.zip`.
       - Change spec "Privacy" first. The manifest pin gets a second exact allowlist for the Firefox manifest. It checks the CSP string and `data_collection_permissions: {"required": ["none"]}` exactly, so the data declaration is pinned too.
       - The tripwire in [build/privacy.ts](../build/privacy.ts) also catches the `browser.*` spellings (`browser.tabs`, `browser.runtime`, ...).
    8. **Docs:** spec ("Supported browsers", "Capture and navigation", "Request capture rules", "Look and feel", "Privacy", "Stack and tooling") and guide "Limitations". README, PRIVACY.md and the AMO listing change in step 3, when Firefox ships.
  - Progress (2027-01-02):
    - Build (7) done: `dist-firefox/`, gecko id `transit-inspector@tuxedocode.dk` (maintainer to confirm before the first AMO upload: it is permanent then), Firefox manifest pin, `browser.*` in the tripwire. `web-ext lint`: 0 errors; warnings are transit-js's dead `eval`s, one `innerHTML` in a dependency, and Android's minimum version for `data_collection_permissions` (142): leave Android unticked on AMO.
    - Firefox driver: `e2e/firefox.ts` (`Firefox.launch`, `openPageWithTransitPanel`, `FirefoxPanel.evaluate`/`waitFor`, `pressKey`, `focusPanel`, `setPref`, `cspViolations`, `screenshot`). Gotchas in `e2e/AGENTS.md`. Stable Firefox from Puppeteer's cache, or `E2E_BROWSER` set to a Firefox executable (step 2).
    - The three checks left from the spike are done (spec "Capture and navigation in Firefox", "Keys", "Clipboard", "CSP"). Fixed since: an Esc the panel handles no longer toggles Firefox's split console (the shortcuts popover, CodeMirror's find bar); checked in real Firefox.
    - Fixtures (1): `node e2e/record-firefox-fixtures.ts [scenario...]` (after `npm run build`); each event has its arrival time `at`. The `backfill` scenario records in `devtools.html`, so the recorder is the first subscriber.
    - Filter (2) and capture (3) done: `isFetchOrXhr`, `documentKind` in `src/har.ts`, `src/sources/firefox.ts`, replay tests in `src/sources/firefox.test.ts`. Real Firefox: load, pushState, reload and backfill correct 5 runs in a row; Chromium e2e unchanged (Chrome 72/72, Brave 20/20). Two changes to the plan above, both in the spec: the page-load boundary is the document request, not `log.pages` (its start stays the first load's with Persist Logs, and it's empty after a reload); and backfill reads `getHAR()` four times, since the first answer can be empty. The source is picked from `location.protocol` (`src/browser.ts`), because what `onNavigated` means can't be seen from an entry.
    - Theme (5) done: a live theme change is followed both ways in real Firefox.
    - Look (6) done: Firefox's palette, sizes and shapes in `src/panel.css` under `[data-browser="firefox"]`, measured from Firefox 162's Network panel, response preview, Console previews, toolbox menu and details buttons (spec "Look and feel"). The filter says "Filter URLs"; "Keep log" keeps its name, as Firefox's "Persist Logs" isn't in its toolbar. The UI suite screenshots both looks (`firefox-look-*.png`, 78/78 with Chrome). The real panel in Firefox, light and dark, lines up with its Network panel: toolbar, header and row heights, selection colors.
    - Docs (8) done: spec "Look and feel", guide "Limitations" ("In Firefox").
    - CI on PR #41 passes: unit 219/219, e2e 78/78, Edge 158 devtools 20/20.
    - Manual check in real Firefox by the maintainer, 2027-01-02: works and looks okay. Capture of real traffic needs an app that sends Transit (`npm run dev` sends none): see "Local demo app" below.
  - Manual checklist (maintainer, before marking this done; step 2 replaces it with automated tests):
    1. `npm run build`, then in Firefox 140 or later open `about:debugging#/runtime/this-firefox`, "Load Temporary Add-on…", and pick `dist-firefox/manifest.json`.
    2. Open an app that sends Transit (with a long or multi-line string and a body of about 2 MB), open DevTools and the Transit tab. In light, then dark:
       - Transit rows are listed, others grayed; a failed request (e.g. a stopped server) is grayed; a selected row decodes to EDN, and the 2 MB body opens and scrolls smoothly;
       - reload clears the list, a `pushState` route change doesn't; with "Keep log" on, a reload keeps the rows;
       - "Copy path" puts the path on the clipboard; a string's chip opens the string viewer;
       - Cmd+F in the EDN view opens its find bar, Cmd+F outside it opens the Search pane and a search finds matches; Esc closes the find bar without opening the split console;
       - the "?" popover lists the shortcuts and closes with Esc;
       - switching DevTools' theme in its settings repaints the panel at once.
    3. The panel looks at home next to the Network panel in both themes.
  - Done when:
    - lint, typecheck and unit tests pass, the Firefox fixtures included;
    - Chromium e2e passes unchanged in Chrome, Brave and Edge CI;
    - a manual checklist passes in real Firefox, light and dark (including a live theme change): rows listed, Transit decoded, failures, reload, `pushState`, the Keep log equivalent, copy path, string viewer, search, shortcuts popover, a 2 MB body;
    - screenshots of the Firefox palette look native next to Firefox's Network panel;
    - nothing is published for Firefox.
- [~] Firefox support, step 2: automated Firefox tests
  - Depends on: step 1.
  - Why: the Firefox-only code (the filter, failures, navigation) is only covered by real-DevTools tests, and Firefox ships (step 3) only once they run in CI, like Chrome, Brave and Edge.
  - How:
    1. **Feasibility: done** (2027-01-02, during step 1's spike). A throwaway script opened Firefox DevTools, selected the Transit tab and read the real panel's rows, 5 runs in a row, about 1.2 s each. How: spec "Capture and navigation in Firefox", "Automation".
       - The spike spoke WebDriver BiDi directly over Node's built-in `WebSocket`, with no new dependency.
       - The driver can use Puppeteer's `browser: "firefox"` for the tab, if Puppeteer lets it send raw BiDi commands in the browser window's context (`moz:scope: "chrome"`). If not, it keeps the spike's direct connection.
       - Marionette wasn't needed.
       - Recipe, so the spike's code need not be kept:
         - Launch Puppeteer's Firefox with `--remote-debugging-port <n> --remote-allow-system-access --profile <temp> --no-remote --new-instance` and `MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1`. The profile's `user.js` sets `devtools.chrome.enabled` and `devtools.toolbox.host: "bottom"`, and turns off the first-run pages.
         - Firefox prints `WebDriver BiDi listening on ws://...` on stderr: connect to that URL plus `/session`, then send `session.new`.
         - Install with `webExtension.install` (`{ type: "path", path }`); the manifest needs a gecko id.
         - `browsingContext.getTree` with `"moz:scope": "chrome"` gives the browser window. `script.evaluate` there has `gBrowser`, `Services` and `ChromeUtils`, and `browsingContext.captureScreenshot` on it shows DevTools with the panel.
         - DevTools modules: `require` comes from `ChromeUtils.importESModule("resource://devtools/shared/loader/Loader.sys.mjs")`. Then `require("devtools/client/framework/devtools").gDevTools.showToolboxForTab(gBrowser.selectedTab, { hostType: "bottom" })`; poll `toolbox.getAdditionalTools()` until the Transit tab is there, then `toolbox.selectTool(id)`.
         - The panel: `require("devtools/shared/commands/commands-factory").CommandsFactory.forAddon(id)`, `targetCommand.startListening()`, and the target in `getAllTargets(ALL_TYPES)` whose `url` ends in `/panel.html`. `scriptCommand.execute(expr, { selectedTargetFront: target, mapped: { await: true } })` runs code in it.
         - Return a JSON string from both evaluations: objects fail with "cyclic object value". Long strings come back as a long-string front (`typeName === "longstractor"`): read them with `await result.string()`. Panel exceptions are in `exceptionMessage`.
         - Settings are prefs, set from the browser window: `devtools.theme` (`"light"`, `"dark"`), `devtools.netmonitor.persistlog`.
    2. **One suite, two drivers:**
       - Put what [e2e/devtools.ts](../e2e/devtools.ts) does behind one interface: `launchWithExtension`, `openPageWithTransitPanel`, `Panel.evaluate` and `waitFor`, `pressShortcut`, `showDevtoolsTab`, `setNetworkKeepLog`, CSP violations, the DevTools window screenshot, and the theme switch.
       - Today's code becomes the Chromium driver, with no change in behavior. Add a Firefox driver.
       - `E2E_BROWSER=firefox` (or a Firefox binary) selects it. [e2e/devtools.e2e.ts](../e2e/devtools.e2e.ts) keeps one copy of each test.
    3. **Browser-specific tests:**
       - Tests of how the panel fits Chrome DevTools (Cmd+F vs its search bar, Esc vs the Console drawer, the Network panel's "Keep log") run on Chromium only (`it.runIf`).
       - Firefox gets its own version where step 1 found the panel must handle a key or setting (split console, persist logs).
    4. **CSP proof** (spec "Privacy" item 4) on both drivers:
       - Chromium keeps the `Audits` domain, which replays violations from panel startup.
       - Firefox needs its own source that also catches startup violations, e.g. BiDi `log.entryAdded` on the panel's context.
       - "A fetch on panel start fails the test" must hold in both browsers.
    5. **UI suite in Firefox:**
       - [e2e/ui.e2e.ts](../e2e/ui.e2e.ts) runs unchanged with `browser: "firefox"`, using the Firefox palette.
       - Puppeteer marks `emulateMediaFeatures()` as Chrome-only over BiDi. For light and dark, use BiDi `emulation.setMediaFeaturesOverride`, or a theme pref at launch.
    6. **CI:**
       - A `firefox` job like `edge`, with Firefox from `npx puppeteer browsers install firefox` and its own screenshots artifact.
       - `release` then needs `[check, edge, firefox]`.
    7. **Docs:**
       - spec "Testing";
       - CONTRIBUTING.md "Commands";
       - [e2e/AGENTS.md](../e2e/AGENTS.md): the Firefox driver's gotchas.
  - Progress (2027-01-02):
    - One suite, two drivers (2), browser-specific tests (3), CSP proof (4): `e2e/session.ts` (`DevtoolsSession`, `openDevtoolsSession`, `IN_FIREFOX`), `ChromiumSession` in `e2e/devtools.ts`, `FirefoxSession` in `e2e/firefox.ts`. Only "leaves DevTools shortcuts the panel doesn't use to DevTools" is Chromium-only. Firefox reports all seven leak kinds as CSP violations, and nothing reaches the server.
    - UI suite in Firefox (5): Firefox's look, `in-firefox-*` screenshots; gotchas in e2e/AGENTS.md.
    - CI (6): a `firefox` job; `release` needs it.
    - Found and fixed on the way: with Keep log turned on, a page load brought back requests an earlier load had dropped (Chrome too, with the Network panel's Keep log on: a `fix:`); Firefox's JSON error positions and regex errors weren't read, so the raw body marked no error; no focus ring on Keep log in Firefox's look.
  - Done when:
    - Firefox UI and real-DevTools e2e pass 5 runs in a row locally and in CI;
    - Chromium runs are unchanged;
    - Firefox screenshots in light and dark look native;
    - nothing is published for Firefox.
- [ ] Firefox support, step 3: the first release, on AMO
  - Depends on: step 2.
  - Split from step 2 on 2027-01-02, so the tests don't wait on the release setup.
  - How:
    1. **Release to AMO** (spec "Releases"):
       - One-time setup by the maintainer:
         - an AMO developer account;
         - the first upload by hand from a release's Firefox zip and its source, which also reserves the gecko id (`transit-inspector@tuxedocode.dk` in `build/manifest.ts`: confirm it first, it is permanent then). Leave Firefox for Android unticked: it has no DevTools, and `web-ext lint` warns that Android needs 142 for `data_collection_permissions`;
         - listing fields from a new `store/amo-listing.md`;
         - API keys.
       - An `amo` job after `release`, in an `amo` environment with the maintainer as required reviewer, for the same reasons as `chrome-web-store` (PR #35):
         - it downloads the release's Firefox zip, plus a source archive of the tag (`git archive`);
         - it runs `web-ext sign --channel listed --upload-source-code`;
         - it ends once the version is submitted: listed versions wait for Mozilla's review, so check that the job neither hangs nor fails while review is pending (`--approval-timeout`).
       - AMO has no keyless login, so the API key and secret are secrets in that environment. Record this exception to "no stored secret" in the spec.
       - Before the release attaches the Firefox zip (`transit-inspector-firefox-<version>.zip`), narrow the `store` job's download pattern `transit-inspector-*.zip` to the exact `transit-inspector-$VERSION.zip`, or it matches both zips.
       - The release also attaches and attests the Firefox zip and the source archive. AMO signs the zip, so the installed `.xpi` differs from the attested bytes: say so in the spec.
       - AMO reviewers rebuild from source, so `mise install && npm ci && npm run build` must reproduce `dist-firefox/`. Check it once, and write the steps in CONTRIBUTING.md.
    2. **Docs:**
       - spec "Install", "Releases" and "Supported browsers" (Firefox becomes supported);
       - README "Install" (AMO link; drop "Firefox isn't supported");
       - guide;
       - PRIVACY.md: Firefox's install warning, and what the data-collection declaration says;
       - `store/amo-listing.md`.
  - Done when:
    - a merged release PR and one approval put the version on AMO with no other manual step;
    - the README links the listing.
- [ ] Local demo app for manual testing in real DevTools
  - Why: `npm run dev` bundles its samples into the page, so it sends no requests and the installed extension captures nothing there. Manual checks (step 1's checklist, any browser) need "an app that sends Transit", which a contributor may not have.
  - Sketch, not decided (2027-01-02: documented now, built later):
    - a command (e.g. `npm run demo`) starts a local Node server, like [e2e/test-server.ts](../e2e/test-server.ts), on localhost;
    - its page sends the same requests `npm run dev` shows, as real Fetch/XHR: each entry of `samples/basic.har` plus the generated large body in `src/sources/dev-samples.ts`, with the server answering with the recorded status, content type and body;
    - buttons for what the checklist needs: a `pushState` route change, a later request, a failed one (the server drops the connection);
    - no new dependency; works in Chrome, Brave, Edge and Firefox.
  - Start from `store/make-images.ts`: it already serves `samples/basic.har`'s Fetch/XHR calls from a local server (reached as app.example.com) to take the store screenshots.
  - Open questions: whether the e2e tests should use the same page (one source of truth) or keep their small one; the checklist's long string and 2 MB body may need new cases in `samples/make-sample-har.ts`.
- [x] Bug: a request in flight during a navigation shows "(failed)" and "No response body", or a stale size and time, although it succeeded
  - Cause: the rebuild on `onNavigated` (also fired by SPA `pushState`) reads `getHAR()`, which includes requests still in flight; their rows were kept and the finished entry from `onRequestFinished` was ignored as a duplicate.
  - Fix: requests still waiting (status 0, no `_error`) aren't listed (`isListed` in `src/har.ts`); `RequestStore.add` replaces a row with the same id, newest entry wins. What `getHAR()` holds mid-flight: spec "Capture and navigation".
  - Covered by unit tests and a real-DevTools test with `/api/slow` and `/api/drip` in `e2e/test-server.ts`.
- [x] Keyboard shortcuts popover (spec "Keyboard shortcuts")
  - Why: shortcuts such as Cmd+I (expand the form selection), Enter on a string and the fold keys can't be found from the UI; even the author had to ask about Cmd+I.
  - How: a "?" button at the toolbar's far right opens a popover listing the panel's shortcuts and the CodeMirror keys useful for reading (fold, fold all, matching bracket), with Cmd or Ctrl per platform. The Search button's tooltip shows its shortcut. Decided with the user: a popover rather than tooltips only, at the far right.
  - Done when: unit tests (the list's keys are really bound) and e2e tests (Chrome and Brave) pass; Esc closes the popover without toggling DevTools' drawer; screenshots in light and dark, wide and narrow, look native; store screenshots regenerated.
  - `src/ui/shortcuts.ts` holds the list and the per-platform key names; `shortcuts.test.ts` checks CodeMirror's keys against its keymaps on every platform. The EDN view's Cmd+I and Enter come from the same constants.
  - Measured in DevTools (Chrome 154): the Shortcuts page's key caps (`.keybinds-key`) use the selected row's color; the elevated surface is `--sys-color-base-container-elevated` (now `--elevated-bg`), the Settings dialog's shadow `--sys-elevation-level3`. DevTools on macOS uses native context menus, so there is no soft menu to measure. Tooltips write shortcuts as "Label - ⌘ ⇧ C".
  - A popover with its own `display` stays visible when closed (it overrides the browser's hiding): set it on `:popover-open` only.
  - In real DevTools, without the panel's own Esc handler, Esc neither closes the popover nor stays in the panel; the e2e test fails without it (checked).
  - Fixed the real-DevTools Enter flake noted under "String viewer": with another app in front, macOS doesn't let the launched browser take focus, so `document.hasFocus()` was false. Reproduced every time by activating Finder during a run; `e2e/devtools.ts` now enables CDP focus emulation on the DevTools page and the panel.
  - Verified: lint, typecheck, unit, UI and real-DevTools e2e in Chrome and Brave (also with Finder taking focus); screenshots `shortcuts-{light,dark}` and `shortcuts-narrow-*`; store screenshots regenerated.
- [x] Link the GitHub repo from the extension's menu
  - `homepage_url` in the manifest; no panel code, since the panel opening URLs is what the privacy tripwire forbids. Where it shows up and the Web Store trade-off: spec "Architecture".
  - Verified with Puppeteer: `chrome://extensions/?id=<id>` shows "Open extension website", and clicking it (`pierce/#extensionWebsite`) opens the repo in a new tab. The toolbar menu is browser UI Puppeteer can't reach; it uses the same URL.
