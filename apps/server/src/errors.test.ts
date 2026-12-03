import { describe, expect, it } from "vitest";
import {
  describeUpstreamError,
  MalformedUpstreamError,
  UnusableIdError,
  UpstreamHttpError,
  UpstreamUnreachableError,
  unreachableLogFields,
} from "./errors";

describe("describeUpstreamError", () => {
  describe("an unreachable machine", () => {
    const refused = new UpstreamUnreachableError(3, "Unable to connect.");
    const unresolved = new UpstreamUnreachableError(
      3,
      "getaddrinfo ENOTFOUND gaggiuino.local",
      true,
    );

    it("keeps the text for an IP address exactly as it was", () => {
      // list_profiles embeds this text in its note, and the advice is right
      // for an address that needs no lookup.
      expect(describeUpstreamError(refused, "http://192.168.1.20")).toBe(
        "Could not reach the Gaggiuino machine at http://192.168.1.20. The machine may be powered off, asleep, or unreachable on the network. Ask the user to check that it is turned on and connected.",
      );
    });

    it("adds the mDNS hint for a .local name", () => {
      // A runtime that reports a failed lookup like a refused connection
      // still gets the hint, because it keys on the name.
      const text = describeUpstreamError(refused, "http://gaggiuino.local");

      expect(text).toContain("may be powered off");
      expect(text).toContain("mDNS");
      expect(text).toContain("set GAGGIUINO_URL to the machine's IP address");
    });

    it("leaves the hint out for an IP address", () => {
      expect(
        describeUpstreamError(refused, "http://192.168.1.20"),
      ).not.toContain("mDNS");
    });

    it("says a .local name did not resolve, and why it might not", () => {
      const text = describeUpstreamError(unresolved, "http://gaggiuino.local");

      expect(text).toContain(
        "the name gaggiuino.local did not resolve to an address, so no request was sent",
      );
      expect(text).toContain("mDNS");
      expect(text).toContain("Docker");
      expect(text).toContain("GAGGIUINO_URL");
      // The runtime's own words go to the log, not to the model.
      expect(text).not.toContain("ENOTFOUND");
    });

    it("points at the host name when an ordinary name did not resolve", () => {
      const text = describeUpstreamError(
        unresolved,
        "http://espresso.example.lan",
      );

      expect(text).toContain("the name espresso.example.lan did not resolve");
      expect(text).toContain("check the host name in GAGGIUINO_URL");
      expect(text).not.toContain("mDNS");
    });

    it("still names a host it cannot parse out of the URL", () => {
      // getMachineUrl() is validated at startup, but this text is built on a
      // failure path and must not throw there.
      expect(describeUpstreamError(unresolved, "gaggiuino.local")).toContain(
        "the name gaggiuino.local did not resolve",
      );
    });
  });

  describe("a body that is not JSON", () => {
    it("points another device's page at GAGGIUINO_URL, not at a machine that may be off", () => {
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

    it("keeps the firmware advice for a body labelled JSON that did not parse", () => {
      // The machine labels its answers JSON. A broken body with that label is
      // the machine's own, and the URL is not what is wrong.
      const text = describeUpstreamError(
        new MalformedUpstreamError(
          "/api/system/status",
          'body is not JSON (content-type application/json): [{"pressure":nan}]',
        ),
        "http://192.168.1.20",
      );

      expect(text).toContain("this server could not understand");
      expect(text).toContain("bug worth reporting");
      expect(text).not.toContain("GAGGIUINO_URL");
      expect(text).not.toContain("different device");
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

  describe("a shot id", () => {
    it("names a missing shot by the id the caller sent, not its encoded form", () => {
      const text = describeUpstreamError(
        new UpstreamHttpError(404, "Not Found", "/api/shots/..%2Fsettings"),
        "http://192.168.1.20",
      );

      expect(text).toContain("No shot with id '../settings' exists");
    });

    it("does not read a 404 on the latest-shot endpoint as a missing shot", () => {
      const text = describeUpstreamError(
        new UpstreamHttpError(404, "Not Found", "/api/shots/latest"),
        "http://192.168.1.20",
      );

      expect(text).toContain("has no endpoint at /api/shots/latest");
    });
  });

  describe("an id the client refused to send", () => {
    it("says no request was sent, and where a usable shot id comes from", () => {
      const text = describeUpstreamError(
        new UnusableIdError("shot", ".."),
        "http://192.168.1.20",
      );

      expect(text).toContain("'..' cannot be a shot id");
      expect(text).toContain("no request was sent");
      expect(text).toContain("get_latest_shot_id");
    });

    it("says the machine gave a profile id, and where the change can be made", () => {
      // Profile ids come from the machine's own list, so sending the caller
      // back to that list would only find the same id again.
      const text = describeUpstreamError(
        new UnusableIdError("profile", "."),
        "http://192.168.1.20",
      );

      expect(text).toContain("'.' cannot be a profile id");
      expect(text).toContain("nothing changed on the machine");
      expect(text).toContain("The machine's own profile list gave this id");
      expect(text).toContain("on the machine itself");
      expect(text).not.toContain("list_profiles");
    });
  });
});

describe("unreachableLogFields", () => {
  it("carries the attempts and the network error for the log", () => {
    expect(
      unreachableLogFields(
        new UpstreamUnreachableError(
          2,
          "getaddrinfo ENOTFOUND gaggiuino.local",
        ),
      ),
    ).toEqual({
      attempts: 2,
      upstreamReason: "getaddrinfo ENOTFOUND gaggiuino.local",
    });
  });

  it("adds nothing for a machine that answered, or for a bug", () => {
    expect(
      unreachableLogFields(
        new UpstreamHttpError(503, "Service Unavailable", "/api/system/status"),
      ),
    ).toBeUndefined();
    expect(unreachableLogFields(new Error("boom"))).toBeUndefined();
  });
});
