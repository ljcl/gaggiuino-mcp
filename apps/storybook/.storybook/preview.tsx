import {
  HOST_THEMES,
  type HostThemePreset,
} from "@gaggiuino/design-system/host-themes";
import a11y from "@storybook/addon-a11y";
import docs from "@storybook/addon-docs";
import { definePreview } from "@storybook/react-vite";
import "@gaggiuino/design-system/tokens.css";
import "@gaggiuino/shot-graph/global.css";

/** Collect every CSS variable key used across all theme presets */
const ALL_HOST_KEYS = new Set(
  Object.values(HOST_THEMES)
    .filter((t): t is HostThemePreset => t !== null)
    .flatMap((t) => [...Object.keys(t.light), ...Object.keys(t.dark)]),
);

interface FrameSize {
  height: number;
  width: number;
}

declare global {
  /**
   * Resizes the test frame. Only `vitest.setup.ts` sets it, so it exists under
   * `bun run test:stories` and not in the Storybook UI, where the viewport
   * toolbar does the job. `undefined` restores the frame's starting size.
   */
  var __storyViewport: ((size?: FrameSize) => Promise<void>) | undefined;
}

interface ViewportOption {
  styles?: { height?: string; width?: string };
}

/**
 * The pixel size of the viewport a story selects, or `undefined` when it
 * selects none. Reads only the `"<n>px"` sizes this file declares.
 */
function selectedViewport(
  globals: { viewport?: { value?: string } },
  parameters: { viewport?: { options?: Record<string, ViewportOption> } },
): FrameSize | undefined {
  const key = globals.viewport?.value;
  const styles = key ? parameters.viewport?.options?.[key]?.styles : undefined;
  const width = Number.parseInt(styles?.width ?? "", 10);
  const height = Number.parseInt(styles?.height ?? "", 10);
  return Number.isFinite(width) && Number.isFinite(height)
    ? { height, width }
    : undefined;
}

export default definePreview({
  addons: [a11y(), docs()],
  parameters: {
    /*
     * Every story runs axe-core through addon-a11y's Vitest integration. The
     * addon defaults to "todo", which records a violation and passes anyway;
     * "error" makes it fail `bun run test:stories`, so an accessibility
     * regression is caught the same way a broken render is.
     *
     * This gates every CSF story in the repo, the design-system docs stories
     * included — a story added without a label or with unreadable contrast
     * fails CI. MDX and autodocs pages are not stories, so it does not cover
     * them (see .claude/rules/storybook.md).
     */
    a11y: { test: "error" },
    layout: "padded",
    /*
     * The review page first, then one root per package from the bottom layer
     * up, the order `turbo boundaries` enforces. A root that is not listed
     * sorts after these. Storybook reads this block from the source text when
     * it builds the index, so it must stay an inline literal: a `const` here
     * stops the build. The order changes no story id. `sidebar.test.ts`
     * checks it.
     */
    options: {
      storySort: {
        order: ["Introduction", "Design System", "UI", "Shot Graph"],
      },
    },
    viewport: {
      options: {
        iphone16pro: {
          name: "iPhone 16 Pro",
          styles: { width: "402px", height: "874px" },
          type: "mobile",
        },
        claudeIosCard: {
          name: "Claude iOS Card",
          styles: { width: "360px", height: "780px" },
          type: "mobile",
        },
        // MOBILE_BREAKPOINT_PX: the narrowest window that gets the desktop
        // layout, since only a narrower one gets the mobile layout.
        narrowDesktop: {
          name: "Narrowest desktop",
          styles: { width: "640px", height: "800px" },
          type: "desktop",
        },
        desktop720: {
          name: "Desktop 1280×720",
          styles: { width: "1280px", height: "720px" },
          type: "desktop",
        },
      },
    },
  },
  /*
   * Under `bun run test:stories`, render each story at the viewport it
   * declares, and every other story at the frame's starting size. See
   * `vitest.setup.ts` for why the addon does not do this itself.
   */
  beforeEach: async ({ globals, parameters }) => {
    await globalThis.__storyViewport?.(selectedViewport(globals, parameters));
  },
  globalTypes: {
    hostTheme: {
      description: "Simulate MCP host CSS variable overrides",
      toolbar: {
        title: "Host Theme",
        icon: "paintbrush",
        items: [
          { value: "none", title: "Default (no host)" },
          { value: "claude", title: "Claude" },
          { value: "chatgpt", title: "ChatGPT" },
        ],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: {
    backgrounds: { value: "light" },
    hostTheme: "none",
  },
  decorators: [
    (StoryFn, context) => {
      const isDark = context.globals?.backgrounds?.value === "dark";
      const hostKey = (context.globals?.hostTheme as string) ?? "none";
      const theme = HOST_THEMES[hostKey] ?? null;
      const vars = theme ? (isDark ? theme.dark : theme.light) : {};

      // Mirror what useHostStyles does in production: applyDocumentTheme sets
      // `data-theme` plus `color-scheme` on documentElement, and
      // applyHostStyleVariables sets the host's overrides there too. Stories
      // must exercise the same mechanism, or a dark palette keyed on a
      // selector no host applies still looks correct here.
      const root = document.documentElement;
      root.setAttribute("data-theme", isDark ? "dark" : "light");
      root.style.colorScheme = isDark ? "dark" : "light";
      for (const key of ALL_HOST_KEYS) root.style.removeProperty(key);
      for (const [key, value] of Object.entries(vars)) {
        root.style.setProperty(key, value);
      }
      // The canvas always takes the resolved background, host theme or not.
      // Scoping it to a host theme would leave dark stories drawing dark-mode
      // text on Storybook's white canvas, which axe reports as failing
      // contrast.
      document.body.style.cssText =
        "background: var(--color-background-primary) !important;";

      return <StoryFn />;
    },
  ],
});

/**
 * Project-wide autodocs. Must be a literal named export in the project's own
 * preview file. Storybook merges named preview exports with the default, and
 * the docs indexer reads the tag from here.
 */
export const tags = ["autodocs"];
