type Panels = typeof chrome.devtools.panels & {
  /** Chrome's. */
  setThemeChangeHandler?: (callback: (themeName: string) => void) => void;
  /** Firefox's (spec "Capture and navigation in Firefox", "Theme"). */
  onThemeChanged?: { addListener: (callback: (themeName: string) => void) => void };
};

/**
 * Follows the DevTools theme, including live changes: "dark" is dark, anything else ("default" in Chrome, "light"
 * in Firefox) is light. Outside DevTools (development, tests) nothing is set and the CSS falls back to
 * prefers-color-scheme.
 */
export function followDevtoolsTheme(): void {
  const panels = (globalThis.chrome?.devtools?.panels ?? null) as Panels | null;
  if (!panels) return;
  const apply = (themeName: string) => {
    document.documentElement.dataset.theme = themeName === "dark" ? "dark" : "light";
  };
  apply(panels.themeName);
  panels.setThemeChangeHandler?.(apply);
  panels.onThemeChanged?.addListener(apply);
}
