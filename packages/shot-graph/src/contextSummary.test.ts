import { describe, expect, it } from "vitest";
import { collapseShot, londiniumShot33 } from "./__fixtures__/chart-data";
import {
  buildRenderFailureSummary,
  buildShotContextSummary,
} from "./contextSummary";
import { extractAnnotations, extractCollapses, extractMeta } from "./normalize";
import { type Annotation, type ShotMeta } from "./types";

const primary: ShotMeta = {
  duration: 32.4,
  id: "33",
  profileName: "Londinium",
  weight: 36.2,
};

const comparison: ShotMeta = {
  duration: 30.1,
  id: "32",
  profileName: "Londinium",
  weight: 34.8,
};

const annotations: Annotation[] = [
  {
    color: "",
    label: "First drip",
    metric: "firstDrip",
    time: 7.1,
    value: 0.6,
    yAxisId: "right",
  },
  {
    color: "",
    label: "9.3 bar",
    metric: "peakPressure",
    time: 16.3,
    value: 9.3,
    yAxisId: "left",
  },
];

const NONE_HIDDEN: ReadonlySet<string> = new Set();

describe("buildShotContextSummary", () => {
  it("names the shot and its key metrics", () => {
    const summary = buildShotContextSummary({
      annotations,
      hidden: NONE_HIDDEN,
      primary,
    });
    expect(summary).toContain("Shot #33 (Londinium): 36.2g in 32.4s");
    expect(summary).toContain("peak pressure 9.3 bar");
    expect(summary).toContain("first drip at 7.1s");
  });

  it("describes a real capture in real units", () => {
    // The whole path from the wire, so a conversion that drifts shows up in
    // the sentence the model reads.
    const summary = buildShotContextSummary({
      annotations: extractAnnotations(londiniumShot33),
      hidden: NONE_HIDDEN,
      primary: extractMeta(londiniumShot33),
    });
    expect(summary).toContain(
      "Shot #33 (Londinium): 37.6g in 29.2s, peak pressure 9.3 bar, first drip at 6.7s",
    );
  });

  it("omits metrics the shot has no annotation for", () => {
    const summary = buildShotContextSummary({
      annotations: [],
      hidden: NONE_HIDDEN,
      primary,
    });
    expect(summary).not.toContain("peak pressure");
    expect(summary).not.toContain("first drip");
  });

  it("does not mention a comparison when there is none", () => {
    const summary = buildShotContextSummary({
      annotations,
      hidden: NONE_HIDDEN,
      primary,
    });
    expect(summary).not.toContain("Overlaid");
  });

  it("describes an overlaid comparison shot", () => {
    const summary = buildShotContextSummary({
      annotations,
      comparison,
      comparisonAnnotations: [],
      hidden: NONE_HIDDEN,
      primary,
    });
    expect(summary).toContain("Overlaid for comparison — Shot #32 (Londinium)");
  });

  it("lists every series when nothing is hidden", () => {
    const summary = buildShotContextSummary({
      annotations,
      hidden: NONE_HIDDEN,
      primary,
    });
    expect(summary).toContain(
      "Series currently plotted: pressure, flow, weight flow, weight, temperature.",
    );
  });

  it("separates hidden series from plotted ones", () => {
    const summary = buildShotContextSummary({
      annotations,
      hidden: new Set(["pressure", "weightFlow"]),
      primary,
    });
    expect(summary).toContain(
      "Series currently plotted: flow, weight, temperature.",
    );
    expect(summary).toContain("Hidden by the user: pressure, weight flow.");
  });

  it("says so when every series is hidden", () => {
    const summary = buildShotContextSummary({
      annotations,
      hidden: new Set([
        "pressure",
        "pumpFlow",
        "shotWeight",
        "temperature",
        "weightFlow",
      ]),
      primary,
    });
    expect(summary).toContain("The user has hidden every series.");
    expect(summary).not.toContain("Hidden by the user");
  });

  it("names each shaded fall in the sentence the tool text uses", () => {
    // The model has read this sentence in the view_shot_graph text, so the
    // same words let it match the band on screen to the event.
    const summary = buildShotContextSummary({
      annotations: extractAnnotations(collapseShot),
      collapses: extractCollapses(collapseShot),
      hidden: NONE_HIDDEN,
      primary: extractMeta(collapseShot),
    });
    expect(summary).toContain(
      "Shaded on the chart for shot #44: pressure fell 3.0 bar in 0.7s from 11.1s while the target held at 9.0 bar.",
    );
  });

  it("says nothing about shading when no fall is drawn", () => {
    const summary = buildShotContextSummary({
      annotations,
      collapses: [],
      hidden: NONE_HIDDEN,
      primary,
    });
    expect(summary).not.toContain("Shaded");
  });
});

/**
 * The phase-plot branch. Its whole reason for existing is that the timeline's
 * sentences are wrong here: a model told "series currently plotted: pressure,
 * flow" while the user is looking at a plot where flow is the *axis* will answer
 * questions about a chart nobody is looking at.
 */
describe("buildShotContextSummary on the pressure-against-flow plot", () => {
  it("says which view is on screen", () => {
    const summary = buildShotContextSummary({
      annotations,
      hidden: new Set(),
      primary,
      view: "pressureFlow",
    });
    expect(summary).toContain("pressure-against-flow view");
    expect(summary).toContain("traced in time order");
  });

  it("offers no series list, because there is none to offer", () => {
    const summary = buildShotContextSummary({
      annotations,
      hidden: new Set(["temperature"]),
      primary,
      view: "pressureFlow",
    });
    expect(summary).not.toContain("Series currently plotted");
    expect(summary).not.toContain("Hidden by the user");
  });

  it("names no shaded fall, because this view draws no bands", () => {
    const summary = buildShotContextSummary({
      annotations,
      collapses: extractCollapses(collapseShot),
      hidden: new Set(),
      primary,
      view: "pressureFlow",
    });
    expect(summary).not.toContain("Shaded");
  });

  it("still reports the shot, and the comparison overlaid on it", () => {
    const summary = buildShotContextSummary({
      annotations,
      comparison,
      hidden: new Set(),
      primary,
      view: "pressureFlow",
    });
    expect(summary).toContain("Shot #33 (Londinium)");
    expect(summary).toContain("Overlaid for comparison");
  });

  // The default has to stay the timeline: the app opens there, and an omitted
  // argument must not silently re-describe the screen.
  it("defaults to the timeline when no view is given", () => {
    const summary = buildShotContextSummary({
      annotations,
      hidden: new Set(),
      primary,
    });
    expect(summary).toContain("Series currently plotted");
    expect(summary).not.toContain("pressure-against-flow");
  });
});

describe("buildRenderFailureSummary", () => {
  const summary = buildRenderFailureSummary(
    "33",
    "This view stopped with an error while drawing: x is not a function",
  );

  it("says no chart is on screen, for the shot the card was drawing", () => {
    expect(summary).toContain("it failed to draw");
    expect(summary).toContain("No chart for shot #33 is on screen.");
  });

  it("gives the error the card shows, word for word", () => {
    expect(summary).toContain(
      "The error reads: This view stopped with an error while drawing: x is not a function",
    );
  });

  // The chart's own summary lists what is plotted. None of it is true now.
  it("names no series and no shot figures", () => {
    expect(summary).not.toContain("Series currently plotted");
    expect(summary).not.toContain("Shot #33 (");
  });
});
