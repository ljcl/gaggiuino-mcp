import { describe, expect, it } from "vitest";
import { readCappedText, readRequestText } from "./boundedBody";

/**
 * The byte cap on a body this server reads (#253).
 *
 * `fetchBoundedJson` uses the same loop against a real HTTP server, in
 * `oauth/boundedFetch.test.ts`. These tests feed it streams built by hand,
 * which is how a request's body reaches a handler.
 */

const CAP = 1024;

/**
 * A request body that arrives in the given chunks, with no `content-length`
 * unless a test sets one. `pulls` counts how many chunks were asked for, so a
 * test can see that a refusal stopped reading.
 */
function chunked(chunks: Uint8Array[], headers: Record<string, string> = {}) {
  const state = { pulls: 0 };
  const request = new Request("http://localhost/", {
    body: new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          const next = chunks[state.pulls];
          state.pulls += 1;
          if (next) controller.enqueue(next);
          else controller.close();
        },
      },
      // No read-ahead, so a chunk is pulled only when the reader asks.
      { highWaterMark: 0 },
    ),
    duplex: "half",
    headers,
    method: "POST",
  } as RequestInit);
  return { request, state };
}

const bytes = (count: number) => new Uint8Array(count).fill(0x61);

describe("readRequestText", () => {
  it("reads a body under the cap", async () => {
    const request = new Request("http://localhost/", {
      body: "grant_type=refresh_token",
      method: "POST",
    });
    expect(await readRequestText(request, CAP)).toEqual({
      ok: true,
      text: "grant_type=refresh_token",
    });
  });

  it("reads a request with no body as empty", async () => {
    expect(
      await readRequestText(new Request("http://localhost/"), CAP),
    ).toEqual({ ok: true, text: "" });
  });

  it("refuses a declared length over the cap without reading a byte", async () => {
    const { request, state } = chunked([bytes(10)], {
      "content-length": String(CAP + 1),
    });
    expect(await readRequestText(request, CAP)).toEqual({
      bytes: CAP + 1,
      ok: false,
    });
    expect(state.pulls).toBe(0);
  });

  it("counts a chunked body and stops at the first chunk past the cap", async () => {
    // No `content-length`, so only the count can refuse it. Four chunks of
    // 400 bytes: the third takes the total past 1024, and the fourth is
    // never asked for.
    const { request, state } = chunked([
      bytes(400),
      bytes(400),
      bytes(400),
      bytes(400),
    ]);
    expect(await readRequestText(request, CAP)).toEqual({
      bytes: 1200,
      ok: false,
    });
    expect(state.pulls).toBe(3);
  });

  it("holds a body to the cap when its content-length understates it", async () => {
    const { request } = chunked([bytes(CAP), bytes(1)], {
      "content-length": "10",
    });
    expect(await readRequestText(request, CAP)).toEqual({
      bytes: CAP + 1,
      ok: false,
    });
  });

  it("throws when the body breaks mid-read", async () => {
    const request = new Request("http://localhost/", {
      body: new ReadableStream({
        pull(controller) {
          controller.error(new Error("connection reset"));
        },
      }),
      duplex: "half",
      method: "POST",
    } as RequestInit);
    await expect(readRequestText(request, CAP)).rejects.toThrow(
      "connection reset",
    );
  });
});

describe("readCappedText", () => {
  /** A reader that hands over the given chunks, then reports done. */
  function reader(chunks: Uint8Array[]) {
    let index = 0;
    return {
      read: () =>
        Promise.resolve(
          index < chunks.length
            ? { done: false as const, value: chunks[index++] as Uint8Array }
            : { done: true as const, value: undefined },
        ),
    };
  }

  it("counts bytes, not characters", async () => {
    // "€" is three bytes in UTF-8 and one UTF-16 code unit. 400 of them are
    // 1200 bytes, over a 1024-byte cap, though `text.length` would be 400.
    const euros = new TextEncoder().encode("€".repeat(400));
    expect(await readCappedText(reader([euros]), CAP)).toEqual({
      bytes: 1200,
      ok: false,
    });
  });

  it("accepts a body of exactly the cap", async () => {
    const result = await readCappedText(reader([bytes(CAP)]), CAP);
    expect(result).toEqual({ ok: true, text: "a".repeat(CAP) });
  });

  it("decodes a character split across two chunks", async () => {
    const euro = new TextEncoder().encode("€");
    const result = await readCappedText(
      reader([euro.slice(0, 1), euro.slice(1)]),
      CAP,
    );
    expect(result).toEqual({ ok: true, text: "€" });
  });
});
