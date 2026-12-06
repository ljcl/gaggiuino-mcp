import { type LayoutMode } from "@gaggiuino/ui";
import {
  createFakeApp,
  errorResult,
  type FakeApp,
  type FakeAppOptions,
  jsonResult,
  type ToolHandler,
  textOf,
} from "@gaggiuino/ui/fake-app";
import { type Meta, type StoryObj } from "@storybook/react";
import { expect, spyOn, userEvent, waitFor, within } from "storybook/test";
import {
  collapseShot,
  londiniumShot32,
  londiniumShot33,
} from "./__fixtures__/chart-data";
import { COLLAPSE_BAND_CLASS, requireSeries } from "./constants";
import { ShotGraphApp } from "./ShotGraphApp";
import { type ShotData } from "./types";

/**
 * The whole app, as `main.tsx` mounts it, against a fake host.
 *
 * Every other shot-graph story renders a component with props. These render
 * `ShotGraphApp`, so the host hooks in `@gaggiuino/ui` run for real: the
 * handshake, the tool input, the server tool calls, the model context and the
 * display mode. The fake records each request the app sends, in order, and the
 * play function answers the server tool calls itself.
 */
const meta: Meta<typeof ShotGraphApp> = {
  component: ShotGraphApp,
  parameters: { layout: "fullscreen" },
};

export default meta;
type Story = StoryObj<typeof ShotGraphApp>;

const SHOTS: Record<string, ShotData> = {
  "32": londiniumShot32,
  "33": londiniumShot33,
};

/** The header line for each fixture shot. It tells the two shots apart. */
const SHOT_33 = "37.6g in 29.2s";
const SHOT_32 = "38.1g in 26.4s";

/** The server's own wording when the machine cannot be reached. */
const MACHINE_UNREACHABLE =
  "Could not reach the Gaggiuino machine at http://gaggiuino.local. The machine may be powered off, asleep, or unreachable on the network. Ask the user to check that it is turned on and connected.";

/** What the MCP SDK rejects a request with when the host never answers it. */
const REQUEST_TIMED_OUT = "MCP error -32001: Request timed out";

/**
 * The request options every server tool call sends. ext-apps would start the
 * timeout again on each progress notification. These turn that off, so a call
 * the host never answers ends 60 s after it was sent.
 */
const CALL_OPTIONS = { resetTimeoutOnProgress: false, timeout: 60_000 };

/** The server's own wording when no shot is older than the one on screen. */
const NO_OLDER_SHOT =
  "There is no shot older than #32 left on the machine. Gaggiuino keeps a limited history, so the shots before this one may have already been deleted.";

/**
 * A fixture shot with one field removed: a document the server's schema would
 * never let out, as a server or proxy that drifted might still send it.
 */
function without(shot: ShotData, field: keyof ShotData): unknown {
  const document: Record<string, unknown> = { ...shot };
  Reflect.deleteProperty(document, field);
  return document;
}

/** `get_shot_raw_json`, answered from the two fixture shots. */
const rawJson: ToolHandler = ({ shot_id }) => {
  const shot = SHOTS[String(shot_id)];
  return shot
    ? jsonResult(shot)
    : errorResult(`No shot with id '${String(shot_id)}' exists.`);
};

/**
 * `get_previous_shot_json`: #32 comes before #33, and nothing before #32. The
 * server marks "no older shot" final, because no retry can find one.
 */
const previousJson: ToolHandler = ({ shot_id }) =>
  String(shot_id) === "33"
    ? jsonResult(londiniumShot32)
    : errorResult(NO_OLDER_SHOT, { retryable: false });

const SERVER_TOOLS = {
  get_previous_shot_json: previousJson,
  get_shot_raw_json: rawJson,
};

/**
 * Render the app against the fake host that a loader put in `loaded.fake`.
 * Storybook runs the loaders again when a story re-renders, for example when
 * a control or the theme changes. The key then mounts a new app on the new
 * fake, because an app cannot change its `useConnect`.
 */
const renderHosted: Story["render"] = (args, { loaded }) => {
  const fake = fakeOf(loaded);
  return <ShotGraphApp {...args} key={fake.id} useConnect={fake.useConnect} />;
};

/**
 * Render the app against a new fake host. A loader makes the fake, so each
 * render gets its own and the play function reads it from `loaded`. Pass a
 * function when the options hold state, such as a responder that counts.
 */
function hosted(
  options: FakeAppOptions | (() => FakeAppOptions) = {},
): Pick<Story, "loaders" | "render"> {
  return {
    loaders: [
      () => ({
        fake: createFakeApp(
          typeof options === "function" ? options() : options,
        ),
      }),
    ],
    render: renderHosted,
  };
}

function fakeOf(loaded: Record<string, unknown>): FakeApp {
  return loaded.fake as FakeApp;
}

/**
 * A render fault that the play function switches on and off.
 *
 * No shot that passes `checkShotData` is known to throw, so the stories inject
 * a fault. The chart reads the host's `downloadFile` capability on every
 * render, to decide whether to offer "Export CSV". While the fault is on, this
 * host answers that read by throwing. A real host cannot do this, because
 * capabilities cross `postMessage` as plain data. The error view reads no
 * capability, so the fault does not reach it.
 */
interface RenderFault {
  capabilities: FakeAppOptions["hostCapabilities"];
  /** Turn the fault on or off. The chart meets it on its next render. */
  set: (on: boolean) => void;
}

function renderFault(on: boolean): RenderFault {
  let throws = on;
  return {
    capabilities: {
      get downloadFile(): undefined {
        if (throws) throw new Error("Injected render fault");
        return undefined;
      },
    },
    set: (next) => {
      throws = next;
    },
  };
}

/** What the error view says about the injected fault. */
const INJECTED_FAULT =
  "This view stopped with an error while drawing: Injected render fault";

/**
 * Like `hosted`, with a `RenderFault` in the host's capabilities. `on` says
 * whether the fault is on from the start. The play function reads the fault
 * from `loaded.fault`.
 */
function hostedWithFault(
  on: boolean,
  options: FakeAppOptions,
): Pick<Story, "loaders" | "render"> {
  return {
    loaders: [
      () => {
        const fault = renderFault(on);
        return {
          fake: createFakeApp({
            ...options,
            hostCapabilities: fault.capabilities,
          }),
          fault,
        };
      },
    ],
    render: renderHosted,
  };
}

function faultOf(loaded: Record<string, unknown>): RenderFault {
  return loaded.fault as RenderFault;
}

/** The text of every model context update the app sent, oldest first. */
function contextUpdates(fake: FakeApp): string[] {
  return fake.spies.updateModelContext.mock.calls.map(([params]) =>
    textOf(params),
  );
}

/** The line that tells the model shot #32 is overlaid. */
const COMPARISON_CONTEXT = "Overlaid for comparison — Shot #32";

/**
 * Where the host answered the comparison's context update, and where the app
 * asked the model to compare. Each is an index into `fake.events`, or -1.
 */
function compareOrder(fake: FakeApp): { answered: number; asked: number } {
  return {
    answered: fake.events.findIndex(
      (event) =>
        event.method === "updateModelContext" &&
        event.phase !== "call" &&
        textOf(event.params).includes(COMPARISON_CONTEXT),
    ),
    asked: fake.events.findIndex(
      (event) => event.method === "sendMessage" && event.phase === "call",
    ),
  };
}

/**
 * A long debounce window, so two clicks always land inside one on a slow
 * machine. The stories that use it wait for the window to close, so keep it
 * short enough.
 */
const CONTEXT_WINDOW_MS = 1000;

/** Pause long enough for a late answer to reach the screen, if it would. */
function settle(ms = 100): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Whether recharts drew the series with this key. A series is matched on its
 * colour and its dash together, because a goal line shares its metric's
 * colour and two comparison strokes share a dash.
 */
function isDrawn(canvasElement: HTMLElement, key: string): boolean {
  const { color, dash } = requireSeries(key);
  return Array.from(
    canvasElement.querySelectorAll(".recharts-line-curve"),
  ).some(
    (curve) =>
      curve.getAttribute("stroke") === color &&
      (curve.getAttribute("stroke-dasharray") ?? undefined) === dash,
  );
}

/**
 * The normal path: connect, receive the tool input, fetch the shot, draw it,
 * and tell the model what is on screen.
 */
export const Ready: Story = {
  ...hosted({ toolInput: { shot_id: 33 }, tools: SERVER_TOOLS }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);

    await expect(await canvas.findByText(SHOT_33)).toBeVisible();

    // The host relays the model's arguments as it got them. A numeric id is
    // fetched as the string id the server's schema produces.
    await expect(fake.spies.callServerTool).toHaveBeenCalledOnce();
    await expect(fake.spies.callServerTool).toHaveBeenCalledWith({
      arguments: { shot_id: "33" },
      name: "get_shot_raw_json",
    });
    await expect(fake.toolCalls[0]?.options).toEqual(CALL_OPTIONS);

    await waitFor(() => expect(contextUpdates(fake)).toHaveLength(1));
    await expect(contextUpdates(fake)[0]).toContain("Shot #33 (Londinium)");
  },
};

/**
 * The handshake names the app and declares both display modes. `ui/initialize`
 * sends the declaration as `appCapabilities`. The spec lets a host decline a
 * mode the app did not declare, and then the fullscreen button would do
 * nothing.
 */
export const DeclaresDisplayModes: Story = {
  ...hosted({ toolInput: { shot_id: "33" }, tools: SERVER_TOOLS }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    await within(canvasElement).findByText(SHOT_33);
    await expect(fake.connectOptions?.appInfo).toMatchObject({
      name: "Shot Graph",
    });
    await expect(fake.connectOptions?.capabilities).toEqual({
      availableDisplayModes: ["inline", "fullscreen"],
    });
  },
};

/** The handshake has not finished. Nothing is fetched yet. */
export const Connecting: Story = {
  ...hosted({ connection: "hang", tools: SERVER_TOOLS }),
  play: async ({ canvasElement, loaded }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText("Connecting…")).toBeVisible();
    await expect(fakeOf(loaded).spies.callServerTool).not.toHaveBeenCalled();
  },
};

/** The handshake failed. The app says why, in the error's own words. */
export const ConnectionFailed: Story = {
  ...hosted({ connection: new Error("Host did not answer ui/initialize") }),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      await canvas.findByText(
        "Connection error: Host did not answer ui/initialize",
      ),
    ).toBeVisible();
  },
};

/**
 * Connected, but the host has not sent the tool's arguments yet. The app waits
 * and fetches nothing. When they arrive, it loads the shot they name.
 */
export const ToolInputArrivesLater: Story = {
  ...hosted({ tools: SERVER_TOOLS }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);

    await expect(
      await canvas.findByText("Waiting for shot data…"),
    ).toBeVisible();
    await expect(fake.spies.callServerTool).not.toHaveBeenCalled();

    fake.sendToolInput({ shot_id: "33" });
    await expect(await canvas.findByText(SHOT_33)).toBeVisible();
  },
};

/**
 * The host cancelled the tool call before it sent the arguments. The app stops
 * waiting and says so. It has no shot id, so there is nothing to retry.
 *
 * The cancel changes the text of the live region that said it was waiting. A
 * new region added with the text already in it may go unannounced, so the
 * story checks that the node is the same one.
 */
export const ToolCancelled: Story = {
  ...hosted({ tools: SERVER_TOOLS }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    await waitFor(() =>
      expect(canvas.getByRole("status")).toHaveTextContent(
        "Waiting for shot data…",
      ),
    );
    const waiting = canvas.getByRole("status");

    fake.cancelTool("user action");
    await waitFor(() =>
      expect(canvas.getByRole("status")).toHaveTextContent(
        "The tool call was cancelled, so there is no shot to show. The host gave this reason: user action",
      ),
    );
    await expect(canvas.getByRole("status")).toBe(waiting);
    await expect(canvas.queryByRole("button")).toBeNull();
    await expect(fake.spies.callServerTool).not.toHaveBeenCalled();
  },
};

/**
 * The host cancelled the call while the card was in fullscreen. The wait and
 * the notice that ends it keep the card and its fullscreen toggle: without the
 * toggle, the user has no way out of fullscreen.
 */
export const CancelledInFullscreen: Story = {
  ...hosted({
    hostContext: {
      availableDisplayModes: ["inline", "fullscreen"],
      displayMode: "fullscreen",
    },
    tools: SERVER_TOOLS,
  }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    await canvas.findByText("Waiting for shot data…");
    await expect(
      await canvas.findByRole("button", { name: "Exit fullscreen" }),
    ).toBeVisible();

    fake.cancelTool();
    await waitFor(() =>
      expect(canvas.getByRole("status")).toHaveTextContent(
        "The tool call was cancelled, so there is no shot to show.",
      ),
    );
    const exit = canvas.getByRole("button", { name: "Exit fullscreen" });
    await expect(exit).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(exit);
    await expect(fake.spies.requestDisplayMode).toHaveBeenLastCalledWith({
      mode: "inline",
    });
  },
};

/**
 * A cancel that arrives after the arguments changes nothing. The app already
 * has the shot id, and it fetches the shot itself.
 */
export const CancelledAfterTheArguments: Story = {
  ...hosted({ toolInput: { shot_id: "33" }, tools: SERVER_TOOLS }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    await canvas.findByText(SHOT_33);

    fake.cancelTool();
    await settle();
    await expect(canvas.getByText(SHOT_33)).toBeVisible();
    await expect(canvas.queryByText(/cancelled/)).toBeNull();
  },
};

/**
 * The host sent arguments with no usable `shot_id`. The app does not wait for
 * better ones. It says what is wrong, with no Retry, because the same
 * arguments would fail the same way. The story ends on the notice, so the
 * accessibility check runs on it.
 */
export const InvalidToolInput: Story = {
  ...hosted({ toolInput: { shot_id: "" }, tools: SERVER_TOOLS }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "The tool's arguments have no usable shot_id, so there is no shot to show.",
    );
    await expect(canvas.getByText("Couldn't show a shot")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Retry" })).toBeNull();
    await expect(fake.spies.callServerTool).not.toHaveBeenCalled();
  },
};

/**
 * The notice is final for the bad arguments only. If the host then sends good
 * arguments, the app draws them.
 */
export const InvalidThenValidInput: Story = {
  ...InvalidToolInput,
  play: async (context) => {
    await InvalidToolInput.play?.(context);
    fakeOf(context.loaded).sendToolInput({ shot_id: "33" });
    await expect(
      await within(context.canvasElement).findByText(SHOT_33),
    ).toBeVisible();
  },
};

/** Make the chart render again, the way a user would: hide a series. */
async function redraw(canvasElement: HTMLElement): Promise<void> {
  await userEvent.click(
    within(canvasElement).getByRole("button", { name: "Pressure" }),
  );
}

/**
 * Something threw while the chart rendered. The card shows what went wrong
 * and a Retry, not a blank card. Retry mounts the chart again, so it fetches
 * the shot again and draws it once the fault is gone. The fault is injected
 * (see `RenderFault`), and the boundary catches any render error the same way.
 */
export const RenderErrorThenRetry: Story = {
  ...hostedWithFault(true, {
    toolInput: { shot_id: "33" },
    tools: SERVER_TOOLS,
  }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      INJECTED_FAULT,
    );
    await expect(canvas.getByText("Couldn't draw this shot")).toBeVisible();
    const callsBeforeRetry = fake.toolCalls.length;

    faultOf(loaded).set(false);
    await userEvent.click(canvas.getByRole("button", { name: "Retry" }));

    await expect(await canvas.findByText(SHOT_33)).toBeVisible();
    await expect(fake.toolCalls.length).toBeGreaterThan(callsBeforeRetry);
  },
};

/**
 * The same render error on a phone. The Retry is the only control left on the
 * card, so it clears the 44 px touch target like every other mobile control.
 */
export const MobileRenderError: Story = {
  ...hostedWithFault(true, {
    hostContext: { platform: "mobile" },
    toolInput: { shot_id: "33" },
    tools: SERVER_TOOLS,
  }),
  globals: { viewport: { value: "claudeIosCard" } },
  play: async ({ canvasElement }) => {
    await expect(window.innerWidth).toBe(360);
    const canvas = within(canvasElement);
    await canvas.findByRole("alert");
    // The render failure, not the load failure, which already passes `mode`.
    await expect(canvas.getByText("Couldn't draw this shot")).toBeVisible();
    const retry = canvas.getByRole("button", { name: "Retry" });
    await expect(retry.getBoundingClientRect().height).toBeGreaterThanOrEqual(
      44,
    );
  },
};

/**
 * The chart was on screen, and the model was told what it showed, when it
 * threw. The chart sends nothing as it goes, so the error view tells the model
 * that no chart is on screen now, and why.
 */
export const RenderErrorTellsTheModel: Story = {
  ...hostedWithFault(false, {
    toolInput: { shot_id: "33" },
    tools: SERVER_TOOLS,
  }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    await canvas.findByText(SHOT_33);
    await waitFor(() => expect(contextUpdates(fake)).toHaveLength(1));
    await expect(contextUpdates(fake)[0]).toContain("Series currently plotted");

    faultOf(loaded).set(true);
    await redraw(canvasElement);
    await canvas.findByRole("alert");

    await waitFor(() => expect(contextUpdates(fake)).toHaveLength(2));
    const failure = contextUpdates(fake)[1];
    await expect(failure).toContain("No chart for shot #33 is on screen.");
    await expect(failure).toContain(`The error reads: ${INJECTED_FAULT}`);
    await expect(failure).not.toContain("Series currently plotted");
  },
};

/**
 * A render error belongs to the arguments that drew it. The same arguments
 * sent again keep the error until Retry. New arguments from the host mount
 * the chart from the start, as a new tool call would, so the user does not
 * have to press Retry to see the shot the host asked for.
 */
export const NewInputAfterARenderError: Story = {
  ...hostedWithFault(true, {
    toolInput: { shot_id: "32" },
    tools: SERVER_TOOLS,
  }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    await canvas.findByRole("alert");

    faultOf(loaded).set(false);
    fake.sendToolInput({ shot_id: "32" });
    await settle();
    await expect(canvas.getByRole("alert")).toBeVisible();

    fake.sendToolInput({ shot_id: "33" });
    await expect(await canvas.findByText(SHOT_33)).toBeVisible();
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
};

/**
 * The chart threw while the card was in fullscreen. The error view keeps the
 * fullscreen toggle, so the user can leave a fault that happens only there.
 * The display mode lives above the chart, so the toggle still knows the card
 * is in fullscreen, although the host never said so in its context.
 */
export const RenderErrorKeepsFullscreen: Story = {
  ...hostedWithFault(false, {
    hostContext: {
      availableDisplayModes: ["inline", "fullscreen"],
      displayMode: "inline",
    },
    toolInput: { shot_id: "33" },
    tools: SERVER_TOOLS,
  }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    await canvas.findByText(SHOT_33);
    await userEvent.click(
      canvas.getByRole("button", { name: "Enter fullscreen" }),
    );
    await canvas.findByRole("button", { name: "Exit fullscreen" });

    faultOf(loaded).set(true);
    await redraw(canvasElement);
    await canvas.findByRole("alert");

    const exit = canvas.getByRole("button", { name: "Exit fullscreen" });
    await expect(exit).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(exit);
    await expect(fake.spies.requestDisplayMode).toHaveBeenLastCalledWith({
      mode: "inline",
    });
    await expect(
      await canvas.findByRole("button", { name: "Enter fullscreen" }),
    ).toHaveAttribute("aria-pressed", "false");
  },
};

/**
 * A host context whose `availableDisplayModes` is not a list. ext-apps checks
 * host context against its schema, so a real host cannot send this, and
 * `never` gets it past the type. The app reads the display mode above its
 * error boundary, where a throw would blank the card. So it reads this as "no
 * fullscreen", and draws the shot.
 */
export const MalformedDisplayModes: Story = {
  ...hosted({
    hostContext: { availableDisplayModes: {} as never },
    toolInput: { shot_id: "33" },
    tools: SERVER_TOOLS,
  }),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(SHOT_33)).toBeVisible();
    await expect(
      canvas.queryByRole("button", { name: "Enter fullscreen" }),
    ).toBeNull();
  },
};

/**
 * The machine is taking a while. After `slowAfterMs` the skeleton says so,
 * and the chart still arrives when the answer does.
 */
export const Slow: Story = {
  ...hosted({ toolInput: { shot_id: "33" } }),
  args: { slowAfterMs: 50 },
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    const call = await fake.nextToolCall("get_shot_raw_json");

    await expect(await canvas.findByRole("status")).toHaveTextContent(
      "Still waiting on the machine…",
    );

    call.resolve(jsonResult(londiniumShot33));
    await expect(await canvas.findByText(SHOT_33)).toBeVisible();
    await expect(
      canvas.queryByText("Still waiting on the machine…"),
    ).toBeNull();
  },
};

/**
 * The server answered with an error. The app shows the server's text word for
 * word, never a generic message, and Retry fetches the same shot again.
 */
export const ServerErrorThenRetry: Story = {
  ...hosted({ toolInput: { shot_id: "33" } }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);

    (await fake.nextToolCall("get_shot_raw_json")).resolve(
      errorResult(MACHINE_UNREACHABLE),
    );
    await expect(await canvas.findByText(MACHINE_UNREACHABLE)).toBeVisible();
    await expect(canvas.getByText("Couldn't load this shot")).toBeVisible();

    await userEvent.click(canvas.getByRole("button", { name: "Retry" }));
    const retry = await fake.nextToolCall("get_shot_raw_json");
    await expect(retry.arguments).toEqual({ shot_id: "33" });

    retry.resolve(jsonResult(londiniumShot33));
    await expect(await canvas.findByText(SHOT_33)).toBeVisible();
    await expect(canvas.queryByText(MACHINE_UNREACHABLE)).toBeNull();
  },
};

/**
 * The host never answered, and the request timed out, as every server tool
 * call does 60 s after it was sent (see `CALL_OPTIONS`). The app shows the
 * error it got and a Retry. It does not stay on "Still waiting on the
 * machine…" for good.
 */
export const CallTimesOutThenRetry: Story = {
  ...hosted({ toolInput: { shot_id: "33" } }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);

    (await fake.nextToolCall("get_shot_raw_json")).reject(
      new Error(REQUEST_TIMED_OUT),
    );
    await expect(await canvas.findByText(REQUEST_TIMED_OUT)).toBeVisible();

    await userEvent.click(canvas.getByRole("button", { name: "Retry" }));
    (await fake.nextToolCall("get_shot_raw_json")).resolve(
      jsonResult(londiniumShot33),
    );
    await expect(await canvas.findByText(SHOT_33)).toBeVisible();
  },
};

/**
 * The tool succeeded, but the shot has no `duration`. The app says so in its
 * own words, naming the field, instead of drawing "37.6g in NaNs". It does not
 * borrow the server's voice: the server did not write this message.
 */
export const UnexpectedShape: Story = {
  ...hosted({ toolInput: { shot_id: "33" } }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);

    (await fake.nextToolCall("get_shot_raw_json")).resolve(
      jsonResult(without(londiniumShot33, "duration")),
    );
    await expect(
      await canvas.findByText(
        "get_shot_raw_json returned a response with an unexpected shape: duration should be a number, but it is missing",
      ),
    ).toBeVisible();
    await expect(canvas.getByText("Couldn't load this shot")).toBeVisible();
    await expect(canvasElement.textContent).not.toContain("NaN");

    await userEvent.click(canvas.getByRole("button", { name: "Retry" }));
    (await fake.nextToolCall("get_shot_raw_json")).resolve(
      jsonResult(londiniumShot33),
    );
    await expect(await canvas.findByText(SHOT_33)).toBeVisible();
  },
};

/**
 * The host sends new arguments while the first fetch is still out. The first
 * answer arrives last, and the app must drop it: drawing it would show a shot
 * the host no longer asked for.
 */
export const DropsAStaleAnswer: Story = {
  ...hosted({ toolInput: { shot_id: "32" } }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);

    const stale = await fake.nextToolCall("get_shot_raw_json");
    await expect(stale.arguments).toEqual({ shot_id: "32" });

    fake.sendToolInput({ shot_id: "33" });
    const current = await fake.nextToolCall("get_shot_raw_json");
    await expect(current.arguments).toEqual({ shot_id: "33" });

    current.resolve(jsonResult(londiniumShot33));
    await expect(await canvas.findByText(SHOT_33)).toBeVisible();

    stale.resolve(jsonResult(londiniumShot32));
    await settle();
    await expect(canvas.queryByText(SHOT_32)).toBeNull();
    await expect(canvas.getByText(SHOT_33)).toBeVisible();
  },
};

/** Click "Compare previous" and answer the lookup with shot #32. */
async function compareWithPrevious(
  canvasElement: HTMLElement,
  fake: FakeApp,
): Promise<void> {
  const canvas = within(canvasElement);
  await userEvent.click(
    await canvas.findByRole("button", { name: "Compare previous" }),
  );
  await expect(
    canvas.getByRole("button", { name: "Loading..." }),
  ).toHaveAttribute("aria-disabled", "true");

  const previous = await fake.nextToolCall("get_previous_shot_json");
  // The server resolves "the shot before this one". Shot ids have gaps, so
  // the app must not ask for `id - 1` itself.
  await expect(previous.arguments).toEqual({ shot_id: "33" });
  await expect(previous.options).toEqual(CALL_OPTIONS);
  previous.resolve(jsonResult(londiniumShot32));

  await expect(await canvas.findByText(SHOT_32)).toBeVisible();
}

/**
 * "Compare previous" fetches the previous shot, overlays it, puts both shots
 * in the model's context, and then asks the model to compare.
 *
 * The comparison's context goes out once. The app sends it at once for the
 * message, so the debounced sync has nothing left to send when the window
 * closes.
 */
export const CompareWithPrevious: Story = {
  ...hosted({
    toolInput: { shot_id: "33" },
    tools: { get_shot_raw_json: rawJson },
  }),
  args: { contextDebounceMs: CONTEXT_WINDOW_MS },
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    await canvas.findByText(SHOT_33);
    await waitFor(() => expect(contextUpdates(fake)).toHaveLength(1), {
      timeout: CONTEXT_WINDOW_MS * 2,
    });

    await compareWithPrevious(canvasElement, fake);

    await waitFor(() => expect(fake.spies.sendMessage).toHaveBeenCalledOnce());
    const message = textOf(fake.spies.sendMessage.mock.calls[0]?.[0]);
    await expect(message).toContain("shot #33");
    await expect(message).toContain("previous shot #32");

    const { answered, asked } = compareOrder(fake);
    await expect(answered).toBeGreaterThan(-1);
    await expect(answered).toBeLessThan(asked);

    await settle(CONTEXT_WINDOW_MS + 300);
    const updates = contextUpdates(fake);
    await expect(updates).toHaveLength(2);
    await expect(updates[1]).toContain(COMPARISON_CONTEXT);
  },
};

/**
 * A debounce window that no story waits out. Inside it, only the app's
 * immediate send can deliver the comparison's context.
 */
const UNREACHED_WINDOW_MS = 60_000;

/**
 * The compare message asks about numbers that only the context carries. A
 * host may hold a context update until the next user message, and this
 * message is that message. So the app must send the comparison's context
 * first, and send the message only after the host has answered it.
 *
 * The host here holds that answer until the play function releases it. The
 * debounce window never closes, so a timer cannot put the update first.
 */
export const CompareWaitsForContext: Story = {
  args: { contextDebounceMs: UNREACHED_WINDOW_MS },
  loaders: [
    () => {
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      return {
        fake: createFakeApp({
          respond: {
            updateModelContext: async (params) => {
              if (textOf(params).includes(COMPARISON_CONTEXT)) await held;
              return {};
            },
          },
          toolInput: { shot_id: "33" },
          tools: { get_shot_raw_json: rawJson },
        }),
        release,
      };
    },
  ],
  render: renderHosted,
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    await within(canvasElement).findByText(SHOT_33);

    await compareWithPrevious(canvasElement, fake);

    // The window never closed, so the first summary was never sent. The
    // comparison's summary replaces it, and it went out at once.
    await waitFor(() =>
      expect(contextUpdates(fake)).toEqual([
        expect.stringContaining(COMPARISON_CONTEXT),
      ]),
    );
    await settle();
    await expect(fake.spies.sendMessage).not.toHaveBeenCalled();

    (loaded.release as () => void)();
    await waitFor(() => expect(fake.spies.sendMessage).toHaveBeenCalledOnce());
    const { answered, asked } = compareOrder(fake);
    await expect(fake.events[answered]?.phase).toBe("resolve");
    await expect(answered).toBeLessThan(asked);
  },
};

/**
 * The user dismissed the comparison while the host was still answering its
 * context update. There is no comparison left to ask about, so the app does
 * not ask the model to compare.
 */
export const DismissBeforeTheHostAnswers: Story = {
  args: { contextDebounceMs: UNREACHED_WINDOW_MS },
  loaders: CompareWaitsForContext.loaders,
  render: renderHosted,
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    await canvas.findByText(SHOT_33);

    await compareWithPrevious(canvasElement, fake);
    await waitFor(() => expect(contextUpdates(fake)).toHaveLength(1));
    await userEvent.click(
      canvas.getByRole("button", { name: "Dismiss comparison" }),
    );

    (loaded.release as () => void)();
    await waitFor(() =>
      expect(
        fake.events.some(
          (event) =>
            event.method === "updateModelContext" && event.phase === "resolve",
        ),
      ).toBe(true),
    );
    await settle();
    await expect(fake.spies.sendMessage).not.toHaveBeenCalled();
  },
};

/**
 * The user switches to the pressure-against-flow view while "Compare
 * previous" waits on the machine. The context the app sends before its
 * message describes the view on screen when the shot arrives, not the view
 * the user clicked in. The debounce window never closes, so the one update is
 * the app's own send for the message.
 */
export const SwitchViewDuringCompare: Story = {
  ...hosted({
    toolInput: { shot_id: "33" },
    tools: { get_shot_raw_json: rawJson },
  }),
  args: { contextDebounceMs: UNREACHED_WINDOW_MS },
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    await userEvent.click(
      await canvas.findByRole("button", { name: "Compare previous" }),
    );
    const previous = await fake.nextToolCall("get_previous_shot_json");

    await userEvent.click(
      canvas.getByRole("button", { name: "Show pressure against flow" }),
    );
    await canvas.findByRole("button", {
      name: "Show pressure and flow over time",
    });

    previous.resolve(jsonResult(londiniumShot32));
    await waitFor(() => expect(fake.spies.sendMessage).toHaveBeenCalledOnce());
    const updates = contextUpdates(fake);
    await expect(updates).toHaveLength(1);
    await expect(updates[0]).toContain(COMPARISON_CONTEXT);
    await expect(updates[0]).toContain(
      "switched to its pressure-against-flow view",
    );
  },
};

/** Whether any context update told the model a comparison is overlaid. */
function toldOfAComparison(fake: FakeApp): boolean {
  return contextUpdates(fake).some((text) =>
    text.includes("Overlaid for comparison"),
  );
}

/**
 * The host sent new arguments while "Compare previous" was still out. The
 * chart for the old shot is gone, so the compare it started must not reach the
 * model: no context for a comparison nobody sees, and no message asking about
 * it.
 */
export const NewInputDuringCompare: Story = {
  ...hosted({
    toolInput: { shot_id: "33" },
    tools: { get_shot_raw_json: rawJson },
  }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    await userEvent.click(
      await canvas.findByRole("button", { name: "Compare previous" }),
    );
    const previous = await fake.nextToolCall("get_previous_shot_json");

    fake.sendToolInput({ shot_id: "32" });
    await expect(await canvas.findByText(SHOT_32)).toBeVisible();
    await expect(canvas.queryByText(SHOT_33)).toBeNull();

    previous.resolve(jsonResult(londiniumShot32));
    await settle();
    await expect(fake.spies.sendMessage).not.toHaveBeenCalled();
    await expect(toldOfAComparison(fake)).toBe(false);
    await expect(canvas.queryByText(SHOT_33)).toBeNull();
  },
};

/**
 * The chart threw while "Compare previous" was still out. The user sees the
 * error, not a comparison, so the compare must not reach the model either.
 */
export const RenderErrorDuringCompare: Story = {
  ...hostedWithFault(false, {
    toolInput: { shot_id: "33" },
    tools: { get_shot_raw_json: rawJson },
  }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    await userEvent.click(
      await canvas.findByRole("button", { name: "Compare previous" }),
    );
    const previous = await fake.nextToolCall("get_previous_shot_json");

    faultOf(loaded).set(true);
    await redraw(canvasElement);
    await canvas.findByRole("alert");

    previous.resolve(jsonResult(londiniumShot32));
    await settle();
    await expect(fake.spies.sendMessage).not.toHaveBeenCalled();
    await expect(toldOfAComparison(fake)).toBe(false);
    await expect(canvas.getByRole("alert")).toHaveTextContent(INJECTED_FAULT);
  },
};

/**
 * The host refused the comparison's context. The context is only an aid, so
 * the app still asks the model to compare.
 */
export const CompareAfterContextRefused: Story = {
  ...hosted({
    respond: {
      updateModelContext: (params) => {
        if (textOf(params).includes(COMPARISON_CONTEXT)) {
          throw new Error("Host is busy");
        }
        return {};
      },
    },
    toolInput: { shot_id: "33" },
    tools: { get_shot_raw_json: rawJson },
  }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    await within(canvasElement).findByText(SHOT_33);

    await compareWithPrevious(canvasElement, fake);

    await waitFor(() => expect(fake.spies.sendMessage).toHaveBeenCalledOnce());
    const { answered, asked } = compareOrder(fake);
    await expect(fake.events[answered]?.phase).toBe("reject");
    await expect(answered).toBeLessThan(asked);
  },
};

/**
 * Dismissing the comparison removes the overlay, brings back "Compare
 * previous", and tells the model the overlay is gone.
 */
export const DismissComparison: Story = {
  ...hosted({ toolInput: { shot_id: "33" }, tools: { ...SERVER_TOOLS } }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);

    await userEvent.click(
      await canvas.findByRole("button", { name: "Compare previous" }),
    );
    await expect(await canvas.findByText(SHOT_32)).toBeVisible();
    await waitFor(() =>
      expect(contextUpdates(fake).at(-1)).toContain("Overlaid for comparison"),
    );

    await userEvent.click(
      canvas.getByRole("button", { name: "Dismiss comparison" }),
    );
    await expect(canvas.queryByText(SHOT_32)).toBeNull();
    await expect(
      canvas.getByRole("button", { name: "Compare previous" }),
    ).toBeEnabled();
    await waitFor(() =>
      expect(contextUpdates(fake).at(-1)).not.toContain(
        "Overlaid for comparison",
      ),
    );
  },
};

/**
 * The comparison failed, but the primary shot is still worth reading. The
 * server's text shows in a banner above the chart, not in place of it. The
 * machine may answer next time, so the banner offers Retry. The banner owns
 * the Retry, so the header offers no "Compare previous" that does the same
 * thing.
 */
export const ComparisonFailsThenRetry: Story = {
  ...hosted({
    toolInput: { shot_id: "33" },
    tools: { get_shot_raw_json: rawJson },
  }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    await userEvent.click(
      await canvas.findByRole("button", { name: "Compare previous" }),
    );
    (await fake.nextToolCall("get_previous_shot_json")).resolve(
      errorResult(MACHINE_UNREACHABLE),
    );
    await expect(await canvas.findByText(MACHINE_UNREACHABLE)).toBeVisible();
    await expect(canvas.getByText(SHOT_33)).toBeVisible();
    await expect(
      canvas.queryByRole("button", { name: "Compare previous" }),
    ).toBeNull();

    await userEvent.click(canvas.getByRole("button", { name: "Retry" }));
    (await fake.nextToolCall("get_previous_shot_json")).resolve(
      jsonResult(londiniumShot32),
    );
    await expect(await canvas.findByText(SHOT_32)).toBeVisible();
    await expect(canvas.queryByText(MACHINE_UNREACHABLE)).toBeNull();
  },
};

/**
 * There is no shot older than #32, and the server says that answer is final.
 * No retry can change it, so the banner offers none, and "Compare previous",
 * which would ask the same question again, goes too.
 */
export const NoOlderShot: Story = {
  ...hosted({ toolInput: { shot_id: "32" }, tools: SERVER_TOOLS }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    await userEvent.click(
      await canvas.findByRole("button", { name: "Compare previous" }),
    );
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      NO_OLDER_SHOT,
    );
    await expect(canvas.getByText(SHOT_32)).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Retry" })).toBeNull();
    await expect(
      canvas.queryByRole("button", { name: "Compare previous" }),
    ).toBeNull();
    await expect(fake.spies.sendMessage).not.toHaveBeenCalled();
  },
};

/**
 * "No shot older than #32" is final for #32 only. When the host sends
 * arguments for #33, the banner goes and "Compare previous" comes back,
 * because #32 is older than #33.
 */
export const NewInputAfterAFinalFailure: Story = {
  ...hosted({ toolInput: { shot_id: "32" }, tools: SERVER_TOOLS }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    await userEvent.click(
      await canvas.findByRole("button", { name: "Compare previous" }),
    );
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      NO_OLDER_SHOT,
    );

    fake.sendToolInput({ shot_id: "33" });
    await expect(await canvas.findByText(SHOT_33)).toBeVisible();
    await expect(canvas.queryByRole("alert")).toBeNull();

    await userEvent.click(
      await canvas.findByRole("button", { name: "Compare previous" }),
    );
    await expect(await canvas.findByText(SHOT_32)).toBeVisible();
  },
};

/**
 * The previous shot arrived with no `profile`. Reading it would throw inside
 * render and blank the whole card. The app reports it in the banner instead,
 * keeps the primary chart, and does not ask the model to compare.
 */
export const ComparisonHasUnexpectedShape: Story = {
  ...hosted({
    toolInput: { shot_id: "33" },
    tools: {
      get_previous_shot_json: () =>
        jsonResult(without(londiniumShot32, "profile")),
      get_shot_raw_json: rawJson,
    },
  }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    await userEvent.click(
      await canvas.findByRole("button", { name: "Compare previous" }),
    );
    await expect(
      await canvas.findByText(
        "get_previous_shot_json returned a response with an unexpected shape: profile should be an object, but it is missing",
      ),
    ).toBeVisible();
    await expect(canvas.getByText(SHOT_33)).toBeVisible();
    await expect(canvas.queryByText(SHOT_32)).toBeNull();
    await expect(fake.spies.sendMessage).not.toHaveBeenCalled();
  },
};

/**
 * The model asked for a comparison in the tool call itself. The app fetches
 * both shots by id and overlays them with no click from the user.
 */
export const HostStartedComparison: Story = {
  ...hosted({
    toolInput: { compare_shot_id: "32", shot_id: "33" },
    tools: SERVER_TOOLS,
  }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);

    await expect(await canvas.findByText(SHOT_33)).toBeVisible();
    await expect(await canvas.findByText(SHOT_32)).toBeVisible();
    await expect(
      fake.toolCalls.map((call) => [call.name, call.arguments.shot_id]),
    ).toEqual([
      ["get_shot_raw_json", "33"],
      ["get_shot_raw_json", "32"],
    ]);
  },
};

/**
 * The host started a comparison, and the second shot is slow to come. The
 * header says the comparison is loading, as it does for "Compare previous".
 * The story ends while it loads, so the accessibility check runs on it.
 */
export const HostComparisonLoading: Story = {
  ...hosted({ toolInput: { compare_shot_id: "32", shot_id: "33" } }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    const primary = await fake.nextToolCall("get_shot_raw_json");
    const comparison = await fake.nextToolCall("get_shot_raw_json");
    await expect(comparison.arguments).toEqual({ shot_id: "32" });

    primary.resolve(jsonResult(londiniumShot33));
    await expect(await canvas.findByText(SHOT_33)).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: "Loading..." }),
    ).toHaveAttribute("aria-disabled", "true");
  },
};

/** When the second shot arrives, the header stops saying it is loading. */
export const HostComparisonArrives: Story = {
  ...HostComparisonLoading,
  play: async (context) => {
    await HostComparisonLoading.play?.(context);
    const fake = fakeOf(context.loaded);
    const canvas = within(context.canvasElement);
    const comparison = fake.toolCalls.find((call) => !call.settled);
    await expect(comparison?.arguments).toEqual({ shot_id: "32" });

    comparison?.resolve(jsonResult(londiniumShot32));
    await expect(await canvas.findByText(SHOT_32)).toBeVisible();
    await expect(
      canvas.queryByRole("button", { name: "Loading..." }),
    ).toBeNull();
  },
};

/**
 * Dismissing a comparison the host started is not one-way. The header offers
 * it back by its shot id. It offers no "Compare previous": the host asked for
 * #32, which need not be the previous shot.
 */
export const DismissHostComparison: Story = {
  ...hosted({
    toolInput: { compare_shot_id: "32", shot_id: "33" },
    tools: SERVER_TOOLS,
  }),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(SHOT_32)).toBeVisible();

    await userEvent.click(
      canvas.getByRole("button", { name: "Dismiss comparison" }),
    );
    await expect(canvas.queryByText(SHOT_32)).toBeNull();
    await expect(
      canvas.queryByRole("button", { name: "Compare previous" }),
    ).toBeNull();
    await expect(
      canvas.getByRole("button", { name: "Compare #32" }),
    ).toBeEnabled();
  },
};

/**
 * "Compare #32" brings the dismissed comparison back. It fetches nothing: the
 * shot is already here.
 */
export const RestoreHostComparison: Story = {
  ...DismissHostComparison,
  play: async (context) => {
    await DismissHostComparison.play?.(context);
    const fake = fakeOf(context.loaded);
    const canvas = within(context.canvasElement);

    await userEvent.click(canvas.getByRole("button", { name: "Compare #32" }));
    await expect(await canvas.findByText(SHOT_32)).toBeVisible();
    await expect(fake.toolCalls).toHaveLength(2);
    await waitFor(() =>
      expect(contextUpdates(fake).at(-1)).toContain(COMPARISON_CONTEXT),
    );
  },
};

/**
 * The comparison the host asked for failed. Its banner owns the Retry, so the
 * header offers no second button that does the same thing.
 */
export const HostComparisonFailsThenRetry: Story = {
  ...hosted({ toolInput: { compare_shot_id: "32", shot_id: "33" } }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    (await fake.nextToolCall("get_shot_raw_json")).resolve(
      jsonResult(londiniumShot33),
    );
    (await fake.nextToolCall("get_shot_raw_json")).resolve(
      errorResult(MACHINE_UNREACHABLE),
    );
    await expect(await canvas.findByText(MACHINE_UNREACHABLE)).toBeVisible();
    await expect(
      canvas.queryByRole("button", { name: "Compare #32" }),
    ).toBeNull();

    await userEvent.click(canvas.getByRole("button", { name: "Retry" }));
    const retry = await fake.nextToolCall("get_shot_raw_json");
    await expect(retry.arguments).toEqual({ shot_id: "32" });
    retry.resolve(jsonResult(londiniumShot32));
    await expect(await canvas.findByText(SHOT_32)).toBeVisible();
  },
};

/** The text of every live region in the card, in page order. */
function liveTexts(canvasElement: HTMLElement): string[] {
  return within(canvasElement)
    .getAllByRole("status")
    .map((region) => region.textContent ?? "");
}

/** What the app announces when shot #32 is overlaid on shot #33. */
const COMPARISON_SHOWN = "Shot #32 is overlaid for comparison.";

/** Put keyboard focus on a button, as Tab would, and press Enter on it. */
async function pressEnterOn(button: HTMLElement): Promise<void> {
  button.focus();
  await expect(button).toHaveFocus();
  await userEvent.keyboard("{Enter}");
}

/**
 * Lay the app out as desktop for one story.
 *
 * The story runner's window is narrower than the mobile breakpoint, and no
 * host signal can overrule a narrow window. So this reports a wider window
 * while the story runs, and puts the real width back after it.
 */
function desktopWindow(): () => void {
  const own = Object.getOwnPropertyDescriptor(window, "innerWidth");
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: 1024,
  });
  window.dispatchEvent(new Event("resize"));
  return () => {
    if (own) Object.defineProperty(window, "innerWidth", own);
    else Reflect.deleteProperty(window, "innerWidth");
    window.dispatchEvent(new Event("resize"));
  };
}

/**
 * The steps of `KeyboardCompare`, in the header of one layout.
 *
 * The two layouts build the header differently, so the flow runs in each.
 * The mobile header puts the compared shot under this one, after "vs". The
 * desktop header gives the compared shot a column of its own. The play checks
 * which header it is in, so a story that lands in the other layout fails.
 */
function keyboardCompare(layout: LayoutMode): Story["play"] {
  return async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    await pressEnterOn(
      await canvas.findByRole("button", { name: "Compare previous" }),
    );

    const loading = canvas.getByRole("button", { name: "Loading..." });
    await expect(loading).toHaveFocus();
    await expect(loading).toHaveAttribute("aria-disabled", "true");
    const previous = await fake.nextToolCall("get_previous_shot_json");
    await userEvent.keyboard("{Enter}");
    await settle();
    await expect(fake.toolCalls).toHaveLength(2);
    await expect(liveTexts(canvasElement).join("")).not.toContain(
      COMPARISON_SHOWN,
    );

    previous.resolve(jsonResult(londiniumShot32));
    const dismiss = await canvas.findByRole("button", {
      name: "Dismiss comparison",
    });
    await waitFor(() => expect(dismiss).toHaveFocus());
    if (layout === "mobile") await expect(canvas.getByText("vs")).toBeVisible();
    else await expect(canvas.queryByText("vs")).toBeNull();
    await expect(liveTexts(canvasElement)).toContain(
      `${COMPARISON_SHOWN} Compared with Londinium (38.1 grams in 26.4 ` +
        "seconds): 0.5 grams less and 2.8 seconds more.",
    );

    await userEvent.keyboard("{Enter}");
    await expect(canvas.queryByText(SHOT_32)).toBeNull();
    await waitFor(() =>
      expect(
        canvas.getByRole("button", { name: "Compare previous" }),
      ).toHaveFocus(),
    );
  };
}

/**
 * A keyboard user compares two shots, and focus stays with them at each step.
 *
 * - While the shot loads, "Loading..." keeps focus and ignores another press.
 *   A `disabled` button would drop focus onto `<body>`.
 * - When the shot arrives, focus moves to "Dismiss comparison", which
 *   replaced the button the user pressed, and a live region announces the
 *   comparison.
 * - Dismissing it puts focus back on "Compare previous".
 */
export const KeyboardCompare: Story = {
  ...hosted({
    toolInput: { shot_id: "33" },
    tools: { get_shot_raw_json: rawJson },
  }),
  globals: { viewport: { value: "claudeIosCard" } },
  play: keyboardCompare("mobile"),
};

/** The same flow in the desktop header. */
export const KeyboardCompareDesktop: Story = {
  ...KeyboardCompare,
  beforeEach: desktopWindow,
  globals: {},
  play: keyboardCompare("desktop"),
};

/**
 * The user presses "Compare previous", and then clicks a part of the card
 * that takes no focus. Focus moves to `<body>`, and no `focusin` says so.
 * When the comparison arrives, focus stays where the user put it. It does not
 * move to "Dismiss comparison".
 */
export const ClickAwayDuringCompare: Story = {
  ...hosted({
    toolInput: { shot_id: "33" },
    tools: { get_shot_raw_json: rawJson },
  }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    const page = canvasElement.ownerDocument;
    await pressEnterOn(
      await canvas.findByRole("button", { name: "Compare previous" }),
    );
    const previous = await fake.nextToolCall("get_previous_shot_json");

    await userEvent.click(canvas.getByText(SHOT_33));
    await expect(page.activeElement).toBe(page.body);

    previous.resolve(jsonResult(londiniumShot32));
    await expect(
      await canvas.findByRole("button", { name: "Dismiss comparison" }),
    ).toBeVisible();
    await settle();
    await expect(page.activeElement).toBe(page.body);
  },
};

/**
 * The compare fails, and focus moves to the banner's Retry, which replaced
 * the compare button. Retry hides the banner and brings back "Loading...",
 * so focus moves there. When the shot then arrives, focus moves to "Dismiss
 * comparison".
 */
export const KeyboardCompareFailsThenRetry: Story = {
  ...hosted({
    toolInput: { shot_id: "33" },
    tools: { get_shot_raw_json: rawJson },
  }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    await pressEnterOn(
      await canvas.findByRole("button", { name: "Compare previous" }),
    );
    (await fake.nextToolCall("get_previous_shot_json")).resolve(
      errorResult(MACHINE_UNREACHABLE),
    );
    const retry = await canvas.findByRole("button", { name: "Retry" });
    await waitFor(() => expect(retry).toHaveFocus());

    await userEvent.keyboard("{Enter}");
    const loading = await canvas.findByRole("button", { name: "Loading..." });
    await waitFor(() => expect(loading).toHaveFocus());

    (await fake.nextToolCall("get_previous_shot_json")).resolve(
      jsonResult(londiniumShot32),
    );
    await waitFor(() =>
      expect(
        canvas.getByRole("button", { name: "Dismiss comparison" }),
      ).toHaveFocus(),
    );
  },
};

/**
 * There is no older shot, so the failure offers no Retry and the compare
 * button goes. Focus moves to the message, which says why, and not onto
 * `<body>`.
 */
export const KeyboardNoOlderShot: Story = {
  ...hosted({ toolInput: { shot_id: "32" }, tools: SERVER_TOOLS }),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await pressEnterOn(
      await canvas.findByRole("button", { name: "Compare previous" }),
    );
    const alert = await canvas.findByRole("alert");
    await expect(alert).toHaveTextContent(NO_OLDER_SHOT);
    await waitFor(() => expect(alert).toHaveFocus());
  },
};

/**
 * A comparison the host asked for arrives while focus is on another control.
 * Focus stays where the user put it. Only a control that went away hands
 * focus on, so a change the user did not start cannot take it.
 */
export const HostComparisonLeavesFocusAlone: Story = {
  ...hosted({ toolInput: { compare_shot_id: "32", shot_id: "33" } }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    (await fake.nextToolCall("get_shot_raw_json")).resolve(
      jsonResult(londiniumShot33),
    );
    const toggle = await canvas.findByRole("button", {
      name: "Show pressure against flow",
    });
    toggle.focus();

    (await fake.nextToolCall("get_shot_raw_json")).resolve(
      jsonResult(londiniumShot32),
    );
    await expect(await canvas.findByText(SHOT_32)).toBeVisible();
    await settle();
    await expect(toggle).toHaveFocus();
    await expect(liveTexts(canvasElement).join("")).toContain(COMPARISON_SHOWN);
  },
};

/**
 * Dismissing a comparison the host asked for puts focus on "Compare #32",
 * and pressing that puts focus back on "Dismiss comparison".
 */
export const KeyboardRestoreHostComparison: Story = {
  ...hosted({
    toolInput: { compare_shot_id: "32", shot_id: "33" },
    tools: SERVER_TOOLS,
  }),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(SHOT_32)).toBeVisible();

    await pressEnterOn(
      canvas.getByRole("button", { name: "Dismiss comparison" }),
    );
    const restore = await canvas.findByRole("button", { name: "Compare #32" });
    await waitFor(() => expect(restore).toHaveFocus());

    await userEvent.keyboard("{Enter}");
    await expect(await canvas.findByText(SHOT_32)).toBeVisible();
    await waitFor(() =>
      expect(
        canvas.getByRole("button", { name: "Dismiss comparison" }),
      ).toHaveFocus(),
    );
  },
};

/**
 * The user presses "Compare previous" and goes to another window before the
 * shot arrives. The frame has no focus when the compare button goes, so focus
 * does not move, and the button is forgotten. When the user comes back, a
 * later render that has nothing to do with the compare does not move focus
 * either. By then the user may have put it anywhere.
 */
export const ComparisonArrivesWhileAway: Story = {
  ...hosted({
    toolInput: { shot_id: "33" },
    tools: { get_shot_raw_json: rawJson },
  }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    const page = canvasElement.ownerDocument;
    await pressEnterOn(
      await canvas.findByRole("button", { name: "Compare previous" }),
    );
    const previous = await fake.nextToolCall("get_previous_shot_json");

    // The frame loses focus to another window.
    const away = spyOn(page, "hasFocus").mockReturnValue(false);
    try {
      previous.resolve(jsonResult(londiniumShot32));
      await canvas.findByRole("button", { name: "Dismiss comparison" });
      await settle();
    } finally {
      away.mockRestore();
    }
    await expect(page.activeElement).toBe(page.body);

    // The user comes back, and the host changes its context, which renders
    // the chart again.
    fake.changeHostContext({
      safeAreaInsets: { bottom: 0, left: 0, right: 0, top: 8 },
    });
    await settle();
    await expect(page.activeElement).toBe(page.body);
  },
};

/**
 * A key press on a legend entry makes the chart throw. The error view
 * replaces the chart, and the entry the user pressed goes with it. Focus
 * moves to the error view's Retry, not onto `<body>`.
 */
export const KeyboardRenderError: Story = {
  ...hostedWithFault(false, {
    toolInput: { shot_id: "33" },
    tools: SERVER_TOOLS,
  }),
  play: async ({ canvasElement, loaded }) => {
    const canvas = within(canvasElement);
    await canvas.findByText(SHOT_33);

    faultOf(loaded).set(true);
    await pressEnterOn(canvas.getByRole("button", { name: "Pressure" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      INJECTED_FAULT,
    );
    const retry = canvas.getByRole("button", { name: "Retry" });
    await waitFor(() => expect(retry).toHaveFocus());
  },
};

/**
 * Retry after a render error mounts the chart again, and the Retry goes. No
 * successor is on the page while the shot loads, so focus waits. When the
 * chart arrives, focus moves to "Compare previous".
 */
export const KeyboardRetryAfterRenderError: Story = {
  ...hostedWithFault(true, {
    toolInput: { shot_id: "33" },
    tools: SERVER_TOOLS,
  }),
  play: async ({ canvasElement, loaded }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole("alert");

    faultOf(loaded).set(false);
    await pressEnterOn(canvas.getByRole("button", { name: "Retry" }));
    await canvas.findByText(SHOT_33);
    await waitFor(() =>
      expect(
        canvas.getByRole("button", { name: "Compare previous" }),
      ).toHaveFocus(),
    );
  },
};

/**
 * Switching to the pressure-against-flow view tells the model so. The shot
 * and the hidden series do not change, so only the view can move the summary.
 */
export const SwitchView: Story = {
  ...hosted({ toolInput: { shot_id: "33" }, tools: SERVER_TOOLS }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    await canvas.findByText(SHOT_33);
    await waitFor(() => expect(contextUpdates(fake)).toHaveLength(1));

    const toggle = canvas.getByRole("button", {
      name: "Show pressure against flow",
    });
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(toggle);

    await expect(
      await canvas.findByRole("button", {
        name: "Show pressure and flow over time",
      }),
    ).toHaveAttribute("aria-pressed", "true");
    await waitFor(() =>
      expect(contextUpdates(fake).at(-1)).toContain(
        "switched to its pressure-against-flow view",
      ),
    );
  },
};

/** A host that does not declare `downloadFile` gets no export button. */
export const NoExportWithoutHostSupport: Story = {
  ...hosted({ toolInput: { shot_id: "33" }, tools: SERVER_TOOLS }),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText(SHOT_33);
    // The toolbar is there, so the missing button is the gate and not an
    // empty toolbar.
    await expect(
      canvas.getByRole("button", { name: "Show pressure against flow" }),
    ).toBeVisible();
    await expect(
      canvas.queryByRole("button", { name: "Export CSV" }),
    ).toBeNull();
  },
};

/** A host that declares `downloadFile` gets the export, as one CSV file. */
export const ExportCsv: Story = {
  ...hosted({
    hostCapabilities: { downloadFile: {} },
    toolInput: { shot_id: "33" },
    tools: SERVER_TOOLS,
  }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    await canvas.findByText(SHOT_33);

    await userEvent.click(canvas.getByRole("button", { name: "Export CSV" }));
    await expect(fake.spies.downloadFile).toHaveBeenCalledOnce();

    const [block] = fake.spies.downloadFile.mock.calls[0]?.[0].contents ?? [];
    const resource = block?.type === "resource" ? block.resource : undefined;
    await expect(resource).toMatchObject({
      mimeType: "text/csv",
      uri: "file:///shot-33.csv",
    });
    // A header row plus one row per sample.
    const text = resource && "text" in resource ? resource.text : "";
    await expect(text.split("\n").length).toBeGreaterThan(100);
  },
};

/**
 * Fullscreen is offered only once the host lists it. This host does not at
 * first, then says it does through `host-context-changed`.
 */
export const FullscreenNeedsHostSupport: Story = {
  ...hosted({
    hostContext: { availableDisplayModes: ["inline"], displayMode: "inline" },
    toolInput: { shot_id: "33" },
    tools: SERVER_TOOLS,
  }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    await canvas.findByText(SHOT_33);
    await expect(
      canvas.queryByRole("button", { name: "Enter fullscreen" }),
    ).toBeNull();

    fake.changeHostContext({ availableDisplayModes: ["inline", "fullscreen"] });
    await expect(
      await canvas.findByRole("button", { name: "Enter fullscreen" }),
    ).toBeVisible();
  },
};

/** The host grants fullscreen, and the button turns into its way back. */
export const EnterAndLeaveFullscreen: Story = {
  ...hosted({
    hostContext: {
      availableDisplayModes: ["inline", "fullscreen"],
      displayMode: "inline",
    },
    toolInput: { shot_id: "33" },
    tools: SERVER_TOOLS,
  }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    await canvas.findByText(SHOT_33);

    await userEvent.click(
      canvas.getByRole("button", { name: "Enter fullscreen" }),
    );
    await expect(fake.spies.requestDisplayMode).toHaveBeenLastCalledWith({
      mode: "fullscreen",
    });
    const exit = await canvas.findByRole("button", { name: "Exit fullscreen" });
    await expect(exit).toHaveAttribute("aria-pressed", "true");

    await userEvent.click(exit);
    await expect(fake.spies.requestDisplayMode).toHaveBeenLastCalledWith({
      mode: "inline",
    });
    await expect(
      await canvas.findByRole("button", { name: "Enter fullscreen" }),
    ).toHaveAttribute("aria-pressed", "false");
  },
};

/**
 * The host answers a display-mode request with the mode it actually applied.
 * This one keeps the card inline, so the button must not claim fullscreen.
 */
export const FullscreenRefused: Story = {
  ...hosted({
    hostContext: {
      availableDisplayModes: ["inline", "fullscreen"],
      displayMode: "inline",
    },
    respond: { requestDisplayMode: () => ({ mode: "inline" }) },
    toolInput: { shot_id: "33" },
    tools: SERVER_TOOLS,
  }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    await canvas.findByText(SHOT_33);

    await userEvent.click(
      canvas.getByRole("button", { name: "Enter fullscreen" }),
    );
    await waitFor(() =>
      expect(
        fake.events.filter(
          (event) =>
            event.method === "requestDisplayMode" && event.phase === "resolve",
        ),
      ).toHaveLength(1),
    );
    await settle();
    await expect(
      canvas.getByRole("button", { name: "Enter fullscreen" }),
    ).toHaveAttribute("aria-pressed", "false");
  },
};

/** Toggle a legend entry off and on again, inside one context window. */
async function toggleTwice(canvasElement: HTMLElement): Promise<void> {
  const pressure = within(canvasElement).getByRole("button", {
    name: "Pressure",
  });
  await userEvent.click(pressure);
  await userEvent.click(pressure);
}

/**
 * Hiding a series and showing it again inside one window ends where it began.
 * The host already has that summary, so the app sends nothing.
 */
export const ContextIsNotResent: Story = {
  ...hosted({ toolInput: { shot_id: "33" }, tools: SERVER_TOOLS }),
  args: { contextDebounceMs: CONTEXT_WINDOW_MS },
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    await within(canvasElement).findByText(SHOT_33);
    await waitFor(() => expect(contextUpdates(fake)).toHaveLength(1), {
      timeout: CONTEXT_WINDOW_MS * 2,
    });

    await toggleTwice(canvasElement);
    await settle(CONTEXT_WINDOW_MS + 300);
    await expect(contextUpdates(fake)).toHaveLength(1);
  },
};

/**
 * The host rejected the first update, so it may not have that summary. The
 * same round trip as above must send it again.
 */
export const ContextResentAfterRejection: Story = {
  ...hosted(() => {
    let rejected = false;
    return {
      respond: {
        updateModelContext: () => {
          if (rejected) return {};
          rejected = true;
          throw new Error("Host is busy");
        },
      },
      toolInput: { shot_id: "33" },
      tools: SERVER_TOOLS,
    };
  }),
  args: { contextDebounceMs: CONTEXT_WINDOW_MS },
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    await within(canvasElement).findByText(SHOT_33);
    await waitFor(
      () => expect(fake.events.map((event) => event.phase)).toContain("reject"),
      { timeout: CONTEXT_WINDOW_MS * 2 },
    );

    await toggleTwice(canvasElement);
    await waitFor(() => expect(contextUpdates(fake)).toHaveLength(2), {
      timeout: CONTEXT_WINDOW_MS * 2,
    });
    const [first, second] = contextUpdates(fake);
    await expect(second).toBe(first);
  },
};

/**
 * On a phone, one legend tap hides a metric in both shots, the primary and
 * the comparison together.
 */
export const MobileLegendHidesBothShots: Story = {
  ...hosted({
    hostContext: { platform: "mobile" },
    toolInput: { compare_shot_id: "32", shot_id: "33" },
    tools: SERVER_TOOLS,
  }),
  globals: { viewport: { value: "claudeIosCard" } },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByText(SHOT_32);
    await expect(isDrawn(canvasElement, "pressure")).toBe(true);
    await expect(isDrawn(canvasElement, "pressureCmp")).toBe(true);

    await userEvent.click(canvas.getByRole("button", { name: "Pressure" }));
    await waitFor(() =>
      expect(isDrawn(canvasElement, "pressureCmp")).toBe(false),
    );
    await expect(isDrawn(canvasElement, "pressure")).toBe(false);
    await expect(isDrawn(canvasElement, "pumpFlow")).toBe(true);
  },
};

/**
 * A shot whose pressure collapsed. The app shades the fall on the time chart
 * and tells the model which band it drew, in the sentence the tool text uses.
 * The pressure-against-flow view draws no band, so its summary names none.
 */
export const CollapseBandInApp: Story = {
  ...hosted({
    toolInput: { shot_id: "44" },
    tools: { get_shot_raw_json: () => jsonResult(collapseShot) },
  }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    const band = `.${COLLAPSE_BAND_CLASS} .recharts-reference-area-rect`;

    await waitFor(() =>
      expect(canvasElement.querySelectorAll(band)).toHaveLength(1),
    );
    await waitFor(() => expect(contextUpdates(fake)).toHaveLength(1));
    await expect(contextUpdates(fake)[0]).toContain(
      "Shaded on the chart for shot #44: pressure fell 3.0 bar in 0.7s from 11.1s while the target held at 9.0 bar.",
    );

    await userEvent.click(
      canvas.getByRole("button", { name: "Show pressure against flow" }),
    );
    await waitFor(() => expect(contextUpdates(fake)).toHaveLength(2));
    await expect(contextUpdates(fake)[1]).not.toContain("Shaded");
    await expect(canvasElement.querySelectorAll(band)).toHaveLength(0);
  },
};
