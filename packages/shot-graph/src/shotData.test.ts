import {
  MalformedToolResultError,
  readToolJson,
  ShapeError,
} from "@gaggiuino/ui";
import { type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import {
  emptyShot,
  londiniumShot32,
  londiniumShot33,
  quickShot,
  singleSampleShot,
} from "./__fixtures__/chart-data";
import { extractMeta } from "./normalize";
import { checkShotData } from "./shotData";

/** A shot as the server sends it: JSON text, parsed back. */
function overTheWire(shot: unknown): unknown {
  return JSON.parse(JSON.stringify(shot));
}

type Key = number | string;

/**
 * A real capture with the value at `path` replaced. With no `value`, the key
 * is removed, as if the server had not sent it.
 */
function shotWith(path: readonly Key[], ...value: [unknown?]): unknown {
  const shot = overTheWire(londiniumShot33);
  let parent = shot as Record<Key, unknown>;
  for (const key of path.slice(0, -1)) {
    parent = parent[key] as Record<Key, unknown>;
  }
  const last = path.at(-1) ?? "";
  if (value.length === 0) Reflect.deleteProperty(parent, last);
  else parent[last] = value[0];
  return shot;
}

/** The path `checkShotData` names for this document. */
function failingPath(document: unknown): string {
  try {
    checkShotData(document);
  } catch (error) {
    if (error instanceof ShapeError) return error.path;
    throw error;
  }
  throw new Error("checkShotData accepted the document");
}

/** The error the app shows for this document. */
function readError(document: unknown): MalformedToolResultError {
  const result: CallToolResult = {
    content: [{ text: JSON.stringify(document), type: "text" }],
  };
  try {
    readToolJson(result, "get_shot_raw_json", checkShotData);
  } catch (error) {
    if (error instanceof MalformedToolResultError) return error;
    throw error;
  }
  throw new Error("readToolJson accepted the document");
}

describe("checkShotData accepts what the server sends", () => {
  it.each([
    ["londiniumShot33", londiniumShot33],
    ["londiniumShot32", londiniumShot32],
    ["quickShot", quickShot],
    ["emptyShot", emptyShot],
    ["singleSampleShot", singleSampleShot],
  ])("accepts the %s fixture", (_name, shot) => {
    const document = overTheWire(shot);
    // Returned as it is, not copied.
    expect(checkShotData(document)).toBe(document);
  });

  it("accepts the least the server's schema allows", () => {
    // `ShotDataSchema` requires these four and nothing inside `profile`. A
    // check that asked for more would blank the chart for a real shot.
    expect(() =>
      checkShotData({ datapoints: {}, duration: 0, id: "1", profile: {} }),
    ).not.toThrow();
  });

  it("keeps keys it does not know, and does not check them", () => {
    const document = shotWith(["datapoints", "targetTemperature"], "unread");
    expect(checkShotData(document)).toMatchObject({
      datapoints: { targetTemperature: "unread" },
    });
    expect(checkShotData(shotWith(["firmware"], 7))).toMatchObject({
      firmware: 7,
    });
    expect(
      checkShotData(shotWith(["profile", "recipe"], { ratio: 2 })),
    ).toMatchObject({ profile: { recipe: { ratio: 2 } } });
  });
});

describe("checkShotData names the first value that is wrong", () => {
  it.each(["id", "duration", "datapoints", "profile"])(
    "names %s when it is missing",
    (field) => {
      expect(failingPath(shotWith([field]))).toBe(field);
    },
  );

  it("names the whole response when it is not an object", () => {
    expect(failingPath([londiniumShot33])).toBe("");
  });

  it("refuses an id the server would have sent as a string", () => {
    expect(failingPath(shotWith(["id"], 33))).toBe("id");
  });

  it.each([
    "timeInShot",
    "pressure",
    "temperature",
    "shotWeight",
    "weightFlow",
    "waterPumped",
    "pumpFlow",
    "targetPressure",
    "targetPumpFlow",
  ])("names the sample in %s that is a string", (series) => {
    expect(failingPath(shotWith(["datapoints", series], [0, 1, "91"]))).toBe(
      `datapoints.${series}[2]`,
    );
  });

  it("names a series that is not an array", () => {
    expect(failingPath(shotWith(["datapoints", "pressure"], { 0: 91 }))).toBe(
      "datapoints.pressure",
    );
  });

  it("names a sample that is null", () => {
    // JSON writes a hole as null. Read as a number, null is 0, so the chart
    // would draw a drop to zero that the machine never measured.
    expect(failingPath(shotWith(["datapoints", "shotWeight", 4], null))).toBe(
      "datapoints.shotWeight[4]",
    );
  });

  it.each([
    ["profile.name", ["profile", "name"], 7],
    ["profile.waterTemperature", ["profile", "waterTemperature"], "95"],
    ["profile.globalStopConditions", ["profile", "globalStopConditions"], 40],
    [
      "profile.globalStopConditions.weight",
      ["profile", "globalStopConditions"],
      { weight: "40" },
    ],
    [
      "profile.globalStopConditions.time",
      ["profile", "globalStopConditions"],
      { time: "40" },
    ],
    ["profile.phases", ["profile", "phases"], "FLOW"],
    ["profile.phases[1]", ["profile", "phases", 1], "PRESSURE"],
    ["profile.phases[1].type", ["profile", "phases", 1, "type"], 2],
    [
      "profile.phases[0].stopConditions",
      ["profile", "phases", 0, "stopConditions"],
      5,
    ],
    [
      "profile.phases[0].stopConditions.time",
      ["profile", "phases", 0, "stopConditions", "time"],
      "5000",
    ],
  ] satisfies [string, Key[], unknown][])(
    "names %s when its type is wrong",
    (expected, path, value) => {
      expect(failingPath(shotWith(path, value))).toBe(expected);
    },
  );
});

describe("readToolJson with checkShotData", () => {
  it("reports a missing duration instead of drawing NaN", () => {
    const document = shotWith(["duration"]);
    // What the header would have shown with no check.
    expect(extractMeta(document as never).duration).toBeNaN();

    const error = readError(document);
    expect(error.path).toBe("duration");
    expect(error.message).toBe(
      "get_shot_raw_json returned a response with an unexpected shape: duration should be a number, but it is missing",
    );
  });

  it("reports a missing profile instead of throwing in render", () => {
    const document = shotWith(["profile"]);
    // What render would have thrown with no check.
    expect(() => extractMeta(document as never)).toThrowError(TypeError);

    expect(readError(document).message).toBe(
      "get_shot_raw_json returned a response with an unexpected shape: profile should be an object, but it is missing",
    );
  });

  it("reports a sample sent as a string", () => {
    const error = readError(shotWith(["datapoints", "shotWeight", 10], "91"));
    expect(error.path).toBe("datapoints.shotWeight[10]");
    expect(error.message).toContain(
      "datapoints.shotWeight[10] should be a number, but it is a string",
    );
  });
});
