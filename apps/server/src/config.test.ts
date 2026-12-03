import { describe, expect, it } from "vitest";
import {
  ConfigError,
  DEFAULT_HOST,
  DEFAULT_MACHINE_URL,
  DEFAULT_PORT,
  describeListenFailure,
  loadServerConfig,
  parseIssuerUrl,
  parsePublicUrl,
} from "./config";

describe("parsePublicUrl", () => {
  it("treats absent and blank as unset", () => {
    expect(parsePublicUrl(undefined)).toBeUndefined();
    expect(parsePublicUrl("   ")).toBeUndefined();
  });

  it("returns the origin unchanged when it is already canonical", () => {
    expect(parsePublicUrl("https://box.tail1234.ts.net")).toBe(
      "https://box.tail1234.ts.net",
    );
  });

  it("canonicalises rather than rejecting the forms URL can normalise", () => {
    // The advertised `resource` has to be the RFC 8707 canonical form, which is
    // what a client sends back. `URL` already lowercases the scheme and host,
    // drops a default `:443` and drops a trailing slash, so these are the same
    // deployment described four ways — rejecting them would be pedantry that
    // costs an operator an afternoon.
    for (const written of [
      "https://BOX.Tail1234.TS.NET",
      "https://box.tail1234.ts.net/",
      "https://box.tail1234.ts.net:443",
      "  https://box.tail1234.ts.net  ",
    ]) {
      expect(parsePublicUrl(written), written).toBe(
        "https://box.tail1234.ts.net",
      );
    }
  });

  it("keeps a non-default port", () => {
    expect(parsePublicUrl("https://example.test:8443")).toBe(
      "https://example.test:8443",
    );
  });

  it("rejects a URL it cannot parse, naming the likely mistake", () => {
    expect(() => parsePublicUrl("box.tail1234.ts.net")).toThrow(ConfigError);
    expect(() => parsePublicUrl("box.tail1234.ts.net")).toThrow(/https:\/\//);
  });

  it("rejects plain http", () => {
    // Claude reaches this over the public internet; OAuth credentials cannot
    // cross plain HTTP.
    expect(() => parsePublicUrl("http://box.tail1234.ts.net")).toThrow(
      ConfigError,
    );
  });

  it("rejects credentials, which discovery metadata would publish", () => {
    expect(() => parsePublicUrl("https://user:pw@example.test")).toThrow(
      ConfigError,
    );
  });

  it("rejects a path, query or fragment and suggests the origin", () => {
    // A path would break the assumption the built-in authorization server rests
    // on: an issuer that is a bare origin is what collapses RFC 8414's
    // path-insertion rule to one well-known path.
    for (const written of [
      "https://example.test/mcp",
      "https://example.test/?x=1",
      "https://example.test/#frag",
    ]) {
      expect(() => parsePublicUrl(written), written).toThrow(ConfigError);
    }
    expect(() => parsePublicUrl("https://example.test/mcp")).toThrow(
      /https:\/\/example\.test/,
    );
  });
});

describe("parseIssuerUrl", () => {
  it("treats absent and blank as unset", () => {
    expect(parseIssuerUrl(undefined)).toBeUndefined();
    expect(parseIssuerUrl("   ")).toBeUndefined();
  });

  it("keeps the path, unlike MCP_PUBLIC_URL", () => {
    // The difference that matters: Keycloak and Authentik issuers always carry
    // a path, and `parsePublicUrl` rejects one. Stripping it here would make
    // every `iss` comparison fail against exactly the IdPs this targets.
    expect(parseIssuerUrl("https://idp.example.test/realms/home")).toBe(
      "https://idp.example.test/realms/home",
    );
  });

  it("drops a trailing slash so `iss` compares byte-for-byte", () => {
    // The claim is compared with `===`, so the slash has to be settled once
    // here rather than at each comparison.
    expect(parseIssuerUrl("https://idp.example.test/realms/home/")).toBe(
      "https://idp.example.test/realms/home",
    );
    expect(parseIssuerUrl("https://idp.example.test/")).toBe(
      "https://idp.example.test",
    );
  });

  it("rejects a value that is not a URL at all", () => {
    expect(() => parseIssuerUrl("idp.example.test")).toThrow(ConfigError);
    expect(() => parseIssuerUrl("idp.example.test")).toThrow(/valid URL/);
  });

  it("rejects plain HTTP", () => {
    // It decides which public keys authenticate every request, so over HTTP
    // anyone on the network path substitutes their own JWKS.
    expect(() => parseIssuerUrl("http://idp.example.test")).toThrow(/https/);
  });

  it("rejects embedded credentials", () => {
    expect(() => parseIssuerUrl("https://user:pw@idp.example.test")).toThrow(
      /credentials/,
    );
  });

  it("rejects a query or fragment", () => {
    for (const written of [
      "https://idp.example.test/realms/home?realm=home",
      "https://idp.example.test/realms/home#frag",
    ]) {
      expect(() => parseIssuerUrl(written), written).toThrow(
        /query or fragment/,
      );
    }
  });
});

describe("defaults", () => {
  it("falls back to the documented defaults on an empty environment", () => {
    expect(loadServerConfig({})).toEqual({
      host: DEFAULT_HOST,
      machineUrl: DEFAULT_MACHINE_URL,
      port: DEFAULT_PORT,
    });
  });

  it("treats a blank value as unset rather than as an empty setting", () => {
    // `PORT=` in a .env file is the shape this guards against.
    expect(
      loadServerConfig({ GAGGIUINO_URL: "  ", HOST: "", PORT: "" }),
    ).toEqual({
      host: DEFAULT_HOST,
      machineUrl: DEFAULT_MACHINE_URL,
      port: DEFAULT_PORT,
    });
  });
});

describe("PORT", () => {
  it("accepts a valid port", () => {
    expect(loadServerConfig({ PORT: "9001" }).port).toBe(9001);
  });

  it.each([
    ["eight-thousand", "non-numeric"],
    ["0", "below the range"],
    ["65536", "above the range"],
    ["-1", "negative"],
    ["8000.5", "fractional"],
  ])("rejects %s (%s)", (value) => {
    // Without parsing, every one of these binds NaN and the error never
    // mentions PORT.
    expect(() => loadServerConfig({ PORT: value })).toThrow(ConfigError);
    expect(() => loadServerConfig({ PORT: value })).toThrow(/PORT/);
  });
});

describe("GAGGIUINO_URL", () => {
  it("accepts http and https", () => {
    expect(
      loadServerConfig({ GAGGIUINO_URL: "http://192.168.1.50" }).machineUrl,
    ).toBe("http://192.168.1.50");
    expect(
      loadServerConfig({ GAGGIUINO_URL: "https://gaggiuino.example" })
        .machineUrl,
    ).toBe("https://gaggiuino.example");
  });

  it("strips a trailing slash, which the client would otherwise double up", () => {
    expect(
      loadServerConfig({ GAGGIUINO_URL: "http://a.test/" }).machineUrl,
    ).toBe("http://a.test");
  });

  it("rejects a bare hostname and says what is missing", () => {
    // The likeliest typo; unchecked, it surfaces much later as a failed fetch
    // blamed on the machine being offline.
    expect(() =>
      loadServerConfig({ GAGGIUINO_URL: "gaggiuino.local" }),
    ).toThrow(/http:\/\/ prefix/);
  });

  it("rejects a non-http scheme", () => {
    expect(() => loadServerConfig({ GAGGIUINO_URL: "ftp://a.test" })).toThrow(
      /http or https/,
    );
  });
});

describe("describeListenFailure", () => {
  const ADDRESS = { host: "0.0.0.0", port: 8000 };

  /** The shape Bun gives a bind failure: `code`, `errno` and `syscall`. */
  function listenError(code: string, message = "listen failed"): Error {
    return Object.assign(new Error(message), {
      code,
      errno: 0,
      syscall: "listen",
    });
  }

  it("names the port, the host and the code for a port in use", () => {
    expect(
      describeListenFailure(listenError("EADDRINUSE"), ADDRESS),
    ).toStrictEqual({
      code: "EADDRINUSE",
      host: "0.0.0.0",
      message:
        "Could not listen on HOST=0.0.0.0 PORT=8000: another process already uses this port. Stop that process, or set PORT to a free port.",
      port: 8000,
    });
  });

  it("says why a low port is refused and what to set instead", () => {
    // The image runs as an unprivileged user with every capability dropped,
    // so PORT=80 under host networking fails here.
    const fields = describeListenFailure(listenError("EACCES"), {
      ...ADDRESS,
      port: 80,
    });
    expect(fields?.code).toBe("EACCES");
    expect(String(fields?.message)).toContain("PORT=80: permission denied");
    expect(String(fields?.message)).toContain("Set PORT to 1024 or above");
  });

  it("gives no low-port advice for a high port the system refused", () => {
    // A raised ip_unprivileged_port_start, or a security policy, can refuse
    // a port at 1024 or above. Telling the operator to move above 1024 then
    // sends them nowhere.
    const fields = describeListenFailure(listenError("EACCES"), ADDRESS);
    expect(String(fields?.message)).toContain("PORT=8000: permission denied");
    expect(String(fields?.message)).not.toContain("below 1024");
    expect(String(fields?.message)).toContain(
      "The operating system refused this port",
    );
  });

  it("points at HOST when the address is not this machine's", () => {
    const fields = describeListenFailure(listenError("EADDRNOTAVAIL"), {
      ...ADDRESS,
      host: "192.0.2.55",
    });
    expect(String(fields?.message)).toContain("HOST=192.0.2.55");
    expect(String(fields?.message)).toContain("Set HOST to one of");
  });

  it("falls back to the runtime's own words for a code it does not know", () => {
    const fields = describeListenFailure(
      listenError("EMFILE", "too many open files"),
      ADDRESS,
    );
    expect(fields?.code).toBe("EMFILE");
    expect(fields?.message).toBe(
      "Could not listen on HOST=0.0.0.0 PORT=8000: too many open files. Check PORT and HOST.",
    );
  });

  it("leaves every other error to throw with its stack", () => {
    // A bug in the serve options must not turn into a tidy record that hides
    // where it came from.
    for (const error of [
      new TypeError("fetch is not a function"),
      Object.assign(new Error("refused"), {
        code: "ECONNREFUSED",
        syscall: "connect",
      }),
      Object.assign(new Error("no code"), { syscall: "listen" }),
      { code: "EADDRINUSE", syscall: "listen" },
      "EADDRINUSE",
    ]) {
      expect(describeListenFailure(error, ADDRESS)).toBeUndefined();
    }
  });

  it.skipIf(typeof Bun === "undefined")(
    "recognises the error the real Bun.serve throws for a port in use",
    () => {
      // The shape above is copied from Bun 1.4. If a Bun upgrade changes it,
      // a port clash prints a stack trace again, and only this test notices.
      const held = Bun.serve({
        fetch: () => new Response(),
        hostname: "127.0.0.1",
        port: 0,
      });
      try {
        let thrown: unknown;
        try {
          Bun.serve({
            fetch: () => new Response(),
            hostname: "127.0.0.1",
            port: held.port,
          }).stop(true);
        } catch (error) {
          thrown = error;
        }
        expect(
          describeListenFailure(thrown, {
            host: "127.0.0.1",
            port: Number(held.port),
          }),
        ).toMatchObject({ code: "EADDRINUSE", port: held.port });
      } finally {
        held.stop(true);
      }
    },
  );
});
