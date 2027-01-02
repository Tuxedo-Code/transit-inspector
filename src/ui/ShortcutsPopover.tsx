import { useEffect, useRef } from "preact/hooks";
import { keyCaps, SHORTCUTS } from "./shortcuts";

/**
 * The keyboard shortcuts, in a popover opened by the toolbar's "?" button (`popovertarget`). The browser closes it
 * on a click outside, the button, or Esc; Esc is also kept from DevTools (see below).
 * Rows and key caps look like DevTools' Settings > Shortcuts page, the surface like its Settings dialog.
 */
export function ShortcutsPopover({ id }: { id: string }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // DevTools forwards Esc from the panel's document (it toggles the Console drawer), whatever the page did with
    // it (docs/spec.md "Shortcut forwarding"), and then the browser doesn't close the popover either (verified in
    // Chrome 154). While the popover is open, Esc only closes it. Capture phase on the document: focus is on the
    // "?" button or <body>, so the key never passes through the popover. Stopped but not prevented: Firefox
    // DevTools toggles its split console on an Esc the panel prevented.
    const onKeyDown = (event: KeyboardEvent) => {
      const popover = ref.current;
      if (event.key !== "Escape" || !popover?.matches(":popover-open")) return;
      event.stopPropagation();
      popover.hidePopover();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, []);

  return (
    <div ref={ref} id={id} class="shortcuts" popover="auto" role="dialog" aria-label="Keyboard shortcuts">
      {SHORTCUTS.map((group) => (
        <section key={group.title} aria-label={group.title}>
          <h2>{group.title}</h2>
          <dl>
            {group.shortcuts.map((shortcut) => (
              <div key={shortcut.action}>
                <dt>{shortcut.action}</dt>
                <dd>
                  {"mouse" in shortcut
                    ? shortcut.mouse
                    : keyCaps(shortcut.binding).map((cap) => <kbd key={cap}>{cap}</kbd>)}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}
