import { describe, expect, it } from "vitest";
import { londiniumShot32, londiniumShot33 } from "./__fixtures__/chart-data";
import { shotCsv, shotCsvFilename } from "./csv";
import { toChartData } from "./normalize";
import { type ChartDataPoint, type ShotMeta } from "./types";

const meta = (id: string): ShotMeta => ({
  duration: 30,
  id,
  profileName: "Londinium",
  weight: 36,
});

const points: ChartDataPoint[] = [
  { pressure: 2.1, pressureCmp: 1.9, shotWeight: 0, time: 0 },
  { pressure: 9.1, pressureCmp: 8.7, shotWeight: 1.4, time: 0.1 },
];

describe("shotCsv", () => {
  it("labels columns with their units", () => {
    const header = shotCsv(points, false).split("\n")[0];
    expect(header).toBe(
      "time_s,pressure_bar,target_pressure_bar,pump_flow_ml_s,target_pump_flow_ml_s,weight_flow_g_s,weight_g,temperature_c",
    );
  });

  it("writes the normalized values, blanking absent series", () => {
    expect(shotCsv(points, false).split("\n")[1]).toBe("0,2.1,,,,,0,");
  });

  it("omits comparison columns when there is no comparison", () => {
    expect(shotCsv(points, false)).not.toContain("cmp_");
  });

  it("appends comparison columns when overlaying a second shot", () => {
    const lines = shotCsv(points, true).split("\n");
    expect(lines[0]).toContain("cmp_pressure_bar");
    expect(lines[1]).toBe("0,2.1,,,,,0,,1.9,,,,,,");
  });

  it("exports a row per datapoint plus the header", () => {
    expect(shotCsv(points, false).split("\n")).toHaveLength(3);
  });

  it("exports a real capture in real units", () => {
    // The whole path from the wire: tenths in, bar, ml/s, g and °C out.
    const lines = shotCsv(toChartData(londiniumShot33), false).split("\n");
    expect(lines).toHaveLength(192);
    expect(lines[1]).toBe("0.2,0.4,4,0,9,0,0.2,94.5");
    expect(lines.at(-1)).toBe("29.2,6.1,6.3,2.1,3,3.4,37.6,95");
  });

  it("exports a real comparison in real units", () => {
    const lines = shotCsv(
      toChartData(londiniumShot33, londiniumShot32),
      true,
    ).split("\n");
    expect(lines[1]).toBe("0.2,0.4,4,0,9,0,0.2,94.5,0.3,4,0,9,0,0.1,94");
  });
});

describe("shotCsvFilename", () => {
  it("names a single shot", () => {
    expect(shotCsvFilename(meta("33"))).toBe("shot-33.csv");
  });

  it("names both shots when comparing", () => {
    expect(shotCsvFilename(meta("33"), meta("32"))).toBe("shot-33-vs-32.csv");
  });
});
