/**
 * Whether the panel runs in Firefox, from the scheme of its own URL (`moz-extension:`, `chrome-extension:` in
 * Chromium). Used only where Firefox behaves differently in a way no entry or API shows: what `onNavigated`
 * means (spec "Capture and navigation in Firefox") and the look (spec "Look and feel"). Not the user agent,
 * which users and other extensions can change; `chrome.runtime.getManifest()` is off limits (spec "Privacy").
 */
export const IN_FIREFOX = globalThis.location?.protocol === "moz-extension:";

/**
 * Whether the panel wears Firefox DevTools' look (spec "Look and feel"): in Firefox, and in development with
 * `?browser=firefox` in the URL, so the UI suite can screenshot it in Chrome.
 */
export const LOOKS_LIKE_FIREFOX =
  IN_FIREFOX || (import.meta.env.DEV && new URLSearchParams(globalThis.location?.search).get("browser") === "firefox");

/** Selects Firefox's palette in panel.css. */
export function applyBrowserLook(): void {
  if (LOOKS_LIKE_FIREFOX) document.documentElement.dataset.browser = "firefox";
}
