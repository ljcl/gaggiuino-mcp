/**
 * The machine's wire format, and the one place it is undone.
 *
 * Gaggiuino sends a shot as integers scaled by ten. Pressure 91 means 9.1 bar,
 * and `timeInShot` 350 means 35.0 seconds. The shot's own `duration` is in
 * tenths of a second too. Anything that reads a raw shot has to divide, and a
 * module that divides for itself can disagree with the others about which
 * fields are scaled.
 *
 * Two packages read raw shots: `apps/server` for its tools, and this package
 * for the chart and the CSV export. Both import this module
 * (`@gaggiuino/shot-graph/scaling`), so a field added here reaches both. Before
 * this module, the chart divided its own seven series and the server kept a
 * longer list. A scaled field that reached the chart from that list would have
 * been drawn ten times too large.
 *
 * This is the shot convention only. A profile definition uses the opposite one:
 * real units, milliseconds and degrees (`profileShape.ts` in `apps/server`).
 *
 * This module imports nothing. The server's Docker image copies it out of the
 * package without the rest of `src/`, and anything it imported would be
 * missing there.
 */

/** Every field the machine sends in tenths. */
const SCALED_FIELDS = [
  "duration",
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
] as const;

/** A field name the machine sends in tenths. */
export type ScaledField = (typeof SCALED_FIELDS)[number];

export const SCALE_BY_10: ReadonlySet<string> = new Set(SCALED_FIELDS);

/**
 * A wire value in real units. A field the machine does not scale comes back
 * unchanged.
 */
export function normalizeValue(value: number, fieldName: string): number {
  if (SCALE_BY_10.has(fieldName)) {
    return value / 10;
  }
  return value;
}
