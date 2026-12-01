/**
 * Synthetic pressure series, in the machine's raw x10 wire units.
 *
 * `events.test.ts` builds its detector cases from these. The tool tests build a
 * whole shot record from the same series, so a tool's text can be checked
 * against the event sentence `events.test.ts` pins.
 */

/** Raw x10 wire units, the format the machine actually sends. */
export function series(
  pressureBar: number[],
  targetBar: number[],
  startSec = 10,
  intervalSec = 0.15,
) {
  return {
    timeInShot: pressureBar.map((_, i) =>
      Math.round((startSec + i * intervalSec) * 10),
    ),
    pressure: pressureBar.map((v) => Math.round(v * 10)),
    targetPressure: targetBar.map((v) => Math.round(v * 10)),
  };
}

export function flat(value: number, count: number): number[] {
  return Array.from({ length: count }, () => value);
}

/** 9.0 bar held, then 3 bar lost over about a second: 3.3 bar/s. */
const collapsePressure = [...flat(9, 8), 8.4, 7.6, 6.8, 6.2, ...flat(6, 8)];
const sampleCount = collapsePressure.length;

/**
 * A whole shot record around the sustained fall `events.test.ts` pins. The
 * detector reports it as "pressure fell 2.8 bar in 1.1s from 10.9s while the
 * target held at 9.0 bar".
 *
 * The profile names two phases. The flow target switches off at sample 5
 * (10.8s), so that is the only boundary, and the fall starts in phase 2. The
 * record also commands a brew temperature and a stop weight, so every headline
 * number has a value and none is `null`.
 */
export const mockShotWithCollapse = {
  id: "44",
  duration: Math.round((10 + (sampleCount - 1) * 0.15) * 10),
  datapoints: {
    ...series(collapsePressure, flat(9, sampleCount)),
    targetPumpFlow: collapsePressure.map((_, i) => (i < 5 ? 20 : 0)),
    pumpFlow: flat(20, sampleCount),
    shotWeight: collapsePressure.map((_, i) => i * 10),
    waterPumped: collapsePressure.map((_, i) => i * 25),
    temperature: flat(935, sampleCount),
    targetTemperature: flat(940, sampleCount),
  },
  profile: {
    name: "Collapse",
    globalStopConditions: { weight: 36 },
    phases: [{ type: "FLOW" }, { type: "PRESSURE" }],
  },
};
