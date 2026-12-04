import { type App } from "@modelcontextprotocol/ext-apps";
import { useCallback, useEffect, useRef } from "react";

/** How long the view must hold still before its summary is worth sending. */
export const DEFAULT_CONTEXT_DEBOUNCE_MS = 400;

export interface ModelContextSync {
  /**
   * Send `summary` now, without the debounce, and resolve when the host has
   * answered.
   *
   * Use it when the next thing the app sends depends on the host having this
   * summary first. A host may hold a context update until the next user
   * message, so a message that the app sends itself must wait for this. A
   * pending debounced update is dropped, because `summary` is newer. The
   * effect then skips `summary`, so the host does not get it twice.
   *
   * It never rejects. A host that refuses the update has still answered, and
   * what the app sends next must not depend on that answer.
   */
  flush: (summary: string) => Promise<void>;
}

/**
 * Keep the model's picture of the view in sync with what is on screen.
 *
 * Without this the model only knows the arguments the tool was called with, so
 * a follow-up question about "the chart" is answered from stale information the
 * moment the user changes anything. Updates are debounced because view state
 * (toggling a series, loading a comparison) changes far faster than a
 * conversation turn, and deduplicated so an unchanged summary costs nothing.
 *
 * @param summary - Current description of the view, or `null` while there is
 *   nothing worth telling the model yet.
 */
export function useModelContextSync(
  app: App | null,
  summary: string | null,
  debounceMs = DEFAULT_CONTEXT_DEBOUNCE_MS,
): ModelContextSync {
  const lastSent = useRef<string | null>(null);
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const send = useCallback(
    (text: string): Promise<void> => {
      if (!app) return Promise.resolve();
      lastSent.current = text;
      return app.updateModelContext({ content: [{ text, type: "text" }] }).then(
        () => {},
        () => {
          // Context is an optimization, not a feature the user asked for.
          // A host that rejects it should not surface an error in the UI.
          // The host may not have this summary, so it can be sent again. A
          // newer summary may have gone out since, so leave that one alone.
          if (lastSent.current === text) lastSent.current = null;
        },
      );
    },
    [app],
  );

  useEffect(() => {
    if (!app || summary === null || summary === lastSent.current) return;

    const timer = setTimeout(() => {
      void send(summary);
    }, debounceMs);
    pending.current = timer;

    return () => clearTimeout(timer);
  }, [app, summary, debounceMs, send]);

  const flush = useCallback(
    (text: string): Promise<void> => {
      clearTimeout(pending.current);
      return send(text);
    },
    [send],
  );

  return { flush };
}
