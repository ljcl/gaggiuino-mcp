/**
 * A fake MCP App host for stories.
 *
 * The app shell talks to its host through one `App` object. This module builds
 * a stand-in for that object, so a story can render a whole app with no host:
 * `useHostRoot`, the data hooks, and the app's own composition all run as they
 * do in production.
 *
 * Three things make it useful for play functions:
 *
 * - **Every request is recorded in order.** `events` holds each request the
 *   app sent and each answer the host gave, on one timeline. A story can
 *   assert that one request was answered before the next was sent, which is
 *   the question an ordering bug asks.
 * - **The test owns the answers to server tool calls.** A tool with no handler
 *   in `tools` stays pending until the play function settles it, so a story
 *   can hold the app in its loading or slow state, or answer two calls out of
 *   order.
 * - **The host can speak first.** `sendToolInput`, `changeHostContext` and
 *   `cancelTool` deliver the notifications a real host sends.
 *
 * Use it through `useHostRoot`'s `useConnect` seam. It is not a protocol
 * implementation: it fakes the `App` methods the shell calls and nothing else.
 */
import {
  type App,
  type AppEventMap,
  type McpUiHostCapabilities,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";
import {
  type AppState,
  type UseAppOptions,
} from "@modelcontextprotocol/ext-apps/react";
import { type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { useEffect, useState } from "react";
import { fn, type Mock } from "storybook/test";
import { RETRYABLE_META_KEY } from "../host/toolResult";

/** The `App` methods that send a request to the host. */
const HOST_METHODS = [
  "callServerTool",
  "updateModelContext",
  "sendMessage",
  "requestDisplayMode",
  "downloadFile",
] as const;

export type HostMethod = (typeof HOST_METHODS)[number];

type ParamsOf<M extends HostMethod> = Parameters<App[M]>[0];
type ResultOf<M extends HostMethod> = Awaited<ReturnType<App[M]>>;

/** One step on the host's timeline. */
export interface HostEvent {
  /** The `App` method that sent the request. */
  method: HostMethod;
  /**
   * `call` when the app sent the request. `resolve` or `reject` when the host
   * answered it. A request can stay unanswered, so a `call` may have no pair.
   */
  phase: "call" | "resolve" | "reject";
  /** The request's params, on every phase, so an answer matches its call. */
  params: unknown;
}

/** A server tool call that the play function answers. */
export interface ToolCall {
  name: string;
  arguments: Record<string, unknown>;
  /** The request options the app sent with the call, such as its timeout. */
  options: Parameters<App["callServerTool"]>[1];
  /** True once `resolve` or `reject` has run. */
  readonly settled: boolean;
  /** Answer the call. Use `jsonResult` or `errorResult` to build the result. */
  resolve: (result: CallToolResult) => void;
  /** Fail the call the way a transport fault does. */
  reject: (error: Error) => void;
}

/** How the host answers one kind of request. */
export type Responder<M extends HostMethod> = (
  params: ParamsOf<M>,
) => ResultOf<M> | Promise<ResultOf<M>>;

/** Answers a server tool call from its arguments. */
export type ToolHandler = (
  args: Record<string, unknown>,
) => CallToolResult | Promise<CallToolResult>;

export interface FakeAppOptions {
  /** The host context the handshake delivers. Defaults to none. */
  hostContext?: McpUiHostContext;
  /** The capabilities the host declares. Defaults to none. */
  hostCapabilities?: McpUiHostCapabilities;
  /**
   * Tool arguments the host sends once the app connects. Leave unset to keep
   * the app waiting, then call `sendToolInput`.
   */
  toolInput?: Record<string, unknown>;
  /**
   * Answers for server tools, by tool name. A call to a tool with no handler
   * stays pending until the play function settles it.
   */
  tools?: Record<string, ToolHandler>;
  /**
   * Answers for the other requests. By default the host accepts every
   * request, and grants the display mode the app asks for.
   */
  respond?: { [M in Exclude<HostMethod, "callServerTool">]?: Responder<M> };
  /**
   * How the handshake ends. `"connect"` (the default) connects at once,
   * `"hang"` never finishes, and an `Error` fails the handshake with it.
   */
  connection?: "connect" | "hang" | Error;
}

export interface FakeApp {
  /**
   * Different for each fake. Key the app on it, so a new fake mounts a new
   * app. `useConnect` must not change for the life of a component, and
   * Storybook runs the loaders again when a story re-renders.
   */
  id: number;
  /** The stand-in `App`. `useConnect` hands it to the shell. */
  app: App;
  /**
   * The options the app passed to `useConnect` when it mounted: the
   * `appInfo` and the `capabilities` that `ui/initialize` sends to a real
   * host. `undefined` until the app mounts.
   */
  readonly connectOptions: UseAppOptions | undefined;
  /** Every request and answer, in the order they happened. */
  events: HostEvent[];
  /** Every server tool call, oldest first, answered or not. */
  toolCalls: ToolCall[];
  /** One `fn()` per request method. Each records the params it was sent. */
  spies: { [M in HostMethod]: Mock<(params: ParamsOf<M>) => void> };
  /**
   * The oldest server tool call that is still pending and has not been
   * returned before. Waits for one to arrive, and fails after `timeoutMs`.
   */
  nextToolCall: (name?: string, timeoutMs?: number) => Promise<ToolCall>;
  /** Deliver tool arguments, as the host does after the handshake. */
  sendToolInput: (args: Record<string, unknown>) => void;
  /** Change part of the host context, as `host-context-changed` does. */
  changeHostContext: (change: McpUiHostContext) => void;
  /** Tell the app the tool call was cancelled. */
  cancelTool: (reason?: string) => void;
  /** Drop-in for ext-apps' `useApp`. Pass it to `useHostRoot`. */
  useConnect: (options: UseAppOptions) => AppState;
}

/** A tool result whose text block is `value` as JSON, as the server sends. */
export function jsonResult(value: unknown): CallToolResult {
  return { content: [{ text: JSON.stringify(value), type: "text" }] };
}

/**
 * A tool result the server flagged as an error, with its own wording. Pass
 * `retryable: false` for a failure the server marks final, as it does for
 * "there is no shot older than this one".
 */
export function errorResult(
  text: string,
  options: { retryable?: false } = {},
): CallToolResult {
  return {
    content: [{ text, type: "text" }],
    isError: true,
    ...(options.retryable === false
      ? { _meta: { [RETRYABLE_META_KEY]: false } }
      : {}),
  };
}

/**
 * The text blocks of a request's `content`, joined. Reads the params of
 * `updateModelContext` and `sendMessage`.
 */
export function textOf(params: unknown): string {
  const content = (params as { content?: unknown } | undefined)?.content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(
      (block): block is { text: string } =>
        typeof block?.text === "string" && block.type === "text",
    )
    .map((block) => block.text)
    .join("\n");
}

const DEFAULT_RESPONDERS: Required<NonNullable<FakeAppOptions["respond"]>> = {
  downloadFile: () => ({}),
  requestDisplayMode: (params) => ({ mode: params.mode }),
  sendMessage: () => ({}),
  updateModelContext: () => ({}),
};

type Listener = (params: never) => void;

let fakeCount = 0;

/** Build a fake host. Make a new one per story render. */
export function createFakeApp(options: FakeAppOptions = {}): FakeApp {
  fakeCount += 1;
  const id = fakeCount;
  let connectOptions: UseAppOptions | undefined;
  const respond = { ...DEFAULT_RESPONDERS, ...options.respond };
  const hostCapabilities = options.hostCapabilities ?? {};
  let hostContext: McpUiHostContext = { ...options.hostContext };

  const events: HostEvent[] = [];
  const toolCalls: ToolCall[] = [];
  const claimed = new Set<ToolCall>();
  const waiters: { name?: string; take: (call: ToolCall) => void }[] = [];
  const listeners = new Map<keyof AppEventMap, Set<Listener>>();

  const spies = Object.fromEntries(
    HOST_METHODS.map((method) => [method, fn().mockName(method)]),
  ) as FakeApp["spies"];

  function emit<K extends keyof AppEventMap>(
    event: K,
    params: AppEventMap[K],
  ): void {
    for (const listener of listeners.get(event) ?? []) {
      (listener as (params: AppEventMap[K]) => void)(params);
    }
  }

  /** Record a request and its answer on the timeline. */
  function record<M extends HostMethod>(
    method: M,
    params: ParamsOf<M>,
    answer: Promise<ResultOf<M>>,
  ): Promise<ResultOf<M>> {
    events.push({ method, params, phase: "call" });
    (spies[method] as Mock<(params: ParamsOf<M>) => void>)(params);
    return answer.then(
      (result) => {
        events.push({ method, params, phase: "resolve" });
        return result;
      },
      (error: unknown) => {
        events.push({ method, params, phase: "reject" });
        throw error;
      },
    );
  }

  /** Answer asynchronously, as a real host does across `postMessage`. */
  function answer<M extends Exclude<HostMethod, "callServerTool">>(
    method: M,
    params: ParamsOf<M>,
  ): Promise<ResultOf<M>> {
    const responder = respond[method] as Responder<M>;
    return record(
      method,
      params,
      Promise.resolve().then(() => responder(params)),
    );
  }

  function offer(call: ToolCall): void {
    const index = waiters.findIndex(
      (waiter) => waiter.name === undefined || waiter.name === call.name,
    );
    if (index === -1) return;
    const [waiter] = waiters.splice(index, 1);
    claimed.add(call);
    waiter?.take(call);
  }

  function callServerTool(
    params: ParamsOf<"callServerTool">,
    requestOptions?: ToolCall["options"],
  ): Promise<CallToolResult> {
    let settled = false;
    let settle!: { resolve: ToolCall["resolve"]; reject: ToolCall["reject"] };
    const pending = new Promise<CallToolResult>((resolve, reject) => {
      settle = { reject, resolve };
    });
    const call: ToolCall = {
      arguments: params.arguments ?? {},
      name: params.name,
      options: requestOptions,
      reject: (error) => {
        settled = true;
        settle.reject(error);
      },
      resolve: (result) => {
        settled = true;
        settle.resolve(result);
      },
      get settled() {
        return settled;
      },
    };
    toolCalls.push(call);

    const result = record(
      "callServerTool",
      params,
      pending,
    ) as Promise<CallToolResult>;

    const handler = options.tools?.[params.name];
    if (handler) {
      claimed.add(call);
      Promise.resolve()
        .then(() => handler(call.arguments))
        .then(call.resolve, call.reject);
    } else {
      offer(call);
    }
    return result;
  }

  const app = {
    addEventListener: (event: keyof AppEventMap, listener: Listener) => {
      const set = listeners.get(event) ?? new Set<Listener>();
      set.add(listener);
      listeners.set(event, set);
    },
    callServerTool,
    downloadFile: (params: ParamsOf<"downloadFile">) =>
      answer("downloadFile", params),
    getHostCapabilities: () => hostCapabilities,
    getHostContext: () => hostContext,
    onerror: undefined as ((error: Error) => void) | undefined,
    removeEventListener: (event: keyof AppEventMap, listener: Listener) => {
      listeners.get(event)?.delete(listener);
    },
    requestDisplayMode: (params: ParamsOf<"requestDisplayMode">) =>
      answer("requestDisplayMode", params),
    sendMessage: (params: ParamsOf<"sendMessage">) =>
      answer("sendMessage", params),
    updateModelContext: (params: ParamsOf<"updateModelContext">) =>
      answer("updateModelContext", params),
  } as unknown as App;

  function sendToolInput(args: Record<string, unknown>): void {
    emit("toolinput", { arguments: args });
  }

  function useConnect(connect: UseAppOptions): AppState {
    const [state, setState] = useState<AppState>({
      app: null,
      error: null,
      isConnected: false,
    });

    // `useApp` reads its options once, on mount, and so does this.
    // biome-ignore lint/correctness/useExhaustiveDependencies: mount only
    useEffect(() => {
      let live = true;
      connectOptions = connect;
      connect.onAppCreated?.(app);
      const connection = options.connection ?? "connect";
      if (connection instanceof Error) {
        setState({ app: null, error: connection, isConnected: false });
      } else if (connection === "connect") {
        Promise.resolve().then(() => {
          if (!live) return;
          setState({ app, error: null, isConnected: true });
          if (options.toolInput) sendToolInput(options.toolInput);
        });
      }
      // `useApp` closes its `App` on unmount, which drops every listener.
      return () => {
        live = false;
        listeners.clear();
      };
    }, []);

    return state;
  }

  return {
    app,
    cancelTool: (reason) => emit("toolcancelled", { reason }),
    changeHostContext: (change) => {
      hostContext = { ...hostContext, ...change };
      emit("hostcontextchanged", change);
    },
    get connectOptions() {
      return connectOptions;
    },
    events,
    id,
    nextToolCall: (name, timeoutMs = 5000) => {
      const ready = toolCalls.find(
        (call) =>
          !call.settled &&
          !claimed.has(call) &&
          (name === undefined || call.name === name),
      );
      if (ready) {
        claimed.add(ready);
        return Promise.resolve(ready);
      }
      return new Promise<ToolCall>((resolve, reject) => {
        const waiter = {
          name,
          take: (call: ToolCall) => {
            clearTimeout(timer);
            resolve(call);
          },
        };
        const timer = setTimeout(() => {
          waiters.splice(waiters.indexOf(waiter), 1);
          const seen = toolCalls.map((call) => call.name).join(", ");
          reject(
            new Error(
              `No ${name ?? "server tool"} call arrived within ${timeoutMs} ms. Calls so far: ${seen || "none"}.`,
            ),
          );
        }, timeoutMs);
        waiters.push(waiter);
      });
    },
    sendToolInput,
    spies,
    toolCalls,
    useConnect,
  };
}
