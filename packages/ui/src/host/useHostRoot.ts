import {
  type App,
  type McpUiAppCapabilities,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";
import {
  type AppState,
  type UseAppOptions,
  useApp,
  useHostStyles,
} from "@modelcontextprotocol/ext-apps/react";
import { type Implementation } from "@modelcontextprotocol/sdk/types.js";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  detectMobile,
  type LayoutMode,
  MOBILE_BREAKPOINT_PX,
} from "./layoutMode";

/**
 * The slice of host context an app shell reads. Narrower than
 * `McpUiHostContext` on purpose: everything here drives layout, chrome, or a
 * host capability, and nothing else is copied into React state.
 */
export type ShellHostContext = Pick<
  McpUiHostContext,
  | "platform"
  | "containerDimensions"
  | "safeAreaInsets"
  | "deviceCapabilities"
  | "userAgent"
  | "displayMode"
  | "availableDisplayModes"
>;

const HOST_CONTEXT_KEYS = [
  "platform",
  "containerDimensions",
  "safeAreaInsets",
  "deviceCapabilities",
  "userAgent",
  "displayMode",
  "availableDisplayModes",
] as const satisfies readonly (keyof ShellHostContext)[];

/**
 * Copy the keys the shell cares about, skipping absent ones.
 *
 * The skip is load-bearing: `host-context-changed` carries only the fields
 * that changed, so merging a notification that spells out every key as
 * `undefined` would erase context the host still considers current.
 */
function pickShellContext(ctx: McpUiHostContext): ShellHostContext {
  const next: Record<string, unknown> = {};
  for (const key of HOST_CONTEXT_KEYS) {
    if (ctx[key] !== undefined) next[key] = ctx[key];
  }
  return next as ShellHostContext;
}

export interface UseHostRootOptions<TInput> {
  /** App identification sent to the host during the handshake. */
  appInfo: Implementation;
  /**
   * Narrow the host's raw tool arguments into this app's input type. Return
   * `null` for arguments the app cannot render. The shell then reports
   * `toolInputEnd: { kind: "invalid" }` instead of mounting with a broken
   * payload, or waiting for input that will not come.
   */
  parseToolInput: (args: Record<string, unknown> | undefined) => TInput | null;
  /**
   * Features this app provides to the host. Defaults to none. List every
   * display mode the app can render in; see `useDisplayMode`.
   */
  capabilities?: McpUiAppCapabilities;
  /**
   * Test seam. The hook that creates the `App` and connects it to the host.
   * Production leaves it unset and gets ext-apps' `useApp`, which talks to the
   * host frame through `window.parent`. Stories pass a fake host's hook so the
   * whole shell runs with no host at all (see `@gaggiuino/ui/fake-app`). It
   * is called as a hook, so it must not change for the life of the component.
   */
  useConnect?: (options: UseAppOptions) => AppState;
}

/**
 * Why the tool input will not arrive.
 *
 * - `cancelled`: the host cancelled the tool call (`tool-cancelled`), with the
 *   host's own reason when it gave one.
 * - `invalid`: the host sent arguments that `parseToolInput` refused.
 */
export type ToolInputEnd =
  | { kind: "cancelled"; reason?: string }
  | { kind: "invalid" };

type InputState<TInput> = Pick<HostRoot<TInput>, "toolInput" | "toolInputEnd">;

export interface HostRoot<TInput> {
  /** Connected app instance, or `null` while the handshake is in flight. */
  app: App | null;
  /** Set when the handshake failed; the app cannot recover from this. */
  connectError: Error | null;
  /** Tool arguments once the host has sent them, `null` until then. */
  toolInput: TInput | null;
  /**
   * Set while `toolInput` is `null` because the host cancelled the call or
   * sent arguments the app cannot use, so the app can stop waiting. Cleared
   * if usable input arrives later. Always `null` while `toolInput` is set:
   * input the app can render wins over a later cancel or a later bad payload.
   */
  toolInputEnd: ToolInputEnd | null;
  /** Host context, seeded at connect and kept current by host notifications. */
  hostContext: ShellHostContext;
  /** Layout to render, derived from every signal the host offers. */
  mode: LayoutMode;
}

/**
 * Subscribe to `window.innerWidth` so the app re-renders when the iframe is
 * resized. This is the most reliable mobile signal when the host does not
 * populate `platform` or `containerDimensions` (e.g. current Claude iOS
 * builds). The server snapshot returns a desktop width because there is no
 * window to measure during SSR or a static story build.
 */
function useViewportWidth(): number {
  return useSyncExternalStore(
    (notify) => {
      window.addEventListener("resize", notify);
      return () => window.removeEventListener("resize", notify);
    },
    () => window.innerWidth,
    () => MOBILE_BREAKPOINT_PX + 1,
  );
}

/**
 * Connect to the MCP host and track everything an app shell needs from it:
 * tool input, host context, host styles, and the layout mode.
 *
 * Handlers are registered in `onAppCreated` — before `connect()` — because the
 * host fires `tool-input` and `host-context-changed` once, immediately after
 * the handshake. Registering later races those notifications away.
 *
 * Waiting for the tool input ends one of two ways: the input arrives, or
 * `toolInputEnd` says why it will not. A host that cancels the call, or sends
 * arguments the app cannot render, would otherwise leave the app waiting
 * forever.
 */
export function useHostRoot<TInput>({
  appInfo,
  parseToolInput,
  capabilities = {},
  useConnect = useApp,
}: UseHostRootOptions<TInput>): HostRoot<TInput> {
  const [input, setInput] = useState<InputState<TInput>>({
    toolInput: null,
    toolInputEnd: null,
  });
  const [hostContext, setHostContext] = useState<ShellHostContext>({});

  // `useApp` only reads its options once, so the handler it registers must read
  // the caller's latest parser through a ref rather than close over the first.
  const parseRef = useRef(parseToolInput);
  parseRef.current = parseToolInput;

  const { app, error: connectError } = useConnect({
    appInfo,
    capabilities,
    onAppCreated: (created) => {
      created.addEventListener("toolinput", ({ arguments: args }) => {
        const parsed = parseRef.current(args);
        if (parsed !== null) {
          setInput({ toolInput: parsed, toolInputEnd: null });
        } else {
          setInput((previous) => endWait(previous, { kind: "invalid" }));
        }
      });
      created.addEventListener("toolcancelled", ({ reason }) => {
        setInput((previous) =>
          endWait(previous, { kind: "cancelled", reason }),
        );
      });
      created.addEventListener("hostcontextchanged", (ctx) => {
        setHostContext((prev) => ({ ...prev, ...pickShellContext(ctx) }));
      });
      created.onerror = console.error;
    },
  });

  // The initialize result carries a first host context that never arrives as a
  // change notification, so seed from it once the app connects.
  useEffect(() => {
    const initial = app?.getHostContext();
    if (initial) {
      setHostContext((prev) => ({ ...pickShellContext(initial), ...prev }));
    }
  }, [app]);

  const viewportWidth = useViewportWidth();

  useHostStyles(app, app?.getHostContext());

  const mode: LayoutMode = detectMobile(
    hostContext,
    viewportWidth,
    typeof navigator === "undefined" ? "" : navigator.userAgent,
  )
    ? "mobile"
    : "desktop";

  return {
    app,
    connectError,
    hostContext,
    mode,
    toolInput: input.toolInput,
    toolInputEnd: input.toolInputEnd,
  };
}

/** Stop waiting for input, unless input the app can render already arrived. */
function endWait<TInput>(
  previous: InputState<TInput>,
  end: ToolInputEnd,
): InputState<TInput> {
  return previous.toolInput === null
    ? { ...previous, toolInputEnd: end }
    : previous;
}
