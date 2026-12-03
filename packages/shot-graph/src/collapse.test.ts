import { describe, expect, it } from "vitest";
import {
  collapseShot,
  londiniumShot32,
  londiniumShot33,
} from "./__fixtures__/chart-data";
import { flat, series } from "./__fixtures__/pressureSeries";
import { describePressureCollapse, detectPressureCollapses } from "./collapse";
import { type PhaseLayout } from "./pairing";

/** One PRESSURE phase for the whole shot: every commanded target holds. */
const PRESSURE_PHASE: PhaseLayout = { startIndexes: [0], types: ["PRESSURE"] };

/** Raw x10 units, with the sample times stated rather than derived. */
function atTimes(
  timesSec: number[],
  pressureBar: number[],
  targetBar: number[],
) {
  return {
    timeInShot: timesSec.map((v) => Math.round(v * 10)),
    pressure: pressureBar.map((v) => Math.round(v * 10)),
    targetPressure: targetBar.map((v) => Math.round(v * 10)),
  };
}

describe("detectPressureCollapses", () => {
  it("finds nothing in a real shot on a tapering profile", () => {
    // londiniumShot33 lowers its own target from 8.8 bar to 6.3 across the
    // shot. A detector that compared pressure against a fixed band, or that
    // ignored the target, would report this shot as failing continuously.
    expect(
      detectPressureCollapses(londiniumShot33.datapoints, PRESSURE_PHASE),
    ).toEqual([]);
    expect(
      detectPressureCollapses(londiniumShot32.datapoints, PRESSURE_PHASE),
    ).toEqual([]);
  });

  it("finds a sustained fall the profile did not command", () => {
    // 9.0 bar held, then 3 bar lost in 0.7s: about 4.3 bar/s.
    const pressure = [
      ...flat(9, 8),
      8.4,
      7.6,
      6.8,
      6.2,
      6,
      6,
      6,
      6,
      6,
      6,
      6,
      6,
    ];
    const collapses = detectPressureCollapses(
      series(pressure, flat(9, pressure.length)),
      PRESSURE_PHASE,
    );

    expect(collapses).toHaveLength(1);
    const [collapse] = collapses;
    // The numbers are pinned exactly, because the model repeats them to the
    // user as measurements. They are the fall itself, not the windows that
    // detected it. The first window starts on the plateau at 10.9s and the
    // last one ends on the floor at 12.0s. The fall begins at the last 9.0 bar
    // reading (11.1s) and stops at the first 6.0 bar reading (11.8s).
    expect(collapse?.startSec).toBeCloseTo(11.1);
    expect(collapse?.endSec).toBeCloseTo(11.8);
    expect(collapse?.dropBar).toBeCloseTo(3);
    expect(collapse?.targetBar).toBe(9);
    expect(collapses.map(describePressureCollapse)).toEqual([
      "pressure fell 3.0 bar in 0.7s from 11.1s while the target held at 9.0 bar",
    ]);
  });

  it("reports one event for one collapse, not one per window", () => {
    // A long fall trips many overlapping windows; they must merge.
    const pressure = [
      ...flat(9, 6),
      8.5,
      8,
      7.5,
      7,
      6.5,
      6,
      5.5,
      5,
      4.5,
      4,
      ...flat(4, 8),
    ];
    const collapses = detectPressureCollapses(
      series(pressure, flat(9, pressure.length)),
      PRESSURE_PHASE,
    );

    expect(collapses).toHaveLength(1);
    const [collapse] = collapses;
    // Pressure falls 5.0 bar, from 9.0 at 10.8s to 4.0 at 12.3s. Any one
    // window sees only 2.0 bar of that, so an event that kept the largest
    // window's drop would understate the fall by more than half.
    expect(collapse?.startSec).toBeCloseTo(10.8);
    expect(collapse?.endSec).toBeCloseTo(12.3);
    expect(collapse?.dropBar).toBeCloseTo(5);
    expect(collapse?.targetBar).toBe(9);
    expect(collapses.map(describePressureCollapse)).toEqual([
      "pressure fell 5.0 bar in 1.5s from 10.8s while the target held at 9.0 bar",
    ]);
  });

  it("measures a fall that pauses part way as one fall", () => {
    // Pressure falls to 6.0, recovers to 6.4, then falls on to 3.6. The
    // windows overlap across the pause, so this is one event. It reports the
    // whole fall, from the last 9.0 reading to the first 3.6 reading.
    const pressure = [
      ...flat(9, 6),
      8.2,
      7.4,
      6.6,
      6,
      6.4,
      5.6,
      4.8,
      4,
      3.6,
      ...flat(3.6, 6),
    ];
    const collapses = detectPressureCollapses(
      series(pressure, flat(9, pressure.length)),
      PRESSURE_PHASE,
    );

    expect(collapses.map(describePressureCollapse)).toEqual([
      "pressure fell 5.4 bar in 1.3s from 10.8s while the target held at 9.0 bar",
    ]);
  });

  it("starts the fall at a reading that tracked its target", () => {
    // The detector refuses a window that starts above the tracking margin, or
    // where no target was commanded. The reported fall must not start at such
    // a reading either, even when it is the highest one before the fall. Both
    // cases start at the 9.0 bar reading at 10.8s instead.
    const spike = [...flat(9, 6), 10.4, 8.8, 8, 7.2, 6.4, ...flat(6, 7)];
    const uncommanded = [...flat(9, 6), 9.4, 8.8, 8, 7.2, 6.4, ...flat(6, 7)];
    const target = flat(9, spike.length);
    const noTargetAt6 = target.map((bar, i) => (i === 6 ? 0 : bar));
    const expected = [
      "pressure fell 3.0 bar in 0.9s from 10.8s while the target held at 9.0 bar",
    ];

    expect(
      detectPressureCollapses(series(spike, target), PRESSURE_PHASE).map(
        describePressureCollapse,
      ),
    ).toEqual(expected);
    expect(
      detectPressureCollapses(
        series(uncommanded, noTargetAt6),
        PRESSURE_PHASE,
      ).map(describePressureCollapse),
    ).toEqual(expected);
  });

  it("starts the fall before its lowest reading, however high a rebound goes", () => {
    // Pressure falls to 5.0 at 11.4s, rebounds to 9.6 for one sample, and
    // falls again. The windows overlap across the rebound, so this is one
    // event. A fall cannot begin after it ends, so the rebound is not its
    // start.
    const pressure = [...flat(9, 6), 8, 7, 6, 5, 9.6, 5.2, ...flat(5.6, 7)];
    const collapses = detectPressureCollapses(
      series(pressure, flat(9, pressure.length)),
      PRESSURE_PHASE,
    );

    expect(collapses.map(describePressureCollapse)).toEqual([
      "pressure fell 4.0 bar in 0.6s from 10.8s while the target held at 9.0 bar",
    ]);
  });

  it("ends the fall inside the merged window, not at the release when the shot ends", () => {
    // After the collapse, pressure holds at 6.0, drifts to 5.5 too slowly to
    // trip a window, and then releases to 0.6 as the shot ends. Neither the
    // drift nor the release is part of the event.
    const pressure = [
      ...flat(9, 8),
      8.4,
      7.6,
      6.8,
      6.2,
      ...flat(6, 30),
      5.8,
      5.5,
      0.6,
    ];
    const collapses = detectPressureCollapses(
      series(pressure, flat(9, pressure.length)),
      PRESSURE_PHASE,
    );

    expect(collapses.map(describePressureCollapse)).toEqual([
      "pressure fell 3.0 bar in 0.7s from 11.1s while the target held at 9.0 bar",
    ]);
  });

  it("does not reach back to an earlier, higher plateau", () => {
    // The profile holds 9.6 bar, steps down to 9.0, holds that, and then the
    // puck gives way. The 9.6 bar readings tracked their own target, and they
    // are higher than anything in the fall. They are still not where it began.
    const pressure = [
      ...flat(9.6, 4),
      9.3,
      9.1,
      ...flat(9, 6),
      8.4,
      7.6,
      6.8,
      6.2,
      ...flat(6, 8),
    ];
    const target = [...flat(9.6, 4), ...flat(9, pressure.length - 4)];

    expect(
      detectPressureCollapses(series(pressure, target), PRESSURE_PHASE).map(
        describePressureCollapse,
      ),
    ).toEqual([
      "pressure fell 3.0 bar in 0.7s from 11.7s while the target held at 9.0 bar",
    ]);
  });

  it("reports the target where the fall began, on a tapering profile", () => {
    // The target tapers from 9.0 to 8.9 one sample before the fall. The first
    // window starts on the plateau at 10.9s, where the target is still 9.0.
    // The fall begins at 11.1s, where it is already 8.9.
    const pressure = [...flat(9, 8), 8.4, 7.6, 6.8, 6.2, ...flat(6, 8)];
    const target = [...flat(9, 7), ...flat(8.9, pressure.length - 7)];
    const collapses = detectPressureCollapses(
      series(pressure, target),
      PRESSURE_PHASE,
    );

    expect(collapses[0]?.targetBar).toBeCloseTo(8.9);
    expect(collapses.map(describePressureCollapse)).toEqual([
      "pressure fell 3.0 bar in 0.7s from 11.1s while the target held at 8.9 bar",
    ]);
  });

  it("starts a fall that builds up slowly where it left the plateau", () => {
    // The first 0.3s of this fall is too slow to clear the rate on its own, so
    // the first window starts part way down, at 8.7 bar at 11.1s. Pressure
    // left 9.0 bar at 10.8s, and the event says so.
    const pressure = [
      ...flat(9, 6),
      8.9,
      8.7,
      8.4,
      8,
      7.4,
      6.6,
      5.6,
      5,
      ...flat(5, 8),
    ];

    expect(
      detectPressureCollapses(
        series(pressure, flat(9, pressure.length)),
        PRESSURE_PHASE,
      ).map(describePressureCollapse),
    ).toEqual([
      "pressure fell 4.0 bar in 1.2s from 10.8s while the target held at 9.0 bar",
    ]);
  });

  it("does not walk back past a commanded step", () => {
    // The profile steps its target from 9.6 to 9.0 and pressure falls straight
    // on into a collapse. The fall from 9.6 to 9.4 is the machine obeying the
    // step, so the event starts where the target began to hold.
    const pressure = [
      ...flat(9.6, 4),
      9.4,
      9.2,
      8.9,
      8.4,
      7.6,
      6.8,
      6.2,
      ...flat(6, 8),
    ];
    const target = [...flat(9.6, 4), ...flat(9, pressure.length - 4)];

    expect(
      detectPressureCollapses(series(pressure, target), PRESSURE_PHASE).map(
        describePressureCollapse,
      ),
    ).toEqual([
      "pressure fell 3.4 bar in 1.1s from 10.6s while the target held at 9.0 bar",
    ]);
  });

  it("does not walk back past a reading that was not tracking its target", () => {
    // Pressure spikes to 10.4 bar against a 9.0 target and falls straight on
    // into a collapse. The detector refuses the spike as a start, so the event
    // starts at the next reading, 9.8 bar at 10.8s.
    const pressure = [
      ...flat(9, 4),
      10.4,
      9.8,
      9.2,
      8.4,
      7.6,
      6.8,
      6.2,
      ...flat(6, 8),
    ];

    expect(
      detectPressureCollapses(
        series(pressure, flat(9, pressure.length)),
        PRESSURE_PHASE,
      ).map(describePressureCollapse),
    ).toEqual([
      "pressure fell 3.8 bar in 0.9s from 10.8s while the target held at 9.0 bar",
    ]);
  });

  it("never lets two events report the same samples", () => {
    // Two fast falls with a slow, steady fall between them: two events. The
    // second walks back over the slow fall, but it stops where the first
    // event's window ended. Without that stop, both events would start at
    // 10.8s. So the second event starts at 11.5s, after the first event's
    // window, and not at 12.4s, where its own fast fall began: the walk has
    // no lower limit on rate (see `fallOnset`).
    const pressure = [
      ...flat(9, 6),
      8,
      7,
      6.9,
      6.8,
      6.7,
      6.6,
      6.5,
      6.4,
      6.3,
      6.2,
      6.1,
      5,
      4,
      3,
      ...flat(3, 8),
    ];

    expect(
      detectPressureCollapses(
        series(pressure, flat(9, pressure.length)),
        PRESSURE_PHASE,
      ).map(describePressureCollapse),
    ).toEqual([
      "pressure fell 2.2 bar in 0.6s from 10.8s while the target held at 9.0 bar",
      "pressure fell 3.7 bar in 1.4s from 11.5s while the target held at 9.0 bar",
    ]);
  });

  it("ignores a commanded step down, however steep", () => {
    // Zer0 steps its target 6 bar -> 2.5 mid-shot and pressure follows.
    const pressure = [
      ...flat(6.3, 6),
      5.6,
      4.9,
      4.1,
      3.5,
      3.1,
      2.8,
      ...flat(2.5, 10),
    ];
    const target = [...flat(6, 6), ...flat(2.5, pressure.length - 6)];

    expect(
      detectPressureCollapses(series(pressure, target), PRESSURE_PHASE),
    ).toEqual([]);
  });

  it("ignores a fall while the profile sets no pressure target", () => {
    // targetPressure is 0 where the profile sets no pressure at all, such as a
    // soak after the fill. That means "not commanding pressure", not "a steady
    // target of zero". The real release at the start of a soak falls faster
    // than the threshold.
    const pressure = [...flat(4, 6), 3.2, 2.4, 1.6, 1, 0.6, ...flat(0.5, 8)];

    expect(
      detectPressureCollapses(
        series(pressure, flat(0, pressure.length)),
        PRESSURE_PHASE,
      ),
    ).toEqual([]);
  });

  it("ignores a fall in a stretch with no target, between two held targets", () => {
    // The profile holds 9 bar, sets no pressure for 0.75s while pressure falls
    // to 3.2 bar, then holds 9 bar again. A window that starts before the gap
    // ends inside it, where nothing was commanded. That holds only while
    // `pairedSamples` keeps the uncommanded instants. Without them, a window
    // would run from 9 bar before the gap to 3 bar after it, against a target
    // that read as held at 9 bar on both sides.
    const pressure = [
      ...flat(9, 6),
      8,
      6.5,
      5,
      4,
      3.2,
      3,
      4,
      5.5,
      7,
      8.5,
      ...flat(9, 6),
    ];
    const target = [...flat(9, 6), ...flat(0, 5), ...flat(9, 11)];

    expect(
      detectPressureCollapses(series(pressure, target), PRESSURE_PHASE),
    ).toEqual([]);
  });

  it("ignores the pressure release as the shot ends", () => {
    // The pump stops when the stop condition is met and pressure dumps on the
    // final sample at ~5.8 bar/s, twice the threshold.
    //
    // The times are stated rather than derived because the spacing is the whole
    // point: the final sample has to be the *first* one a half-second window
    // can reach, which is exactly when the end-of-shot exclusion is load
    // bearing. At an even 0.15s cadence some earlier sample always qualifies
    // first and the exclusion never gets asked.
    expect(
      detectPressureCollapses(
        atTimes([10, 10.2, 10.4, 10.6], [9, 9, 9, 3], flat(9, 4)),
        PRESSURE_PHASE,
      ),
    ).toEqual([]);
  });

  it("ignores a commanded step even when pressure overshoots below the new target", () => {
    // The target steps 9 bar -> 6 and the pressure undershoots to 5.5 on its
    // way to settling. Ending below the commanded target is normally the signal
    // that something failed; here the target moved, so it is not.
    expect(
      detectPressureCollapses(
        atTimes(
          [10, 10.2, 10.4, 10.6, 10.8, 11],
          [9, 9, 8, 6.5, 5.5, 5.5],
          [9, 6, 6, 6, 6, 6],
        ),
        PRESSURE_PHASE,
      ),
    ).toEqual([]);
  });

  it("does not trip on single-sample sensor noise", () => {
    // Adjacent-sample noise alone can exceed the rate threshold; the
    // half-second minimum window is what makes that survivable.
    const pressure = [
      9, 8.6, 9.2, 8.8, 9.2, 8.8, 9.1, 8.7, 9.2, 8.9, 9, 8.7, 9.1,
    ];

    expect(
      detectPressureCollapses(
        series(pressure, flat(9, pressure.length)),
        PRESSURE_PHASE,
      ),
    ).toEqual([]);
  });

  it("ignores a fall in a FLOW phase, whose pressure value is a limit", () => {
    // A FLOW phase lowers its flow at 10 s under a steady 9 bar limit, and
    // pressure follows the flow from 8 bar down to 4. Under a limit every
    // other gate passes: the limit does not move, pressure tracks it and ends
    // below it. The same series in a PRESSURE phase is a collapse, so the
    // phase type is what refuses it.
    const pressure = [...flat(8, 50), 7.2, 6.4, 5.6, 4.8, ...flat(4, 46)];
    const flowStep = series(pressure, flat(9, pressure.length), 0, 0.2);

    expect(
      detectPressureCollapses(flowStep, {
        startIndexes: [0],
        types: ["FLOW"],
      }),
    ).toEqual([]);
    expect(
      detectPressureCollapses(flowStep, PRESSURE_PHASE).map(
        describePressureCollapse,
      ),
    ).toEqual([
      "pressure fell 4.0 bar in 1.0s from 9.8s while the target held at 9.0 bar",
    ]);
  });

  it("measures a fall only from where its PRESSURE phase begins", () => {
    // Pressure falls through a FLOW-to-PRESSURE boundary at sample 10 (11.5s).
    // The part in the FLOW phase had no target, so the event starts at the
    // first PRESSURE sample. It does not walk back to the plateau at 11.1s, as
    // the same fall does when every sample is in a PRESSURE phase.
    const pressure = [
      ...flat(9, 8),
      8.6,
      8.2,
      7.8,
      7.4,
      7,
      6.6,
      6.2,
      ...flat(5.8, 9),
    ];
    const fall = series(pressure, flat(9, pressure.length));

    expect(
      detectPressureCollapses(fall, {
        startIndexes: [0, 10],
        types: ["FLOW", "PRESSURE"],
      }).map(describePressureCollapse),
    ).toEqual([
      "pressure fell 2.0 bar in 0.8s from 11.5s while the target held at 9.0 bar",
    ]);
    expect(
      detectPressureCollapses(fall, PRESSURE_PHASE).map(
        describePressureCollapse,
      ),
    ).toEqual([
      "pressure fell 3.2 bar in 1.2s from 11.1s while the target held at 9.0 bar",
    ]);
  });

  it("reports nothing for a profile that names no phases", () => {
    // No phase type means no sample can be shown to be in a PRESSURE phase.
    expect(
      detectPressureCollapses(collapseShot.datapoints, {
        startIndexes: [],
        types: [],
      }),
    ).toEqual([]);
    expect(
      detectPressureCollapses(collapseShot.datapoints, PRESSURE_PHASE),
    ).toEqual([expect.objectContaining({ startSec: 11.1 })]);
  });

  it("returns nothing when a series is too short or absent", () => {
    expect(detectPressureCollapses({}, PRESSURE_PHASE)).toEqual([]);
    expect(
      detectPressureCollapses(
        {
          timeInShot: [0, 1],
          pressure: [90, 20],
          targetPressure: [90, 90],
        },
        PRESSURE_PHASE,
      ),
    ).toEqual([]);
  });

  it("treats a reading with no matching sample as absent, not as zero pressure", () => {
    // timeInShot is the spine. A pressure series that stops early would look
    // like a fall to 0 bar if the missing samples were read as real readings;
    // they are not, because the target gate rejects them first.
    const pressure = [...flat(9, 8), 8.4, 7.6, 6.8, 6.2, ...flat(6, 6)];
    const full = series(pressure, flat(9, pressure.length));

    expect(
      detectPressureCollapses(
        { ...full, pressure: [90, 90, 90] },
        PRESSURE_PHASE,
      ),
    ).toEqual([]);
  });

  it("uses only the length the shortest series supports", () => {
    // The boundary schema requires no two series to agree on length.
    const pressure = [...flat(9, 8), 8.4, 7.6, 6.8, 6.2, ...flat(6, 6)];
    const full = series(pressure, flat(9, pressure.length));

    expect(
      detectPressureCollapses(
        { ...full, targetPressure: [90, 90, 90] },
        PRESSURE_PHASE,
      ),
    ).toEqual([]);
  });
});
