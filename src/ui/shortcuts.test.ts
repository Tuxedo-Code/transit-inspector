import { defaultKeymap } from "@codemirror/commands";
import { foldKeymap } from "@codemirror/language";
import { searchKeymap } from "@codemirror/search";
import type { KeyBinding } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import {
  type Binding,
  EXPAND_SELECTION,
  keyCaps,
  OPEN_STRING,
  parseBinding,
  SHORTCUTS,
  withShortcut,
} from "./shortcuts";

/** A key as one string, independent of how it was written ("Mod-g" and "Cmd-g" are the same key on macOS). */
function canonical(binding: Binding, mac: boolean): string {
  const { modifiers, key } = parseBinding(binding, mac);
  return [...modifiers, key.toLowerCase()].join("-");
}

type Platform = "mac" | "win" | "linux";

/** Every key bound in `keymap` on `platform`, including the Shift variants of bindings with a `shift` command. */
function boundKeys(keymap: readonly KeyBinding[], platform: Platform): Set<string> {
  const keys = new Set<string>();
  for (const binding of keymap) {
    const key = binding[platform] ?? binding.key;
    if (!key) continue;
    const mac = platform === "mac";
    keys.add(canonical({ key }, mac));
    if (binding.shift) keys.add(canonical({ key: `Shift-${key}` }, mac));
  }
  return keys;
}

/** The keymaps every editor loads, in `src/ui/CodeView.tsx`. */
const EDITOR_KEYMAP = [...searchKeymap, ...foldKeymap, ...defaultKeymap];

describe("SHORTCUTS", () => {
  const listed = SHORTCUTS.flatMap((group) => group.shortcuts).flatMap((shortcut) =>
    "binding" in shortcut ? [{ action: shortcut.action, binding: shortcut.binding }] : [],
  );
  // The panel's own keys are the constants CodeView binds, so only CodeMirror's can drift.
  const codemirror = listed.filter(({ binding }) => binding !== EXPAND_SELECTION && binding !== OPEN_STRING);

  for (const platform of ["mac", "win", "linux"] as const) {
    it(`lists only keys CodeMirror binds on ${platform}`, () => {
      const bound = boundKeys(EDITOR_KEYMAP, platform);
      const unbound = codemirror
        .filter(({ binding }) => !bound.has(canonical(binding, platform === "mac")))
        .map(({ action }) => action);
      expect(unbound).toEqual([]);
    });
  }

  it("lists the panel's own keys", () => {
    expect(listed.map(({ binding }) => binding)).toContain(EXPAND_SELECTION);
    expect(listed.map(({ binding }) => binding)).toContain(OPEN_STRING);
  });
});

describe("keyCaps", () => {
  it("writes macOS keys as DevTools does", () => {
    expect(keyCaps({ key: "Mod-i" }, true)).toEqual(["⌘", "I"]);
    expect(keyCaps({ key: "Shift-Mod-g" }, true)).toEqual(["⌘", "⇧", "G"]);
    expect(keyCaps({ key: "Ctrl-Shift-[", mac: "Cmd-Alt-[" }, true)).toEqual(["⌘", "⌥", "["]);
    expect(keyCaps({ key: "Ctrl-Alt-]" }, true)).toEqual(["Ctrl", "⌥", "]"]);
    expect(keyCaps({ key: "Shift-Mod-\\" }, true)).toEqual(["⌘", "⇧", "\\"]);
    expect(keyCaps({ key: "Enter" }, true)).toEqual(["Enter"]);
  });

  it("writes Windows and Linux keys with Ctrl", () => {
    expect(keyCaps({ key: "Mod-i" }, false)).toEqual(["Ctrl", "I"]);
    expect(keyCaps({ key: "Shift-Mod-g" }, false)).toEqual(["Ctrl", "Shift", "G"]);
    expect(keyCaps({ key: "Ctrl-Shift-[", mac: "Cmd-Alt-[" }, false)).toEqual(["Ctrl", "Shift", "["]);
    expect(keyCaps({ key: "Ctrl-Alt-]" }, false)).toEqual(["Ctrl", "Alt", "]"]);
  });

  it("reads a minus as the key", () => {
    expect(keyCaps({ key: "Mod--" }, false)).toEqual(["Ctrl", "-"]);
  });
});

describe("withShortcut", () => {
  it("adds the keys to a tooltip like DevTools' own", () => {
    expect(withShortcut("Search", { key: "Mod-f" }, true)).toBe("Search - ⌘ F");
    expect(withShortcut("Search", { key: "Mod-f" }, false)).toBe("Search - Ctrl F");
  });
});
