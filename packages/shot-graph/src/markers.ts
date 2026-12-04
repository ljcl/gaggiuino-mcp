import { comparisonKey, type MetricKey } from "./constants";
import { type Annotation } from "./types";

/** The markers the time chart draws: the shot's own, and the overlaid shot's. */
export interface DrawnMarkers {
  primary: readonly Annotation[];
  comparison: readonly Annotation[];
}

/**
 * The series a marker sits on. A marker on the right axis marks the weight
 * curve, and a marker on the left axis marks the pressure curve.
 */
function markerSeries(marker: Annotation, isComparison: boolean): string {
  const metric: MetricKey =
    marker.yAxisId === "right" ? "shotWeight" : "pressure";
  return isComparison ? comparisonKey(metric) : metric;
}

/**
 * The markers the chart draws. `ShotGraph` renders these lists, and
 * `describeChart` names them. One rule feeds both, so the description cannot
 * name a marker that is not on screen.
 *
 * - A marker goes with its series. Hide the series, and its marker goes too.
 * - On mobile, "First drip" is not drawn. Near the bottom of the right axis it
 *   collides with the x-axis ticks and the comparison label, and peak pressure
 *   is the more useful marker at a glance.
 * - The caller passes `comparisonAnnotations` only while a shot is overlaid.
 */
export function drawnMarkers({
  annotations,
  comparisonAnnotations,
  hidden,
  mode,
}: {
  annotations?: readonly Annotation[];
  comparisonAnnotations?: readonly Annotation[];
  hidden: ReadonlySet<string>;
  mode: "mobile" | "desktop";
}): DrawnMarkers {
  const drawn = (
    markers: readonly Annotation[] | undefined,
    isComparison: boolean,
  ) =>
    (markers ?? []).filter(
      (marker) =>
        !hidden.has(markerSeries(marker, isComparison)) &&
        !(mode === "mobile" && marker.metric === "firstDrip"),
    );
  return {
    comparison: drawn(comparisonAnnotations, true),
    primary: drawn(annotations, false),
  };
}
