/**
 * Target pairing: a measured series read beside the series the profile set for
 * it.
 *
 * The server and the chart both import this module
 * (`@gaggiuino/shot-graph/pairing`). The collapse detector in `./collapse`
 * reads a shot through it, and so do the server's deviation metrics, so the
 * two cannot disagree about what a sample is, or about where the profile drove
 * pressure.
 *
 * This module imports only `./scaling`. The server's Docker image copies the
 * files it needs out of the package, and anything else this imported would be
 * missing there.
 */

import { normalizeValue } from "./scaling";

/** The quantities a profile sets a target for, and the field for each target. */
const TARGET_FIELD = {
  pressure: "targetPressure",
  temperature: "targetTemperature",
} as const;

type TargetedQuantity = keyof typeof TARGET_FIELD;

/** The series `pairedSamples` reads. A shot record's datapoints satisfy it. */
export type TargetedSeries = {
  readonly [F in
    | "timeInShot"
    | TargetedQuantity
    | (typeof TARGET_FIELD)[TargetedQuantity]]?: readonly number[];
};

/** One instant of a shot: a reading and the target the profile set for it. */
export interface PairedSample {
  /**
   * The position of this instant in the wire arrays. It survives a filter, so
   * a caller that keeps only some samples can still find the profile phase
   * that holds each one.
   */
  index: number;
  /** Seconds into the shot. */
  time: number;
  /** The reading, in real units. */
  measured: number;
  /**
   * What the profile asked for, in real units. `null` when it asked for
   * nothing at this instant.
   */
  target: number | null;
}

/**
 * Pair a measured series with its target series, one sample per instant.
 *
 * The collapse detector and the deviation metrics both read a shot this way.
 * This is the one place that decides three things for both of them:
 *
 * - **An instant is a sample only when the time, the reading and the target
 *   all exist.** The boundary schema does not make the series agree on length,
 *   so the firmware can send a ragged record. A missing reading is dropped, and
 *   is never read as `0`: a pressure series that stops early would otherwise
 *   read as a fall to zero bar against a target still at nine, which is a
 *   collapse that never happened. The time is required too, because an instant
 *   with no time has no place in the shot and no phase to belong to.
 * - **A target of `0` or less means "not commanded"**, so it becomes `null`.
 *   The record carries `0` where the profile sets no target for the quantity.
 *   That is not a request for zero bar.
 * - **Every value is in real units**, through `normalizeValue`.
 *
 * Uncommanded instants stay in the list with a `null` target. The collapse
 * detector needs them. It rejects a window that ends where the profile asked
 * for nothing. If those instants were dropped, the window would end at the next
 * commanded instant instead, on the far side of the gap.
 *
 * It returns a list of samples rather than parallel arrays, so callers do not
 * guard every index against an `undefined` that the pairing already excludes.
 */
export function pairedSamples(
  datapoints: TargetedSeries,
  quantity: TargetedQuantity,
): PairedSample[] {
  const targetField = TARGET_FIELD[quantity];
  const time = datapoints.timeInShot ?? [];
  const measured = datapoints[quantity] ?? [];
  const target = datapoints[targetField] ?? [];

  const samples: PairedSample[] = [];
  for (const [index, at] of time.entries()) {
    const reading = measured[index];
    const asked = target[index];
    if (reading === undefined || asked === undefined) continue;

    const commanded = normalizeValue(asked, targetField);
    samples.push({
      index,
      time: normalizeValue(at, "timeInShot"),
      measured: normalizeValue(reading, quantity),
      target: commanded > 0 ? commanded : null,
    });
  }
  return samples;
}

/**
 * Where a shot's profile phases begin, and the type of each one.
 *
 * A phase segmentation fills it in. The server uses `phaseStartIndexes` in
 * `apps/server/src/analysis.ts`, and the chart uses `phaseStartIndexes` in
 * `./phases`. `apps/server/src/analysis.test.ts` asserts that the two find the
 * same phases on the captured shots, and that the server's events and the
 * chart's bands agree.
 */
export interface PhaseLayout {
  /**
   * The wire index where each phase begins, in shot order. The first is `0`.
   * Empty when the profile names no phases.
   */
  readonly startIndexes: readonly number[];
  /** The `type` of each phase, at the same position as its start. */
  readonly types: readonly (string | undefined)[];
}

/**
 * The pressure samples, with a target only where the profile drove pressure.
 *
 * A phase drives one quantity and limits the other. A FLOW phase still sends a
 * `targetPressure`, but that value is the phase's pressure limit. Pressure is
 * meant to stay at or under it, and it follows the flow the phase commands. So
 * a sample keeps its target only when the phase that holds it is a PRESSURE
 * phase. In any other phase its target is `null`, as it is where the profile
 * sets no pressure at all.
 *
 * The deviation metric and the collapse detector both read pressure through
 * this function, so they cannot disagree about where a pressure target held:
 *
 * - `pressureDeviationBar` averages only the samples with a target. A FLOW
 *   phase sitting under its limit is not a missed target.
 * - The collapse detector needs a target at both ends of a window, and a
 *   fall must begin at a sample that tracked its target. So it never reports a
 *   fall in a FLOW phase. When a FLOW phase lowers its flow under a steady
 *   limit, pressure follows the flow down. That is the machine obeying, and
 *   the event would say that a target held.
 *
 * A sample outside a PRESSURE phase stays in the list, for the reason
 * `pairedSamples` keeps an uncommanded instant: a window must not skip it and
 * end on the far side of the phase.
 *
 * A profile that names no phases gives no type to read. Then no sample has a
 * target, because no sample can be shown to be in a PRESSURE phase.
 */
export function pressureDrivenSamples(
  datapoints: TargetedSeries,
  phases: PhaseLayout,
): PairedSample[] {
  return pairedSamples(datapoints, "pressure").map((sample) => {
    const phase = phases.startIndexes.findLastIndex(
      (start) => start <= sample.index,
    );
    return phases.types[phase] === "PRESSURE"
      ? sample
      : { ...sample, target: null };
  });
}
