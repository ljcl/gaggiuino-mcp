import { describe, expect, it } from "vitest";
import { normalizeValue, SCALE_BY_10 } from "./scaling";

describe("normalizeValue", () => {
  it.each([
    ["pressure", 91, 9.1],
    ["targetPressure", 90, 9],
    ["temperature", 910, 91],
    ["targetTemperature", 930, 93],
    ["pumpFlow", 25, 2.5],
    ["targetPumpFlow", 40, 4],
    ["weightFlow", 18, 1.8],
    ["shotWeight", 381, 38.1],
    ["waterPumped", 547, 54.7],
    ["timeInShot", 340, 34],
    // The shot record's top-level length, not a datapoint series. It is in
    // tenths of a second, like `timeInShot`.
    ["duration", 292, 29.2],
  ])("divides %s by ten", (field, raw, real) => {
    expect(normalizeValue(raw, field)).toBe(real);
  });

  it("returns a field the machine does not scale unchanged", () => {
    expect(normalizeValue(5, "someOtherField")).toBe(5);
  });

  it("scales exactly the fields above", () => {
    // A field added to the set reaches the chart and every server tool at
    // once. This makes that a deliberate edit with a matching test row.
    expect([...SCALE_BY_10].sort()).toEqual([
      "duration",
      "pressure",
      "pumpFlow",
      "shotWeight",
      "targetPressure",
      "targetPumpFlow",
      "targetTemperature",
      "temperature",
      "timeInShot",
      "waterPumped",
      "weightFlow",
    ]);
  });
});
