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
import { expect, userEvent, waitFor, within } from "storybook/test";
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

/** Render the app against the fake host that a loader put in `loaded.fake`. */
const renderHosted: Story["render"] = (args, { loaded }) => (
  <ShotGraphApp {...args} useConnect={fakeOf(loaded).useConnect} />
);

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

    await waitFor(() => expect(contextUpdates(fake)).toHaveLength(1));
    await expect(contextUpdates(fake)[0]).toContain("Shot #33 (Londinium)");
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

    fake.cancelTool("user action");
    await waitFor(() =>
      expect(canvas.getByRole("status")).toHaveTextContent(
        "The tool call was cancelled, so there is no shot to show. The host gave this reason: user action",
      ),
    );
    await expect(canvas.queryByRole("button")).toBeNull();
    await expect(fake.spies.callServerTool).not.toHaveBeenCalled();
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
 * arguments would fail the same way. If the host then sends good arguments,
 * the app draws them.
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

    fake.sendToolInput({ shot_id: "33" });
    await expect(await canvas.findByText(SHOT_33)).toBeVisible();
  },
};

/**
 * A host context that makes the chart throw while it renders. No shot that
 * passes `checkShotData` is known to throw, so the stories inject the fault
 * here: `availableDisplayModes` as an object, not a list. A real host cannot
 * deliver it, because ext-apps' `App` checks host context against its schema
 * before any listener runs. The fake does not check, and `never` gets the
 * value past the type.
 */
const THROWS_WHILE_DRAWING = { availableDisplayModes: {} as never };

/** A host context the chart draws with. It undoes `THROWS_WHILE_DRAWING`. */
const DRAWS = { availableDisplayModes: ["inline" as const] };

/**
 * Something threw while the chart rendered. The card shows what went wrong
 * and a Retry, not a blank card. Retry mounts the chart again, so it fetches
 * the shot again and draws it once the fault is gone. The fault is injected
 * (see `THROWS_WHILE_DRAWING`), and the boundary catches any render error the
 * same way.
 */
export const RenderErrorThenRetry: Story = {
  ...hosted({
    hostContext: THROWS_WHILE_DRAWING,
    toolInput: { shot_id: "33" },
    tools: SERVER_TOOLS,
  }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    const alert = await canvas.findByRole("alert");
    await expect(alert).toHaveTextContent(
      "This view stopped with an error while drawing:",
    );
    await expect(canvas.getByText("Couldn't draw this shot")).toBeVisible();
    const callsBeforeRetry = fake.toolCalls.length;

    fake.changeHostContext(DRAWS);
    await userEvent.click(canvas.getByRole("button", { name: "Retry" }));

    await expect(await canvas.findByText(SHOT_33)).toBeVisible();
    await expect(fake.toolCalls.length).toBeGreaterThan(callsBeforeRetry);
  },
};

/**
 * The chart was on screen, and the model was told what it showed, when it
 * threw. The chart sends nothing as it goes, so the error view tells the model
 * that no chart is on screen now, and why.
 */
export const RenderErrorTellsTheModel: Story = {
  ...hosted({ toolInput: { shot_id: "33" }, tools: SERVER_TOOLS }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    await canvas.findByText(SHOT_33);
    await waitFor(() => expect(contextUpdates(fake)).toHaveLength(1));
    await expect(contextUpdates(fake)[0]).toContain("Series currently plotted");

    fake.changeHostContext(THROWS_WHILE_DRAWING);
    await canvas.findByRole("alert");

    await waitFor(() => expect(contextUpdates(fake)).toHaveLength(2));
    const failure = contextUpdates(fake)[1];
    await expect(failure).toContain("No chart for shot #33 is on screen.");
    await expect(failure).toContain(
      "The error reads: This view stopped with an error while drawing:",
    );
    await expect(failure).not.toContain("Series currently plotted");
  },
};

/**
 * A render error belongs to the arguments that drew it. New arguments from
 * the host mount the chart from the start, as a new tool call would, so the
 * user does not have to press Retry to see the shot the host asked for.
 */
export const NewInputAfterARenderError: Story = {
  ...hosted({
    hostContext: THROWS_WHILE_DRAWING,
    toolInput: { shot_id: "32" },
    tools: SERVER_TOOLS,
  }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    await canvas.findByRole("alert");

    fake.changeHostContext(DRAWS);
    await settle();
    // The same arguments, so the error stays until Retry.
    await expect(canvas.getByRole("alert")).toBeVisible();

    fake.sendToolInput({ shot_id: "33" });
    await expect(await canvas.findByText(SHOT_33)).toBeVisible();
    await expect(canvas.queryByRole("alert")).toBeNull();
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
    await expect(canvas.queryByRole("status")).toBeNull();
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
 * The host never answered, and the request timed out, as ext-apps' `App` does
 * after 60 s by default. The app shows the error it got and a Retry. It does
 * not stay on "Still waiting on the machine…" for good.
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
 * own words, naming the field, instead of drawing "NaN g in NaN s". It does not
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
  ).toBeDisabled();

  const previous = await fake.nextToolCall("get_previous_shot_json");
  // The server resolves "the shot before this one". Shot ids have gaps, so
  // the app must not ask for `id - 1` itself.
  await expect(previous.arguments).toEqual({ shot_id: "33" });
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
    ).toBeDisabled();

    comparison.resolve(jsonResult(londiniumShot32));
    await expect(await canvas.findByText(SHOT_32)).toBeVisible();
    await expect(
      canvas.queryByRole("button", { name: "Loading..." }),
    ).toBeNull();
  },
};

/**
 * Dismissing a comparison the host started is not one-way. The header offers
 * it back by its shot id, and bringing it back fetches nothing: the shot is
 * already here.
 */
export const RestoreHostComparison: Story = {
  ...hosted({
    toolInput: { compare_shot_id: "32", shot_id: "33" },
    tools: SERVER_TOOLS,
  }),
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(SHOT_32)).toBeVisible();

    await userEvent.click(
      canvas.getByRole("button", { name: "Dismiss comparison" }),
    );
    await expect(canvas.queryByText(SHOT_32)).toBeNull();
    // The host asked for #32, which need not be the previous shot.
    await expect(
      canvas.queryByRole("button", { name: "Compare previous" }),
    ).toBeNull();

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
