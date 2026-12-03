import {
  AppShell,
  CollapseIcon,
  DownloadIcon,
  ExpandIcon,
  MOBILE_BREAKPOINT_PX,
  PressureFlowIcon,
  ToolbarButton,
} from "@gaggiuino/ui";
import { type Meta, type StoryObj } from "@storybook/react";
import { useState } from "react";
import {
  expect,
  fireEvent,
  fn,
  userEvent,
  waitFor,
  within,
} from "storybook/test";
import {
  collapseShot,
  emptyShot,
  londiniumShot32,
  londiniumShot33,
  quickShot,
  singleSampleShot,
} from "./__fixtures__/chart-data";
import { describePressureCollapse } from "./collapse";
import {
  COLLAPSE_BAND_CLASS,
  COLORS,
  COMPARISON_SERIES,
  DEFAULT_HIDDEN_SERIES,
  PHASE_LABEL_CLASS,
} from "./constants";
import {
  extractAnnotations,
  extractCollapses,
  extractMeta,
  toChartData,
} from "./normalize";
import { derivePhaseRegions } from "./phases";
import { ShotGraph } from "./ShotGraph";

/** Every `<Line>` recharts drew, by the dash pattern it rendered with. */
function renderedDashes(canvasElement: HTMLElement): (string | null)[] {
  return Array.from(
    canvasElement.querySelectorAll<SVGPathElement>(".recharts-line-curve"),
  ).map((curve) => curve.getAttribute("stroke-dasharray"));
}

/** The on-screen box of the first element matching `selector`. */
function rect(canvasElement: HTMLElement, selector: string): DOMRect {
  const element = canvasElement.querySelector(selector);
  if (!element) throw new Error(`Nothing matches ${selector}`);
  return element.getBoundingClientRect();
}

/** The mobile tap-target guideline, in CSS pixels. */
const TOUCH_TARGET_PX = 44;

/**
 * Every legend entry, once each lies inside the chart's own box and is at
 * least `minHeight` tall.
 *
 * `.root` clips anything past the chart's edge, so an entry that pokes out is
 * one the user can neither read nor tap in full. Recharts once laid the legend
 * out 40 px wider than the chart, and a 360 px card cut off its outer entries.
 */
async function expectLegendInsideChart(
  canvasElement: HTMLElement,
  minHeight = 0,
): Promise<HTMLButtonElement[]> {
  const entries = await waitFor(() => {
    const found = canvasElement.querySelectorAll<HTMLButtonElement>(
      ".recharts-legend-wrapper button",
    );
    if (found.length === 0) throw new Error("The legend has not rendered");
    return Array.from(found);
  });
  const chart = rect(canvasElement, ".recharts-responsive-container");
  for (const entry of entries) {
    const box = entry.getBoundingClientRect();
    const name = entry.textContent;
    await expect(box.left, `${name} left edge`).toBeGreaterThanOrEqual(
      chart.left,
    );
    await expect(box.right, `${name} right edge`).toBeLessThanOrEqual(
      chart.right,
    );
    await expect(box.height, `${name} height`).toBeGreaterThanOrEqual(
      minHeight,
    );
  }
  return entries;
}

/** A comparison stroke is any whose dash starts with the overlay's prefix. */
const COMPARISON_PREFIX = "10 4";

/**
 * Phase labels as rendered in the plot. Matched on their own class rather than
 * by text, for two reasons: "Flow" and "Pressure" are also legend entries — a
 * phase and the series that drives it are named the same thing on purpose — and
 * recharts hoists every label out of its `.recharts-reference-area` group into
 * a shared z-index layer, so there is nothing to walk down from.
 */
function renderedPhaseLabels(canvasElement: HTMLElement): string[] {
  return Array.from(
    canvasElement.querySelectorAll(`text.${PHASE_LABEL_CLASS}`),
  ).map((label) => label.textContent ?? "");
}

const meta: Meta<typeof ShotGraph> = {
  component: ShotGraph,
};

export default meta;
type Story = StoryObj<typeof ShotGraph>;

export const SingleShot: Story = {
  args: {
    data: toChartData(londiniumShot33),
    primaryMeta: extractMeta(londiniumShot33),
    annotations: extractAnnotations(londiniumShot33),
  },
};

export const SecondShot: Story = {
  args: {
    data: toChartData(londiniumShot32),
    primaryMeta: extractMeta(londiniumShot32),
    annotations: extractAnnotations(londiniumShot32),
  },
};

export const Comparison: Story = {
  args: {
    data: toChartData(londiniumShot33, londiniumShot32),
    primaryMeta: extractMeta(londiniumShot33),
    comparisonMeta: extractMeta(londiniumShot32),
    annotations: extractAnnotations(londiniumShot33),
    comparisonAnnotations: extractAnnotations(londiniumShot32),
  },
};

/**
 * The overlay has to be readable without hovering: each comparison stroke
 * carries its metric's dash behind a long-dash prefix, so the pairing survives
 * greyscale, a projector, and a dichromat's palette.
 */
export const ComparisonStyling: Story = {
  args: Comparison.args,
  play: async ({ canvasElement }) => {
    const dashes = renderedDashes(canvasElement);
    const shown = COMPARISON_SERIES.filter(
      (s) => !DEFAULT_HIDDEN_SERIES.has(s.key),
    );

    // Every overlay on screen renders the dash the registry declares for it.
    await expect(
      dashes.filter((d) => d?.startsWith(COMPARISON_PREFIX)).sort(),
    ).toEqual(shown.map((s) => s.dash).sort());

    // And each one differs from the shot it overlays, which is the claim: a
    // comparison series is now readable as one without hovering it.
    for (const series of shown) {
      await expect(series.dash).not.toBe(series.metric.dash);
    }

    // Two overlays do share a dash — the two whose colours are furthest apart.
    // That is the accessibility contract working as designed, and the
    // "Chart accessibility" story is what measures the colour half of it.
    await expect(
      dashes.filter((d) => !d?.startsWith(COMPARISON_PREFIX)).length,
    ).toBeGreaterThan(0);
  },
};

/**
 * Phase regions labeled from `profile.phases[].type` — the machine sends the
 * names, so the chart shows them rather than unlabeled boundaries.
 */
export const PhaseRegions: Story = {
  args: {
    data: toChartData(londiniumShot33),
    primaryMeta: extractMeta(londiniumShot33),
    phases: derivePhaseRegions(londiniumShot33),
    annotations: extractAnnotations(londiniumShot33),
  },
  play: async ({ canvasElement }) => {
    // The Londinium profile fills on a flow target, then extracts on pressure.
    await expect(renderedPhaseLabels(canvasElement)).toEqual([
      "Flow",
      "Pressure",
    ]);
  },
};

/**
 * The x coordinate of every point a line passes through, in order.
 *
 * Recharts writes each segment of a line as one path command that ends on a
 * data point (`M` for the first, `C` for each curve after it). The last two
 * numbers of each command are that point.
 */
function curvePointXs(curve: SVGPathElement): number[] {
  const commands = curve.getAttribute("d")?.match(/[MLC][^MLCZ]*/g) ?? [];
  return commands.map((command) => {
    const numbers = command.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? [];
    return Number(numbers.at(-2));
  });
}

/**
 * A synthetic collapse, shaded where the server says it was. `get_shot_data`
 * reports this shot's fall as "pressure fell 3.0 bar in 0.7s from 11.1s", so
 * the band's left edge sits on the 11.1 s sample and its right edge on the
 * 11.8 s one. The play function finds both edges on the pressure line itself.
 */
export const CollapseBand: Story = {
  args: {
    annotations: extractAnnotations(collapseShot),
    collapses: extractCollapses(collapseShot),
    data: toChartData(collapseShot),
    phases: derivePhaseRegions(collapseShot),
    primaryMeta: extractMeta(collapseShot),
  },
  play: async ({ canvasElement }) => {
    const collapses = extractCollapses(collapseShot);
    // The sentence the server's tool text carries for this shot.
    await expect(collapses.map(describePressureCollapse)).toEqual([
      "pressure fell 3.0 bar in 0.7s from 11.1s while the target held at 9.0 bar",
    ]);

    const band = await waitFor(() => {
      const found = canvasElement.querySelectorAll<SVGGraphicsElement>(
        `.${COLLAPSE_BAND_CLASS} .recharts-reference-area-rect`,
      );
      if (found.length === 0) throw new Error("No collapse band has rendered");
      return Array.from(found);
    });
    await expect(band).toHaveLength(1);

    const pressure = canvasElement.querySelector<SVGPathElement>(
      `.recharts-line-curve[stroke="${COLORS.pressure}"]`,
    );
    if (!pressure) throw new Error("The pressure line has not rendered");
    const xs = curvePointXs(pressure);
    const times = toChartData(collapseShot).map((point) => point.time);
    await expect(xs).toHaveLength(times.length);

    const box = band[0]?.getBBox();
    await expect(box?.x).toBeCloseTo(xs[times.indexOf(11.1)] ?? Number.NaN, 1);
    await expect((box?.x ?? 0) + (box?.width ?? 0)).toBeCloseTo(
      xs[times.indexOf(11.8)] ?? Number.NaN,
      1,
    );

    // The narration names the band it can see, in seconds.
    await expect(
      await within(canvasElement).findByText(
        /Shaded band where pressure fell while its target held: 3 bar from 11\.1 to 11\.8 seconds/,
      ),
    ).toBeInTheDocument();
  },
};

/**
 * A single-phase profile: one region, no internal boundary.
 */
export const SinglePhase: Story = {
  args: {
    data: toChartData(quickShot),
    primaryMeta: extractMeta(quickShot),
    phases: derivePhaseRegions(quickShot),
    annotations: extractAnnotations(quickShot),
  },
};

/**
 * Temperature is a fifth series on its own degrees axis, off until toggled on —
 * a card-sized chart has no room to spend on it unprompted.
 */
export const TemperatureSeries: Story = {
  args: {
    data: toChartData(londiniumShot33),
    primaryMeta: extractMeta(londiniumShot33),
    phases: derivePhaseRegions(londiniumShot33),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(renderedDashes(canvasElement)).not.toContain("5 2 1 2");

    await userEvent.click(await canvas.findByText("Temperature"));
    await expect(renderedDashes(canvasElement)).toContain("5 2 1 2");

    // The degrees axis appears with the series, and inside the SVG: recharts
    // stacks it outboard of the weight axis, so the chart's negative right
    // margin has to give way or the ticks lay out past the right edge.
    const surface = canvasElement.querySelector("svg.recharts-surface");
    const chartWidth = Number(surface?.getAttribute("width") ?? 0);
    const degrees = Array.from(
      canvasElement.querySelectorAll(".recharts-cartesian-axis-tick-value"),
    ).filter((tick) => tick.textContent === "88");
    await expect(degrees).toHaveLength(1);
    await expect(
      Number(degrees[0]?.getAttribute("x") ?? chartWidth),
    ).toBeLessThan(chartWidth);
  },
};

export const MinimalData: Story = {
  args: {
    data: toChartData(quickShot),
    primaryMeta: extractMeta(quickShot),
    annotations: extractAnnotations(quickShot),
  },
};

/**
 * A shot the machine recorded but sent no datapoints for — a scale that never
 * reported, or a record truncated in flash. The header still names the shot and
 * the axes still draw; what must not happen is a blank card or a throw, which
 * is all a host would show for a shot that genuinely exists.
 */
export const NoDatapoints: Story = {
  args: {
    data: toChartData(emptyShot),
    primaryMeta: extractMeta(emptyShot),
    annotations: extractAnnotations(emptyShot),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    // The header reports honest zeroes rather than rendering a blank card.
    await expect(await canvas.findByText("0.0g in 0.0s")).toBeInTheDocument();
    // The narration describes an empty shot, not an imagined plot.
    await expect(await canvas.findByText(/over 0 seconds/)).toBeInTheDocument();
    // No annotation invented to fill the gap.
    await expect(
      canvasElement.querySelectorAll(".recharts-reference-dot"),
    ).toHaveLength(0);
  },
};

/**
 * One datapoint: recharts has a line to draw with no second point to draw it
 * to. The chart is still the honest rendering of a shot that stopped after a
 * single sample.
 */
export const SingleDatapoint: Story = {
  args: {
    data: toChartData(singleSampleShot),
    primaryMeta: extractMeta(singleSampleShot),
    annotations: extractAnnotations(singleSampleShot),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(/0.1s/)).toBeInTheDocument();
  },
};

export const DarkTheme: Story = {
  args: {
    data: toChartData(londiniumShot33),
    primaryMeta: extractMeta(londiniumShot33),
    annotations: extractAnnotations(londiniumShot33),
  },
  globals: {
    backgrounds: { value: "dark" },
    hostTheme: "claude",
  },
};

// --- Interactive stories for compare button ---

/** Shows the "Compare previous" button, logs click to Actions panel */
export const CompareButton: Story = {
  args: {
    data: toChartData(londiniumShot33),
    primaryMeta: extractMeta(londiniumShot33),
    annotations: extractAnnotations(londiniumShot33),
    onRequestCompare: fn(),
  },
};

/** Shows the loading state of the compare button */
export const CompareLoading: Story = {
  args: {
    data: toChartData(londiniumShot33),
    primaryMeta: extractMeta(londiniumShot33),
    annotations: extractAnnotations(londiniumShot33),
    onRequestCompare: fn(),
    compareLoading: true,
  },
};

/** Shows comparison with a dismiss button, logs click to Actions panel */
export const CompareWithDismiss: Story = {
  args: {
    data: toChartData(londiniumShot33, londiniumShot32),
    primaryMeta: extractMeta(londiniumShot33),
    comparisonMeta: extractMeta(londiniumShot32),
    annotations: extractAnnotations(londiniumShot33),
    comparisonAnnotations: extractAnnotations(londiniumShot32),
    onDismissCompare: fn(),
  },
};

/** Shows |----| connector bars between paired annotations from two shots */
export const AnnotationConnectors: Story = {
  args: {
    data: toChartData(londiniumShot33, londiniumShot32),
    primaryMeta: extractMeta(londiniumShot33),
    comparisonMeta: extractMeta(londiniumShot32),
    annotations: [
      {
        time: 2.5,
        value: 0.6,
        yAxisId: "right",
        label: "First drip",
        color: "var(--chart-weight)",
        metric: "firstDrip",
      },
      {
        time: 16.3,
        value: 9.3,
        yAxisId: "left",
        label: "9.3 bar",
        color: "var(--chart-pressure)",
        metric: "peakPressure",
      },
    ],
    comparisonAnnotations: [
      {
        time: 0.8,
        value: 5,
        yAxisId: "right",
        label: "First drip",
        color: "var(--chart-weight)",
        metric: "firstDrip",
      },
      {
        time: 12,
        value: 8.1,
        yAxisId: "left",
        label: "8.1 bar",
        color: "var(--chart-pressure)",
        metric: "peakPressure",
      },
    ],
  },
};

/** Fully interactive: click "Compare previous" to overlay shot 32, click "x" to dismiss */
export const Interactive: Story = {
  render: () => {
    const [showComparison, setShowComparison] = useState(false);
    const [loading, setLoading] = useState(false);
    const data = showComparison
      ? toChartData(londiniumShot33, londiniumShot32)
      : toChartData(londiniumShot33);
    const handleCompare = () => {
      setLoading(true);
      setTimeout(() => {
        setShowComparison(true);
        setLoading(false);
      }, 1000);
    };
    return (
      <ShotGraph
        data={data}
        primaryMeta={extractMeta(londiniumShot33)}
        comparisonMeta={
          showComparison ? extractMeta(londiniumShot32) : undefined
        }
        annotations={extractAnnotations(londiniumShot33)}
        comparisonAnnotations={
          showComparison ? extractAnnotations(londiniumShot32) : undefined
        }
        onRequestCompare={showComparison ? undefined : handleCompare}
        onDismissCompare={
          showComparison ? () => setShowComparison(false) : undefined
        }
        compareLoading={loading}
      />
    );
  },
};

/** The plot's SVG surface, which `accessibilityLayer` makes focusable. */
async function plotSurface(canvasElement: HTMLElement): Promise<SVGSVGElement> {
  return waitFor(() => {
    const surface = canvasElement.querySelector<SVGSVGElement>(
      "svg.recharts-surface",
    );
    if (!surface) throw new Error("The chart has not drawn its surface yet");
    return surface;
  });
}

/** The chart's long description, as a screen reader is given it. */
function chartDescription(canvasElement: HTMLElement): string {
  const chart = within(canvasElement).getByRole("group", {
    name: /^Espresso shot graph/,
  });
  const id = chart.getAttribute("aria-describedby") ?? "";
  return canvasElement.ownerDocument.getElementById(id)?.textContent ?? "";
}

/**
 * The plot is a keyboard control. Focus it, and the arrow keys move the
 * tooltip along the shot. The tooltip is only drawn, so the reading also goes
 * to a live region, and a screen reader hears each step. The plot has its own
 * name, and its description says what the keys do.
 */
export const KeyboardReadout: Story = {
  args: {
    annotations: extractAnnotations(londiniumShot33),
    data: toChartData(londiniumShot33),
    primaryMeta: extractMeta(londiniumShot33),
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const surface = await plotSurface(canvasElement);
    await expect(surface).toHaveAttribute("role", "application");
    await expect(surface).toHaveAccessibleName("Shot readings");
    await expect(surface).toHaveAccessibleDescription(/arrow keys/);

    const readout = canvas.getByRole("status");
    await expect(readout).toBeEmptyDOMElement();

    // Recharts puts the legend before the plot in the page, so Tab reaches
    // the plot after the five legend buttons. Focus it as Tab would.
    surface.focus();
    await expect(surface).toHaveFocus();
    await waitFor(() =>
      expect(readout).toHaveTextContent(
        "At 0.2 seconds: Pressure 0.4 bar; Flow 0.0 ml/s; Weight Flow 0.0 g/s; Weight 0.2 g.",
      ),
    );

    await userEvent.keyboard("{ArrowRight}");
    await waitFor(() =>
      expect(readout).toHaveTextContent(/^At 0\.3 seconds: .*Flow 4\.4 ml\/s/),
    );

    // Leaving the plot empties the region, so coming back does not repeat an
    // old reading.
    await userEvent.tab();
    await expect(surface).not.toHaveFocus();
    await expect(readout).toBeEmptyDOMElement();
  },
};

/**
 * A pointer over the chart moves the same tooltip. The live region stays
 * empty: it speaks only for the keyboard, and a pointer would fill it on every
 * sample it crossed.
 */
export const PointerLeavesReadoutEmpty: Story = {
  args: KeyboardReadout.args,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const surface = await plotSurface(canvasElement);
    const wrapper = surface.closest(".recharts-wrapper");
    if (!wrapper) throw new Error("The chart has no recharts wrapper");
    const box = wrapper.getBoundingClientRect();

    fireEvent.mouseMove(wrapper, {
      clientX: box.left + box.width / 2,
      clientY: box.top + box.height / 2,
    });
    await waitFor(() =>
      expect(
        canvasElement.querySelector(".recharts-tooltip-wrapper"),
      ).toHaveTextContent(/bar/),
    );
    await settle();
    await expect(canvas.getByRole("status")).toBeEmptyDOMElement();
  },
};

/**
 * Every text a live region holds from now on, even for one render. Call the
 * returned function to stop and read the list. A check after each step would
 * miss a reading that the next render took out again, and a screen reader
 * may still have spoken it.
 */
function recordSpoken(region: HTMLElement): () => string[] {
  const spoken: string[] = [];
  // React puts new text in as a node, and changes text it already put in. A
  // change keeps the text it replaced, so a text that one render put in and
  // the next changed is still read here.
  const read = (records: MutationRecord[]) => {
    for (const record of records) {
      if (record.oldValue) spoken.push(record.oldValue);
      for (const node of record.addedNodes) {
        if (node.textContent) spoken.push(node.textContent);
      }
    }
  };
  const observer = new MutationObserver(read);
  observer.observe(region, {
    characterData: true,
    characterDataOldValue: true,
    childList: true,
    subtree: true,
  });
  return () => {
    read(observer.takeRecords());
    observer.disconnect();
    if (region.textContent) spoken.push(region.textContent);
    return [...new Set(spoken)];
  };
}

/**
 * A click focuses the plot too, because `accessibilityLayer` makes it
 * focusable. Focus is therefore not proof of keyboard use.
 *
 * - After the click, the pointer moves the tooltip across three readings, and
 *   the live region says none of them.
 * - The window loses focus and gets it back, and the plot takes focus again.
 *   Only the Alt of Alt+Tab was pressed, so the region still says nothing.
 * - An arrow key hands the readout back to the keyboard, and the next pointer
 *   move takes it away again.
 * - Tab from the plot moves no tooltip, so the region says nothing as focus
 *   leaves. Shift+Tab brings focus back by key, so the region speaks again.
 */
export const ClickedPlotLeavesReadoutEmpty: Story = {
  args: KeyboardReadout.args,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const surface = await plotSurface(canvasElement);
    const readout = canvas.getByRole("status");
    const tooltip = () =>
      canvasElement.querySelector(".recharts-tooltip-wrapper")?.textContent ??
      "";

    let spoken = recordSpoken(readout);
    await userEvent.click(surface);
    await expect(surface).toHaveFocus();
    await settle();
    await expect(readout).toBeEmptyDOMElement();

    const box = surface.getBoundingClientRect();
    const pointAt = (fraction: number) =>
      userEvent.pointer({
        coords: {
          clientX: box.left + box.width * fraction,
          clientY: box.top + box.height / 2,
        },
        target: surface,
      });
    const shown = new Set<string>();
    for (const fraction of [0.25, 0.5, 0.75]) {
      await pointAt(fraction);
      await waitFor(() => {
        expect(tooltip()).toMatch(/bar/);
        expect([...shown]).not.toContain(tooltip());
      });
      shown.add(tooltip());
      await settle();
      await expect(readout).toBeEmptyDOMElement();
    }
    await expect(surface).toHaveFocus();

    // The user switches to another window with Alt+Tab and comes back. The
    // page sees the Alt keydown before the window loses focus. The plot loses
    // focus and takes it again, with no other key pressed in between.
    fireEvent.keyDown(surface, { key: "Alt" });
    fireEvent.focusOut(surface);
    fireEvent.focusIn(surface);
    await settle();
    await expect(spoken()).toEqual([]);

    await userEvent.keyboard("{ArrowRight}");
    await waitFor(() =>
      expect(readout).toHaveTextContent(/^At [\d.]+ seconds: /),
    );

    await pointAt(0.4);
    await waitFor(() => expect(readout).toBeEmptyDOMElement());
    await pointAt(0.6);
    await settle();
    await expect(readout).toBeEmptyDOMElement();

    spoken = recordSpoken(readout);
    await userEvent.tab();
    await expect(surface).not.toHaveFocus();
    await settle();
    await expect(spoken()).toEqual([]);

    // A click came before, but a key brings focus back, so the region speaks.
    await userEvent.tab({ shift: true });
    await expect(surface).toHaveFocus();
    await waitFor(() =>
      expect(readout).toHaveTextContent(/^At [\d.]+ seconds: /),
    );
  },
};

/**
 * The description names the markers the chart draws, each with its time, and
 * no others. Hide pressure and weight, and both markers leave the plot and
 * the description together.
 */
export const DescriptionFollowsMarkers: Story = {
  args: KeyboardReadout.args,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await plotSurface(canvasElement);
    await expect(
      canvasElement.querySelectorAll(".recharts-reference-dot"),
    ).toHaveLength(2);
    await expect(chartDescription(canvasElement)).toContain(
      "Marked points: First drip at 6.7 seconds and peak pressure 9.3 bar at 16.3 seconds.",
    );

    await userEvent.click(canvas.getByRole("button", { name: "Pressure" }));
    await userEvent.click(canvas.getByRole("button", { name: "Weight" }));
    await expect(
      canvasElement.querySelectorAll(".recharts-reference-dot"),
    ).toHaveLength(0);
    await expect(chartDescription(canvasElement)).not.toContain(
      "Marked points",
    );
    await expect(chartDescription(canvasElement)).toContain(
      "Pressure, Weight and Temperature are currently hidden.",
    );
  },
};

/** Pause long enough for a late update to reach the screen, if it would. */
function settle(ms = 100): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Renders the story inside the same shell `ShotGraphApp.tsx` uses in the MCP app,
 * so mobile previews reflect what ships to hosts.
 */
function MobileCardShell({ children }: { children: React.ReactNode }) {
  return <AppShell mode="mobile">{children}</AppShell>;
}

/**
 * The Claude iOS card: 360 px wide. Every legend entry fits inside the chart
 * and is a full-size touch target.
 */
export const MobileSingle: Story = {
  args: {
    data: toChartData(londiniumShot33),
    primaryMeta: extractMeta(londiniumShot33),
    annotations: extractAnnotations(londiniumShot33),
    mode: "mobile",
  },
  globals: {
    viewport: { value: "claudeIosCard" },
  },
  // layout: fullscreen removes Storybook's outer padding so the preview
  // matches what actually ships: the card sits directly against the
  // iframe edge, with only our 2px outer margin.
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <MobileCardShell>
        <Story />
      </MobileCardShell>
    ),
  ],
  play: async ({ canvasElement }) => {
    // The story asks for the viewport; this shows the test frame got it.
    await expect(window.innerWidth).toBe(360);
    const entries = await expectLegendInsideChart(
      canvasElement,
      TOUCH_TARGET_PX,
    );
    await expect(entries).toHaveLength(5);
  },
};

/**
 * The mobile chart does not draw "First drip", so its description does not
 * name it. Each shot keeps its pressure peak.
 */
export const MobileMarkers: Story = {
  ...MobileSingle,
  args: {
    ...MobileSingle.args,
    comparisonAnnotations: extractAnnotations(londiniumShot32),
    comparisonMeta: extractMeta(londiniumShot32),
    data: toChartData(londiniumShot33, londiniumShot32),
  },
  play: async ({ canvasElement }) => {
    await plotSurface(canvasElement);
    await expect(
      canvasElement.querySelectorAll(".recharts-reference-dot"),
    ).toHaveLength(2);
    const description = chartDescription(canvasElement);
    await expect(description).toContain(
      "Marked points: peak pressure 9.3 bar at 16.3 seconds.",
    );
    await expect(description).toContain(
      "Marked on the compared shot: peak pressure 9.3 bar at 16.2 seconds.",
    );
    await expect(description).not.toContain("First drip");
  },
};

/** The comparison on the Claude iOS card, with its dismiss button. */
export const MobileComparison: Story = {
  args: {
    data: toChartData(londiniumShot33, londiniumShot32),
    primaryMeta: extractMeta(londiniumShot33),
    comparisonMeta: extractMeta(londiniumShot32),
    annotations: extractAnnotations(londiniumShot33),
    comparisonAnnotations: extractAnnotations(londiniumShot32),
    mode: "mobile",
    onDismissCompare: fn(),
  },
  globals: {
    viewport: { value: "claudeIosCard" },
  },
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <MobileCardShell>
        <Story />
      </MobileCardShell>
    ),
  ],
  play: async ({ canvasElement }) => {
    await expect(window.innerWidth).toBe(360);
    await expectLegendInsideChart(canvasElement, TOUCH_TARGET_PX);

    const dismiss = within(canvasElement)
      .getByRole("button", { name: "Dismiss comparison" })
      .getBoundingClientRect();
    await expect(dismiss.width).toBeGreaterThanOrEqual(TOUCH_TARGET_PX);
    await expect(dismiss.height).toBeGreaterThanOrEqual(TOUCH_TARGET_PX);
  },
};

/**
 * A comparison at 640 px, the narrowest window that gets the desktop layout:
 * `detectMobile` picks mobile only below `MOBILE_BREAKPOINT_PX`. Its legend
 * has ten entries. Before the legend was pinned to the chart's width, the
 * comparison row ran past both edges of the chart, and the clip cut off part
 * of its first and last entries.
 */
export const NarrowDesktopComparison: Story = {
  args: {
    data: toChartData(londiniumShot33, londiniumShot32),
    primaryMeta: extractMeta(londiniumShot33),
    comparisonMeta: extractMeta(londiniumShot32),
    annotations: extractAnnotations(londiniumShot33),
    comparisonAnnotations: extractAnnotations(londiniumShot32),
    onDismissCompare: fn(),
  },
  globals: {
    viewport: { value: "narrowDesktop" },
  },
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <AppShell mode="desktop">
        <Story />
      </AppShell>
    ),
  ],
  play: async ({ canvasElement }) => {
    // If the breakpoint moves, move the `narrowDesktop` viewport with it.
    await expect(window.innerWidth).toBe(MOBILE_BREAKPOINT_PX);
    const entries = await expectLegendInsideChart(canvasElement);
    await expect(entries).toHaveLength(10);
  },
};

/**
 * The composition that actually ships: the shared shell, its toolbar of host
 * capabilities, and the chart inside it.
 */
export const InAppShell: Story = {
  parameters: { layout: "fullscreen" },
  render: () => (
    <AppShell
      actions={
        <>
          <ToolbarButton label="Export CSV" onClick={fn()}>
            <DownloadIcon />
          </ToolbarButton>
          <ToolbarButton
            label="Enter fullscreen"
            onClick={fn()}
            pressed={false}
          >
            <ExpandIcon />
          </ToolbarButton>
        </>
      }
      mode="desktop"
    >
      <ShotGraph
        annotations={extractAnnotations(londiniumShot33)}
        data={toChartData(londiniumShot33)}
        primaryMeta={extractMeta(londiniumShot33)}
      />
    </AppShell>
  ),
};

/**
 * The same composition in fullscreen, at a 1280×720 window, with the toolbar
 * `ShotGraphApp.tsx` shows there.
 *
 * The chart shrinks to the height the toolbar and the header leave, so the
 * time axis and the legend, the only series toggles, stay on screen. Sized
 * from its width alone, the chart put the legend 73 px below the fold.
 */
export const InAppShellFullscreen: Story = {
  globals: { viewport: { value: "desktop720" } },
  parameters: { layout: "fullscreen" },
  render: () => (
    <AppShell
      actions={
        <>
          <ToolbarButton
            label="Show pressure against flow"
            onClick={fn()}
            pressed={false}
          >
            <PressureFlowIcon />
          </ToolbarButton>
          <ToolbarButton label="Export CSV" onClick={fn()}>
            <DownloadIcon />
          </ToolbarButton>
          <ToolbarButton label="Exit fullscreen" onClick={fn()} pressed>
            <CollapseIcon />
          </ToolbarButton>
        </>
      }
      displayMode="fullscreen"
      mode="desktop"
    >
      <ShotGraph
        annotations={extractAnnotations(londiniumShot33)}
        data={toChartData(londiniumShot33)}
        onRequestCompare={fn()}
        phases={derivePhaseRegions(londiniumShot33)}
        primaryMeta={extractMeta(londiniumShot33)}
      />
    </AppShell>
  ),
  play: async ({ canvasElement }) => {
    // The story asks for the viewport; this shows the test frame got it.
    await expect([window.innerWidth, window.innerHeight]).toEqual([1280, 720]);

    const canvas = within(canvasElement);
    const temperature = await canvas.findByRole("button", {
      name: "Temperature",
    });
    await expect(
      temperature.getBoundingClientRect().bottom,
    ).toBeLessThanOrEqual(window.innerHeight);
    await waitFor(() =>
      expect(
        rect(canvasElement, ".recharts-legend-wrapper").bottom,
      ).toBeLessThanOrEqual(window.innerHeight),
    );

    // It fits by using the room it has, not by falling to its 200 px floor.
    await expect(
      rect(canvasElement, "svg.recharts-surface").height,
    ).toBeGreaterThan(window.innerHeight / 2);
  },
};

/**
 * Toggling a legend entry reports the new hidden set upward — the signal the
 * app debounces into `updateModelContext` so the model knows what is plotted.
 */
export const ReportsVisibilityChanges: Story = {
  args: {
    annotations: extractAnnotations(londiniumShot33),
    data: toChartData(londiniumShot33),
    onVisibilityChange: fn(),
    primaryMeta: extractMeta(londiniumShot33),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByText("Pressure"));
    // Temperature is in the set because it starts hidden, not because the
    // click touched it.
    await expect(args.onVisibilityChange).toHaveBeenCalledWith(
      new Set(["temperature", "temperatureCmp", "pressure"]),
    );
  },
};

/**
 * The `hidden` prop, controlled by a parent across an unmount.
 *
 * Switching views unmounts this chart; uncontrolled, the hidden set resets to
 * the default while `ShotGraphApp`'s copy — the one `updateModelContext` reports —
 * keeps the user's choices, and the model's picture of the screen silently
 * diverges. The remount below is what a view switch does.
 */
export const ControlledVisibility: Story = {
  render: function ControlledVisibilityStory() {
    const [hidden, setHidden] = useState<ReadonlySet<string>>(
      DEFAULT_HIDDEN_SERIES,
    );
    const [mounted, setMounted] = useState(true);
    return (
      <div>
        <button onClick={() => setMounted((m) => !m)} type="button">
          Toggle mount
        </button>
        {mounted && (
          <ShotGraph
            annotations={extractAnnotations(londiniumShot33)}
            data={toChartData(londiniumShot33)}
            hidden={hidden}
            onVisibilityChange={setHidden}
            primaryMeta={extractMeta(londiniumShot33)}
          />
        )}
      </div>
    );
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const temperatureDash = "5 2 1 2";

    // Temperature starts hidden; showing it is a change the parent now owns.
    await expect(renderedDashes(canvasElement)).not.toContain(temperatureDash);
    await userEvent.click(await canvas.findByText("Temperature"));
    await expect(renderedDashes(canvasElement)).toContain(temperatureDash);

    // Unmount and remount, which is exactly what switching views does.
    const remount = await canvas.findByRole("button", { name: "Toggle mount" });
    await userEvent.click(remount);
    await expect(
      canvasElement.querySelectorAll(".recharts-line-curve"),
    ).toHaveLength(0);
    await userEvent.click(remount);

    // The parent's set survived, so the chart comes back as the user left it.
    await expect(renderedDashes(canvasElement)).toContain(temperatureDash);
  },
};
