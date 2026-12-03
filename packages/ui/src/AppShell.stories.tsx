import { type Meta, type StoryObj } from "@storybook/react";
import { expect, fn, within } from "storybook/test";
import { AppShell } from "./AppShell";
import { ErrorState } from "./ErrorState";
import { DownloadIcon, ExpandIcon } from "./icons";
import { Skeleton } from "./Skeleton";
import { ToolbarButton } from "./ToolbarButton";

const meta: Meta<typeof AppShell> = {
  component: AppShell,
  parameters: { layout: "fullscreen" },
};

export default meta;
type Story = StoryObj<typeof AppShell>;

/**
 * Stand-in for whatever an app renders inside the shell, so the stories are
 * about the chrome rather than any one app's content.
 */
function Placeholder() {
  return (
    <div style={{ fontSize: "var(--font-text-sm-size)" }}>
      <div
        style={{
          fontSize: "var(--font-heading-sm-size)",
          fontWeight: "var(--font-weight-semibold)",
        }}
      >
        App content
      </div>
      <p style={{ color: "var(--color-text-secondary)" }}>
        Anything an MCP app renders goes here. The shell owns the card, the
        safe-area padding, and the toolbar row above it.
      </p>
    </div>
  );
}

export const Desktop: Story = {
  args: {
    children: <Placeholder />,
    mode: "desktop",
  },
};

export const Mobile: Story = {
  args: {
    children: <Placeholder />,
    mode: "mobile",
  },
  globals: { viewport: { value: "claudeIosCard" } },
};

/** Host capabilities the app chose to expose, rendered in the toolbar row. */
export const WithActions: Story = {
  args: {
    actions: (
      <>
        <ToolbarButton label="Export CSV" onClick={fn()}>
          <DownloadIcon />
        </ToolbarButton>
        <ToolbarButton label="Enter fullscreen" onClick={fn()} pressed={false}>
          <ExpandIcon />
        </ToolbarButton>
      </>
    ),
    children: <Placeholder />,
    mode: "desktop",
  },
};

/**
 * Touch-sized toolbar buttons on the narrow layout. Each one clears the 44 px
 * touch-target guideline in the toolbar row, not only on its own.
 */
export const MobileWithActions: Story = {
  args: {
    actions: (
      <>
        <ToolbarButton label="Export CSV" mode="mobile" onClick={fn()}>
          <DownloadIcon />
        </ToolbarButton>
        <ToolbarButton label="Enter fullscreen" mode="mobile" onClick={fn()}>
          <ExpandIcon />
        </ToolbarButton>
      </>
    ),
    children: <Placeholder />,
    mode: "mobile",
  },
  globals: { viewport: { value: "claudeIosCard" } },
  play: async ({ canvasElement }) => {
    const buttons = within(canvasElement).getAllByRole("button");
    await expect(buttons).toHaveLength(2);
    for (const button of buttons) {
      const box = button.getBoundingClientRect();
      const name = button.getAttribute("aria-label");
      await expect(box.width, `${name} width`).toBeGreaterThanOrEqual(44);
      await expect(box.height, `${name} height`).toBeGreaterThanOrEqual(44);
    }
  },
};

/** iPhone-style insets: the card's padding grows to clear device chrome. */
export const WithSafeAreaInsets: Story = {
  args: {
    children: <Placeholder />,
    mode: "mobile",
    safeAreaInsets: { bottom: 34, left: 0, right: 0, top: 59 },
  },
  globals: { viewport: { value: "iphone16pro" } },
};

/** Fullscreen drops the card treatment and fills the host's viewport. */
export const Fullscreen: Story = {
  args: {
    children: <Placeholder />,
    displayMode: "fullscreen",
    mode: "desktop",
  },
};

/** The shell mid-load, which is what a second app gets for free. */
export const Loading: Story = {
  args: {
    children: <Skeleton />,
    mode: "desktop",
  },
};

/**
 * The failure composition `ShotGraphApp` actually renders: the shell, holding
 * an `ErrorState` carrying the server's own diagnostic.
 */
export const WithError: Story = {
  args: {
    children: (
      <ErrorState
        message="Could not reach the Gaggiuino machine at http://192.168.1.100. The machine may be powered off, asleep, or unreachable on the network. Ask the user to check that it is turned on and connected."
        onRetry={fn()}
        title="Couldn't load this shot"
      />
    ),
    mode: "desktop",
  },
};

/** The same failure on the card-sized layout, where it has least room. */
export const MobileWithError: Story = {
  args: {
    children: (
      <ErrorState
        message="No shot with id '1706547890' exists on the machine. Gaggiuino keeps only a limited shot history, so older ids expire."
        mode="mobile"
        onRetry={fn()}
        title="Couldn't load this shot"
      />
    ),
    mode: "mobile",
  },
  globals: { viewport: { value: "claudeIosCard" } },
};

export const DarkTheme: Story = {
  args: {
    children: <Placeholder />,
    mode: "desktop",
  },
  globals: {
    backgrounds: { value: "dark" },
    hostTheme: "claude",
  },
};
