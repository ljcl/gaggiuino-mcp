import { describe, expect, it } from "vitest";
import { londiniumShot32, londiniumShot33 } from "./__fixtures__/chart-data";
import { findFirstDrip } from "./firstDrip";

/**
 * Raw tenths, as the machine sends them: weight 6 is 0.6 g and time 25 is
 * 2.5 s. A hole in a series is what a truncated response looks like.
 */
function series(values: (number | undefined)[]): number[] {
  return values as number[];
}

describe("findFirstDrip", () => {
  it("dates the drip where the scale crosses 0.5 g", () => {
    expect(
      findFirstDrip({
        shotWeight: [0, 0, 50, 200, 381],
        timeInShot: [0, 100, 200, 300, 340],
      }),
    ).toEqual({ timeSec: 20, weightG: 5 });
  });

  it("counts a reading of exactly 0.5 g as no drip yet", () => {
    expect(
      findFirstDrip({ shotWeight: [0, 5, 6], timeInShot: [0, 10, 20] }),
    ).toEqual({ timeSec: 2, weightG: 0.6 });
  });

  it("ignores the tare the scale opened the shot with", () => {
    // The shape of shot #362: 0.8 g at the start, decaying to 0, then coffee.
    expect(
      findFirstDrip({
        shotWeight: [8, 8, 6, 0, 4, 5, 7, 20, 102],
        timeInShot: [3, 5, 6, 40, 80, 100, 106, 140, 210],
      }),
    ).toEqual({ timeSec: 10.6, weightG: 0.7 });
  });

  it("reports no drip when the scale never reads 0.5 g or less", () => {
    // Every reading may be tare, and a tare that never clears gives nothing to
    // date a drip from.
    expect(
      findFirstDrip({ shotWeight: [8, 9, 12, 30], timeInShot: [3, 5, 6, 40] }),
    ).toBeNull();
  });

  it("ignores a blip that falls back below 0.5 g", () => {
    // Coffee in the cup does not leave it. londiniumShot33 has this shape.
    expect(
      findFirstDrip({
        shotWeight: [1, 6, 6, 0, 0, 5, 6, 9],
        timeInShot: [20, 25, 26, 28, 29, 66, 67, 69],
      }),
    ).toEqual({ timeSec: 6.7, weightG: 0.6 });
  });

  it("dates a drip from a blip when nothing follows it", () => {
    // The run is the final one, so it is the drip. Nothing later can say it
    // was not coffee.
    expect(
      findFirstDrip({ shotWeight: [0, 6, 0, 0], timeInShot: [0, 10, 20, 30] }),
    ).toEqual({ timeSec: 1, weightG: 0.6 });
  });

  it("lets a missing reading neither start nor end a run", () => {
    expect(
      findFirstDrip({
        shotWeight: series([0, 6, undefined, 9]),
        timeInShot: [0, 10, 20, 30],
      }),
    ).toEqual({ timeSec: 1, weightG: 0.6 });
    expect(
      findFirstDrip({
        shotWeight: series([0, undefined, 6, 9]),
        timeInShot: [0, 10, 20, 30],
      }),
    ).toEqual({ timeSec: 2, weightG: 0.6 });
  });

  it("dates the run from its first reading that has a time", () => {
    expect(
      findFirstDrip({
        shotWeight: [0, 6, 9, 12],
        timeInShot: series([0, undefined, 20, 30]),
      }),
    ).toEqual({ timeSec: 2, weightG: 0.9 });
  });

  it("reports no drip when the final run has no time at all", () => {
    // An earlier run is not the drip just because the final one cannot be
    // placed.
    expect(
      findFirstDrip({ shotWeight: [0, 6, 0, 9, 12], timeInShot: [0, 10, 20] }),
    ).toBeNull();
  });

  it("reports no drip without a scale or without a time axis", () => {
    expect(findFirstDrip({ timeInShot: [0, 10] })).toBeNull();
    expect(findFirstDrip({ shotWeight: [0, 9] })).toBeNull();
    expect(findFirstDrip({})).toBeNull();
  });

  it("dates the real captures from the sustained rise", () => {
    // #33 blips to 0.6 g at 2.5 s during the fill. #32 steps to 5.0 g at
    // 0.8 s and stays there, which weight alone cannot tell apart from coffee.
    expect(findFirstDrip(londiniumShot33.datapoints)?.timeSec).toBe(6.7);
    expect(findFirstDrip(londiniumShot32.datapoints)?.timeSec).toBe(0.8);
  });
});
