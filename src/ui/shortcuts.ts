// The panel's keyboard shortcuts: the list the "?" popover shows, and how keys are written for each platform.

export const IS_MAC = /Mac/.test(navigator.userAgent);

/**
 * A key in CodeMirror's notation ("Mod-i", "Shift-Mod-g"; Mod is Cmd on macOS, Ctrl elsewhere), with an optional
 * macOS key, as in CodeMirror's own keymaps.
 */
export interface Binding {
  key: string;
  mac?: string;
}

/** The EDN view's own keys (`src/ui/CodeView.tsx`), defined here so the list can't drift from them. */
export const EXPAND_SELECTION: Binding = { key: "Mod-i" };
export const OPEN_STRING: Binding = { key: "Enter" };

export type Shortcut = { action: string; binding: Binding } | { action: string; mouse: string };

export interface ShortcutGroup {
  title: string;
  shortcuts: Shortcut[];
}

/**
 * The panel's shortcuts, and the CodeMirror ones that help when reading (folding, the matching bracket). Generic
 * editor keys (Cmd+A, Cmd+D, select line) are left out. CodeMirror's keys are checked against its keymaps in
 * `shortcuts.test.ts`.
 */
export const SHORTCUTS: ShortcutGroup[] = [
  {
    title: "Search",
    shortcuts: [
      { action: "Search all requests (outside an editor)", binding: { key: "Mod-f" } },
      { action: "Find in a body (in its editor)", binding: { key: "Mod-f" } },
      { action: "Next match", binding: { key: "Mod-g" } },
      { action: "Previous match", binding: { key: "Shift-Mod-g" } },
    ],
  },
  {
    title: "EDN",
    shortcuts: [
      { action: "Select a form", mouse: "Double-click a bracket" },
      { action: "Expand the selection to the enclosing form", binding: EXPAND_SELECTION },
      { action: "Go to the matching bracket", binding: { key: "Shift-Mod-\\" } },
      { action: "Open the string at the cursor", binding: OPEN_STRING },
    ],
  },
  {
    title: "Folding",
    shortcuts: [
      { action: "Fold", binding: { key: "Ctrl-Shift-[", mac: "Cmd-Alt-[" } },
      { action: "Unfold", binding: { key: "Ctrl-Shift-]", mac: "Cmd-Alt-]" } },
      { action: "Fold all", binding: { key: "Ctrl-Alt-[" } },
      { action: "Unfold all", binding: { key: "Ctrl-Alt-]" } },
    ],
  },
];

type Modifier = "Ctrl" | "Meta" | "Alt" | "Shift";

/** Modifiers in the order DevTools writes them ("⌘ ⇧ C", "Ctrl ⌥ ["). */
const ORDER: Modifier[] = ["Ctrl", "Meta", "Alt", "Shift"];

/** DevTools spells out Ctrl even on macOS. */
const NAMES: Record<"mac" | "other", Record<Modifier, string>> = {
  mac: { Ctrl: "Ctrl", Meta: "⌘", Alt: "⌥", Shift: "⇧" },
  other: { Ctrl: "Ctrl", Meta: "Meta", Alt: "Alt", Shift: "Shift" },
};

/** The modifiers and key name of `binding` on one platform, with Mod and Cmd resolved. */
export function parseBinding(binding: Binding, mac: boolean): { modifiers: Modifier[]; key: string } {
  const parts = ((mac && binding.mac) || binding.key).split(/-(?!$)/);
  const key = parts.pop() as string;
  const modifiers = parts.map((part): Modifier => {
    if (part === "Mod") return mac ? "Meta" : "Ctrl";
    if (part === "Cmd" || part === "Meta") return "Meta";
    if (part === "Ctrl" || part === "Control") return "Ctrl";
    if (part === "Alt" || part === "Shift") return part;
    throw new Error(`Unknown modifier ${part} in ${binding.key}`);
  });
  return { modifiers: ORDER.filter((m) => modifiers.includes(m)), key };
}

/** The keys to press, one entry per key cap, as DevTools' Settings > Shortcuts shows them: ["⌘", "⇧", "G"]. */
export function keyCaps(binding: Binding, mac = IS_MAC): string[] {
  const { modifiers, key } = parseBinding(binding, mac);
  const names = NAMES[mac ? "mac" : "other"];
  return [...modifiers.map((m) => names[m]), key.length === 1 ? key.toUpperCase() : key];
}

/** A tooltip with its shortcut, worded like DevTools' own: "Search - ⌘ F". */
export function withShortcut(label: string, binding: Binding, mac = IS_MAC): string {
  return `${label} - ${keyCaps(binding, mac).join(" ")}`;
}
