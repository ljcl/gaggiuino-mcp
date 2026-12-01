/**
 * The machine's wire format, and the one place it is undone.
 *
 * Gaggiuino sends its shot time-series as integers scaled by ten — pressure 91
 * means 9.1 bar, `timeInShot` 350 means 35.0 seconds. Anything reading raw
 * datapoints has to divide, and every module that decided to divide for itself
 * is a module that can disagree about which fields are scaled.
 *
 * Note this is the *time-series* convention only. A profile definition
 * (`profileShape.ts`) uses the opposite one: real units, milliseconds, degrees.
 */

export const SCALE_BY_10 = new Set([
  "pressure",
  "targetPressure",
  "temperature",
  "targetTemperature",
  "pumpFlow",
  "weightFlow",
  "targetPumpFlow",
  "shotWeight",
  "waterPumped",
  "timeInShot",
]);

export function normalizeValue(value: number, fieldName: string): number {
  if (SCALE_BY_10.has(fieldName)) {
    return value / 10;
  }
  return value;
}

/** The quantities a profile sets a target for, and the field for each target. */
const TARGET_FIELD = {
  pressure: "targetPressure",
  temperature: "targetTemperature",
} as const;

type TargetedQuantity = keyof typeof TARGET_FIELD;

/** The series `pairedSamples` reads. A shot record's datapoints satisfy it. */
type TargetedSeries = {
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
