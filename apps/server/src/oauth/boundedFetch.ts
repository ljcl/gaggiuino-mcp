/**
 * Fetch a small JSON document from a host this server does not control, at a
 * bounded cost.
 *
 * Two callers use it. `clients.ts` fetches a CIMD client document from a URL
 * that a stranger chooses, before any credential is checked.
 * `externalIssuer.ts` fetches discovery and JWKS documents from the operator's
 * identity provider. Each caller caps the document's size. The cap must hold
 * for the memory this process spends, not for the size the host claims.
 *
 * Four rules make it hold (#251).
 *
 * - **Ask for no compression, and turn off decompression.** Bun's `fetch`
 *   inflates a `gzip`, `deflate`, `br` or `zstd` body by itself, and it runs
 *   ahead of the reader. Measured on Bun 1.4: a 421-byte brotli body that
 *   inflates to 256 MiB cost about 150 MiB by the first `read()`, which
 *   returned only 256 KiB of it. Read with `text()`, an 841-byte body cost
 *   about 500 MiB. So the request sends `accept-encoding: identity`, and
 *   `decompress: false` stops Bun inflating a body that a host compresses
 *   anyway.
 * - **Refuse a compressed body before it is read.** A response with any
 *   content coding but `identity` is refused, and the fetch is aborted. This
 *   rule holds on every runtime. `decompress` is a Bun option, and Node's
 *   `fetch` ignores it. So a document that a host serves only compressed is
 *   refused everywhere, and the log says why. Both rules stay: the refusal
 *   reads a header, and `decompress: false` means that no byte is inflated
 *   before it runs.
 * - **The cap counts bytes as they arrive.** `content-length` is a claim, and
 *   a chunked response carries none. The reader adds up each chunk, and it
 *   aborts the fetch as soon as the total passes the cap. The count is of the
 *   bytes the runtime hands over, so it bounds them even if a runtime decodes
 *   something the check above did not see. The abort closes the connection,
 *   so a body that never ends costs one chunk past the cap.
 * - **Bytes, not characters.** `text.length` counts UTF-16 code units, so a
 *   body of three-byte characters used to pass a cap three times its size.
 *
 * An answer that refuses the document comes back as a value. A network
 * failure, a timeout, or a body that breaks mid-read throws, and each caller
 * logs that in its own words.
 */

export type BoundedFetchResult =
  | { body: Record<string, unknown>; ok: true }
  | { ok: false; reason: "http-error"; status: number }
  | { encoding: string; ok: false; reason: "compressed" }
  | { bytes: number; ok: false; reason: "too-large" }
  | { ok: false; reason: "malformed" };

interface BoundedFetchOptions {
  /** Read at call time when omitted, so a test's `fetch` spy sees the call. */
  fetchImpl?: typeof fetch;
  maxBytes: number;
  redirect?: RequestInit["redirect"];
  timeoutMs: number;
}

/** No `content-encoding`, or `identity`, which RFC 9110 says means the same. */
function isUncoded(encoding: string): boolean {
  const value = encoding.trim().toLowerCase();
  return value === "" || value === "identity";
}

export async function fetchBoundedJson(
  url: string,
  { fetchImpl = fetch, maxBytes, redirect, timeoutMs }: BoundedFetchOptions,
): Promise<BoundedFetchResult> {
  // Each early refusal aborts the fetch, which closes the connection and
  // stops the body. An abort, not `reader.cancel()`: it is synchronous, so
  // the answer never waits on a stream that stalls while it shuts down.
  const stop = new AbortController();
  const response = await fetchImpl(url, {
    decompress: false,
    headers: { accept: "application/json", "accept-encoding": "identity" },
    redirect,
    signal: AbortSignal.any([stop.signal, AbortSignal.timeout(timeoutMs)]),
  });
  if (!response.ok) {
    stop.abort();
    return { ok: false, reason: "http-error", status: response.status };
  }

  const encoding = response.headers.get("content-encoding") ?? "";
  if (!isUncoded(encoding)) {
    stop.abort();
    return { encoding, ok: false, reason: "compressed" };
  }

  // Refused before the body is read: no byte of a document announced as too
  // large is read.
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > maxBytes) {
    stop.abort();
    return { bytes: declared, ok: false, reason: "too-large" };
  }

  // A 200 with no body at all is not a JSON document.
  if (!response.body) return { ok: false, reason: "malformed" };

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  let chunk = await reader.read();
  while (!chunk.done) {
    bytes += chunk.value.byteLength;
    if (bytes > maxBytes) {
      stop.abort();
      return { bytes, ok: false, reason: "too-large" };
    }
    text += decoder.decode(chunk.value, { stream: true });
    chunk = await reader.read();
  }
  text += decoder.decode();

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: "malformed" };
  }
  // `JSON.parse` also accepts a bare string, a number or `null`. Neither
  // caller can use any of them, and `null` would throw on property access.
  if (typeof parsed !== "object" || parsed === null) {
    return { ok: false, reason: "malformed" };
  }
  return { body: parsed as Record<string, unknown>, ok: true };
}
