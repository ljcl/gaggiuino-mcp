/**
 * Read a body as text, with a byte cap that holds however the body arrives.
 *
 * Two readers use it. `oauth/boundedFetch.ts` reads a document that a remote
 * host sends (#251). `readRequestText` reads a request that a caller sends to
 * this server (#253). The rules are the same for both.
 *
 * - **Count bytes as they arrive.** `content-length` is a claim, and a chunked
 *   body carries none. So the count is of the bytes the stream hands over, and
 *   reading stops at the first chunk that passes the cap.
 * - **Bytes, not characters.** `text.length` counts UTF-16 code units, so a
 *   body of three-byte characters would pass a cap three times its size.
 *
 * A body over the cap comes back as a value. A stream that breaks mid-read
 * throws, and each caller answers that in its own words.
 */

export type CappedText =
  | { ok: true; text: string }
  | { bytes: number; ok: false };

/**
 * Read a stream to the end, or stop at the first chunk that passes `maxBytes`.
 *
 * Stopping leaves the stream unread, and the caller decides how to close it.
 * `fetchBoundedJson` aborts its fetch. A request handler just answers: Bun
 * stops the upload when the response is sent.
 */
export async function readCappedText(
  reader: Pick<ReadableStreamDefaultReader<Uint8Array>, "read">,
  maxBytes: number,
): Promise<CappedText> {
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  let chunk = await reader.read();
  while (!chunk.done) {
    bytes += chunk.value.byteLength;
    if (bytes > maxBytes) return { bytes, ok: false };
    text += decoder.decode(chunk.value, { stream: true });
    chunk = await reader.read();
  }
  return { ok: true, text: text + decoder.decode() };
}

/**
 * Read a request's body as text, refusing one over `maxBytes`.
 *
 * A declared `content-length` over the cap is refused before any byte is
 * read. Otherwise the body is counted as it arrives, so a chunked body or a
 * false `content-length` is held to the same cap.
 *
 * `Bun.serve`'s `maxRequestBodySize` is a second bound on every route, set in
 * `index.ts` from `BUN_BODY_LIMIT_BYTES`. That one is set above every route's
 * own cap, so the route's answer is the one a client gets. Bun answers only a
 * body that declares more than its limit.
 *
 * The SDK exports `readRequestBody`, which reads the same way. This one is
 * kept because it reports the byte count, which the log records carry, and
 * because it shares its loop with `fetchBoundedJson`.
 */
export async function readRequestText(
  req: Pick<Request, "body" | "headers">,
  maxBytes: number,
): Promise<CappedText> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > maxBytes) return { bytes: declared, ok: false };
  if (!req.body) return { ok: true, text: "" };
  return readCappedText(req.body.getReader(), maxBytes);
}
