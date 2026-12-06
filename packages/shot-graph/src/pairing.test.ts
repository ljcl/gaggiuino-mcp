import { describe, expect, it } from "vitest";
import { pairedSamples, pressureDrivenSamples } from "./pairing";

describe("pairedSamples", () => {
  it("pairs a reading with its target, in real units", () => {
    expect(
      pairedSamples(
        {
          timeInShot: [0, 15, 30],
          pressure: [20, 85, 91],
          targetPressure: [20, 90, 90],
        },
        "pressure",
      ),
    ).toEqual([
      { index: 0, time: 0, measured: 2, target: 2 },
      { index: 1, time: 1.5, measured: 8.5, target: 9 },
      { index: 2, time: 3, measured: 9.1, target: 9 },
    ]);
  });

  it("reads the temperature target for temperature", () => {
    expect(
      pairedSamples(
        {
          timeInShot: [0, 10],
          pressure: [90, 90],
          targetPressure: [0, 0],
          temperature: [930, 925],
          targetTemperature: [930, 930],
        },
        "temperature",
      ),
    ).toEqual([
      { index: 0, time: 0, measured: 93, target: 93 },
      { index: 1, time: 1, measured: 92.5, target: 93 },
    ]);
  });

  it("keeps an uncommanded instant, with a null target rather than zero", () => {
    // The collapse detector needs the instant to stay in the list, and the
    // deviation needs to know nothing was asked for. A `0` target would serve
    // neither.
    const samples = pairedSamples(
      {
        timeInShot: [0, 10, 20],
        pressure: [40, 30, 90],
        targetPressure: [0, -5, 90],
      },
      "pressure",
    );

    expect(samples.map((sample) => sample.target)).toEqual([null, null, 9]);
    expect(samples.map((sample) => sample.measured)).toEqual([4, 3, 9]);
  });

  it("drops an instant that is missing any of its three readings", () => {
    // The boundary schema lets the series disagree on length. Whichever one
    // stops first, the instants past its end are not samples, and none of them
    // is read as a zero.
    const full = {
      timeInShot: [0, 10, 20, 30],
      pressure: [90, 90, 90, 90],
      targetPressure: [90, 90, 90, 90],
    };
    const indexes = (datapoints: typeof full) =>
      pairedSamples(datapoints, "pressure").map((sample) => sample.index);

    expect(indexes(full)).toEqual([0, 1, 2, 3]);
    expect(indexes({ ...full, timeInShot: [0, 10] })).toEqual([0, 1]);
    expect(indexes({ ...full, pressure: [90, 90, 90] })).toEqual([0, 1, 2]);
    expect(indexes({ ...full, targetPressure: [90] })).toEqual([0]);
  });

  it("returns no samples when a series is absent", () => {
    expect(pairedSamples({}, "pressure")).toEqual([]);
    expect(
      pairedSamples({ pressure: [90], targetPressure: [90] }, "pressure"),
    ).toEqual([]);
  });
});

describe("pressureDrivenSamples", () => {
  /** A FLOW phase with a 4 bar limit, then a PRESSURE phase at 9 bar. */
  const fillThenExtract = {
    timeInShot: [0, 10, 20, 30, 40],
    pressure: [10, 30, 38, 85, 90],
    targetPressure: [40, 40, 40, 90, 90],
  };

  it("keeps a target only in a PRESSURE phase", () => {
    // The FLOW phase's 4 bar is a limit, not a target, so its samples have
    // none. They stay in the list, so a window cannot skip the phase.
    const samples = pressureDrivenSamples(fillThenExtract, {
      startIndexes: [0, 3],
      types: ["FLOW", "PRESSURE"],
    });

    expect(samples.map((sample) => sample.target)).toEqual([
      null,
      null,
      null,
      9,
      9,
    ]);
    expect(samples.map((sample) => sample.measured)).toEqual([
      1, 3, 3.8, 8.5, 9,
    ]);
  });

  it("keeps the soak's null in a PRESSURE phase", () => {
    // The segmentation puts a soak inside the PRESSURE phase that follows it.
    // A target of 0 there is still not a target.
    const samples = pressureDrivenSamples(
      { ...fillThenExtract, targetPressure: [0, 0, 90, 90, 90] },
      { startIndexes: [0], types: ["PRESSURE"] },
    );

    expect(samples.map((sample) => sample.target)).toEqual([
      null,
      null,
      9,
      9,
      9,
    ]);
  });

  it("gives no sample a target when the profile names no phases", () => {
    // No phase type means no sample can be shown to be in a PRESSURE phase.
    const samples = pressureDrivenSamples(fillThenExtract, {
      startIndexes: [],
      types: [],
    });

    expect(samples).toHaveLength(5);
    expect(samples.every((sample) => sample.target === null)).toBe(true);
  });
});
