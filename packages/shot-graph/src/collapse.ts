/**
 * Measured extraction events, detected from a shot's own datapoints.
 *
 * The rule for everything in this module: **report what was measured, not what
 * it means.** An event string is prose the model repeats to the user, and the
 * model has `get_dial_in_guidance` in context to interpret it. "Possible
 * channeling" is a judgement; "pressure fell 2.3 bar in 0.6s while the target
 * held at 9.0 bar" is an observation. Only the second belongs here.
 *
 * The server and the chart both import this module
 * (`@gaggiuino/shot-graph/collapse`). The server reports each event in its tool
 * text, and the chart shades each one as a band. One detector means the band
 * sits where the text says the fall was. `apps/server/src/analysis.test.ts`
 * asserts the two agree.
 *
 * This module imports only `./pairing`, which imports only `./scaling`. The
 * server's Docker image copies those three files out of the package, and
 * anything else they imported would be missing there.
 */
import {
  type PairedSample,
  type PhaseLayout,
  pressureDrivenSamples,
  type TargetedSeries,
} from "./pairing";

/**
 * How fast pressure must fall, sustained, to count as a collapse rather than
 * sensor noise — and how long it must fall for.
 *
 * Both numbers are measured, not inherited. The upstream project this idea
 * comes from (mxkissnr/gaggiuino-local-profiler, `lib/score.js`) flags a drop
 * of more than 1.5 bar between two *adjacent* samples, guarded only by
 * `dt <= 3s`. That threshold is not transferable: it has no window, so its
 * sensitivity moves with the sample interval, and this machine records at
 * ~0.15s. Applied here, 1.5 bar per sample is ~10 bar/s — roughly double what
 * the pump does when the shot *ends*, so it would essentially never fire.
 *
 * The thresholds come from the worst falls measured over steady-target windows
 * on real captures — under 0.9 bar/s benign — so 2.5 bar/s is ~3x the worst
 * noise observed and needs 1.25 bar of real pressure loss in half a second to
 * trigger.
 *
 * `MIN_WINDOW_SEC` is what makes it robust: a single noisy pair on a flat
 * plateau can reach ~2.6 bar/s alone, which would clear the rate threshold.
 * Half a second spans at least three samples at this recording rate, and noise
 * that size does not survive being averaged over three of them.
 */
const COLLAPSE_BAR_PER_SEC = 2.5;
const MIN_WINDOW_SEC = 0.5;

/**
 * How far the target may drift across the window and still count as "held".
 *
 * A tapering profile lowers its own target continuously, so this cannot be an
 * equality test or the taper reads as a defect on every shot. It is
 * deliberately tight all the same: a commanded *step* moves the target by
 * multiple bar in a single sample, orders of magnitude larger than any taper's
 * per-window drift, so a tolerance this small still separates the two.
 */
const TARGET_HELD_TOLERANCE_BAR = 0.15;

/**
 * How far above its target the measured pressure may sit and still count as
 * tracking it.
 *
 * Generous on purpose. Pressure overshoots its target routinely while the pump
 * settles, and a margin tight enough to call that "not tracking" would exclude
 * the plateau where a real collapse is most likely to happen. It only has to be
 * small compared with the multi-bar gap a commanded step leaves.
 */
const TRACKING_MARGIN_BAR = 1;

/**
 * One collapse, as the samples measured it. `measureFall` says which samples
 * these numbers come from.
 */
export interface PressureCollapse {
  /** Seconds into the shot where the fall began. */
  startSec: number;
  /** Seconds into the shot where pressure reached its lowest reading. */
  endSec: number;
  /** How far pressure fell, in bar: the reading at `startSec` less `endSec`'s. */
  dropBar: number;
  /** The target the profile was holding when the fall began, in bar. */
  targetBar: number;
}

/** A sample whose profile commanded a target at that instant. */
type CommandedSample = PairedSample & { target: number };

/**
 * A window that passed every gate below: the sample it starts at and the
 * sample it ends at. Detection works in windows. An event reports a fall.
 */
interface FallingWindow {
  start: CommandedSample;
  end: PairedSample;
}

/**
 * Whether a sample's pressure was tracking its commanded target: at or below
 * it, or above it by no more than `TRACKING_MARGIN_BAR`.
 *
 * The detector asks this of a window's start, and `measureFall` asks it of the
 * sample a reported fall begins at. One test for both means an event never
 * says a fall began at a reading the detector would refuse as a start.
 */
function tracksTarget(sample: PairedSample): sample is CommandedSample {
  return (
    sample.target !== null &&
    sample.measured <= sample.target + TRACKING_MARGIN_BAR
  );
}

/**
 * The first sample at least `MIN_WINDOW_SEC` after `from`, if there is one.
 *
 * Never returns the series' final sample, deliberately. A shot ends when its
 * stop condition is met, the pump stops, and pressure releases — on real shots
 * at roughly twice the collapse threshold. That release is the shot finishing,
 * not the puck failing, and reporting it on every single shot is how a
 * diagnostic stops being read.
 */
function windowEnd(
  samples: PairedSample[],
  from: PairedSample,
): PairedSample | undefined {
  for (const candidate of samples.slice(0, -1)) {
    if (candidate.time - from.time >= MIN_WINDOW_SEC) return candidate;
  }
  return undefined;
}

/**
 * Windows where pressure fell fast while the profile was holding a target.
 *
 * Two gates before the rate is even computed, and both exist because a real
 * capture fails without them:
 *
 * - **The target must be commanded at both ends.** `targetPressure` is `0`
 *   where the profile sets no pressure at all, such as a soak after the fill.
 *   Treating `0` as "a steady target of zero" would send the release at the
 *   start of the soak, where pressure genuinely drops fast, to the rate test as
 *   a fall against a held target. The end-below-target gate refuses it too,
 *   because pressure never reads below zero (see the last paragraph).
 *   Outside a PRESSURE phase the target is `null` as well, because
 *   `pressureDrivenSamples` reads a FLOW phase's value as a limit. A steady
 *   limit passes every other gate: pressure under it tracks it and ends below
 *   it. So the `null` is what keeps a commanded flow step from reading as a
 *   collapse.
 * - **The target must not have moved.** When a profile commands a large
 *   mid-shot step, pressure follows it down fast; the machine did what it was
 *   told and nothing collapsed.
 *
 * Two more live in the loop body, because they need the measured pressure: the
 * fall must *begin* from a pressure that was tracking its target, and must
 * *end* below it.
 *
 * **The four overlap on purpose, and more than one will often reject the same
 * window.** Each states a different physical condition, and each is the only
 * one that catches some case: the tracking gate is what rejects a commanded
 * step whose decay undershoots the new target, and the target-moved gate is
 * what rejects a step that happens mid-window. Two are provably implied in the
 * steady-target regime — pressure is never negative, so a window with no
 * commanded target cannot end below it; and `TRACKING_MARGIN_BAR` is smaller
 * than the smallest detectable drop, so a tracked fall always ends below
 * target. Removing either on that basis would leave the moving-target cases
 * uncovered, which is why they are still here.
 */
function findFallingWindows(samples: PairedSample[]): FallingWindow[] {
  const raw: FallingWindow[] = [];

  for (const start of samples) {
    const end = windowEnd(samples, start);
    if (end === undefined) break;

    if (start.target === null || end.target === null) continue;
    if (Math.abs(end.target - start.target) > TARGET_HELD_TOLERANCE_BAR) {
      continue;
    }

    // The fall must begin from a pressure that was *tracking* its target. A
    // puck that gives way does so from wherever the profile was holding it; a
    // machine still hauling pressure down after a commanded step is somewhere
    // well above the new target for the whole descent, and the descent can
    // undershoot below it before settling. That undershoot clears the
    // "ended below target" gate below, so this is the check that catches it.
    if (!tracksTarget(start)) continue;

    // No divide-by-zero guard: `windowEnd` only ever returns a sample at least
    // `MIN_WINDOW_SEC` later, so this is >= 0.5 by construction.
    const elapsed = end.time - start.time;

    // Pressure must have ended up *below* what was commanded. Falling toward a
    // target is the machine obeying it: after a large step, pressure takes
    // seconds to decay onto the new target while the target holds steady, and
    // that decay can run uncomfortably close to the collapse rate — too little
    // margin to rest on the rate alone. Falling *past* the target is the thing
    // that has no benign explanation.
    if (end.measured >= end.target) continue;

    const dropBar = start.measured - end.measured;
    if (dropBar / elapsed < COLLAPSE_BAR_PER_SEC) continue;

    raw.push({ start, end });
  }

  return raw;
}

/**
 * One event per collapse, not one per window that noticed it.
 *
 * A fall lasting a second trips every overlapping window along the way, and a
 * model handed nine events for one collapse will describe nine problems. A
 * window that starts before the previous one ends joins it, and the merged
 * window runs from the first start to the last end. `measureFall` then reads
 * the fall out of the samples, and says which ones.
 */
function mergeOverlapping(windows: FallingWindow[]): FallingWindow[] {
  const merged: FallingWindow[] = [];

  for (const window of windows) {
    const previous = merged.at(-1);
    if (previous !== undefined && window.start.time <= previous.end.time) {
      if (window.end.time > previous.end.time) previous.end = window.end;
      continue;
    }
    merged.push({ ...window });
  }

  return merged;
}

/**
 * Where a fall that built up slowly began, before the first window noticed it.
 *
 * The first window starts at the first sample whose next half second falls
 * fast enough. On a sudden fall, that sample is on the plateau. On a fall that
 * starts slowly and speeds up, it is already part way down, because the slow
 * part does not clear the rate on its own. So this walks back from the first
 * window's start, one reading at a time, while each earlier reading is higher
 * than the one after it. It stops at the first reading that:
 *
 * - **is not higher than the reading after it.** That is where the fall
 *   began. A flat step stops the walk too: a plateau can be long, and the
 *   reading where the plateau began is not where the fall began.
 * - **was not tracking its target.** The detector refuses such a reading as a
 *   start, so an event must not start there either.
 * - **had a target that differs from the first window's** by more than the
 *   detector's tolerance. Pressure that falls because the profile stepped its
 *   target down is the machine obeying, and the event says the target held.
 * - **belongs to the previous event**, at or before its merged window's end.
 *   Two events never report the same samples.
 *
 * With none of these, it returns the first window's start.
 *
 * The walk has no lower limit on rate. Any strictly falling run that tracks a
 * held target joins the event: a slow decline before a fast one, or pressure
 * above the target settling onto it. The event's time then includes that part,
 * so its average rate reads lower than the fast part's. A floor on the step
 * rate was weighed and not taken. The first steps of a fall that builds up
 * slowly are as slow as a benign decline, so a floor would cut off the
 * build-up this walk exists to find. On a long slow decline, the previous
 * event's window is often what stops the walk.
 */
function fallOnset(
  samples: PairedSample[],
  window: FallingWindow,
  previousEnd: number,
): CommandedSample {
  const before = samples.filter(
    (sample) => sample.time > previousEnd && sample.time < window.start.time,
  );
  let onset = window.start;
  for (const sample of before.reverse()) {
    if (sample.measured <= onset.measured) break;
    if (!tracksTarget(sample)) break;
    if (
      Math.abs(sample.target - window.start.target) > TARGET_HELD_TOLERANCE_BAR
    ) {
      break;
    }
    onset = sample;
  }
  return onset;
}

/**
 * The fall one merged window detected, read from its samples.
 *
 * The windows decide *whether* pressure collapsed. They are poor evidence of
 * *how far* or *when*. A window's edges sit on whichever samples are half a
 * second apart, so the first window can start on the plateau before the fall
 * or part way down it, and the last one ends on the floor after it. A window's
 * own drop covers only half a second of a longer fall. So the event reports
 * the samples instead. They run from `fallOnset` to the merged window's end:
 *
 * - **It ends at the lowest reading** among them. When several tie, the first
 *   of them, because that is where pressure stopped falling.
 * - **It begins at the highest reading before that** which was still tracking
 *   its target. When several tie, the last of them, because that is where
 *   pressure started to fall. A reading above the tracking margin is skipped:
 *   the detector refuses such a reading as a start, so an event must not
 *   start there either.
 *
 * The onset seeds both searches. It is the first sample of the run, so a tie
 * for the lowest reading still goes to the earliest one. It always tracks its
 * target, so neither search can come back empty.
 *
 * Neither reading lies after the merged window's end. Pressure that drifts
 * lower after the last window, too slowly to trip another one, is not part of
 * the event. Nor is the release when the shot ends.
 */
function measureFall(
  samples: PairedSample[],
  window: FallingWindow,
  previousEnd: number,
): PressureCollapse {
  const onset = fallOnset(samples, window, previousEnd);
  const run = samples.filter(
    (sample) => sample.time >= onset.time && sample.time <= window.end.time,
  );
  const lowest: PairedSample = run.reduce(
    (low, sample) => (sample.measured < low.measured ? sample : low),
    onset,
  );
  const began = run
    .filter((sample) => sample.time <= lowest.time)
    .filter(tracksTarget)
    .reduce(
      (high, sample) => (sample.measured >= high.measured ? sample : high),
      onset,
    );

  return {
    startSec: began.time,
    endSec: lowest.time,
    dropBar: began.measured - lowest.measured,
    targetBar: began.target,
  };
}

/**
 * The pressure collapses in a shot, one per fall.
 *
 * `phases` says where each profile phase begins and what it drives. A fall is
 * reported only where a PRESSURE phase held a target: every window that counts
 * starts and ends in one, and so does the reading an event begins at. A
 * profile that names no phases reports nothing, because no sample can be shown
 * to be in a PRESSURE phase. `pressureDrivenSamples` in `./pairing` says why,
 * and the server's deviation metric reads pressure through the same function.
 */
export function detectPressureCollapses(
  datapoints: TargetedSeries,
  phases: PhaseLayout,
): PressureCollapse[] {
  const samples = pressureDrivenSamples(datapoints, phases);
  const windows = mergeOverlapping(findFallingWindows(samples));
  return windows.map((window, i) =>
    measureFall(
      samples,
      window,
      windows[i - 1]?.end.time ?? Number.NEGATIVE_INFINITY,
    ),
  );
}

/** The observation, with its numbers, and no interpretation of them. */
export function describePressureCollapse(collapse: PressureCollapse): string {
  const elapsed = collapse.endSec - collapse.startSec;
  return [
    `pressure fell ${collapse.dropBar.toFixed(1)} bar`,
    `in ${elapsed.toFixed(1)}s`,
    `from ${collapse.startSec.toFixed(1)}s`,
    `while the target held at ${collapse.targetBar.toFixed(1)} bar`,
  ].join(" ");
}
