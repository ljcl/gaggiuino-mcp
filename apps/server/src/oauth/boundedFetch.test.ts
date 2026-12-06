import { randomBytes } from "node:crypto";
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { type AddressInfo } from "node:net";
import {
  brotliCompressSync,
  createGzip,
  deflateSync,
  gzipSync,
  zstdCompressSync,
} from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { fetchBoundedJson } from "./boundedFetch";

/**
 * The size cap, against a real HTTP server and the runtime's own `fetch`.
 *
 * A mocked `Response` cannot test this. Nothing decompresses a body that a
 * test builds by hand, and the bug (#251) is what the runtime's `fetch` does
 * with a compressed body before the cap runs.
 *
 * `fetch` is captured when this module loads. That is before `test-setup.ts`
 * starts msw in its `beforeAll`. msw replaces `globalThis.fetch` and rebuilds
 * every call as a `Request`, and a `Request` drops Bun's `decompress` option.
 *
 * The suite runs on Bun (`test`) and on Node (`test:coverage`). Every test
 * but one expects the same answer on both. The exception states
 * `decompress: false`, which is a Bun option, so it runs on Bun only.
 */

const nativeFetch = globalThis.fetch;
const IS_BUN = "bun" in process.versions;

const CAP = 64 * 1024;

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

let handler: Handler = (_req, res) => res.end();
let requestHeaders: IncomingHttpHeaders | undefined;
let origin = "";
/** The signal of the last request, to see whether a refusal aborted it. */
let signal: AbortSignal | undefined;

const server = createServer((req, res) => {
  requestHeaders = req.headers;
  handler(req, res);
});

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  requestHeaders = undefined;
  signal = undefined;
});

const watching = ((url: string, init: Parameters<typeof fetch>[1]) => {
  signal = init?.signal ?? undefined;
  return nativeFetch(url, init);
}) as typeof fetch;

function get(maxBytes = CAP, fetchImpl: typeof fetch = watching) {
  return fetchBoundedJson(`${origin}/document`, {
    fetchImpl,
    maxBytes,
    // Longer than the test's own timeout. A read that does not stop at the
    // cap, or does not close the connection, then fails the test. With a
    // short abort it would end at the abort instead, and could pass.
    timeoutMs: 60_000,
  });
}

/** Serve one body with the given headers. */
function serve(body: string | Buffer, headers: Record<string, string> = {}) {
  handler = (_req, res) => {
    res.writeHead(200, { "content-type": "application/json", ...headers });
    res.end(body);
  };
}

/**
 * Serve a body that never ends, gzip-encoded when asked. The promise settles
 * when the client closes the connection. On Node, a refusal that leaves the
 * connection open then fails the test on its timeout. Bun closes a connection
 * whose body is not read by itself, after about a second, so on Bun the
 * tests also check that the refusal aborted the request's signal.
 */
function serveEndless(
  status: number,
  headers: Record<string, string> = {},
): Promise<void> {
  return new Promise<void>((closed) => {
    handler = (_req, res) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      const sink = headers["content-encoding"] === "gzip" ? createGzip() : res;
      if (sink !== res) sink.pipe(res);
      const chunk = Buffer.from(randomBytes(32 * 1024).toString("base64"));
      let open = true;
      res.on("close", () => {
        open = false;
        if (sink !== res) sink.destroy();
        closed();
      });
      const pump = () => {
        let more = true;
        while (open && more) more = sink.write(chunk);
        if (open) sink.once("drain", pump);
      };
      pump();
    };
  });
}

/** Valid JSON that inflates to 8 MiB: 128 times the cap. */
const INFLATED = Buffer.from(
  JSON.stringify({ padding: " ".repeat(8 * 1024 * 1024) }),
);

/** Each content coding Bun's `fetch` inflates by itself. */
const BOMBS = [
  ["gzip", gzipSync(INFLATED, { level: 9 })],
  ["deflate", deflateSync(INFLATED, { level: 9 })],
  ["br", brotliCompressSync(INFLATED)],
  ["zstd", zstdCompressSync(INFLATED)],
] as const;

describe("fetchBoundedJson", () => {
  it("parses a plain document, and asks for it uncompressed", async () => {
    serve(JSON.stringify({ client_id: "x" }));
    expect(await get()).toEqual({ body: { client_id: "x" }, ok: true });
    // Without this header, Bun and Node both offer gzip and br, and a
    // well-behaved host then compresses.
    expect(requestHeaders?.["accept-encoding"]).toBe("identity");
  });

  it("parses a document that names the identity coding", async () => {
    // RFC 9110: `identity` means no coding at all. Refusing it would refuse
    // a host for being explicit.
    serve(JSON.stringify({ client_id: "x" }), {
      "content-encoding": "Identity",
    });
    expect(await get()).toEqual({ body: { client_id: "x" }, ok: true });
  });

  it("asks the runtime not to decompress", async () => {
    const inits: Parameters<typeof fetch>[1][] = [];
    const recording = ((url: string, init: Parameters<typeof fetch>[1]) => {
      inits.push(init);
      return nativeFetch(url, init);
    }) as typeof fetch;
    serve(JSON.stringify({ client_id: "x" }));

    expect((await get(CAP, recording)).ok).toBe(true);
    expect(inits).toEqual([
      expect.objectContaining({
        decompress: false,
        headers: expect.objectContaining({ "accept-encoding": "identity" }),
      }),
    ]);
  });

  it.each(BOMBS)(
    "refuses a %s body that inflates past the cap, unread",
    async (encoding, bomb) => {
      // Small on the wire, 8 MiB once inflated.
      expect(bomb.length).toBeLessThan(CAP / 4);
      serve(bomb, { "content-encoding": encoding });

      expect(await get()).toEqual({
        encoding,
        ok: false,
        reason: "compressed",
      });
    },
  );

  it("refuses a small, valid document that arrives compressed", async () => {
    // Well under the cap once inflated. The rule is about the coding, not
    // the size, so a host that compresses despite `identity` is refused.
    serve(gzipSync(JSON.stringify({ client_id: "x" })), {
      "content-encoding": "gzip",
    });
    expect(await get()).toEqual({
      encoding: "gzip",
      ok: false,
      reason: "compressed",
    });
  });

  it("closes the connection on a compressed body that never ends", async () => {
    const closed = serveEndless(200, { "content-encoding": "gzip" });
    expect(await get()).toEqual({
      encoding: "gzip",
      ok: false,
      reason: "compressed",
    });
    expect(signal?.aborted).toBe(true);
    await closed;
  });

  it.runIf(IS_BUN)(
    "inflates nothing, even when the coding header is not seen",
    async () => {
      // The direct statement of `decompress: false` on the runtime that
      // ships. A proxy that strips `content-encoding` stands in for a coding
      // the header check missed. Without the option, Bun inflates the body
      // and this small document parses. With it, the reader gets the gzip
      // bytes, and they are not JSON.
      serve(gzipSync(JSON.stringify({ client_id: "x" })), {
        "content-encoding": "gzip",
      });
      const stripping = (async (
        url: string,
        init: Parameters<typeof fetch>[1],
      ) => {
        const response = await nativeFetch(url, init);
        const headers = new Headers(response.headers);
        headers.delete("content-encoding");
        headers.delete("content-length");
        return new Response(response.body, { headers });
      }) as typeof fetch;

      expect(await get(CAP, stripping)).toEqual({
        ok: false,
        reason: "malformed",
      });
    },
  );

  it("stops reading a body that never ends", async () => {
    // Chunked, so no `content-length` refuses it early. Only the running
    // count can stop it. A reader that waits for the whole body never
    // returns.
    const closed = serveEndless(200);
    expect(await get()).toEqual({
      bytes: expect.any(Number),
      ok: false,
      reason: "too-large",
    });
    expect(signal?.aborted).toBe(true);
    await closed;
  });

  it("closes the connection on a declared length over the cap", async () => {
    const closed = serveEndless(200, {
      "content-length": String(1024 * 1024 * 1024),
    });
    expect(await get()).toEqual({
      bytes: 1024 * 1024 * 1024,
      ok: false,
      reason: "too-large",
    });
    expect(signal?.aborted).toBe(true);
    await closed;
  });

  it("caps the bytes, not the characters", async () => {
    // 500 three-byte characters: 1,502 bytes of JSON string, 502 UTF-16 code
    // units. `text.length` would let it under a 1,000-byte cap.
    serve(JSON.stringify("€".repeat(500)));
    expect(await get(1_000)).toEqual({
      bytes: expect.any(Number),
      ok: false,
      reason: "too-large",
    });
  });

  it("answers a non-2xx with its status, and closes the connection", async () => {
    // An error page can be endless too, and nothing reads it.
    const closed = serveEndless(404);
    expect(await get()).toEqual({
      ok: false,
      reason: "http-error",
      status: 404,
    });
    expect(signal?.aborted).toBe(true);
    await closed;
  });

  it("refuses a 200 with no body at all", async () => {
    const fetchImpl = (() =>
      Promise.resolve(
        new Response(null, { status: 200 }),
      )) as unknown as typeof fetch;
    expect(
      await fetchBoundedJson("https://example.test/", {
        fetchImpl,
        maxBytes: CAP,
        timeoutMs: 2_000,
      }),
    ).toEqual({ ok: false, reason: "malformed" });
  });
});
