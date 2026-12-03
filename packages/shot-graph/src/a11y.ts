import { type PressureCollapse } from "./collapse";
import { METRICS } from "./constants";
import { type DrawnMarkers } from "./markers";
import {
  type Annotation,
  type ChartDataPoint,
  type PhaseRegion,
  type ShotMeta,
} from "./types";

/**
 * The chart's accessible name and description.
 *
 * A line chart is invisible to a screen reader: the SVG is a pile of paths
 * with no text. What a sighted user takes from this chart is the shape — where
 * pressure peaked, how long the shot ran, how it compares to the last one — so
 * that is what the description says, rather than reading coordinates aloud.
 *
 * Kept as a pure function so it is unit-testable without a browser, and so the
 * same sentences can be reused anywhere else the chart needs narrating.
 */

export interface ChartDescriptionInput {
  primary: ShotMeta;
  comparison?: ShotMeta;
  data: ChartDataPoint[];
  /**
   * The markers the chart draws, from `drawnMarkers`. Pass the lists the chart
   * renders, so the description names only what is on screen.
   */
  markers?: DrawnMarkers;
  /** Series keys the user has toggled off; they are named as hidden. */
  hidden?: ReadonlySet<string>;
  /** Profile phases, so the narration can say where the shot changed gear. */
  phases?: PhaseRegion[];
  /** The pressure falls the chart shades, so the narration names each band. */
  collapses?: readonly PressureCollapse[];
}

export interface ChartDescription {
  /** Short accessible name for the chart region. */
  title: string;
  /** The longer narration, referenced by aria-describedby. */
  desc: string;
}

function round(value: number, places = 1): string {
  return value.toFixed(places).replace(/\.0$/, "");
}

/** Highest value a series reaches, with the time it got there. */
function peakOf(
  data: ChartDataPoint[],
  key: keyof ChartDataPoint,
): { value: number; time: number } | null {
  let best: { value: number; time: number } | null = null;
  for (const point of data) {
    const value = point[key];
    if (typeof value !== "number") continue;
    if (!best || value > best.value) best = { time: point.time, value };
  }
  return best;
}

/** "a, b and c" — an Oxford-comma-free list, read aloud rather than scanned. */
function joinPhrase(parts: string[]): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/**
 * What a marker marks, said before its label. On screen, the peak-pressure
 * label is the value alone ("9.3 bar"), and its place on the pressure curve
 * says what it is. A screen reader gets no place, so the narration names it.
 * A label that already says what it marks, such as "First drip", needs no
 * name.
 */
const MARKER_NAMES: Readonly<Record<string, string>> = {
  peakPressure: "peak pressure",
};

/** Each marker with the time it marks, as one list read aloud. */
function describeMarkers(markers: readonly Annotation[]): string {
  return joinPhrase(
    markers.map((marker) => {
      const name = MARKER_NAMES[marker.metric];
      const phrase = name ? `${name} ${marker.label}` : marker.label;
      return `${phrase} at ${round(marker.time)} seconds`;
    }),
  );
}

/** How the overlaid shot differs from this one, in one sentence. */
function comparisonSentence(primary: ShotMeta, comparison: ShotMeta): string {
  const delta = primary.weight - comparison.weight;
  const timeDelta = primary.duration - comparison.duration;
  return (
    `Compared with ${comparison.profileName} (${round(comparison.weight)} grams in ` +
    `${round(comparison.duration)} seconds): ${describeDelta(delta, "grams")} and ` +
    `${describeDelta(timeDelta, "seconds")}.`
  );
}

export function describeChart({
  collapses,
  comparison,
  data,
  hidden,
  markers,
  phases,
  primary,
}: ChartDescriptionInput): ChartDescription {
  const title = comparison
    ? `Espresso shot graph: ${primary.profileName} compared with ${comparison.profileName}`
    : `Espresso shot graph: ${primary.profileName}`;

  const sentences: string[] = [];

  const visible = METRICS.filter((m) => !hidden?.has(m.key));
  const hiddenMetrics = METRICS.filter((m) => hidden?.has(m.key));

  // Named from what is plotted rather than from a fixed list: temperature is
  // off until asked for, and a sentence that promised it either way would be
  // wrong half the time.
  const plotted = joinPhrase(visible.map((m) => m.label.toLowerCase()));
  sentences.push(
    `Line chart of ${plotted || "no series"} over ` +
      `${round(primary.duration)} seconds of a ${primary.profileName} shot ` +
      `yielding ${round(primary.weight)} grams.`,
  );

  if (phases && phases.length > 0) {
    sentences.push(
      `Profile phases: ${phases
        .map(
          (p) =>
            `${p.label.toLowerCase()} from ${round(p.start, 0)} to ${round(p.end, 0)} seconds`,
        )
        .join("; ")}.`,
    );
  }

  if (collapses && collapses.length > 0) {
    sentences.push(
      `Shaded ${collapses.length === 1 ? "band" : "bands"} where pressure ` +
        `fell while its target held: ${collapses
          .map(
            (c) =>
              `${round(c.dropBar)} bar from ${round(c.startSec)} to ` +
              `${round(c.endSec)} seconds, against ${round(c.targetBar)} bar`,
          )
          .join("; ")}.`,
    );
  }

  const peaks = visible
    .map((metric) => {
      const peak = peakOf(data, metric.key);
      return peak
        ? `${metric.label.toLowerCase()} ${round(peak.value)} ${metric.unit} ` +
            `at ${round(peak.time, 0)} seconds`
        : null;
    })
    .filter((s): s is string => s !== null);
  if (peaks.length > 0) sentences.push(`Peak values: ${peaks.join("; ")}.`);

  // Only the markers on screen, each with its time. The chart names a marker
  // in SVG text, which a screen reader gets nothing from, and it places the
  // marker at a time, which the label alone does not say.
  if (markers && markers.primary.length > 0) {
    sentences.push(`Marked points: ${describeMarkers(markers.primary)}.`);
  }

  if (comparison) {
    sentences.push(comparisonSentence(primary, comparison));
    if (markers && markers.comparison.length > 0) {
      sentences.push(
        `Marked on the compared shot: ${describeMarkers(markers.comparison)}.`,
      );
    }
  }

  if (hiddenMetrics.length > 0) {
    sentences.push(
      `${joinPhrase(hiddenMetrics.map((m) => m.label))} ` +
        `${hiddenMetrics.length === 1 ? "is" : "are"} currently hidden.`,
    );
  }

  return { desc: sentences.join(" "), title };
}

function describeDelta(delta: number, unit: string): string {
  if (Math.abs(delta) < 0.05) return `the same ${unit}`;
  return `${round(Math.abs(delta))} ${unit} ${delta > 0 ? "more" : "less"}`;
}

/**
 * What the app announces when a shot is overlaid. A sighted user sees the
 * overlay and the header change. A screen reader user hears this, from a
 * polite live region, after the focus move to "Dismiss comparison".
 */
export function describeComparisonShown(
  primary: ShotMeta,
  comparison: ShotMeta,
): string {
  return (
    `Shot #${comparison.id} is overlaid for comparison. ` +
    comparisonSentence(primary, comparison)
  );
}

/** One row of the chart's readout: a metric, and its readings at one time. */
export interface ReadingRow {
  label: string;
  unit: string;
  /** This shot's reading. Absent when the shot had no sample here. */
  value?: string;
  /** The overlaid shot's reading, when a shot is overlaid and has one. */
  comparison?: string;
}

/**
 * The tooltip's reading as one sentence, for the chart's live region.
 *
 * The arrow keys move the tooltip, and the tooltip is only drawn. Without this
 * sentence, a screen reader user steps through the shot and hears nothing.
 * The time is said in seconds, because "00:12" read aloud is digits and a
 * colon.
 */
export function describeReading(
  time: number,
  rows: readonly ReadingRow[],
): string {
  const parts = rows.map((row) => {
    const reading =
      row.value === undefined ? "no reading" : `${row.value} ${row.unit}`;
    return row.comparison === undefined
      ? `${row.label} ${reading}`
      : `${row.label} ${reading}, compared shot ${row.comparison} ${row.unit}`;
  });
  return `At ${round(time)} seconds: ${parts.join("; ")}.`;
}

/**
 * The pressure-against-flow plot's accessible name and description.
 *
 * Separate from `describeChart` rather than a flag on it, because almost every
 * sentence that function produces is time-domain — "over N seconds", "at N
 * seconds", phases "from X to Y seconds". Reusing it here would narrate a plot
 * that has no time axis in terms of one, confidently and wrongly, and the shared
 * parts (a peak, a weight) are two lines rather than a saving.
 *
 * What a sighted viewer takes from this plot is the *shape of the path*, so that
 * is what this describes: where it starts, where it ends, how far right it
 * reaches, and where pressure peaks along the way. It reports the path and stops
 * there; naming a cause is the reader's job, and a wrong one is worse than none.
 *
 * Deliberately **not** a claim about the loop doubling back. That is the reading
 * a sighted viewer is most likely to draw from the shape, and it is not one this
 * function measures — a "the trace doubles back" sentence would need a threshold
 * on what counts, which is the kind of unearned judgement `./collapse` exists
 * to keep out of this codebase: report what was measured, never what it means.
 */
export function describePressureFlowPlot({
  comparison,
  data,
  primary,
}: {
  primary: ShotMeta;
  comparison?: ShotMeta;
  data: ChartDataPoint[];
}): ChartDescription {
  const title = comparison
    ? `Espresso pressure against flow: ${primary.profileName} compared with ${comparison.profileName}`
    : `Espresso pressure against flow: ${primary.profileName}`;

  const sentences: string[] = [
    "Parametric plot of group pressure in bar against pump flow in millilitres " +
      `per second, traced in time order over a ${primary.profileName} shot ` +
      `yielding ${round(primary.weight)} grams in ${round(primary.duration)} seconds.`,
  ];

  /*
   * Narrated from the samples that are actually *on* the plot, which is not the
   * same set the caller passes: a sample carrying a pressure but no flow has no
   * horizontal position, so it breaks the drawn path rather than appearing on
   * it. Reading endpoints straight off `data` would report a coordinate the
   * picture does not contain — or, with the obvious `?? 0` guard, invent a
   * reading of zero and present it as measured.
   */
  const plotted = data.flatMap((point) =>
    typeof point.pressure === "number" && typeof point.pumpFlow === "number"
      ? [{ flow: point.pumpFlow, pressure: point.pressure }]
      : [],
  );

  const [first] = plotted;
  const last = plotted.at(-1);
  if (!first || !last) {
    sentences.push("No sample carries both a pressure and a flow reading.");
    return { desc: sentences.join(" "), title };
  }

  const maxFlow = Math.max(...plotted.map((point) => point.flow));
  const peak = plotted.reduce((best, point) =>
    point.pressure > best.pressure ? point : best,
  );

  sentences.push(
    `The trace starts at the marked point, ${round(first.flow)} millilitres per ` +
      `second at ${round(first.pressure)} bar, and ends at ${round(last.flow)} ` +
      `millilitres per second at ${round(last.pressure)} bar. Its maximum flow ` +
      `is ${round(maxFlow)} millilitres per second.`,
  );

  sentences.push(
    `Pressure peaks at ${round(peak.pressure)} bar. ` +
      "On this plot the horizontal position of that peak is the flow the pump " +
      `was delivering when it happened — ${round(peak.flow)} millilitres per ` +
      "second — not a time.",
  );

  if (plotted.length < data.length) {
    const missing = data.length - plotted.length;
    sentences.push(
      `${missing} sample${missing === 1 ? "" : "s"} recorded only one of the two ` +
        "readings and cannot be placed, so the trace is drawn with a break there.",
    );
  }

  if (comparison) {
    sentences.push(
      `A second trace overlays ${comparison.profileName} ` +
        `(${round(comparison.weight)} grams in ${round(comparison.duration)} seconds) ` +
        "in the same colour with a dashed stroke and a hollow start marker.",
    );
  }

  return { desc: sentences.join(" "), title };
}
