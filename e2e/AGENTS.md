# Puppeteer and real DevTools

Firefox has its own driver, `e2e/firefox.ts` (WebDriver BiDi plus code in the browser window; Puppeteer can't reach a Firefox DevTools panel). Its gotchas are at the end.

- DevTools follows the OS theme, and setting its `uiTheme` preference from Puppeteer doesn't stick. To check the real panel in light or dark, call `devtoolsPage.emulateMediaFeatures([{ name: "prefers-color-scheme", value }])` on the DevTools page; the panel follows live.
- In Puppeteer, load the extension with `await browser.installExtension(dist)` after launch, never `launch({ enableExtensions: [dist] })`: Puppeteer doesn't await the latter, and a DevTools window opened before the install finishes never shows the Transit tab (flaky only on slow CI runners). Keep exactly one DevTools open (no `launch({ devtools: true })`): with two, the DevTools under test sometimes stops rendering frames under Xvfb and the Transit tab never appears.

## Firefox driver

- Keys sent to the browser window reach the panel only after `focusPanel()` (the window, then the panel's remote `<browser>`); `openPageWithTransitPanel` calls it. Call it again after anything that moves focus to DevTools or the page.
- `scriptCommand.execute(..., { mapped: { await: true } })` awaits the value the expression returns, but doesn't allow top-level `await`: wrap the code in an async function yourself, as `FirefoxPanel.evaluate` does.
- Return JSON strings from the window and the panel (objects fail with "cyclic object value"); long strings come back as a front to read with `await value.string()`.
- Clipboard writes need real user activation: press a key on a focused control (`pressKey`), evaluating a click isn't enough.
- CSP violations are read from the browser console (`cspViolations()`), which keeps messages from before the call, so panel startup counts.
