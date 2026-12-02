import {
  createMcpHandler,
  isLegacyRequest,
} from "@modelcontextprotocol/server";
import { readRequestText } from "./boundedBody";
import { buildHealth } from "./health";
import { logger } from "./logging";
import {
  type AuthGrant,
  checkRequest,
  corsHeaders,
  handlePreflight,
  type SecurityConfig,
} from "./mcpAuth";
import { insufficientScopeChallenge } from "./oauth/metadata";
import { createOAuthRouter, type OAuthRouterOptions } from "./oauth/router";
import { protectedToolsIn } from "./oauth/scopeGate";
import { SCOPE_WRITE } from "./oauth/scopes";
import { createServer } from "./server";

/**
 * The HTTP surface, separated from `index.ts` so it can be exercised without
 * binding a port. `index.ts` is only bootstrap — read the environment, serve
 * this handler, wire the signals — which is why it stays out of the coverage
 * set while everything it delegates to is covered.
 *
 * `/mcp` serves the 2026-07-28 revision and nothing else, through the v2
 * SDK's `createMcpHandler`: every request is served on its own (stateless,
 * `_meta` envelope, `server/discover`, `Mcp-Method`/`Mcp-Name` header
 * validation, `resultType` and the cacheable-result stamps). With
 * `legacy: "reject"`, a 2025-era request — one with no envelope claim, such as
 * an `initialize` handshake — gets HTTP 400 and `-32022`, whose
 * `data.supported` names 2026-07-28. A 2025-era notification gets 202 and is
 * dropped, a JSON-RPC batch gets 400, and GET and DELETE get 405.
 *
 * Rejecting the old era also closes a downgrade path. Only a request with an
 * envelope goes through the SDK's header-against-body check (`-32020`), so a
 * legacy fallback would serve a claim-less request with any `Mcp-Name` it
 * liked, past a proxy rule that keys on that header.
 */

/**
 * The largest body `/mcp` reads.
 *
 * A larger one gets 413 with `-32000`, the code and the wording the SDK uses
 * for the same refusal, and an `mcp.body_too_large` log record. The OAuth
 * routes hold their bodies to the much smaller `MAX_FORM_BYTES`.
 *
 * The largest real request is an `upload_profile` call, which carries a whole
 * profile definition. The input schema allows at most twenty phases and names
 * of sixty-four characters. `http.test.ts` builds the largest such call, with
 * every field set, and it is about 26 KiB pretty-printed. One MiB leaves room
 * for a client that sends large capabilities in its envelope.
 */
export const MAX_REQUEST_BODY_BYTES = 1024 * 1024;

/**
 * The largest body Bun accepts on any route. `index.ts` gives it to
 * `Bun.serve` as `maxRequestBodySize`. Bun's default is 128 MiB (#253).
 *
 * Twice `MAX_REQUEST_BODY_BYTES`, never equal to it. Bun answers a body over
 * its own limit with a bare 413: no JSON-RPC error, no log record, and before
 * the gate. At the same value as the `/mcp` cap, that was the answer every
 * oversized `/mcp` body got, and the handler's logged refusal never ran. Above
 * it, a body up to twice the cap reaches the handler, and the handler reads at
 * most the cap of any body, chunked ones included. Bun answers first only for
 * a body that declares more than this.
 */
export const BUN_BODY_LIMIT_BYTES = 2 * MAX_REQUEST_BODY_BYTES;

export interface FetchHandlerOptions {
  /** Test seam for CIMD resolution, so no test reaches claude.ai. */
  resolveClient?: OAuthRouterOptions["resolve"];
  security: SecurityConfig;
}

export interface FetchHandler {
  fetch(req: Request): Promise<Response>;
  /**
   * Stop. Called on SIGTERM and SIGINT, after the port stops accepting. Reads
   * still waiting on the machine abort at once, and each call answers that the
   * server is stopping. A write already sent finishes, because aborting it
   * would leave nobody able to say whether the machine acted on it. The SDK
   * handler closes only when every `/mcp` exchange has its response, because
   * closing it ends the exchanges still open.
   */
  shutdown(): Promise<void>;
}

function jsonRpcError(status: number, code: number, message: string): Response {
  return new Response(
    JSON.stringify({ error: { code, message }, id: null, jsonrpc: "2.0" }),
    { headers: { "Content-Type": "application/json" }, status },
  );
}

/**
 * Merge CORS headers onto a response without buffering it.
 *
 * A `Response` handed back by the handler may be streaming, so this re-wraps
 * the same `ReadableStream` rather than reading it — an SSE stream must stay
 * open.
 */
function withCors(response: Response, cors: Record<string, string>): Response {
  if (Object.keys(cors).length === 0) return response;
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(cors)) headers.set(name, value);
  return new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
}

/**
 * Name the 2025-era client this server just refused. The SDK's `onerror`
 * already records the refusal (`mcp.error`), but not who sent it, and an
 * `initialize` body is the only legacy message that carries the client's
 * identity. When a host stops working after an upgrade, this record is what
 * tells an operator that the host still speaks the old revision.
 */
function logLegacyInitialize(req: Request, body: unknown): void {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return;
  const { method, params } = body as { method?: unknown; params?: unknown };
  if (method !== "initialize") return;
  const { clientInfo, protocolVersion } = (params ?? {}) as {
    clientInfo?: { name?: unknown; version?: unknown };
    protocolVersion?: unknown;
  };
  logger.warn("mcp.legacy_refused", {
    client: typeof clientInfo?.name === "string" ? clientInfo.name : undefined,
    clientVersion:
      typeof clientInfo?.version === "string" ? clientInfo.version : undefined,
    protocolVersion:
      typeof protocolVersion === "string" ? protocolVersion : undefined,
    userAgent: req.headers.get("user-agent") ?? undefined,
  });
}

export function createFetchHandler(options: FetchHandlerOptions): FetchHandler {
  const oauthRouter = options.security.oauth
    ? createOAuthRouter({
        config: options.security.oauth,
        resolve: options.resolveClient,
      })
    : undefined;

  // Aborted by `shutdown`. Every tool call's reads take it, through the
  // server's `tools/call` handler.
  const stopping = new AbortController();
  // `/mcp` exchanges that have no response yet, so `shutdown` can let them
  // finish before it closes the handler under them.
  const exchanges = new Set<Promise<Response>>();

  const serve = () => createServer({ stopping: stopping.signal });

  const mcp = createMcpHandler(serve, {
    legacy: "reject",
    // Reporting only — the SDK has already shaped the response by the time
    // this fires, so a throw here could not change what the client sees. A
    // silent rejection would leave a half-migrated client, or a 2025-era one,
    // indistinguishable from an unreachable server, the same argument
    // `security.rejected` makes.
    onerror: (error) =>
      logger.warn("mcp.error", { reason: error.message, stack: error.stack }),
  });

  /**
   * Refuse a write the caller's token is not scoped for, as an HTTP status.
   *
   * Returns `undefined` when there is nothing to refuse, which covers the two
   * modes that hold every scope: an unauthenticated LAN server (where
   * `writeToolDisabled` gives the honest tool-level explanation instead) and the
   * legacy shared secret.
   */
  function checkScopes(body: unknown, grant: AuthGrant): Response | undefined {
    if (grant.scopes.includes(SCOPE_WRITE)) return undefined;
    const wanted = protectedToolsIn(body);
    if (wanted.length === 0) return undefined;
    const oauth = options.security.oauth;
    logger.warn("security.insufficient_scope", {
      held: [...grant.scopes],
      subject: grant.subject,
      tools: wanted,
    });
    return new Response(
      JSON.stringify({
        error: {
          code: -32000,
          message: `Forbidden: ${wanted.join(", ")} requires the ${SCOPE_WRITE} scope`,
        },
        id: null,
        jsonrpc: "2.0",
      }),
      {
        headers: {
          "Content-Type": "application/json",
          ...(oauth
            ? { "WWW-Authenticate": insufficientScopeChallenge(oauth) }
            : {}),
        },
        status: 403,
      },
    );
  }

  async function handleMcp(req: Request, grant: AuthGrant): Promise<Response> {
    if (req.method !== "POST") {
      // GET (the 2025 standalone stream) and DELETE (session teardown) have
      // nothing to address in the 2026-07-28 revision; the SDK answers every
      // non-POST method 405.
      return mcp.fetch(req);
    }

    // Parsed here, once, for three readers: the parse-error answer (unguarded,
    // a malformed body rejected out of the fetch handler), the scope gate, and
    // the SDK via `parsedBody` so the body is never read twice. Read with a
    // byte cap, not `req.json()`, which reads whatever arrives.
    let body: unknown;
    try {
      const read = await readRequestText(req, MAX_REQUEST_BODY_BYTES);
      if (!read.ok) {
        logger.warn("mcp.body_too_large", {
          bytes: read.bytes,
          limit: MAX_REQUEST_BODY_BYTES,
        });
        return jsonRpcError(
          413,
          -32000,
          `Payload Too Large: Request body must not exceed ${MAX_REQUEST_BODY_BYTES} bytes`,
        );
      }
      body = JSON.parse(read.text);
    } catch {
      return jsonRpcError(400, -32700, "Parse error: body is not valid JSON");
    }

    // Before the message reaches the SDK: past its dispatch the answer is
    // already destined to be a 200, and a 200 does not produce an auth
    // prompt. Runs on the parsed body, so a refused write gets its 403 even
    // when the body would also fail the SDK's own validation.
    const insufficient = checkScopes(body, grant);
    if (insufficient) return insufficient;

    // The SDK's own routing predicate, so this log cannot name a request the
    // handler served as modern.
    if (await isLegacyRequest(req, body)) logLegacyInitialize(req, body);
    return mcp.fetch(req, { parsedBody: body });
  }

  return {
    async fetch(req: Request): Promise<Response> {
      const url = new URL(req.url);

      // Deliberately ahead of the security gate: the container's HEALTHCHECK
      // runs with no token and no Origin, and a liveness probe that needs a
      // credential is a liveness probe that reports the credential's health.
      if (url.pathname === "/health") {
        return Response.json(buildHealth());
      }

      // Ahead of the gate for the same reason `/health` is, and it is not a
      // hole: a document a client fetches *in order to* authenticate cannot
      // itself require authentication, and neither can the endpoints that mint
      // the token. `/oauth/authorize` carries its own gate — the owner
      // passphrase — and `/oauth/token` carries PKCE.
      const oauth = await oauthRouter?.handle(req, url.pathname);
      if (oauth) return oauth;

      if (url.pathname === "/mcp") {
        const preflight = handlePreflight(req, options.security);
        if (preflight) return preflight;

        // Every answer below carries these, refusals included. A browser
        // discards a response that has no `Access-Control-Allow-Origin`, and a
        // 401 the client cannot read is a challenge it cannot answer. They are
        // empty for an origin off the allowlist, so an Origin refusal stays
        // unreadable to the page that sent it.
        const cors = corsHeaders(req, options.security);

        // One call runs the whole gate in order: Origin, Host, then the token.
        // A request refused on Origin or Host is therefore never verified, so
        // a cross-origin probe cannot make this server call its IdP. The gate
        // also returns the grant, and the scope check reuses it rather than
        // verifying the same token twice.
        const gate = await checkRequest(req, options.security);
        if (gate.refusal) {
          // A silent rejection makes the two failures an operator actually
          // hits — a host whose Origin is not on the allowlist, and a token
          // that does not match — indistinguishable from the server being
          // unreachable.
          logger.warn("security.rejected", {
            // Whether a credential was presented at all, which is the one fact
            // that separates "the client never sent the token" from "the token
            // it sent was wrong". There is an open upstream report of Claude
            // completing authorization and then never sending the bearer
            // (anthropics/claude-ai-mcp#540) that nobody could evidence; if it
            // ever bites this server, this field is the evidence. On an
            // Origin or Host refusal it records presence only: the token was
            // never read.
            hasAuthorization: req.headers.get("authorization") !== null,
            method: req.method,
            origin: req.headers.get("origin") ?? undefined,
            // Which check refused: `origin-not-allowed`, `host-not-allowed`,
            // or the specific token failure. Deliberately not in the response
            // body — see `AuthOutcome.reason`.
            reason: gate.reason,
            status: gate.refusal.status,
          });
          return withCors(gate.refusal, cors);
        }

        const exchange = handleMcp(req, gate.grant);
        exchanges.add(exchange);
        try {
          return withCors(await exchange, cors);
        } finally {
          exchanges.delete(exchange);
        }
      }

      return new Response("Not found", { status: 404 });
    },

    async shutdown() {
      stopping.abort(new Error("this server is stopping"));
      // Settled, not resolved: an exchange that fails is still finished.
      await Promise.allSettled(exchanges);
      await mcp.close();
    },
  };
}
