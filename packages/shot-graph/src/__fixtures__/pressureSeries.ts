/**
 * Synthetic pressure series, in the machine's raw x10 wire units.
 *
 * `collapse.test.ts` builds its detector cases from these. `collapseShot` in
 * `./chart-data` builds a whole shot record from the same series, so the
 * server's tool text and the chart's band can be checked against the event
 * sentence `collapse.test.ts` pins.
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
