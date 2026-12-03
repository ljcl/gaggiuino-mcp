import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

/**
 * Keeps keyboard focus in a view when the control that has it goes away.
 *
 * A button that unmounts while it has focus drops focus onto `<body>`. The
 * next Tab starts again at the top of the frame, and a screen reader says
 * nothing about where the user is. After each render, this checks whether the
 * element that last took focus inside `container` has left the page. If it
 * has, and focus is on `<body>`, it focuses the first element that matches
 * one of `successors`, in order.
 *
 * It moves focus only when focus was lost:
 *
 * - If the user moved focus somewhere else first, it does nothing. So a
 *   change the user did not start, such as a host's comparison that arrives,
 *   cannot take focus from them. This includes focus that the user moved to
 *   `<body>`, which fires no `focusin`: a click on a part of the card that
 *   takes no focus does this. The hook sees the `focusout` instead.
 * - If the frame does not have focus, it does nothing, so it never takes
 *   focus from the host page.
 * - If no successor is on the page yet, it waits. A control that goes away
 *   one render before its successor arrives still hands focus on.
 *
 * Call it from the component whose renders remove and add those controls, so
 * its layout effect runs after each such change.
 */
export function useFocusHandoff(
  container: RefObject<HTMLElement | null>,
  successors: readonly string[],
): void {
  const last = useRef<Element | null>(null);

  useEffect(() => {
    const record = (event: FocusEvent) => {
      const { target } = event;
      last.current =
        target instanceof Element && container.current?.contains(target)
          ? target
          : null;
    };
    // Focus that leaves for `<body>` fires `focusout` with no related target.
    // Chromium fires the same event when it removes the focused element, and
    // that case is the one this hook exists for. So the check waits a
    // microtask: by then a removed element is off the page. React removes the
    // element and runs the layout effect below in one commit, so the effect
    // still sees it. An element still on the page after the microtask lost
    // focus because the user moved it. The check also needs the frame to
    // have focus. Focus that left for the host page comes back to the same
    // element, so the hook keeps it.
    const forget = (event: FocusEvent) => {
      const { relatedTarget, target } = event;
      if (relatedTarget !== null || target !== last.current) return;
      queueMicrotask(() => {
        if (
          last.current === target &&
          target instanceof Element &&
          target.isConnected &&
          document.hasFocus()
        ) {
          last.current = null;
        }
      });
    };
    document.addEventListener("focusin", record);
    document.addEventListener("focusout", forget);
    return () => {
      document.removeEventListener("focusin", record);
      document.removeEventListener("focusout", forget);
    };
  }, [container]);

  useLayoutEffect(() => {
    const lost = last.current;
    if (!lost || lost.isConnected) return;
    const active = document.activeElement;
    if (active && active !== document.body) {
      // Focus is somewhere else, so it was not lost.
      last.current = null;
      return;
    }
    if (!document.hasFocus()) return;
    for (const selector of successors) {
      const next = container.current?.querySelector<HTMLElement>(selector);
      if (next) {
        next.focus();
        return;
      }
    }
  });
}
