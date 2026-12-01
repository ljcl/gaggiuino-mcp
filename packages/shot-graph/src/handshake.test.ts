import { describe, expect, it } from "vitest";
import { HANDSHAKE } from "./handshake";

describe("HANDSHAKE", () => {
  it("declares both display modes the toolbar can ask for", () => {
    // `ui/initialize` sends this as `appCapabilities`. Without "fullscreen" a
    // host may decline the request, and the fullscreen button does nothing.
    expect(HANDSHAKE.capabilities.availableDisplayModes).toEqual([
      "inline",
      "fullscreen",
    ]);
  });
});
