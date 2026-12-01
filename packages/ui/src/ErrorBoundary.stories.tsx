import { type Meta, type StoryObj } from "@storybook/react";
import { useState } from "react";
import { expect, userEvent, within } from "storybook/test";
import { describeRenderError, ErrorBoundary } from "./ErrorBoundary";
import { ErrorState } from "./ErrorState";

const meta: Meta<typeof ErrorBoundary> = {
  component: ErrorBoundary,
};

export default meta;
type Story = StoryObj<typeof ErrorBoundary>;

/** What a shot with no `profile` threw inside render before #180. */
const RENDER_ERROR = "Cannot read properties of undefined (reading 'name')";

/** Whether the child throws. A loader makes one per render. */
interface Fault {
  broken: boolean;
  /** How many times the child has mounted. */
  mounts: number;
}

/** A child that throws while it renders, for as long as `fault.broken`. */
function Fragile({ fault }: { fault: Fault }) {
  // Runs once per mount, so the count shows a remount and not a re-render.
  const [mount] = useState(() => {
    fault.mounts += 1;
    return fault.mounts;
  });
  if (fault.broken) throw new TypeError(RENDER_ERROR);
  return <div>Drawn on mount {mount}</div>;
}

/** The fallback an app draws: the shared error block, with a Retry. */
const renderWithFallback: Story["render"] = (_args, { loaded }) => (
  <ErrorBoundary
    fallback={({ error, retry }) => (
      <ErrorState
        message={describeRenderError(error)}
        onRetry={retry}
        title="Couldn't draw this"
      />
    )}
  >
    <Fragile fault={loaded.fault as Fault} />
  </ErrorBoundary>
);

/**
 * A child throws while it renders. The boundary draws the error and a Retry,
 * not an empty card. The message is the error's own, after a line that says
 * what failed.
 */
export const CatchesARenderError: Story = {
  loaders: [() => ({ fault: { broken: true, mounts: 0 } satisfies Fault })],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      `This view stopped with an error while drawing: ${RENDER_ERROR}`,
    );
    await expect(canvas.getByText("Couldn't draw this")).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Retry" })).toBeEnabled();
  },
  render: renderWithFallback,
};

/**
 * Retry mounts the children again from the start, so their state starts over
 * and an app's data hooks fetch again. A re-render alone would keep them.
 */
export const RetryRemounts: Story = {
  loaders: [() => ({ fault: { broken: true, mounts: 0 } satisfies Fault })],
  play: async ({ canvasElement, loaded }) => {
    const fault = loaded.fault as Fault;
    const canvas = within(canvasElement);
    await canvas.findByRole("alert");
    const mountsBeforeRetry = fault.mounts;

    fault.broken = false;
    await userEvent.click(canvas.getByRole("button", { name: "Retry" }));

    await expect(
      await canvas.findByText(`Drawn on mount ${mountsBeforeRetry + 1}`),
    ).toBeVisible();
    await expect(canvas.queryByRole("alert")).toBeNull();
  },
  render: renderWithFallback,
};

/** A child that throws a string, as code that is not ours may. */
function ThrowsAString(): never {
  throw "a plain string";
}

/** A thrown value that is not an `Error` still reaches the fallback as one. */
export const ThrownValueIsNotAnError: Story = {
  play: async ({ canvasElement }) => {
    await expect(
      await within(canvasElement).findByRole("alert"),
    ).toHaveTextContent(
      "This view stopped with an error while drawing: a plain string",
    );
  },
  render: () => (
    <ErrorBoundary
      fallback={({ error }) => (
        <ErrorState message={describeRenderError(error)} />
      )}
    >
      <ThrowsAString />
    </ErrorBoundary>
  ),
};
