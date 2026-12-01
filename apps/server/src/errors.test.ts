import { describe, expect, it } from "vitest";
import {
  describeUpstreamError,
  MalformedUpstreamError,
  UpstreamHttpError,
} from "./errors";

describe("describeUpstreamError", () => {
  describe("a body that is not JSON", () => {
    it("points at GAGGIUINO_URL, not at a machine that may be off", () => {
      const text = describeUpstreamError(
        new MalformedUpstreamError(
          "/api/system/status",
          "body is not JSON (content-type text/html): <title>Router login</title>",
          true,
        ),
        "http://192.168.1.20",
      );

      expect(text).toContain("http://192.168.1.20");
      expect(text).toContain("<title>Router login</title>");
      expect(text).toContain("GAGGIUINO_URL");
      expect(text).not.toContain("powered off");
    });

    it("keeps the firmware advice for JSON of the wrong shape", () => {
      const text = describeUpstreamError(
        new MalformedUpstreamError("/api/shots/1", "datapoints: required"),
        "http://192.168.1.20",
      );

      expect(text).toContain("could not understand: datapoints: required");
      expect(text).not.toContain("GAGGIUINO_URL");
    });
  });

  describe("a 501", () => {
    it("quotes the machine and says a retry will not help", () => {
      const text = describeUpstreamError(
        new UpstreamHttpError(
          501,
          "Not Implemented",
          "/api/profile-select/15",
          "The fake Gaggiuino is read-only.",
        ),
        "http://192.168.1.20",
      );

      expect(text).toContain("HTTP 501");
      expect(text).toContain("It said: The fake Gaggiuino is read-only.");
      expect(text).toContain("Retrying will not help");
      expect(text).not.toContain("then retry");
    });

    it("still reads when the machine sent no reason", () => {
      const text = describeUpstreamError(
        new UpstreamHttpError(501, "Not Implemented", "/api/maintenance"),
        "http://192.168.1.20",
      );

      expect(text).toBe(
        "The Gaggiuino machine does not support /api/maintenance (HTTP 501), so it did nothing. Retrying will not help.",
      );
    });
  });
});
