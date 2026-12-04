import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";

/** What `useFocusTracker` returns, and `useFocusHandoff` reads. */
export interface FocusTracker<T extends HTMLElement = HTMLElement> {
  /** The view to watch. Only focus inside it is tracked. */
  container: RefObject<T | null>;
  /** The element that last took focus inside `container`, or `null`. */
  last: RefObject<Element | null>;
}

/**
 * Tracks the element that last took focus inside `container`, for
 * `useFocusHandoff`.
 *
 * Call it once, in a component that outlives every component that hands focus
 * on. An error boundary's fallback replaces the view it wraps, and a Retry
 * mounts the view again. A tracker in the view itself would start empty after
 * each swap, so the swap would drop focus onto `<body>`.
 *
 * `container` can move from one element to another, such as from the view's
 * card to the fallback's card. Only one of them is on the page at a time.
 */
export function useFocusTracker<T extends HTMLElement>(
  container: RefObject<T | null>,
): FocusTracker<T> {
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
    // that case is the one the handoff exists for. So the check waits a
    // microtask: by then a removed element is off the page. React removes the
    // element and runs the layout effect in `useFocusHandoff` in one commit,
    // so the effect still sees it. An element still on the page after the
    // microtask lost focus because the user moved it. The check also needs
    // the frame to have focus. Focus that left for the host page comes back
    // to the same element, so the tracker keeps it.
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

  return useMemo(() => ({ container, last }), [container]);
}

/**
 * Keeps keyboard focus in a view when the control that has it goes away.
 *
 * A button that unmounts while it has focus drops focus onto `<body>`. The
 * next Tab starts again at the top of the frame, and a screen reader says
 * nothing about where the user is. After each render, this checks whether the
 * element that `tracker` last saw take focus has left the page. If it has,
 * and focus is on `<body>`, it focuses the first element in the container
 * that matches one of `successors`, in order.
 *
 * It moves focus only when focus was lost:
 *
 * - If the user moved focus somewhere else first, it does nothing. So a
 *   change the user did not start, such as a host's comparison that arrives,
 *   cannot take focus from them. This includes focus that the user moved to
 *   `<body>`, which fires no `focusin`: a click on a part of the card that
 *   takes no focus does this. The tracker sees the `focusout` instead.
 * - If the frame does not have focus when the control goes away, it forgets
 *   the control and does nothing. The user is in another window or in the
 *   host page. A move made later, on a render after they come back, would
 *   take focus from wherever they put it.
 * - If no successor is on the page yet, it waits. A control that goes away
 *   one render before its successor arrives still hands focus on.
 *
 * Call it from each component whose renders remove and add those controls,
 * so its layout effect runs after each such change. Every caller shares the
 * one `tracker`.
 */
export function useFocusHandoff(
  tracker: FocusTracker,
  successors: readonly string[],
): void {
  useLayoutEffect(() => {
    const { container, last } = tracker;
    const lost = last.current;
    if (!lost || lost.isConnected) return;
    const active = document.activeElement;
    if ((active && active !== document.body) || !document.hasFocus()) {
      // Focus is somewhere else, so it was not lost. Or the user is away, and
      // a move when they come back would not be one they asked for.
      last.current = null;
      return;
    }
    for (const selector of successors) {
      const next = container.current?.querySelector<HTMLElement>(selector);
      if (next) {
        next.focus();
        return;
      }
    }
  });
}
