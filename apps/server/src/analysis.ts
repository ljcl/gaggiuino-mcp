import {
  describePressureCollapse,
  detectPressureCollapses,
  type PressureCollapse,
} from "@gaggiuino/shot-graph/collapse";
import { findFirstDrip } from "@gaggiuino/shot-graph/firstDrip";
import {
  type PairedSample,
  type PhaseLayout,
  pairedSamples,
  pressureDrivenSamples,
} from "@gaggiuino/shot-graph/pairing";
import { normalizeValue } from "@gaggiuino/shot-graph/scaling";
import { z } from "zod";
import { type ShotData } from "./client";

function getLastNormalized(values: number[], fieldName: string): number {
  const last = values.at(-1);
  if (last === undefined) return 0;
  return normalizeValue(last, fieldName);
}

function getMaxNormalized(values: number[], fieldName: string): number {
  if (values.length === 0) return 0;
  return normalizeValue(Math.max(...values), fieldName);
}

/**
 * The shot summary is both this module's return type and the advertised
 * `outputSchema` of the `get_shot_data` tool, so it is defined once here as a
 * zod schema and the TypeScript types are derived from it. Descriptions carry
 * the unit of every numeric field, since the values are already normalized out
 * of the machine's scaled-by-10 wire format.
 */
export const OutcomeMetricsSchema = z.object({
  finalWeightG: z
    .number()
    .describe("Weight in the cup at the end of the shot, in grams"),
  peakPressureBar: z
    .number()
    .describe("Highest pressure reached during the shot, in bar"),
  pressureDeviationBar: z
    .number()
    .nullable()
    .describe(
      "How far group pressure ran from what the profile asked for, averaged over the samples where a pressure target was commanded, in bar; null when the profile drove flow throughout and never commanded one",
    ),
  profileName: z.string().describe("Name of the brew profile used"),
  shotId: z.string().describe("Id of the shot this summary describes"),
  targetWeightG: z
    .number()
    .nullable()
    .describe(
      "Weight the profile was set to stop at, in grams; null when the profile has no weight stop condition",
    ),
  tempDeviationC: z
    .number()
    .nullable()
    .describe(
      "How far boiler temperature ran from what the profile asked for, averaged over the samples where a temperature target was commanded, in degrees Celsius; null when the shot record carries no target temperature",
    ),
  tempStability: z
    .string()
    .describe(
      'Human-readable temperature verdict: "stable", or "drifted +N.NC" when the spread exceeded 1°C. Answers whether the boiler wobbled, which is a different question from whether it was correct — see tempDeviationC',
    ),
  timeToFirstDripSec: z
    .number()
    .nullable()
    .describe(
      "Seconds from shot start until the scale first read above 0.5 g; null when no drip was detected",
    ),
  totalDurationSec: z.number().describe("Total shot duration, in seconds"),
  waterPumpedMl: z
    .number()
    .describe("Total water pushed through the puck, in millilitres"),
});

export type OutcomeMetrics = z.output<typeof OutcomeMetricsSchema>;

const PhaseSampleSchema = z.object({
  flow: z.number().describe("Pump flow at this point, in ml/s"),
  pressure: z.number().describe("Pressure at this point, in bar"),
  weight: z.number().describe("Weight in the cup at this point, in grams"),
});

export const PhaseSummarySchema = z.object({
  durationSec: z.number().describe("Length of this phase, in seconds"),
  events: z
    .array(z.string())
    .describe("Notable events detected within this phase"),
  phaseNumber: z.number().describe("1-based position of the phase in the shot"),
  samples: z
    .object({
      entry: PhaseSampleSchema.describe("Reading at the start of the phase"),
      exit: PhaseSampleSchema.describe("Reading at the end of the phase"),
      mid: PhaseSampleSchema.describe("Reading at the midpoint of the phase"),
    })
    .describe("Readings sampled at the start, midpoint, and end of the phase"),
  type: z
    .string()
    .describe(
      'Phase type as named by the profile, e.g. "FLOW" or "PRESSURE"; "UNKNOWN" when the profile does not name it',
    ),
});

export type PhaseSummary = z.output<typeof PhaseSummarySchema>;

export const ShotSummarySchema = z.object({
  outcomeMetrics: OutcomeMetricsSchema.describe(
    "Headline numbers for the whole shot",
  ),
  phases: z
    .array(PhaseSummarySchema)
    .describe("Phase-by-phase breakdown, in shot order"),
});

export type ShotSummary = z.output<typeof ShotSummarySchema>;

/**
 * How far a measured series ran from the target the profile commanded for it.
 *
 * Mean absolute deviation over the samples whose target is not `null`.
 * `pairedSamples` decides which instants are samples, and turns a target of
 * `0` into `null`. The record carries `0` where the profile sets no target at
 * all, such as Londinium's soak after the fill. That is not a request for zero,
 * and averaging those samples in reports a shot as off target for doing what
 * it was told.
 *
 * The caller decides which samples have a target. For temperature that is
 * every sample the profile commanded. For pressure it is only the samples in a
 * PRESSURE phase, because a FLOW phase's pressure value is a limit and not a
 * target: see `pressureDrivenSamples` in `@gaggiuino/shot-graph/pairing`.
 *
 * `null` also covers a record with no `timeInShot`. `pairedSamples` needs a
 * time for each sample, so such a record gives none. The advertised
 * descriptions say `null` means no target was commanded, which does not name
 * this case. They are a grant key, so they were left alone. Every capture
 * carries a `timeInShot`, and the chart plots nothing without one.
 *
 * This is the question `tempStability` cannot answer. A spread says whether the
 * boiler wobbled; it says nothing about whether it wobbled around the right
 * number, so a shot held rock-steady three degrees cold reads as "stable".
 *
 * Deliberately a plain mean over every commanded sample, including the moments
 * just after the target steps, when the measured value is still catching up. A
 * ramp is part of what the profile asks for, and a reading that lags it did not
 * hit the target. On the captured Londinium shots that lag, on the ramp up out
 * of the soak, is most of the pressure number. "A spread is not an accuracy" in
 * .claude/rules/server/shot-analysis.md records the measurement.
 */
function meanDeviationFromTarget(samples: PairedSample[]): number | null {
  let total = 0;
  let counted = 0;

  for (const { measured, target } of samples) {
    if (target === null) continue;
    total += Math.abs(measured - target);
    counted += 1;
  }

  return counted === 0 ? null : total / counted;
}

/**
 * Where each profile phase begins, and its type, for the two readings that
 * need to know where the profile drove pressure: `pressureDeviationBar` and
 * the collapse events.
 *
 * A phase drives one quantity and limits the other. A FLOW phase still sends a
 * `targetPressure`, but that value is the phase's pressure limit. Pressure is
 * meant to stay at or under it, and it sits well under it whenever the puck
 * offers little resistance. Falling short of a limit is not a missed target.
 * Londinium's fill shows it: a 4 bar limit, and pressure that climbs from 0.3
 * to 3.8 bar under it. Pressure also follows the flow down when a FLOW phase
 * lowers its flow, and that fall is not a collapse. So both readings pass this
 * layout to `pressureDrivenSamples`, which keeps a pressure target only in a
 * PRESSURE phase.
 *
 * The starts come from `phaseStartIndexes`, the same segmentation the phase
 * breakdown and the chart use, so the metric, the events and the breakdown
 * agree on which phase each sample is in. Each sample's wire `index` finds its
 * phase.
 *
 * A profile that names no phases gives no type to read. No sample has a
 * target, so the metric is `null`, no event is reported, and the phase
 * breakdown says the phases are not available. A number that might include a
 * fill's pressure limit would be repeated as fact, and that is worse than no
 * number.
 *
 * So both readings inherit the segmentation's labels, and its mistakes. A
 * boundary the segmentation puts in the wrong place, such as after a phase
 * the machine skipped, moves samples into the wrong phase. That changes the
 * metric and the events in all three shot tools, not only the breakdown.
 */
function phaseLayout(shotData: ShotData): PhaseLayout {
  const { datapoints, profile } = shotData;
  const profilePhases = profile.phases ?? [];
  return {
    startIndexes: phaseStartIndexes(datapoints, profilePhases.length),
    types: profilePhases.map((phase) => phase.type),
  };
}

export function extractOutcomeMetrics(shotData: ShotData): OutcomeMetrics {
  const { datapoints, profile } = shotData;

  const pressures = datapoints.pressure ?? [];
  const shotWeights = datapoints.shotWeight ?? [];
  const waterPumped = datapoints.waterPumped ?? [];
  const temperatures = datapoints.temperature ?? [];

  // The chart marks first drip with the same function, so the two cannot give
  // the model different times for one shot.
  const timeToFirstDripSec = findFirstDrip(datapoints)?.timeSec ?? null;

  // Calculate temperature stability
  let tempStability = "stable";
  if (temperatures.length > 0) {
    const minTemp = normalizeValue(Math.min(...temperatures), "temperature");
    const maxTemp = normalizeValue(Math.max(...temperatures), "temperature");
    const drift = maxTemp - minTemp;
    if (drift > 1.0) {
      tempStability = `drifted +${drift.toFixed(1)}C`;
    }
  }

  const globalStop = profile.globalStopConditions;
  const targetWeight = globalStop?.weight ?? null;

  return {
    shotId: shotData.id,
    profileName: profile.name ?? "Unknown",
    totalDurationSec: normalizeValue(shotData.duration, "duration"),
    finalWeightG: getLastNormalized(shotWeights, "shotWeight"),
    peakPressureBar: getMaxNormalized(pressures, "pressure"),
    waterPumpedMl: getLastNormalized(waterPumped, "waterPumped"),
    timeToFirstDripSec,
    tempStability,
    tempDeviationC: meanDeviationFromTarget(
      pairedSamples(datapoints, "temperature"),
    ),
    pressureDeviationBar: meanDeviationFromTarget(
      pressureDrivenSamples(datapoints, phaseLayout(shotData)),
    ),
    targetWeightG: targetWeight,
  };
}

function sampleAtIndex(
  datapoints: ShotData["datapoints"],
  idx: number,
): { pressure: number; flow: number; weight: number } {
  const rawPressure = datapoints.pressure?.[idx];
  const rawFlow = datapoints.pumpFlow?.[idx];
  const rawWeight = datapoints.shotWeight?.[idx];
  return {
    pressure:
      rawPressure !== undefined ? normalizeValue(rawPressure, "pressure") : 0,
    flow: rawFlow !== undefined ? normalizeValue(rawFlow, "pumpFlow") : 0,
    weight:
      rawWeight !== undefined ? normalizeValue(rawWeight, "shotWeight") : 0,
  };
}

/** Raw units. A target-pressure step this large is a phase change, not noise. */
const PRESSURE_STEP = 10;

interface PhaseCandidate {
  /** Index into the datapoint arrays where the new phase begins. */
  index: number;
  /** How decisively the target series moved; used to rank, never to threshold. */
  strength: number;
}

/**
 * Every point at which the target series changes character.
 *
 * Deliberately the same detection **and** selection rule as the chart's
 * `derivePhaseRegions` (`packages/shot-graph/src/phases.ts`), down to the
 * `phases.length - 1` cap — `analysis.test.ts` asserts the two agree phase for
 * phase over the shots captured off a real machine. The profile is the
 * authority on how many phases a shot has, so it is what bounds the count.
 */
function findPhaseCandidates(
  datapoints: ShotData["datapoints"],
): PhaseCandidate[] {
  const targetPressure = datapoints.targetPressure ?? [];
  const targetFlow = datapoints.targetPumpFlow ?? [];
  // Both series are read, so the longer one bounds the walk. Taking the length
  // from targetPressure alone drops every transition a profile makes after its
  // pressure target stops being reported.
  const length = Math.max(targetPressure.length, targetFlow.length);
  const candidates: PhaseCandidate[] = [];

  for (let i = 1; i < length; i += 1) {
    const prevFlow = targetFlow[i - 1] ?? 0;
    const flow = targetFlow[i] ?? 0;
    const prevPressure = targetPressure[i - 1] ?? 0;
    const pressure = targetPressure[i] ?? 0;

    // A flow target switching on or off is the clearest phase change there is:
    // it is how a fill or preinfusion phase hands over to extraction.
    const flowTransition = (prevFlow === 0) !== (flow === 0);
    const pressureDelta = Math.abs(pressure - prevPressure);

    if (flowTransition || pressureDelta > PRESSURE_STEP) {
      candidates.push({
        index: i,
        // A flow handover outranks any pressure step, so a profile that does
        // both keeps the boundary that means the most.
        strength: flowTransition ? Number.POSITIVE_INFINITY : pressureDelta,
      });
    }
  }

  return candidates;
}

/**
 * The wire index where each profile phase begins, in shot order. The first
 * phase begins at `0`, and position `i` holds the start of `phases[i]`. This is
 * the selection half of the rule `findPhaseCandidates` describes.
 *
 * The phase breakdown, `pressureDeviationBar` and the collapse events all read
 * phases from here, so they cannot place a sample in two different phases.
 * Empty when the profile names no phases: then there is nothing to bound the
 * count, or to name.
 */
function phaseStartIndexes(
  datapoints: ShotData["datapoints"],
  phaseCount: number,
): number[] {
  if (phaseCount === 0) return [];

  const boundaries = findPhaseCandidates(datapoints)
    // Rank by strength, keep what the profile has room for, then put the
    // survivors back in time order.
    .sort((a, b) => b.strength - a.strength)
    .slice(0, phaseCount - 1)
    .map((candidate) => candidate.index)
    .sort((a, b) => a - b);

  return [0, ...boundaries];
}

function extractPhaseSummary(shotData: ShotData): PhaseSummary[] {
  const { datapoints, profile } = shotData;
  const times = datapoints.timeInShot ?? [];
  const profilePhases = profile.phases ?? [];

  // Without a phase list there is nothing to name — report none rather than
  // invent them.
  if (profilePhases.length === 0 || times.length === 0) {
    return [];
  }

  const layout = phaseLayout(shotData);
  const { startIndexes } = layout;
  const lastIndex = times.length - 1;
  const collapses = detectPressureCollapses(datapoints, layout);

  return startIndexes.map((startIdx, i) => {
    const nextStart = startIndexes[i + 1];
    // Phases abut in time, exactly as the chart draws them: a phase runs up to
    // the sample where the next one takes over. But that sample already belongs
    // to the next phase, so the last reading *within* this one is the one before
    // it — which is what `exit` reports.
    const boundaryIdx = nextStart ?? lastIndex;
    const exitIdx =
      nextStart === undefined ? lastIndex : Math.max(startIdx, nextStart - 1);
    const midIdx = Math.floor((startIdx + exitIdx) / 2);

    const rawStart = times[startIdx] ?? 0;
    const rawEnd = times[boundaryIdx] ?? 0;
    const startTime = normalizeValue(rawStart, "timeInShot");
    const endTime = normalizeValue(rawEnd, "timeInShot");

    return {
      phaseNumber: i + 1,
      // The cap above means the profile always has a phase at this position;
      // the fallback is for a phase the firmware sent without a `type`.
      type: profilePhases[i]?.type ?? "UNKNOWN",
      // Subtract in the wire's whole tenths, then convert. The difference of
      // two converted times carries binary rounding: 29.2 - 4.9 gives
      // 24.299999999999997, and a model repeats that number as it reads it.
      durationSec: normalizeValue(rawEnd - rawStart, "timeInShot"),
      samples: {
        entry: sampleAtIndex(datapoints, startIdx),
        mid: sampleAtIndex(datapoints, midIdx),
        exit: sampleAtIndex(datapoints, exitIdx),
      },
      events: eventsWithin(
        collapses,
        startTime,
        endTime,
        i === startIndexes.length - 1,
      ),
    };
  });
}

/**
 * The events that began inside one phase's span.
 *
 * Attribution is by **start** time, so a collapse that runs past a phase
 * boundary is reported once, against the phase it started in, rather than
 * twice. The last phase takes the closing boundary inclusively; every other
 * phase ends where the next one begins, and a sample cannot belong to both.
 */
function eventsWithin(
  collapses: PressureCollapse[],
  startTime: number,
  endTime: number,
  isLastPhase: boolean,
): string[] {
  return collapses
    .filter((collapse) => {
      if (collapse.startSec < startTime) return false;
      // Phases abut, so the boundary instant belongs to the phase starting
      // there — otherwise a collapse landing exactly on one is reported twice.
      // Only the final phase owns its closing instant, because nothing follows.
      return isLastPhase
        ? collapse.startSec <= endTime
        : collapse.startSec < endTime;
    })
    .map(describePressureCollapse);
}

export function generateShotSummary(shotData: ShotData): ShotSummary {
  return {
    outcomeMetrics: extractOutcomeMetrics(shotData),
    phases: extractPhaseSummary(shotData),
  };
}

function formatWeightLine(metrics: OutcomeMetrics): string {
  const final = metrics.finalWeightG;
  const target = metrics.targetWeightG;
  if (target !== null) {
    const diff = final - target;
    const sign = diff >= 0 ? "+" : "";
    return `  Final Weight: ${final.toFixed(1)}g (target: ${target}g, ${sign}${diff.toFixed(1)}g)`;
  }
  return `  Final Weight: ${final.toFixed(1)}g`;
}

/** ", 0.4C off target" — or nothing at all when no target was commanded. */
function formatDeviation(deviation: number | null, unit: string): string {
  return deviation === null
    ? ""
    : `, ${deviation.toFixed(1)}${unit} off target`;
}

/** "2.5s", or "N/A" with no unit when the scale saw no drip. */
function formatFirstDrip(metrics: OutcomeMetrics): string {
  return metrics.timeToFirstDripSec === null
    ? "N/A"
    : `${metrics.timeToFirstDripSec.toFixed(1)}s`;
}

/**
 * The headline block, without the phase breakdown.
 *
 * Shared so `get_latest_shot_id` can fold a shot's outcome into its answer
 * without the phase-by-phase detail that makes `get_shot_data` a separate tool.
 */
export function formatOutcomeMetrics(metrics: OutcomeMetrics): string {
  return [
    `Shot #${metrics.shotId} Summary`,
    `Profile: ${metrics.profileName}`,
    "",
    "=== Outcome Metrics ===",
    `  Duration: ${metrics.totalDurationSec.toFixed(1)}s`,
    formatWeightLine(metrics),
    `  Time to First Drip: ${formatFirstDrip(metrics)}`,
    `  Peak Pressure: ${metrics.peakPressureBar.toFixed(1)} bar`,
    `  Water Pumped: ${metrics.waterPumpedMl.toFixed(1)}ml`,
    `  Temperature: ${metrics.tempStability}${formatDeviation(metrics.tempDeviationC, "C")}`,
    `  Pressure vs target: ${
      metrics.pressureDeviationBar === null
        ? "not measured, no PRESSURE phase with a target was found"
        : `${metrics.pressureDeviationBar.toFixed(1)} bar average deviation in PRESSURE phases`
    }`,
  ].join("\n");
}

/**
 * One shot on one line, for listings where a full summary would be noise.
 *
 * The line still carries every headline number. The guidance reads a run of
 * shots from this text: water pumped against final weight and peak pressure,
 * and the two deviations as a trend. Some hosts give the model the text and
 * not the structured content, so a number left out here is a `get_shot_data`
 * call per shot. A deviation with no target is left out rather than shown as
 * zero.
 */
export function formatShotLine(metrics: OutcomeMetrics): string {
  const weight =
    metrics.targetWeightG !== null
      ? `${metrics.finalWeightG.toFixed(1)}g of ${metrics.targetWeightG}g`
      : `${metrics.finalWeightG.toFixed(1)}g`;
  const pressureDeviation =
    metrics.pressureDeviationBar === null
      ? []
      : [
          `pressure vs target ${metrics.pressureDeviationBar.toFixed(1)} bar in PRESSURE phases`,
        ];
  return [
    `#${metrics.shotId}`,
    metrics.profileName,
    `${metrics.totalDurationSec.toFixed(1)}s`,
    weight,
    `${metrics.waterPumpedMl.toFixed(1)}ml pumped`,
    `peak ${metrics.peakPressureBar.toFixed(1)} bar`,
    ...pressureDeviation,
    `first drip ${formatFirstDrip(metrics)}`,
    `temp ${metrics.tempStability}${formatDeviation(metrics.tempDeviationC, "C")}`,
  ].join(" | ");
}

/**
 * Each event in the shot, labelled with the phase it started in.
 *
 * Read off the phase breakdown, so every tool that reports events reports the
 * ones `get_shot_data` lists, in the same words. A profile that names no
 * phases has no breakdown, so it reports no events here either.
 */
export function shotEvents(summary: ShotSummary): string[] {
  return summary.phases.flatMap((phase) =>
    phase.events.map(
      (event) => `Phase ${phase.phaseNumber} (${phase.type}): ${event}`,
    ),
  );
}

/**
 * The headline block, then the shot's events, for `get_latest_shot_id`.
 *
 * That tool says it is the only call needed for "how was my last shot". A shot
 * where the pressure collapsed has to say so there, or the answer comes from
 * the headline numbers alone. A shot with no events reads as the headline
 * block and nothing more.
 */
export function formatShotHeadline(summary: ShotSummary): string {
  const events = shotEvents(summary);
  const headline = formatOutcomeMetrics(summary.outcomeMetrics);
  if (events.length === 0) return headline;
  return [
    headline,
    "",
    "=== Events ===",
    ...events.map((event) => `  ${event}`),
    `  For the phase breakdown, call get_shot_data with shot id ${summary.outcomeMetrics.shotId}.`,
  ].join("\n");
}

/** "  Mid:   9.1 bar, 2.1 ml/s, 3.5g in cup" */
function formatSampleLine(
  label: string,
  sample: PhaseSummary["samples"]["entry"],
): string {
  return `  ${label.padEnd(6)} ${sample.pressure.toFixed(1)} bar, ${sample.flow.toFixed(1)} ml/s, ${sample.weight.toFixed(1)}g in cup`;
}

export function formatShotSummary(summary: ShotSummary): string {
  const { outcomeMetrics: metrics, phases } = summary;

  if (phases.length === 0) {
    // Either the shot carries no readings or its profile named no phases. Both
    // are honest answers, and a bare heading over nothing reads like a bug.
    return [
      formatOutcomeMetrics(metrics),
      "",
      "=== Phase Breakdown ===",
      "  Not available: this shot's profile does not name any phases.",
    ].join("\n");
  }

  const lines = [formatOutcomeMetrics(metrics), "", "=== Phase Breakdown ==="];

  for (const phase of phases) {
    lines.push(`\nPhase ${phase.phaseNumber} (${phase.type}):`);
    lines.push(`  Duration: ${phase.durationSec.toFixed(1)}s`);
    lines.push(formatSampleLine("Entry:", phase.samples.entry));
    lines.push(formatSampleLine("Mid:", phase.samples.mid));
    lines.push(formatSampleLine("Exit:", phase.samples.exit));
    if (phase.events.length > 0) {
      lines.push("  Events:");
      for (const event of phase.events) {
        lines.push(`    - ${event}`);
      }
    }
  }

  return lines.join("\n");
}
