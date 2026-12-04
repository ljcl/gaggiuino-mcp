import { describe, expect, it } from "vitest";
import {
  checkArray,
  checkNumber,
  checkObject,
  checkString,
  childPath,
  ShapeError,
} from "./shape";

/** The `ShapeError` a check throws for this value. */
function shapeErrorOf(check: () => unknown): ShapeError {
  try {
    check();
  } catch (error) {
    if (error instanceof ShapeError) return error;
    throw error;
  }
  throw new Error("the check accepted the value");
}

describe("childPath", () => {
  it("joins a field to its parent with a dot", () => {
    expect(childPath("datapoints", "pressure")).toBe("datapoints.pressure");
  });

  it("starts a field at the top of the document with no dot", () => {
    expect(childPath("", "duration")).toBe("duration");
  });

  it("puts an element index in brackets", () => {
    expect(childPath("datapoints.pressure", 3)).toBe("datapoints.pressure[3]");
  });
});

describe("checkObject", () => {
  it("returns an object as it is", () => {
    const value = { id: "33" };
    expect(checkObject(value, "")).toBe(value);
  });

  it.each([
    [null, "null"],
    [[], "an array"],
    ["{}", "a string"],
    [undefined, "missing"],
  ])("refuses %j and calls it %s", (value, described) => {
    const error = shapeErrorOf(() => checkObject(value, "profile"));
    expect(error.path).toBe("profile");
    expect(error.message).toBe(
      `profile should be an object, but it is ${described}`,
    );
  });
});

describe("checkArray", () => {
  it("returns an array as it is", () => {
    const value = [1, 2];
    expect(checkArray(value, "")).toBe(value);
  });

  it("refuses an object", () => {
    expect(shapeErrorOf(() => checkArray({}, "phases")).message).toBe(
      "phases should be an array, but it is an object",
    );
  });
});

describe("checkNumber", () => {
  it("returns a number, zero included", () => {
    expect(checkNumber(0, "duration")).toBe(0);
  });

  it.each([
    ["91", "a string"],
    [true, "a boolean"],
    [null, "null"],
  ])("refuses %j and calls it %s", (value, described) => {
    expect(shapeErrorOf(() => checkNumber(value, "x")).message).toBe(
      `x should be a number, but it is ${described}`,
    );
  });
});

describe("checkString", () => {
  it("returns a string, the empty one included", () => {
    expect(checkString("", "id")).toBe("");
  });

  it("refuses a number", () => {
    expect(shapeErrorOf(() => checkString(33, "id")).message).toBe(
      "id should be a string, but it is a number",
    );
  });
});

describe("ShapeError", () => {
  it("calls the empty path the response", () => {
    expect(new ShapeError("", "an object", []).message).toBe(
      "the response should be an object, but it is an array",
    );
  });
});
