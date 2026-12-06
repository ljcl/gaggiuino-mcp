/**
 * When coffee first reached the cup, read off the scale.
 *
 * The server's `timeToFirstDripSec` and the chart's "First drip" marker both
 * call this function. The model reads both, and the chart's value also reaches
 * it through the model context, so two rules would give it two answers for one
 * shot. `apps/server/src/analysis.test.ts` asserts the two agree.
 *
 * The rule: the drip is the start of the final run of readings above 0.5 g. That
 * is the last time the scale crossed 0.5 g on the way up. Two shapes the scale
 * really produces make an earlier reading the wrong one:
 *
 * - **A tare that has not settled.** The scale can open a shot above the
 *   threshold, from residual water or a tare still settling. A run that starts
 *   at the first reading has no crossing, so it never dates a drip. A scale that
 *   never reads 0.5 g or less reports `null`.
 * - **A blip during the fill.** On `londiniumShot33` the scale reads 0.6 g at
 *   2.5 s, during the 0.5 bar fill, and is back at 0 g by 2.8 s. The sustained
 *   rise crosses 0.5 g at 6.7 s. Coffee in the cup does not leave it, so a run
 *   that a later run replaces was not coffee. A run that nothing replaces is
 *   still dated, even when it ends: a cup lifted before the recording stops
 *   must not lose a real drip.
 *
 * The trade-off: the rule has no hysteresis, so anything that takes the
 * reading to 0.5 g or less and back moves the drip late, to the last rise. A
 * scale that drops out mid-shot does it. So does a cup lifted and put back, and
 * so does reading noise of a tenth of a gram while a slow rise passes 0.5 g.
 * No capture shows one at the threshold. Both captures dip by 0.1 g higher up
 * the rise, so the noise is real.
 *
 * Weight alone cannot catch everything. On `londiniumShot32` the scale steps
 * from 0.1 g to 5.0 g at 0.8 s, at 0.4 bar, and stays near 6 g. Nothing in the
 * weight series tells that step apart from coffee, so the drip is 0.8 s.
 *
 * A missing reading neither starts nor ends a run. A reading with no time
 * cannot be placed, so the drip is the first reading in the final run that has
 * one. A final run with no time at all gives `null`.
 *
 * This module imports only `./scaling`. The server's Docker image copies both
 * files out of the package, and anything else they imported would be missing
 * there.
 */
import { normalizeValue } from "./scaling";

/** Grams. A reading above this is coffee in the cup. */
const DRIP_THRESHOLD_G = 0.5;

/** The datapoints this rule reads, in the machine's raw tenths. */
interface DripSeries {
  shotWeight?: readonly number[];
  timeInShot?: readonly number[];
}

interface FirstDrip {
  /** Seconds into the shot. */
  timeSec: number;
  /** What the scale read at that moment, in grams. */
  weightG: number;
}

export function findFirstDrip({
  shotWeight = [],
  timeInShot = [],
}: DripSeries): FirstDrip | null {
  let drip: FirstDrip | null = null;
  // The last reading was at or below the threshold, so the next reading above
  // it is an upward crossing.
  let below = false;
  // In a run that crossed upward and has no dated reading yet.
  let undated = false;

  for (let i = 0; i < shotWeight.length; i += 1) {
    const raw = shotWeight[i];
    if (raw === undefined) continue;
    const grams = normalizeValue(raw, "shotWeight");

    if (grams <= DRIP_THRESHOLD_G) {
      below = true;
      undated = false;
      continue;
    }

    if (below) {
      // A new run. It replaces whatever an earlier run dated.
      below = false;
      undated = true;
      drip = null;
    }

    const time = timeInShot[i];
    if (undated && time !== undefined) {
      drip = { timeSec: normalizeValue(time, "timeInShot"), weightG: grams };
      undated = false;
    }
  }

  return drip;
}
