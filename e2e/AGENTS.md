# Puppeteer and real DevTools

- DevTools follows the OS theme, and setting its `uiTheme` preference from Puppeteer doesn't stick. To check the real panel in light or dark, call `devtoolsPage.emulateMediaFeatures([{ name: "prefers-color-scheme", value }])` on the DevTools page; the panel follows live.
- In Puppeteer, load the extension with `await browser.installExtension(dist)` after launch, never `launch({ enableExtensions: [dist] })`: Puppeteer doesn't await the latter, and a DevTools window opened before the install finishes never shows the Transit tab (flaky only on slow CI runners). Keep exactly one DevTools open (no `launch({ devtools: true })`): with two, the DevTools under test sometimes stops rendering frames under Xvfb and the Transit tab never appears.
