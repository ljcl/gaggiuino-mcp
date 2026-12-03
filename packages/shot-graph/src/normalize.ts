/**
 * A raw shot in real units, for the chart, its header and its annotations.
 *
 * Every conversion goes through `normalizeValue` from `./scaling`, the function
 * the server uses too. This module divides nothing by itself.
 */
import { detectPressureCollapses, type PressureCollapse } from "./collapse";
import { findFirstDrip } from "./firstDrip";
import { phaseStartIndexes } from "./phases";
import { normalizeValue, type ScaledField } from "./scaling";
import {
  type Annotation,
  type ChartDataPoint,
  type ShotData,
  type ShotDatapoints,
  type ShotMeta,
} from "./types";

/**
 * A series the chart reads. Only a field the machine scales can be one, so a
 * series cannot reach the chart in raw tenths.
 */
type ChartedField = ScaledField & keyof ChartDataPoint;

/**
 * One sample of a series, in real units. A hole in the series stays
 * `undefined`, so the chart leaves a gap rather than plotting zero.
 */
function seriesAt(
  dp: ShotDatapoints,
  field: ChartedField,
  i: number,
): number | undefined {
  const v = dp[field]?.[i];
  return v !== undefined ? normalizeValue(v, field) : undefined;
}

export function extractMeta(shot: ShotData): ShotMeta {
  const weights = shot.datapoints.shotWeight ?? [];
  const last = weights.at(-1);
  return {
    id: shot.id,
    profileName: shot.profile.name ?? "Unknown",
    duration: normalizeValue(shot.duration, "duration"),
    weight: last !== undefined ? normalizeValue(last, "shotWeight") : 0,
  };
}

function extractSeries(
  dp: ShotDatapoints,
  i: number,
): Pick<
  ChartDataPoint,
  | "pressure"
  | "targetPressure"
  | "pumpFlow"
  | "targetPumpFlow"
  | "weightFlow"
  | "shotWeight"
  | "temperature"
> {
  return {
    pressure: seriesAt(dp, "pressure", i),
    targetPressure: seriesAt(dp, "targetPressure", i),
    pumpFlow: seriesAt(dp, "pumpFlow", i),
    targetPumpFlow: seriesAt(dp, "targetPumpFlow", i),
    weightFlow: seriesAt(dp, "weightFlow", i),
    shotWeight: seriesAt(dp, "shotWeight", i),
    temperature: seriesAt(dp, "temperature", i),
  };
}

export function toChartData(
  primary: ShotData,
  comparison?: ShotData,
): ChartDataPoint[] {
  const dp = primary.datapoints;
  const times = dp.timeInShot ?? [];

  const points: Map<number, ChartDataPoint> = new Map();
  for (let i = 0; i < times.length; i++) {
    const raw = times[i];
    if (raw === undefined) continue;
    const time = normalizeValue(raw, "timeInShot");
    points.set(time, { time, ...extractSeries(dp, i) });
  }

  if (comparison) {
    const cdp = comparison.datapoints;
    const ctimes = cdp.timeInShot ?? [];
    for (let i = 0; i < ctimes.length; i++) {
      const raw = ctimes[i];
      if (raw === undefined) continue;
      const time = normalizeValue(raw, "timeInShot");
      const existing = points.get(time) ?? { time };
      existing.pressureCmp = seriesAt(cdp, "pressure", i);
      existing.targetPressureCmp = seriesAt(cdp, "targetPressure", i);
      existing.pumpFlowCmp = seriesAt(cdp, "pumpFlow", i);
      existing.targetPumpFlowCmp = seriesAt(cdp, "targetPumpFlow", i);
      existing.weightFlowCmp = seriesAt(cdp, "weightFlow", i);
      existing.shotWeightCmp = seriesAt(cdp, "shotWeight", i);
      existing.temperatureCmp = seriesAt(cdp, "temperature", i);
      points.set(time, existing);
    }
  }

  return Array.from(points.values()).sort((a, b) => a.time - b.time);
}

export function extractAnnotations(shot: ShotData): Annotation[] {
  const annotations: Annotation[] = [];
  const { pressure, timeInShot } = shot.datapoints;

  // First drip: the rule `get_shot_data` reports too, from `./firstDrip`.
  const drip = findFirstDrip(shot.datapoints);
  if (drip) {
    annotations.push({
      time: drip.timeSec,
      value: drip.weightG,
      yAxisId: "right",
      label: "First drip",
      color: "var(--chart-weight)",
      metric: "firstDrip",
    });
  }

  // Peak pressure: index of max pressure value
  if (pressure?.length && timeInShot) {
    let maxVal = -1;
    // -1, not 0: a series of nothing but holes has no maximum, and seeding at
    // 0 would annotate the first timestamp with the sentinel — a "-0.1 bar"
    // dot on a chart reporting no pressure.
    let maxIdx = -1;
    for (let i = 0; i < pressure.length; i++) {
      const p = pressure[i];
      if (p !== undefined && p > maxVal) {
        maxVal = p;
        maxIdx = i;
      }
    }
    const maxTime = maxIdx >= 0 ? timeInShot[maxIdx] : undefined;
    if (maxTime !== undefined) {
      const normalizedPressure = normalizeValue(maxVal, "pressure");
      annotations.push({
        time: normalizeValue(maxTime, "timeInShot"),
        value: normalizedPressure,
        yAxisId: "left",
        label: `${normalizedPressure.toFixed(1)} bar`,
        color: "var(--chart-pressure)",
        metric: "peakPressure",
      });
    }
  }

  return annotations;
}

/**
 * The pressure collapses the chart shades, one band each.
 *
 * They come from the detector the server runs, in `./collapse`, so a band sits
 * where the tool text says the fall was. The detector takes the phases from
 * `phaseStartIndexes`, the segmentation the phase regions use. It reports a
 * fall only in a PRESSURE phase, as the server does, so the chart draws no band
 * in a FLOW phase and none on a profile that names no phases. A band the text
 * never mentions is a fall the model cannot explain.
 * `apps/server/src/analysis.test.ts` asserts the chart and the server report
 * the same falls.
 */
export function extractCollapses(shot: ShotData): PressureCollapse[] {
  return detectPressureCollapses(shot.datapoints, {
    startIndexes: phaseStartIndexes(shot),
    types: (shot.profile.phases ?? []).map((phase) => phase.type),
  });
}
