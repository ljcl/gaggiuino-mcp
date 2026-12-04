import { type App } from "@modelcontextprotocol/ext-apps";
import { type Meta, type StoryObj } from "@storybook/react";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { createFakeApp, type FakeApp } from "../__fixtures__/fakeApp";
import { useHostRoot } from "./useHostRoot";
import { useModelContextSync } from "./useModelContextSync";

/**
 * The host hooks on their own, against a fake host.
 *
 * The app stories (`ShotGraphApp.stories.tsx`) run these hooks too, but an app
 * reads only part of what a hook returns. These stories read the return value
 * itself, so they pin a hook's own contract. The file has no component, so it
 * sets a title. `main.ts` adds the "UI" root.
 */
const meta: Meta = {
  title: "Host hooks",
};

export default meta;
type Story = StoryObj;

/**
 * The fake host a loader put in `loaded.fake`. Storybook runs the loaders
 * again when a story re-renders, so each probe is keyed on its fake: a new
 * fake mounts a new probe, because a hook cannot change its `useConnect`.
 */
function fakeOf(loaded: Record<string, unknown>): FakeApp {
  return loaded.fake as FakeApp;
}

/** The tool input a probe accepts: a non-empty `shot` string. */
interface ProbeInput {
  shot: string;
}

function parseProbeInput(
  args: Record<string, unknown> | undefined,
): ProbeInput | null {
  return typeof args?.shot === "string" && args.shot !== ""
    ? { shot: args.shot }
    : null;
}

/** Prints what `useHostRoot` returns for the tool input. */
function HostRootProbe({ useConnect }: { useConnect: FakeApp["useConnect"] }) {
  const { app, toolInput, toolInputEnd } = useHostRoot<ProbeInput>({
    appInfo: { name: "Host root probe", version: "1.0.0" },
    parseToolInput: parseProbeInput,
    useConnect,
  });
  return (
    <div>
      <p>connected: {String(app !== null)}</p>
      <p>toolInput: {JSON.stringify(toolInput)}</p>
      <p>toolInputEnd: {JSON.stringify(toolInputEnd)}</p>
    </div>
  );
}

/** The probe's line for one returned field, once it reads `value`. */
async function expectLine(
  canvasElement: HTMLElement,
  field: string,
  value: unknown,
): Promise<void> {
  await waitFor(() =>
    expect(
      within(canvasElement).getByText(new RegExp(`^${field}:`)),
    ).toHaveTextContent(`${field}: ${JSON.stringify(value)}`),
  );
}

/**
 * `toolInputEnd` is `null` whenever `toolInput` is set. The host cancels the
 * call, and the wait ends. Then usable input arrives: the hook returns it and
 * clears the end. A later cancel or a later bad payload changes neither.
 *
 * The app checks `toolInput` before `toolInputEnd`, so its own stories pass
 * even when the hook breaks this. Only a story that reads the hook can see it.
 */
export const UsableInputClearsTheEnd: Story = {
  loaders: [() => ({ fake: createFakeApp() })],
  render: (_args, { loaded }) => {
    const fake = fakeOf(loaded);
    return <HostRootProbe key={fake.id} useConnect={fake.useConnect} />;
  },
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    await expectLine(canvasElement, "connected", true);
    await expectLine(canvasElement, "toolInputEnd", null);

    fake.cancelTool("user action");
    await expectLine(canvasElement, "toolInputEnd", {
      kind: "cancelled",
      reason: "user action",
    });

    fake.sendToolInput({ shot: "33" });
    await expectLine(canvasElement, "toolInput", { shot: "33" });
    await expectLine(canvasElement, "toolInputEnd", null);

    fake.sendToolInput({ shot: "" });
    fake.cancelTool();
    await expectLine(canvasElement, "toolInput", { shot: "33" });
    await expectLine(canvasElement, "toolInputEnd", null);
  },
};

/**
 * A debounce window that the story waits out. It is long, so the click always
 * lands inside it on a slow machine.
 */
const WINDOW_MS = 1000;

/** A summary, and a button that sends it now with `flush`. */
function ContextSyncProbe({ app, summary }: { app: App; summary: string }) {
  const { flush } = useModelContextSync(app, summary, WINDOW_MS);
  return (
    <button onClick={() => void flush(summary)} type="button">
      Send now
    </button>
  );
}

/**
 * `flush` drops the pending debounced update. Here the pending update and the
 * flush carry the same summary. Without the drop, the timer would send it a
 * second time when the window closes, because the timer does not check what
 * was sent since.
 */
export const FlushDropsThePendingUpdate: Story = {
  loaders: [() => ({ fake: createFakeApp() })],
  render: (_args, { loaded }) => {
    const fake = fakeOf(loaded);
    return <ContextSyncProbe app={fake.app} key={fake.id} summary="Shot #33" />;
  },
  play: async ({ canvasElement, loaded }) => {
    const fake = fakeOf(loaded);
    await expect(fake.spies.updateModelContext).not.toHaveBeenCalled();
    await userEvent.click(
      within(canvasElement).getByRole("button", { name: "Send now" }),
    );
    await expect(fake.spies.updateModelContext).toHaveBeenCalledOnce();

    await new Promise((resolve) => setTimeout(resolve, WINDOW_MS + 300));
    await expect(fake.spies.updateModelContext).toHaveBeenCalledOnce();
  },
};
