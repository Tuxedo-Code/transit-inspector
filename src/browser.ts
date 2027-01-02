/**
 * Whether the panel runs in Firefox, from the scheme of its own URL (`moz-extension:`, `chrome-extension:` in
 * Chromium). Used only where Firefox behaves differently in a way no entry or API shows: what `onNavigated`
 * means (spec "Capture and navigation in Firefox") and the look (spec "Look and feel"). Not the user agent,
 * which users and other extensions can change; `chrome.runtime.getManifest()` is off limits (spec "Privacy").
 */
export const IN_FIREFOX = globalThis.location?.protocol === "moz-extension:";
