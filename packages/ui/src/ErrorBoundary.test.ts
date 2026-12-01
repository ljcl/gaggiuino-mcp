import { describe, expect, it } from "vitest";
import { describeRenderError } from "./ErrorBoundary";

describe("describeRenderError", () => {
  it("says what failed, then the error's own message", () => {
    expect(describeRenderError(new TypeError("x is not a function"))).toBe(
      "This view stopped with an error while drawing: x is not a function",
    );
  });

  it("ends the sentence when the error has no message", () => {
    expect(describeRenderError(new Error(""))).toBe(
      "This view stopped with an error while drawing.",
    );
  });
});
