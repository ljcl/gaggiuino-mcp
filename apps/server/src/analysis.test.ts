import { describePressureCollapse } from "@gaggiuino/shot-graph/collapse";
import {
  collapseShot,
  londiniumShot32,
  londiniumShot33,
} from "@gaggiuino/shot-graph/fixtures";
import {
  extractAnnotations,
  extractCollapses,
  extractMeta,
} from "@gaggiuino/shot-graph/normalize";
import { derivePhaseRegions } from "@gaggiuino/shot-graph/phases";
import { normalizeValue } from "@gaggiuino/shot-graph/scaling";
import { describe, expect, it } from "vitest";
import {
  mockShotData,
  mockShotEmptyDatapoints,
  mockShotNoTargetWeight,
  mockShotWithTempDrift,
} from "./__fixtures__/api-responses";
import {
  extractOutcomeMetrics,
  formatOutcomeMetrics,
  formatShotHeadline,
  formatShotLine,
  formatShotSummary,
  generateShotSummary,
  shotEvents,
} from "./analysis";
import { type ShotData, ShotDataSchema } from "./client";

/**
 * The tare shape of shot #362. A reading above 0.5g before anything could have
 * reached the cup is tare. It decays to zero, and the scale rises for real when
 * coffee lands.
 */
const tareShot = {
  ...mockShotData,
  datapoints: {
    ...mockShotData.datapoints,
    timeInShot: [3, 5, 6, 40, 80, 100, 106, 140, 210],
    shotWeight: [8, 8, 6, 0, 4, 5, 7, 20, 102],
  },
};

/**
 * A tare that never clears. The scale never reads 0.5g or less, so nothing can
 * date a drip.
 */
const unsettledShot = {
  ...mockShotData,
  datapoints: {
    ...mockShotData.datapoints,
    timeInShot: [3, 5, 6, 40],
    shotWeight: [8, 9, 12, 30],
  },
};

describe("extractOutcomeMetrics", () => {
  it("extracts shot ID", () => {
    const metrics = extractOutcomeMetrics(mockShotData);
    expect(metrics.shotId).toBe("1706547890");
  });

  it("extracts profile name", () => {
    const metrics = extractOutcomeMetrics(mockShotData);
    expect(metrics.profileName).toBe("LMD 9-8 v1.5 (milk)");
  });

  it("normalizes duration to seconds", () => {
    const metrics = extractOutcomeMetrics(mockShotData);
    expect(metrics.totalDurationSec).toBe(34.0);
  });

  it("extracts final weight normalized", () => {
    const metrics = extractOutcomeMetrics(mockShotData);
    expect(metrics.finalWeightG).toBe(38.1);
  });

  it("extracts peak pressure normalized", () => {
    const metrics = extractOutcomeMetrics(mockShotData);
    expect(metrics.peakPressureBar).toBe(9.1);
  });

  it("extracts water pumped normalized", () => {
    const metrics = extractOutcomeMetrics(mockShotData);
    expect(metrics.waterPumpedMl).toBe(54.7);
  });

  it("detects time to first drip", () => {
    const metrics = extractOutcomeMetrics(mockShotData);
    expect(metrics.timeToFirstDripSec).toBe(20.0);
  });

  it("ignores tare noise the scale opened the shot with", () => {
    const metrics = extractOutcomeMetrics(tareShot);
    expect(metrics.timeToFirstDripSec).toBe(10.6);
  });

  it("reports no first drip when the scale never settles below the threshold", () => {
    const metrics = extractOutcomeMetrics(unsettledShot);
    expect(metrics.timeToFirstDripSec).toBeNull();
  });

  it("dates first drip from the sustained rise, not a blip during the fill", () => {
    // londiniumShot33's scale reads 0.6g at 2.5s, during the 0.5 bar fill, and
    // is back at 0g by 2.8s. The rise that stays crosses 0.5g at 6.7s.
    const metrics = extractOutcomeMetrics(
      ShotDataSchema.parse(londiniumShot33),
    );
    expect(metrics.timeToFirstDripSec).toBe(6.7);
  });

  it("detects stable temperature", () => {
    const metrics = extractOutcomeMetrics(mockShotData);
    expect(metrics.tempStability).toBe("stable");
  });

  it("extracts target weight from globalStopConditions", () => {
    const metrics = extractOutcomeMetrics(mockShotData);
    expect(metrics.targetWeightG).toBe(38);
  });
});

describe("generateShotSummary", () => {
  it("includes outcome metrics", () => {
    const summary = generateShotSummary(mockShotData);
    expect(summary.outcomeMetrics.shotId).toBe("1706547890");
  });

  it("includes phases array", () => {
    const summary = generateShotSummary(mockShotData);
    expect(Array.isArray(summary.phases)).toBe(true);
  });
});

describe("formatShotSummary", () => {
  it("formats summary as readable string", () => {
    const summary = generateShotSummary(mockShotData);
    const text = formatShotSummary(summary);

    expect(text).toContain("Shot #1706547890");
    expect(text).toContain("LMD 9-8 v1.5 (milk)");
    expect(text).toContain("Duration:");
    expect(text).toContain("Final Weight:");
  });

  it("renders a phase's events under it", () => {
    // Events render under their phase; pinned here with a planted event so
    // formatting is covered independently of detection.
    const summary = generateShotSummary(mockShotData);
    const [first] = summary.phases;
    if (first === undefined) throw new Error("expected at least one phase");
    first.events = ["pressure fell 2.3 bar in 0.4s at 12.1s"];

    const text = formatShotSummary(summary);

    expect(text).toContain("  Events:");
    expect(text).toContain("    - pressure fell 2.3 bar in 0.4s at 12.1s");
  });

  it("prints each phase's entry, midpoint and exit, with the weight in the cup", () => {
    // The get_shot_data description promises all three readings. The midpoint
    // and every weight used to reach structuredContent only, so a host that
    // forwards only the text never showed them to the model.
    const text = formatShotSummary(
      generateShotSummary(ShotDataSchema.parse(londiniumShot33)),
    );

    expect(text).toContain(
      [
        "Phase 2 (PRESSURE):",
        "  Duration: 24.3s",
        "  Entry: 3.9 bar, 6.7 ml/s, 0.0g in cup",
        "  Mid:   9.1 bar, 0.3 ml/s, 3.5g in cup",
        "  Exit:  6.1 bar, 2.1 ml/s, 37.6g in cup",
      ].join("\n"),
    );
  });

  it("prints N/A with no unit when the scale saw no drip", () => {
    const text = formatOutcomeMetrics(
      extractOutcomeMetrics(mockShotEmptyDatapoints),
    );

    expect(text).toContain("  Time to First Drip: N/A\n");
    expect(text).not.toContain("N/As");
  });

  it("shows target weight comparison when available", () => {
    const summary = generateShotSummary(mockShotData);
    const text = formatShotSummary(summary);

    expect(text).toContain("target: 38g");
  });

  it("shows weight without target when not available", () => {
    const summary = generateShotSummary(mockShotNoTargetWeight);
    const text = formatShotSummary(summary);

    expect(text).toContain("Final Weight: 38.1g");
    // Scoped to the weight line rather than the whole block: other lines
    // legitimately mention a target, so a bare "target:" search would pass or
    // fail for reasons that have nothing to do with the weight.
    expect(text).not.toMatch(/Final Weight:.*target/);
  });
});

describe("formatShotLine", () => {
  it("carries every headline number, the deviations included", () => {
    // list_recent_shots prints this line, and the guidance reads a trend from
    // it: water pumped against final weight and peak pressure, and the
    // deviations shot to shot.
    const line = formatShotLine(
      extractOutcomeMetrics(ShotDataSchema.parse(londiniumShot33)),
    );

    expect(line).toBe(
      "#33 | Londinium | 29.2s | 37.6g of 40g | 63.6ml pumped | peak 9.3 bar | pressure vs target 0.3 bar in PRESSURE phases | first drip 6.7s | temp stable",
    );
  });

  it("adds the temperature deviation when the record carries a target", () => {
    const shot = {
      ...mockShotData,
      datapoints: {
        ...mockShotData.datapoints,
        temperature: [920, 920, 920, 920, 920],
        targetTemperature: [950, 950, 950, 950, 950],
      },
    };

    expect(formatShotLine(extractOutcomeMetrics(shot))).toContain(
      "| temp stable, 3.0C off target",
    );
  });

  it("leaves out a deviation nothing was measured for, rather than print zero", () => {
    const line = formatShotLine(extractOutcomeMetrics(mockShotEmptyDatapoints));

    expect(line).not.toContain("pressure vs target");
    expect(line).not.toContain("off target");
    expect(line).toContain("| first drip N/A |");
  });
});

describe("extractOutcomeMetrics edge cases", () => {
  it("detects temperature drift > 1°C", () => {
    const metrics = extractOutcomeMetrics(mockShotWithTempDrift);
    expect(metrics.tempStability).toContain("drifted");
  });

  it("handles empty datapoints gracefully", () => {
    const metrics = extractOutcomeMetrics(mockShotEmptyDatapoints);
    expect(metrics.totalDurationSec).toBe(0);
    expect(metrics.finalWeightG).toBe(0);
    expect(metrics.peakPressureBar).toBe(0);
  });

  it("returns null targetWeight when not set", () => {
    const metrics = extractOutcomeMetrics(mockShotNoTargetWeight);
    expect(metrics.targetWeightG).toBeNull();
  });
});

describe("deviation from the profile's own targets", () => {
  /** A captured shot with its profile's phases relabelled. */
  function withPhaseTypes(
    shot: typeof londiniumShot33,
    types: string[],
  ): ShotData {
    return ShotDataSchema.parse({
      ...shot,
      profile: { ...shot.profile, phases: types.map((type) => ({ type })) },
    });
  }

  it("measures pressure only in the phases that drive it, on real shots", () => {
    // Londinium lowers its target 8.8 bar -> 6.3 across the PRESSURE phase, so
    // a fixed band would call this shot wrong for tracking it correctly.
    // Measured against its own target it runs about 0.3-0.5 bar off.
    const m33 = extractOutcomeMetrics(ShotDataSchema.parse(londiniumShot33));
    const m32 = extractOutcomeMetrics(ShotDataSchema.parse(londiniumShot32));

    expect(m33.pressureDeviationBar).toBeCloseTo(0.34, 2);
    expect(m32.pressureDeviationBar).toBeCloseTo(0.46, 2);
    expect(formatOutcomeMetrics(m33)).toContain(
      "Pressure vs target: 0.3 bar average deviation in PRESSURE phases",
    );
  });

  it("leaves out a FLOW phase, whose pressure value is a limit", () => {
    // The fill is a FLOW phase at 9 ml/s. It still sends targetPressure: a
    // 4 bar limit, and pressure climbs under it from 0.3 to 3.8 bar. That is
    // the limit working, not a target missed. The same samples, labelled as a
    // PRESSURE phase, count, and the fill becomes most of the answer.
    const shot = ShotDataSchema.parse(londiniumShot33);
    const [fill] = generateShotSummary(shot).phases;
    // The fill is the first 31 samples, 0.2s to 4.7s.
    const fillLimit = (shot.datapoints.targetPressure ?? []).slice(0, 31);

    expect(fill?.type).toBe("FLOW");
    expect(new Set(fillLimit)).toEqual(new Set([40]));
    expect(
      extractOutcomeMetrics(withPhaseTypes(londiniumShot33, ["FLOW", "FLOW"]))
        .pressureDeviationBar,
    ).toBeNull();
    expect(
      extractOutcomeMetrics(
        withPhaseTypes(londiniumShot33, ["PRESSURE", "PRESSURE"]),
      ).pressureDeviationBar,
    ).toBeCloseTo(0.99, 2);
  });

  it("reports null for a profile that drives flow throughout", () => {
    const metrics = extractOutcomeMetrics(
      withPhaseTypes(londiniumShot32, ["FLOW", "FLOW"]),
    );

    expect(metrics.pressureDeviationBar).toBeNull();
    expect(formatOutcomeMetrics(metrics)).toContain(
      "Pressure vs target: not measured, no PRESSURE phase with a target was found",
    );
  });

  it("counts only a PRESSURE phase, not any phase that is not FLOW", () => {
    // A MANUAL phase is not the profile driving pressure either.
    const metrics = extractOutcomeMetrics(
      withPhaseTypes(londiniumShot33, ["FLOW", "MANUAL"]),
    );

    expect(metrics.pressureDeviationBar).toBeNull();
  });

  it("puts the sample at a phase boundary in the phase that starts there", () => {
    // mockShotData's PRESSURE phase starts at its third sample, where the
    // target steps 5 -> 9 bar. That sample is 0.1 bar off. The phase breakdown
    // starts the phase there too, so the two agree on which samples are in it.
    const summary = generateShotSummary(mockShotData);

    expect(summary.phases.map((phase) => phase.samples.entry.pressure)).toEqual(
      [2, 9.1],
    );
    // |9.1-9.0| + |8.5-8.5| + |6.2-8.0|, over three samples.
    expect(summary.outcomeMetrics.pressureDeviationBar).toBeCloseTo(1.9 / 3, 5);
  });

  it("reports null for pressure when the profile names no phases", () => {
    // With no phase list there is no type to read, so no sample can be shown
    // to be pressure-driven. The breakdown says its phases are not available
    // either.
    const shot = withPhaseTypes(londiniumShot33, []);
    const metrics = extractOutcomeMetrics(shot);

    expect(metrics.pressureDeviationBar).toBeNull();
    expect(generateShotSummary(shot).phases).toEqual([]);
    // get_latest_shot_id prints this line without the breakdown, so it must
    // not claim the profile had no PRESSURE phase. The server cannot tell.
    expect(formatOutcomeMetrics(metrics)).toContain(
      "Pressure vs target: not measured, no PRESSURE phase with a target was found",
    );
  });

  it("reports null for both deviations when the record has no timeInShot", () => {
    // pairedSamples needs a time to place each sample, so a record with no
    // time series gives none. Every capture carries one.
    const shot = ShotDataSchema.parse(londiniumShot33);
    const { timeInShot: _, ...datapoints } = shot.datapoints;
    const metrics = extractOutcomeMetrics({
      ...shot,
      datapoints: {
        ...datapoints,
        targetTemperature: (shot.datapoints.temperature ?? []).map(() => 930),
      },
    });

    expect(metrics.pressureDeviationBar).toBeNull();
    expect(metrics.tempDeviationC).toBeNull();
  });

  it("ignores the soak, where the profile sets no pressure at all", () => {
    // Londinium soaks from 4.9s to 14.7s with targetPressure 0: 65 of its 191
    // samples, all after the fill. The soak lies inside the PRESSURE phase, so
    // the phase type does not leave it out; the `> 0` rule does. Counted as
    // "asked for 0 bar", the soak would more than double the answer.
    const shot = ShotDataSchema.parse(londiniumShot33);
    const times = shot.datapoints.timeInShot ?? [];
    const soakTimes = (shot.datapoints.targetPressure ?? []).flatMap(
      (target, i) =>
        target <= 0 ? [normalizeValue(times[i] ?? 0, "timeInShot")] : [],
    );
    const [, extraction] = derivePhaseRegions(londiniumShot33);

    expect(soakTimes).toHaveLength(65);
    expect(Math.min(...soakTimes)).toBe(4.9);
    expect(Math.max(...soakTimes)).toBe(14.7);
    expect(extraction?.label).toBe("Pressure");
    expect(extraction?.start).toBe(4.9);
    expect(extractOutcomeMetrics(shot).pressureDeviationBar).toBeCloseTo(
      0.34,
      2,
    );
  });

  it("reports null when the shot record carries no target for the metric", () => {
    // Neither captured shot records targetTemperature at all.
    const metrics = extractOutcomeMetrics(
      ShotDataSchema.parse(londiniumShot33),
    );

    expect(metrics.tempDeviationC).toBeNull();
    expect(formatOutcomeMetrics(metrics)).not.toContain("off target");
  });

  it("measures temperature against a commanded target", () => {
    const shot = {
      ...mockShotData,
      datapoints: {
        ...mockShotData.datapoints,
        temperature: [930, 940, 950, 960, 950],
        targetTemperature: [950, 950, 950, 950, 950],
      },
    };

    // |93-95| + |94-95| + 0 + |96-95| + 0, over five samples.
    expect(extractOutcomeMetrics(shot).tempDeviationC).toBeCloseTo(0.8, 5);
  });

  it("counts only the instants the time series reaches", () => {
    // The same readings, but the record's times stop after three instants.
    // The last two have no place in the shot, so they are not samples. This
    // is the rule the collapse detector has always used. The deviation used to
    // count them anyway and report 0.8.
    const shot = {
      ...mockShotData,
      datapoints: {
        ...mockShotData.datapoints,
        timeInShot: [0, 100, 200],
        temperature: [930, 940, 950, 960, 950],
        targetTemperature: [950, 950, 950, 950, 950],
      },
    };

    // |93-95| + |94-95| + 0, over three samples.
    expect(extractOutcomeMetrics(shot).tempDeviationC).toBeCloseTo(1, 5);
  });

  it("separates a steady-but-wrong boiler from a wobbling one", () => {
    // The case the spread cannot see: held rock steady, three degrees cold.
    const shot = {
      ...mockShotData,
      datapoints: {
        ...mockShotData.datapoints,
        temperature: [920, 920, 920, 920, 920],
        targetTemperature: [950, 950, 950, 950, 950],
      },
    };
    const metrics = extractOutcomeMetrics(shot);

    expect(metrics.tempStability).toBe("stable");
    expect(metrics.tempDeviationC).toBeCloseTo(3, 5);
    expect(formatOutcomeMetrics(metrics)).toContain("stable, 3.0C off target");
  });
});

describe("generateShotSummary edge cases", () => {
  it("returns empty phases for shot with no time data", () => {
    const summary = generateShotSummary(mockShotEmptyDatapoints);
    expect(summary.phases).toEqual([]);
  });
});

/** Real captures, which both the server and the chart read. */
const capturedShots = [
  ["londiniumShot33", londiniumShot33],
  ["londiniumShot32", londiniumShot32],
] as const;

/**
 * The chart and `get_shot_data` are two implementations of one rule, one in
 * each package. These assertions are what keeps them one rule.
 *
 * They run against `londiniumShot33`/`32` — ~190 and ~170 samples captured off a
 * real machine — rather than `mockShotData`'s five points at ten-second spacing,
 * because the divergence they pin was invisible at that resolution.
 */
describe("phase segmentation agrees with the chart", () => {
  for (const [name, shot] of capturedShots) {
    // Through the client's own boundary schema, not straight into the analysis
    // functions. It is what the machine's payload has to survive in production,
    // so a captured fixture that could not survive it would be a fixture of
    // something the server never actually sees.
    const parsed = ShotDataSchema.parse(shot);

    it(`${name}: same phase count and boundaries as derivePhaseRegions`, () => {
      const { phases } = generateShotSummary(parsed);
      const regions = derivePhaseRegions(shot);

      expect(phases).toHaveLength(regions.length);
      // The chart's region edges are converted times, so their difference
      // carries binary rounding. The machine's times are whole tenths, so
      // rounding that difference to a tenth recovers the exact duration.
      expect(phases.map((phase) => phase.durationSec)).toEqual(
        regions.map(
          (region) => Math.round((region.end - region.start) * 10) / 10,
        ),
      );
    });

    it(`${name}: names the profile's own two phases, none of them empty`, () => {
      const { phases } = generateShotSummary(parsed);

      expect(phases.map((phase) => phase.type)).toEqual(["FLOW", "PRESSURE"]);
      for (const phase of phases) {
        expect(phase.durationSec).toBeGreaterThan(0);
      }
    });
  }

  it("reports a phase's duration in exact tenths, as the machine timed it", () => {
    // Phase 2 of shot 33 runs from 4.9s to 29.2s. Subtracting the two times
    // after conversion gives 24.299999999999997, and the text printed it.
    const summary = generateShotSummary(ShotDataSchema.parse(londiniumShot33));

    expect(summary.phases.map((phase) => phase.durationSec)).toEqual([
      4.7, 24.3,
    ]);
    expect(formatShotSummary(summary)).toContain("  Duration: 24.3s");
  });

  it("keeps only the strongest boundaries a two-phase profile has room for", () => {
    // Three pressure steps over 10 raw units, but the profile names two phases,
    // so only the largest survives.
    const { phases } = generateShotSummary(mockShotData);

    expect(phases).toHaveLength(2);
    expect(phases.map((phase) => phase.type)).toEqual(["FLOW", "PRESSURE"]);
  });

  it("finds a transition after the pressure target stops being reported", () => {
    // targetPumpFlow outlives targetPressure, so the boundary walk reads both
    // series.
    const shot = {
      ...mockShotData,
      datapoints: {
        ...mockShotData.datapoints,
        targetPressure: [20, 20],
        targetPumpFlow: [40, 40, 40, 0, 0],
      },
    };

    const { phases } = generateShotSummary(shot);

    expect(phases).toHaveLength(2);
    expect(phases[1]?.durationSec).toBeGreaterThan(0);
  });

  it("falls back to UNKNOWN for a phase the firmware sent without a type", () => {
    const shot = {
      ...mockShotData,
      profile: {
        ...mockShotData.profile,
        phases: [{ stopConditions: { time: 5000 } }, { type: "PRESSURE" }],
      },
    };

    expect(generateShotSummary(shot).phases.map((phase) => phase.type)).toEqual(
      ["UNKNOWN", "PRESSURE"],
    );
  });

  it("returns phases in time order when the strongest boundary comes last", () => {
    // Candidates are ranked by strength to decide which survive the cap, then
    // put back in time order. Here the later boundary is the stronger one
    // (90 raw units vs 40), so ranking alone would emit them backwards.
    const shot = {
      id: "42",
      duration: 300,
      datapoints: {
        timeInShot: [0, 50, 100, 150, 200, 250, 300],
        targetPressure: [20, 20, 60, 60, 60, 150, 150],
        targetPumpFlow: [40, 40, 40, 40, 40, 40, 40],
        pressure: [18, 21, 58, 61, 60, 148, 149],
        pumpFlow: [40, 38, 30, 28, 26, 20, 18],
        shotWeight: [0, 0, 20, 60, 110, 180, 240],
      },
      profile: {
        name: "Three phases",
        phases: [{ type: "FLOW" }, { type: "PRESSURE" }, { type: "DECLINE" }],
      },
    };

    const { phases } = generateShotSummary(shot);

    expect(phases.map((phase) => phase.type)).toEqual([
      "FLOW",
      "PRESSURE",
      "DECLINE",
    ]);
    // Strictly increasing, and abutting: 0-10s, 10-25s, 25-30s.
    expect(phases.map((phase) => phase.durationSec)).toEqual([10, 15, 5]);
  });

  it("survives a target series that outlives the time series", () => {
    // The upstream boundary schema requires neither series to match the other's
    // length, and this firmware is documented to disagree with itself about
    // shapes. A boundary past the end of `timeInShot` must not throw or emit
    // NaN — it reads as time zero, which is what the guards in the mapper do.
    const shot = {
      id: "43",
      duration: 200,
      datapoints: {
        timeInShot: [0, 100, 200],
        targetPressure: [20, 20, 20, 20, 90, 90],
        targetPumpFlow: [40, 40, 40, 40, 40, 40],
        pressure: [18, 21, 19],
        pumpFlow: [40, 38, 30],
        shotWeight: [0, 10, 40],
      },
      profile: {
        name: "Ragged",
        phases: [{ type: "FLOW" }, { type: "PRESSURE" }],
      },
    };

    const { phases } = generateShotSummary(shot);

    expect(phases).toHaveLength(2);
    for (const phase of phases) {
      expect(Number.isFinite(phase.durationSec)).toBe(true);
    }
  });

  it("leaves events empty for the real captured shots", () => {
    for (const shot of [londiniumShot33, londiniumShot32]) {
      const { phases } = generateShotSummary(ShotDataSchema.parse(shot));
      expect(phases.flatMap((phase) => phase.events)).toEqual([]);
    }
  });

  it("attributes a collapse to the phase it started in, exactly once", () => {
    // 9 bar held through a two-phase profile, then 3 bar lost in 0.7s well
    // inside the second phase.
    const pressure = [
      9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 8.4, 7.6, 6.8, 6.2, 6, 6, 6, 6,
    ];
    const shot = {
      id: "44",
      duration: Math.round((10 + (pressure.length - 1) * 0.15) * 10),
      datapoints: {
        timeInShot: pressure.map((_, i) => Math.round((10 + i * 0.15) * 10)),
        pressure: pressure.map((v) => Math.round(v * 10)),
        // A flow handover at index 5 is the only boundary, so the collapse at
        // index 10 lands unambiguously inside phase 2.
        targetPressure: pressure.map(() => 90),
        targetPumpFlow: pressure.map((_, i) => (i < 5 ? 20 : 0)),
        shotWeight: pressure.map((_, i) => i * 10),
        pumpFlow: pressure.map(() => 20),
      },
      profile: {
        name: "Collapse",
        phases: [{ type: "FLOW" }, { type: "PRESSURE" }],
      },
    };

    const summary = generateShotSummary(shot);
    const all = summary.phases.flatMap((phase) => phase.events);

    expect(all).toHaveLength(1);
    expect(summary.phases[1]?.events).toEqual(all);
    // Exact, not a pattern: a pattern of digits passes a wrong number. The
    // numbers are the measured fall; collapse.test.ts says how they are formed.
    expect(all[0]).toBe(
      "pressure fell 3.0 bar in 0.7s from 11.4s while the target held at 9.0 bar",
    );
    // The prose block renders it under its phase.
    const text = formatShotSummary(summary);
    expect(text).toContain("  Events:");
    expect(text).toContain(`    - ${all[0]}`);
  });

  it("reports no phases, and says so, when the profile names none", () => {
    const shot = { ...mockShotData, profile: { name: "Manual" } };
    const summary = generateShotSummary(shot);

    expect(summary.phases).toEqual([]);
    expect(formatShotSummary(summary)).toContain(
      "Not available: this shot's profile does not name any phases.",
    );
  });
});

/**
 * Two falls, one in each phase of a two-phase profile with these phase types.
 * Raw x10 units, at the machine's ~0.15 s cadence. The flow target switches off
 * at sample 16, between the falls, so that is the only phase boundary. The
 * pressure value is 9 bar throughout: a target in a PRESSURE phase, and a limit
 * in a FLOW phase.
 */
function fallInEachPhase(types: [string, string]) {
  const pressure = [
    ...Array<number>(8).fill(9),
    ...[8.4, 7.6, 6.8, 6.2],
    ...Array<number>(8).fill(6),
    ...[5.4, 4.6, 3.8, 3.2],
    ...Array<number>(8).fill(3),
  ];
  return {
    id: "45",
    duration: Math.round((10 + (pressure.length - 1) * 0.15) * 10),
    datapoints: {
      timeInShot: pressure.map((_, i) => Math.round((10 + i * 0.15) * 10)),
      pressure: pressure.map((v) => Math.round(v * 10)),
      targetPressure: pressure.map(() => 90),
      targetPumpFlow: pressure.map((_, i) => (i < 16 ? 20 : 0)),
      pumpFlow: pressure.map(() => 20),
      shotWeight: pressure.map((_, i) => i * 10),
    },
    profile: {
      name: "Two falls",
      phases: types.map((type) => ({ type })),
    },
  };
}

/**
 * A FLOW phase that lowers its flow from 4 ml/s to 2 at 10 s, under a steady
 * 9 bar pressure limit. Pressure follows the flow from 8 bar down to 4 in one
 * second, at 0.2 s cadence. The machine did what the profile told it to, and
 * nothing collapsed.
 */
const flowStepShot = (() => {
  const time = Array.from({ length: 100 }, (_, i) => i * 2);
  const flow = time.map((t) => (t < 100 ? 40 : 20));
  return {
    id: "46",
    duration: 198,
    datapoints: {
      timeInShot: time,
      pressure: time.map((t) =>
        t < 100 ? 80 : t >= 110 ? 40 : Math.round(80 - ((t - 100) / 10) * 40),
      ),
      targetPressure: time.map(() => 90),
      targetPumpFlow: flow,
      pumpFlow: flow,
      shotWeight: time.map((t) => Math.max(0, t - 40)),
    },
    profile: { name: "Flow step", phases: [{ type: "FLOW" }] },
  };
})();

/**
 * The chart shades a band over each pressure fall, and the server reports each
 * fall in its tool text. Both sides run `@gaggiuino/shot-graph/collapse`, and
 * each side gives it its own phase segmentation. The detector reports a fall
 * only in a PRESSURE phase, so a profile that names no phases gets none, and
 * the server reports each fall under the phase it began in. These tests fail
 * when either side changes the phases it passes, or measures a fall some other
 * way: the band and the event must read as the same sentence.
 */
describe("collapse bands agree with the chart", () => {
  const shots = [
    ...capturedShots,
    ["a synthetic collapse", collapseShot],
    [
      "a fall in each of two PRESSURE phases",
      fallInEachPhase(["PRESSURE", "PRESSURE"]),
    ],
    [
      "a fall in a FLOW phase, then one in a PRESSURE phase",
      fallInEachPhase(["FLOW", "PRESSURE"]),
    ],
    ["a commanded flow step under a pressure limit", flowStepShot],
    [
      "a collapse on a profile that names no phases",
      { ...collapseShot, profile: { name: "Manual" } },
    ],
  ] as const;

  for (const [name, shot] of shots) {
    it(`${name}: one band for each event the server reports`, () => {
      const { phases } = generateShotSummary(ShotDataSchema.parse(shot));

      expect(extractCollapses(shot).map(describePressureCollapse)).toEqual(
        phases.flatMap((phase) => phase.events),
      );
    });
  }

  it("draws the synthetic collapse at the times the server reports", () => {
    const summary = generateShotSummary(ShotDataSchema.parse(collapseShot));

    expect(shotEvents(summary)).toEqual([
      "Phase 2 (PRESSURE): pressure fell 3.0 bar in 0.7s from 11.1s while the target held at 9.0 bar",
    ]);
    // The band's edges, exactly: 11.1 s, and 0.7 s later.
    expect(
      extractCollapses(collapseShot).map(({ endSec, startSec }) => [
        startSec,
        endSec,
      ]),
    ).toEqual([[11.1, 11.8]]);
  });

  it("reports a fall in each PRESSURE phase, so a phase filter on either side shows", () => {
    const summary = generateShotSummary(
      ShotDataSchema.parse(fallInEachPhase(["PRESSURE", "PRESSURE"])),
    );

    expect(summary.phases.map((phase) => phase.events.length)).toEqual([1, 1]);
  });

  it("reports no fall in a FLOW phase, whose pressure value is a limit", () => {
    // The same two falls. The first is in a FLOW phase now, so only the second
    // is reported, on both sides.
    const shot = fallInEachPhase(["FLOW", "PRESSURE"]);
    const summary = generateShotSummary(ShotDataSchema.parse(shot));

    expect(summary.phases.map((phase) => phase.events.length)).toEqual([0, 1]);
    expect(extractCollapses(shot)).toHaveLength(1);
  });

  it("reports no collapse for a flow step, so the answer does not contradict itself", () => {
    // The headline says no PRESSURE phase had a target. An event saying that a
    // target held would contradict it in the same answer, and the dial-in
    // policy would throw the shot away as a puck failure.
    const summary = generateShotSummary(ShotDataSchema.parse(flowStepShot));

    expect(shotEvents(summary)).toEqual([]);
    expect(extractCollapses(flowStepShot)).toEqual([]);
    const headline = formatShotHeadline(summary);
    expect(headline).toContain(
      "Pressure vs target: not measured, no PRESSURE phase with a target was found",
    );
    expect(headline).not.toContain("=== Events ===");
    expect(headline).not.toContain("pressure fell");
  });
});

/**
 * First drip is one function, `@gaggiuino/shot-graph/firstDrip`. Both
 * `get_shot_data` and the chart's marker call it, and the model reads both: the
 * chart's time reaches it through the model context. These tests fail when
 * either side stops calling the shared rule. The tare shapes are here because
 * the chart once marked the tare itself.
 */
describe("first drip agrees with the chart", () => {
  const shots = [
    ...capturedShots,
    ["the tare shape", tareShot],
    ["a scale that never settles", unsettledShot],
  ] as const;

  for (const [name, shot] of shots) {
    it(`${name}: same time as the chart's marker`, () => {
      const metrics = extractOutcomeMetrics(ShotDataSchema.parse(shot));
      const marker = extractAnnotations(shot).find(
        (annotation) => annotation.metric === "firstDrip",
      );

      expect(marker?.time ?? null).toBe(metrics.timeToFirstDripSec);
    });
  }
});

/**
 * The server and the chart both convert a raw shot through
 * `@gaggiuino/shot-graph/scaling`. These tests run both over the same captures
 * and require the same numbers, so a consumer whose conversion disagrees with
 * the other's fails here. A consumer that divides for itself and gets the same
 * answer passes, and so does a field both read raw: `scaling.test.ts` pins
 * which fields are scaled. `tools.test.ts` does the same for every series the
 * chart draws.
 */
describe("unit conversion agrees with the chart", () => {
  for (const [name, shot] of capturedShots) {
    const metrics = extractOutcomeMetrics(ShotDataSchema.parse(shot));

    it(`${name}: same duration and final weight as the chart header`, () => {
      const meta = extractMeta(shot);

      expect(meta.duration).toBe(metrics.totalDurationSec);
      expect(meta.weight).toBe(metrics.finalWeightG);
    });

    it(`${name}: same peak pressure as the chart's annotation`, () => {
      const peak = extractAnnotations(shot).find(
        (annotation) => annotation.metric === "peakPressure",
      );

      expect(peak?.value).toBe(metrics.peakPressureBar);
    });
  }
});
